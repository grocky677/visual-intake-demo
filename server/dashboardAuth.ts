import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DEFAULT_OWNER_ID, JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';
import { hashPassword, readCookie, sha256, verifyPassword } from './auth';
import { isOwnerCredentialOrigin } from './cors';
import { openDatabase, type Sql } from './db';

/** Shown after a verified login. Addresses and passwords live only in the environment. */
export const JAYVER_OWNER_NAME = "Jayver's Heating & Cooling";
export const JOHNPAUL_OWNER_NAME = "JohnPaul's Auto Body & Detailing";

export const OWNER_SESSION_COOKIE = 'jet_owner_session';

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;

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

type Slot = OwnerSpec & {
  email: string;
  legacyHash: string;
  legacyOk: boolean;
  scryptHash: string;
  usable: boolean;
};

export type OwnerSession = {
  ownerId: OwnerId;
  ownerName: string;
  email: string;
  iat: number;
  exp: number;
  csrfToken?: string;
  via?: 'cookie' | 'legacy';
};

type LegacyLoginBody = { ok: true; token: string; ownerId: OwnerId; ownerName: string; email: string };
type CookieLoginBody = { ok: true; ownerId: OwnerId; ownerName: string; email: string; csrfToken: string };

export type LoginResult =
  | { ok: true; status: 200; body: LegacyLoginBody | CookieLoginBody }
  | { ok: false; status: 401 | 403 | 429 | 503; error: string; retryAfter?: number };

export type PasswordCheck = {
  ok: boolean;
  upgraded: boolean;
  usedDummy: boolean;
  hash: string | null;
};

let clock: () => number = () => Date.now();
let paddedHash = '';

/** Tests inject a clock. Production uses the real clock. */
export function setOwnerAuthClock(fn: (() => number) | null): void {
  clock = fn ?? (() => Date.now());
}

function ownerNow(): number {
  return clock();
}

