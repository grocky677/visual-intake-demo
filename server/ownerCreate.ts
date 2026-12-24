import { randomBytes } from 'node:crypto';
import { isMode, type Mode } from '../shared/types';
import { hashPassword, sha256 } from './auth';
import { openDatabase } from './db';
import { createTenant } from './tenants';

const TRADE_ORIGIN: Record<string, string> = {
  hvac: 'https://jet-hvac.onrender.com',
  plumbing: 'https://jet-plumbing.onrender.com',
  'appliance-repair': 'https://jet-appliance-repair.onrender.com',
  'auto-body': 'https://jet-auto-body.onrender.com',
  roofing: 'https://jet-roofing.onrender.com',
  fence: 'https://jet-fence.onrender.com',
};

export type OwnerCreateInput = {
  id: string;
  name: string;
  email: string;
  trade: string;
  password?: string;
};

export function productionBlock(): string {
  if ((process.env.RENDER || '').trim() === 'true') return 'RENDER is set. This command does not run on production.';
  if ((process.env.NODE_ENV || '').trim() === 'production') return 'NODE_ENV is production. This command does not run on production.';
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) return '';
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return '';
    return `DATABASE_URL points at ${host}. This command does not run against a remote database.`;
  } catch {
    return 'DATABASE_URL could not be read. This command does not run.';
  }
}

function flag(argv: string[], name: string): string {
  const index = argv.indexOf(`--${name}`);
  if (index < 0 || index + 1 >= argv.length) return '';
  return argv[index + 1] || '';
}

function makePassword(): string {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...randomBytes(16)].map((byte) => alphabet[byte % alphabet.length]).join('');
}

export function parseOwnerCreateArgs(argv: string[]): OwnerCreateInput {
  return {
    id: flag(argv, 'id').trim().toLowerCase(),
    name: flag(argv, 'name').trim(),
    email: flag(argv, 'email').trim().toLowerCase(),
    trade: flag(argv, 'trade').trim().toLowerCase(),
    password: flag(argv, 'password'),
  };
}

export async function createOwnerRecord(input: OwnerCreateInput): Promise<string> {
  const blocked = productionBlock();
  if (blocked) throw new Error(blocked);
  if (!/^[a-z0-9-]{1,40}$/.test(input.id) || ['unassigned', 'demo', 'public', 'system'].includes(input.id)) {
    throw new Error('Owner id must be 1–40 lowercase letters, numbers, or hyphens, and not a reserved id.');
  }
  if (!input.name) throw new Error('Pass --name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new Error('Pass a valid --email.');
  if (!isMode(input.trade)) throw new Error('Pass --trade hvac, plumbing, roofing, electrical, appliance-repair, auto-body, or fence.');
  const trade = input.trade as Mode;
  const password = input.password && input.password.length >= 10 ? input.password : makePassword();
  const db = await openDatabase();
  const existing = await db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [input.email]);
  if (existing) throw new Error('That email already has a desk login.');
  const created = await createTenant({
    name: input.name,
    slug: input.id,
    trade,
    accentColor: '#f8fafc',
    phone: '',
    email: input.email,
    timezone: 'America/New_York',
    dailyCapCents: 500,
    ownerEmail: input.email,
    ownerPassword: password,
  });
  await db.run(
    'INSERT INTO users (id, tenant_id, email, password_hash, role, magic_hash, magic_expires, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
    [randomBytes(16).toString('hex'), created.tenant.id, input.email, hashPassword(password), 'owner', '', Date.now()],
  );
  const origin = TRADE_ORIGIN[trade] || '';
  const apiHost = (process.env.PUBLIC_BASE_URL || 'https://visual-intake-demo.onrender.com').replace(/\/$/, '');
  const login = {
    ownerId: input.id,
    ownerName: input.name,
    email: input.email,
    passwordSha256: sha256(password),
  };
  const lines = [
    `Created desk login for ${input.name}.`,
    `Tenant id: ${created.tenant.id}`,
    `Slug: ${created.tenant.slug}`,
    `Trade: ${trade}`,
    `Desk email: ${input.email}`,
    `Desk password: ${password}`,
    '',
    'The database row is local to this DATA_DIR / DATABASE_URL. It was not written to production.',
    '',
    'Still set these on the server, then restart. Merge them into the existing values. Do not commit them.',
    '',
    'OWNER_LOGINS (add this object to the JSON array):',
    JSON.stringify(login),
    '',
    'LEAD_OWNER_MAP (add this origin):',
    origin ? `"${origin}": "${input.id}"` : `Set the customer site origin to "${input.id}". This trade has no default Jet site.`,
    '',
    origin ? `BOOKING_BASE_URL_${input.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}=${origin}` : 'BOOKING_BASE_URL_<OWNERID>=https://the-customer-booking-host',
    '',
    'DATA_ENCRYPTION_KEY must be set before the owner saves a Gmail app password. The password is encrypted with the existing helper and is never returned to the browser.',
    '',
    'Website button:',
    `<script src="${apiHost}/widget.js" data-business="${created.tenant.slug}" async></script>`,
    '',
    'After the env values are live, the owner signs in at /login, opens Settings, connects Gmail, and sets hours.',
    'Customer booking links use the trade site above. Quote reminders and the 24-hour visit reminder are on until the owner turns them off.',
  ];
  return lines.join('\n');
}

export async function main(argv: string[]): Promise<void> {
  const text = await createOwnerRecord(parseOwnerCreateArgs(argv));
  process.stdout.write(`${text}\n`);
}
