import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { DEFAULT_OWNER_ID, JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';

/** Shown after a verified login. Addresses and passwords live only in the environment. */
export const JAYVER_OWNER_NAME = "Jayver's Heating & Cooling";
export const JOHNPAUL_OWNER_NAME = "JohnPaul's Auto Body & Detailing";

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type OwnerId = typeof JAYVER_OWNER_ID | typeof JOHNPAUL_OWNER_ID;

type OwnerSpec = {
  ownerId: OwnerId;
  ownerName: string;
  emailKey: 'JAYVER_LOGIN_EMAIL' | 'JOHNPAUL_LOGIN_EMAIL';
  hashKey: 'JAYVER_LOGIN_PASSWORD_SHA256' | 'JOHNPAUL_LOGIN_PASSWORD_SHA256';
};

const OWNERS: OwnerSpec[] = [
  { ownerId: JAYVER_OWNER_ID, ownerName: JAYVER_OWNER_NAME, emailKey: 'JAYVER_LOGIN_EMAIL', hashKey: 'JAYVER_LOGIN_PASSWORD_SHA256' },
  { ownerId: JOHNPAUL_OWNER_ID, ownerName: JOHNPAUL_OWNER_NAME, emailKey: 'JOHNPAUL_LOGIN_EMAIL', hashKey: 'JOHNPAUL_LOGIN_PASSWORD_SHA256' },
];

type Slot = OwnerSpec & { email: string; hash: string; configured: boolean };

export type OwnerSession = {
  ownerId: OwnerId;
  ownerName: string;
  email: string;
  iat: number;
  exp: number;
};

export type LoginResult =
  | { ok: true; status: 200; body: { ok: true; token: string; ownerId: OwnerId; ownerName: string; email: string } }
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
  const placeholder = dummyHash();
  return OWNERS.map((spec) => {
    const email = (process.env[spec.emailKey] || '').trim();
    const hash = (process.env[spec.hashKey] || '').trim().toLowerCase();
    const configured = Boolean(email && /^[a-f0-9]{64}$/.test(hash));
    return { ...spec, email: configured ? email : '', hash: configured ? hash : placeholder, configured };
  });
}

function passwordHash(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

export function issueOwnerToken(ownerId: string, email: string, now = Date.now()): string {
  const spec = OWNERS.find((owner) => owner.ownerId === ownerId);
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
  const spec = OWNERS.find((owner) => owner.ownerId === record.ownerId);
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

/** Demo stays open. Every other slice needs a token for that same owner. */
export function authorizeOwner(req: Request, ownerId: string): { ok: true } | { ok: false; status: 401; error: string } {
  if (ownerId === DEFAULT_OWNER_ID) return { ok: true };
  const session = sessionFromRequest(req);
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

export function ownerProfile(session: OwnerSession): { ok: true; ownerId: OwnerId; ownerName: string; email: string } {
  return { ok: true, ownerId: session.ownerId, ownerName: session.ownerName, email: session.email };
}