export function ownerSecretsEqual(left: string, right: string): boolean {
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

function legacyTokensDisabled(): boolean {
  return (process.env.DISABLE_LEGACY_OWNER_TOKENS || '').trim() === '1';
}

function paddedScrypt(): string {
  if (!paddedHash) paddedHash = hashPassword('owner-login-timing-pad');
  return paddedHash;
}

function legacyDigest(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

function baseSlots(): Array<OwnerSpec & { email: string; legacyHash: string; legacyOk: boolean }> {
  return OWNERS.map((spec) => {
    const email = (process.env[spec.emailKey] || '').trim();
    const hash = (process.env[spec.hashKey] || '').trim().toLowerCase();
    const legacyOk = /^[a-f0-9]{64}$/.test(hash);
    return { ...spec, email, legacyHash: legacyOk ? hash : '', legacyOk };
  });
}

function clientIp(req: Request): string {
  const remote = (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const ip = (req.ip || remote || 'local').replace(/^::ffff:/, '');
  const forwarded = (req.get('x-forwarded-for') || '').split(',')[0]?.trim().replace(/^::ffff:/, '') || '';
  if (forwarded && (ip === '127.0.0.1' || ip === '::1' || remote === '127.0.0.1' || remote === '::1')) return forwarded;
  return ip || 'local';
}

function lockSubject(kind: 'email' | 'ip', value: string): string {
  return sha256(`${kind}:${value}`);
}

export function ownerCookieSameSite(): 'None' | 'Lax' {
  const raw = (process.env.OWNER_COOKIE_SAMESITE || 'none').trim().toLowerCase();
  return raw === 'lax' ? 'Lax' : 'None';
}

function cookieSecure(req: Request): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  return Boolean(req.secure);
}

export function ownerSessionCookie(req: Request, value: string, maxAge: number): string {
  const expires = maxAge > 0 ? new Date(ownerNow() + maxAge * 1000) : new Date(0);
  const bits = [
    `${OWNER_SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'Path=/',
    `SameSite=${ownerCookieSameSite()}`,
    `Max-Age=${Math.max(0, maxAge)}`,
    `Expires=${expires.toUTCString()}`,
  ];
  if (cookieSecure(req)) bits.push('Secure');
  return bits.join('; ');
}

function cookieMode(req: Request): boolean {
  return (req.get('x-jet-session') || '').trim().toLowerCase() === 'cookie';
}

/**
 * Compare a password with a stored scrypt hash, or with the legacy digest when no scrypt hash exists.
 * Unknown accounts still run one scrypt verify so the failure path takes the same work.
 * The digest string itself is never treated as the password.
 */
export function checkOwnerPassword(password: string, storedHash: string | null, legacyHex: string | null): PasswordCheck {
  if (storedHash && storedHash.startsWith('scrypt$')) {
    return { ok: verifyPassword(password, storedHash), upgraded: false, usedDummy: false, hash: storedHash };
  }
  verifyPassword(password, paddedScrypt());
  const digest = legacyDigest(password);
  const legacy = (legacyHex || '').trim().toLowerCase();
  if (legacy && /^[a-f0-9]{64}$/.test(legacy) && ownerSecretsEqual(digest, legacy)) {
    return { ok: true, upgraded: true, usedDummy: true, hash: hashPassword(password) };
  }
  return { ok: false, upgraded: false, usedDummy: true, hash: null };
}

export function issueOwnerToken(ownerId: string, email: string, now = Date.now(), ttlMs = TOKEN_TTL_MS): string {
  const spec = OWNERS.find((owner) => owner.ownerId === ownerId);
  if (!spec) throw new Error('Unknown owner.');
  const payload = {
    ownerId: spec.ownerId,
    ownerName: spec.ownerName,
    email,
    iat: now,
    exp: now + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', tokenSecret()).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function verifyOwnerToken(token: string, now = ownerNow()): OwnerSession | null {
  if (legacyTokensDisabled() || !tokenSecret()) return null;
  const known = baseSlots().filter((slot) => slot.email);
  if (known.length === 0) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;
  const expected = createHmac('sha256', tokenSecret()).update(body).digest('base64url');
  if (!ownerSecretsEqual(signature, expected)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const spec = OWNERS.find((owner) => owner.ownerId === record.ownerId);
  const slot = known.find((owner) => owner.ownerId === record.ownerId);
  if (!spec || !slot) return null;
  if (record.ownerName !== spec.ownerName) return null;
  if (typeof record.email !== 'string') return null;
  if (typeof record.iat !== 'number' || !Number.isFinite(record.iat) || record.iat > now + 60_000) return null;
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp) || record.exp <= now || record.exp <= record.iat) return null;
  if (now >= record.iat + TOKEN_TTL_MS) return null;
  if (!ownerSecretsEqual(record.email.toLowerCase(), slot.email.toLowerCase())) return null;
  return { ownerId: spec.ownerId, ownerName: spec.ownerName, email: slot.email, iat: record.iat, exp: record.exp, via: 'legacy' };
}

export function bearerToken(req: Request): string {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : '';
}

type SessionRow = {
  owner_id: string;
  email: string;
  csrf_token: string;
  expires_at: number;
  created_at: number;
};

async function sessionFromCookieToken(token: string, now = ownerNow()): Promise<OwnerSession | null> {
  if (!token) return null;
  const db = await openDatabase();
  const row = await db.get<SessionRow>(
    'SELECT owner_id, email, csrf_token, expires_at, created_at FROM owner_sessions WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!row || Number(row.expires_at) <= now) return null;
  const spec = OWNERS.find((owner) => owner.ownerId === row.owner_id);
  const slot = baseSlots().find((owner) => owner.ownerId === row.owner_id);
  if (!spec || !slot?.email) return null;
  if (!ownerSecretsEqual(String(row.email).toLowerCase(), slot.email.toLowerCase())) return null;
  return {
    ownerId: spec.ownerId,
    ownerName: spec.ownerName,
    email: slot.email,
    iat: Number(row.created_at),
    exp: Number(row.expires_at),
    csrfToken: row.csrf_token,
    via: 'cookie',
  };
}

export async function sessionFromRequest(req: Request): Promise<OwnerSession | null> {
  try {
    const cookie = readCookie(req, OWNER_SESSION_COOKIE);
    if (cookie) {
      const session = await sessionFromCookieToken(cookie);
      if (session) return session;
    }
    const token = bearerToken(req);
    if (!token) return null;
    return verifyOwnerToken(token);
  } catch {
    return null;
  }
}

/** The demo slice stays open. Every other slice needs a session for that same owner. */
export async function authorizeOwner(req: Request, ownerId: string): Promise<{ ok: true } | { ok: false; status: 401; error: string }> {
  if (ownerId === DEFAULT_OWNER_ID) return { ok: true };
  const session = await sessionFromRequest(req);
  if (!session || session.ownerId !== ownerId) return { ok: false, status: 401, error: 'Sign in required.' };
  return { ok: true };
}

type LockRow = { failures: number; locked_until: number };

async function lockStatus(db: Sql, subject: string, now: number): Promise<{ locked: boolean; retryAfter: number }> {
  const row = await db.get<LockRow>('SELECT failures, locked_until FROM owner_login_locks WHERE subject_hash = ?', [subject]);
  if (!row) return { locked: false, retryAfter: 0 };
  const until = Number(row.locked_until);
  if (until > now) return { locked: true, retryAfter: Math.max(1, Math.ceil((until - now) / 1000)) };
  return { locked: false, retryAfter: 0 };
}

async function bumpLock(db: Sql, subject: string, now: number): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await tx.get<LockRow>('SELECT failures, locked_until FROM owner_login_locks WHERE subject_hash = ?', [subject]);
    let failures = row ? Number(row.failures) : 0;
    const until = row ? Number(row.locked_until) : 0;
    if (until > now) return;
    if (until > 0 && until <= now) failures = 0;
    failures += 1;
    const lockedUntil = failures >= LOCK_AFTER ? now + LOCK_MS : 0;
    if (row) {
      await tx.run('UPDATE owner_login_locks SET failures = ?, locked_until = ?, updated_at = ? WHERE subject_hash = ?', [
        failures,
        lockedUntil,
        now,
        subject,
      ]);
      return;
    }
    await tx.run('INSERT INTO owner_login_locks (subject_hash, failures, locked_until, updated_at) VALUES (?, ?, ?, ?)', [
      subject,
      failures,
      lockedUntil,
      now,
    ]);
  });
}

async function clearLocks(db: Sql, subjects: string[]): Promise<void> {
  for (const subject of subjects) {
    await db.run('DELETE FROM owner_login_locks WHERE subject_hash = ?', [subject]);
  }
}

async function loadSlots(db: Sql): Promise<Slot[]> {
  const rows = await db.all<{ owner_id: string; password_hash: string }>('SELECT owner_id, password_hash FROM owner_credentials');
  const byOwner = new Map(rows.map((row) => [row.owner_id, row.password_hash]));
  return baseSlots().map((slot) => {
    const scryptHash = byOwner.get(slot.ownerId) || '';
    const hasScrypt = scryptHash.startsWith('scrypt$');
    return { ...slot, scryptHash: hasScrypt ? scryptHash : '', usable: Boolean(slot.email && (slot.legacyOk || hasScrypt)) };
  });
}

function matchSlot(slots: Slot[], email: string): Slot | null {
  let matched: Slot | null = null;
  for (const slot of slots) {
    const target = slot.usable ? slot.email.toLowerCase() : `${email.toLowerCase()}.`;
    const emailMatch = ownerSecretsEqual(email.toLowerCase(), target);
    if (slot.usable && emailMatch && !matched) matched = slot;
  }
  return matched;
}

async function saveUpgrade(db: Sql, slot: Slot, hash: string, now: number): Promise<void> {
  await db.run(
    `INSERT INTO owner_credentials (owner_id, email, password_hash, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       email = excluded.email,
       password_hash = excluded.password_hash,
       updated_at = excluded.updated_at`,
    [slot.ownerId, slot.email, hash, now],
  );
}

async function startCookieSession(db: Sql, req: Request, res: Response, slot: Slot, now: number): Promise<CookieLoginBody> {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  await db.run(
    'INSERT INTO owner_sessions (token_hash, owner_id, email, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [sha256(token), slot.ownerId, slot.email, csrfToken, now + TOKEN_TTL_MS, now],
  );
  res.setHeader('Set-Cookie', ownerSessionCookie(req, token, Math.floor(TOKEN_TTL_MS / 1000)));
  return { ok: true, ownerId: slot.ownerId, ownerName: slot.ownerName, email: slot.email, csrfToken };
}

export async function loginOwner(req: Request, res: Response): Promise<LoginResult> {
  try {
    if (!tokenSecret()) return { ok: false, status: 503, error: 'Owner login is not configured.' };
    const record = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
    const email = record && typeof record.email === 'string' ? record.email.trim() : '';
    const password = record && typeof record.password === 'string' ? record.password : '';
    const db = await openDatabase();
    const slots = await loadSlots(db);
    if (!slots.some((slot) => slot.usable)) return { ok: false, status: 503, error: 'Owner login is not configured.' };
    const wantsCookie = cookieMode(req);
    const origin = req.get('origin') || '';
    if (wantsCookie && origin && !isOwnerCredentialOrigin(origin)) {
      checkOwnerPassword(password, null, null);
      return { ok: false, status: 403, error: 'Request blocked.' };
    }
    const now = ownerNow();
    const ip = clientIp(req);
    const ipKey = lockSubject('ip', ip);
    const matched = matchSlot(slots, email);
    const emailKey = matched ? lockSubject('email', matched.email.toLowerCase()) : '';
    const ipLock = await lockStatus(db, ipKey, now);
    const emailLock = emailKey ? await lockStatus(db, emailKey, now) : { locked: false, retryAfter: 0 };
    if (ipLock.locked || emailLock.locked) {
      checkOwnerPassword(password, null, null);
      const retryAfter = Math.max(ipLock.retryAfter, emailLock.retryAfter, 1);
      return { ok: false, status: 429, error: 'Too many sign-in attempts. Try again shortly.', retryAfter };
    }
    const check = checkOwnerPassword(password, matched?.scryptHash || null, matched?.legacyOk ? matched.legacyHash : null);
    if (!matched || !check.ok || !check.hash) {
      await bumpLock(db, ipKey, now);
      if (emailKey) await bumpLock(db, emailKey, now);
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    }
    if (check.upgraded) await saveUpgrade(db, matched, check.hash, now);
    await clearLocks(db, emailKey ? [emailKey, ipKey] : [ipKey]);
    if (wantsCookie) {
      const body = await startCookieSession(db, req, res, matched, now);
      return { ok: true, status: 200, body };
    }
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        token: issueOwnerToken(matched.ownerId, matched.email, now),
        ownerId: matched.ownerId,
        ownerName: matched.ownerName,
        email: matched.email,
      },
    };
  } catch {
    return { ok: false, status: 503, error: 'Owner login is unavailable.' };
  }
}

export async function logoutOwner(req: Request, res: Response): Promise<{ ok: true } | { ok: false; status: 503; error: string }> {
  const token = readCookie(req, OWNER_SESSION_COOKIE);
  try {
    if (token) {
      const db = await openDatabase();
      await db.run('DELETE FROM owner_sessions WHERE token_hash = ?', [sha256(token)]);
    }
  } catch {
    return { ok: false, status: 503, error: 'Owner login is unavailable.' };
  }
  res.setHeader('Set-Cookie', ownerSessionCookie(req, '', 0));
  return { ok: true };
}

function requestPath(req: Request): string {
  return (req.originalUrl || req.url || req.path || '').split('?')[0];
}

/** Cookie-authenticated state changes need the dashboard origin and the per-session CSRF header. */
export async function ownerSessionCsrfMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    const path = requestPath(req);
    if (req.method === 'POST' && (path === '/api/dashboard/auth/login' || path === '/auth/login')) {
      next();
      return;
    }
    const cookie = readCookie(req, OWNER_SESSION_COOKIE);
    if (!cookie) {
      next();
      return;
    }
    const session = await sessionFromCookieToken(cookie);
    if (!session) {
      res.setHeader('Set-Cookie', ownerSessionCookie(req, '', 0));
      next();
      return;
    }
    const origin = req.get('origin') || '';
    const header = req.get('x-jet-csrf') || '';
    if (!origin || !isOwnerCredentialOrigin(origin) || !session.csrfToken || !header || !ownerSecretsEqual(header, session.csrfToken)) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json({ error: 'Request blocked.' });
      return;
    }
    next();
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(403).json({ error: 'Request blocked.' });
  }
}

export function ownerProfile(session: OwnerSession): { ok: true; ownerId: OwnerId; ownerName: string; email: string; csrfToken?: string } {
  const body: { ok: true; ownerId: OwnerId; ownerName: string; email: string; csrfToken?: string } = {
    ok: true,
    ownerId: session.ownerId,
    ownerName: session.ownerName,
    email: session.email,
  };
  if (session.csrfToken) body.csrfToken = session.csrfToken;
  return body;
}
