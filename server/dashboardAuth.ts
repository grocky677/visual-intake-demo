import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { accountById, configuredAccounts, type OwnerAccount } from './ownerRegistry';

/** Shown after a verified login. Addresses and passwords live only in the environment. */
export const JAYVER_OWNER_NAME = "Jayver's Heating & Cooling";
export const JOHNPAUL_OWNER_NAME = "JohnPaul's Auto Body & Detailing";

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type Slot = OwnerAccount & { configured: boolean };

export type OwnerSession = {
  ownerId: string;
  ownerName: string;
  email: string;
  iat: number;
  exp: number;
};

export type LoginResult =
  | { ok: true; status: 200; body: { ok: true; token: string; ownerId: string; ownerName: string; email: string } }
  | { ok: false; status: 401 | 503; error: string };

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function tokenSecret(): string {
  return (process.env.DASHBOARD_AUTH_SECRET || process.env.SESSION_SECRET || '').trim();
}

function dummyHash(): string {
  return createHash('sha256').update('unconfigured-owner-login').digest('hex');
}

function slots(): Slot[] {
  const configured = configuredAccounts();
  if (configured.length > 0) return configured.map((account) => ({ ...account, configured: true }));
  return [{ ownerId: 'none', ownerName: '', email: '', hash: dummyHash(), configured: false }];
}

function passwordHash(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

export function issueOwnerToken(ownerId: string, email: string, now = Date.now()): string {
  const spec = accountById(ownerId);
  if (!spec) throw new Error('Unknown owner.');
  const payload: OwnerSession = {
    ownerId: spec.ownerId,
    ownerName: spec.ownerName,
    email,
    iat: now,
    exp: now + TOKEN_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', tokenSecret()).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function verifyOwnerToken(token: string, now = Date.now()): OwnerSession | null {
  if (!tokenSecret() || !slots().some((slot) => slot.configured)) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;
  const expected = createHmac('sha256', tokenSecret()).update(body).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const spec = accountById(typeof record.ownerId === 'string' ? record.ownerId : '');
  const slot = slots().find((owner) => owner.ownerId === record.ownerId);
  if (!spec || !slot?.configured) return null;
  if (record.ownerName !== spec.ownerName) return null;
  if (typeof record.email !== 'string') return null;
  if (typeof record.iat !== 'number' || !Number.isFinite(record.iat) || record.iat > now + 60_000) return null;
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp) || record.exp <= now || record.exp <= record.iat) return null;
  if (!safeEqual(record.email.toLowerCase(), slot.email.toLowerCase())) return null;
  return { ownerId: spec.ownerId, ownerName: spec.ownerName, email: slot.email, iat: record.iat, exp: record.exp };
}

export function bearerToken(req: Request): string {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : '';
}

export function sessionFromRequest(req: Request): OwnerSession | null {
  const token = bearerToken(req);
  if (!token) return null;
  return verifyOwnerToken(token);
}

/** The signed-in owner. Dashboard routes must use this and ignore ?ownerId=. */
export function ownerFromRequest(req: Request): OwnerSession | null {
  return sessionFromRequest(req);
}

/** Every owner slice needs a token for that same owner. There is no open demo. */
export function authorizeOwner(req: Request, ownerId: string): { ok: true } | { ok: false; status: 401; error: string } {
  const session = ownerFromRequest(req);
  if (!session || session.ownerId !== ownerId) return { ok: false, status: 401, error: 'Sign in required.' };
  return { ok: true };
}

export function loginOwner(body: unknown): LoginResult {
  const configured = slots().filter((slot) => slot.configured);
  if (!tokenSecret() || configured.length === 0) return { ok: false, status: 503, error: 'Owner login is not configured.' };
  const record = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const email = record && typeof record.email === 'string' ? record.email.trim() : '';
  const password = record && typeof record.password === 'string' ? record.password : '';
  const digest = passwordHash(password);
  let matched: Slot | null = null;
  for (const slot of slots()) {
    const emailTarget = slot.configured ? slot.email.toLowerCase() : `${email.toLowerCase()}.`;
    const emailMatch = safeEqual(email.toLowerCase(), emailTarget);
    const hashMatch = safeEqual(digest, slot.hash);
    if (slot.configured && emailMatch && hashMatch && !matched) matched = slot;
  }
  if (!matched) return { ok: false, status: 401, error: 'Invalid email or password.' };
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      token: issueOwnerToken(matched.ownerId, matched.email),
      ownerId: matched.ownerId,
      ownerName: matched.ownerName,
      email: matched.email,
    },
  };
}

export function ownerProfile(session: OwnerSession): { ok: true; ownerId: string; ownerName: string; email: string } {
  return { ok: true, ownerId: session.ownerId, ownerName: session.ownerName, email: session.email };
}
