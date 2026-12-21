/**
 * Owner logins come from configuration, not from a fixed list of people.
 * A lead may be routed only to an owner id that has a configured login.
 * "unassigned" is reserved for the holding pen and can never be a login.
 */

import { isPlatformOwnerEmail } from '../shared/platformOwner';

export const UNASSIGNED_OWNER_ID = 'unassigned';

const RESERVED = new Set(['unassigned', 'demo', 'public', 'system']);

export type OwnerAccount = {
  ownerId: string;
  ownerName: string;
  email: string;
  hash: string;
  trade?: string;
};

const OWNER_ID_PATTERN = /^[a-z0-9-]{1,40}$/;

function validHash(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function pushAccount(out: OwnerAccount[], ownerId: string, ownerName: string, email: string, hash: string, trade = ''): void {
  const id = ownerId.trim().toLowerCase();
  const mail = email.trim();
  const digest = hash.trim().toLowerCase();
  if (!OWNER_ID_PATTERN.test(id) || RESERVED.has(id)) return;
  if (!mail || !validHash(digest)) return;
  if (out.some((item) => item.ownerId === id || item.email.toLowerCase() === mail.toLowerCase())) return;
  const account: OwnerAccount = { ownerId: id, ownerName: ownerName.trim() || id, email: mail, hash: digest };
  if (trade.trim()) account.trade = trade.trim().toLowerCase();
  out.push(account);
}

/**
 * Optional slots kept so an existing Render login keeps working until that
 * account is removed. They are not a lead-routing default: a lead reaches
 * one of these ids only when DEFAULT_LEAD_OWNER or LEAD_OWNER_MAP says so.
 */
const OPTIONAL_LOGIN_SLOTS: { ownerId: string; ownerName: string; emailKey: string; hashKey: string; trade: string }[] = [
  {
    ownerId: 'jayver',
    ownerName: "Jayver's Heating & Cooling",
    emailKey: 'JAYVER_LOGIN_EMAIL',
    hashKey: 'JAYVER_LOGIN_PASSWORD_SHA256',
    trade: 'hvac',
  },
  {
    ownerId: 'johnpaul',
    ownerName: "JohnPaul's Auto Body & Detailing",
    emailKey: 'JOHNPAUL_LOGIN_EMAIL',
    hashKey: 'JOHNPAUL_LOGIN_PASSWORD_SHA256',
    trade: 'auto-body',
  },
];

export function configuredAccounts(): OwnerAccount[] {
  const out: OwnerAccount[] = [];
  for (const slot of OPTIONAL_LOGIN_SLOTS) {
    pushAccount(out, slot.ownerId, slot.ownerName, process.env[slot.emailKey] || '', process.env[slot.hashKey] || '', slot.trade);
  }
  const raw = (process.env.OWNER_LOGINS || '').trim();
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return out;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      pushAccount(
        out,
        typeof record.ownerId === 'string' ? record.ownerId : '',
        typeof record.ownerName === 'string' ? record.ownerName : '',
        typeof record.email === 'string' ? record.email : '',
        typeof record.passwordSha256 === 'string' ? record.passwordSha256 : '',
        typeof record.trade === 'string' ? record.trade : '',
      );
    }
  } catch {
    /* A bad OWNER_LOGINS value adds no owners. Leads then sit in the holding pen. */
  }
  return out;
}

export function isConfiguredOwner(ownerId: string): boolean {
  return configuredAccounts().some((account) => account.ownerId === ownerId);
}

export function accountById(ownerId: string): OwnerAccount | undefined {
  const id = ownerId.trim().toLowerCase();
  return configuredAccounts().find((account) => account.ownerId === id);
}

export function accountByEmail(email: string): OwnerAccount | undefined {
  const needle = email.trim().toLowerCase();
  return configuredAccounts().find((account) => account.email.toLowerCase() === needle);
}

export function isPlatformOwnerAccount(account: { email?: string } | null | undefined): boolean {
  return isPlatformOwnerEmail(account?.email);
}

export function isPlatformOwnerId(ownerId: string): boolean {
  return isPlatformOwnerAccount(accountById(ownerId));
}

/** Single trade for a regular owner. Platform owner returns null and may see every trade. */
export function ownerAssignedTrade(ownerId: string): string | null {
  if (isPlatformOwnerId(ownerId)) return null;
  const account = accountById(ownerId);
  if (account?.trade) return account.trade;
  const raw = (process.env.OWNER_TRADE_MAP || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const mapped = parsed[ownerId.trim().toLowerCase()];
      if (typeof mapped === 'string' && mapped.trim()) return mapped.trim().toLowerCase();
    } catch {
      /* ignore a bad map */
    }
  }
  return account?.trade || null;
}
