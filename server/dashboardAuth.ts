import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { accountById, configuredAccounts, isPlatformOwnerId, ownerAssignedTrade, type OwnerAccount } from './ownerRegistry';
import { hashPassword, sha256, verifyPassword } from './auth';
import { isOwnerCredentialOrigin } from './cors';
import { openDatabase, type Sql } from './db';

/** Shown after a verified login. Addresses and passwords live only in the environment. */
export const JAYVER_OWNER_NAME = "Jayver's Heating & Cooling";
export const JOHNPAUL_OWNER_NAME = "JohnPaul's Auto Body & Detailing";

export const OWNER_SESSION_COOKIE = 'jet_owner_session';

/** Cookie sessions and bearer tokens both last 7 days (was 30 for bearer tokens). */
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;

type Slot = OwnerAccount & {
  legacyHash: string;
  scryptHash: string;
  usable: boolean;
};

export type OwnerSession = {
  ownerId: string;
  ownerName: string;
  email: string;
  iat: number;
  exp: number;
  csrfToken?: string;
  via?: 'cookie' | 'legacy';
};

type LegacyLoginBody = { ok: true; token: string; ownerId: string; ownerName: string; email: string };
type CookieLoginBody = { ok: true; ownerId: string; ownerName: string; email: string; csrfToken: string };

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
const safeEqual = ownerSecretsEqual;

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

function lockSubject(kind: 'email' | 'ip', value: string): string {
  return sha256('owner-' + kind + ':' + value);
}

export function ownerCookieSameSite(): 'None' | 'Lax' {
  const raw = (process.env.OWNER_COOKIE_SAMESITE || 'none').trim().toLowerCase();
  return raw === 'lax' ? 'Lax' : 'None';
}

function cookieSecure(req: Request): boolean {
  if (process.env.NODE_ENV === 'production' || process.env.RENDER === 'true') return true;
  return Boolean(req.secure);
}

/**
 * The dashboard on calljetai.com calls this API on another site, so the cookie is cross-site.
 * Partitioned (CHIPS) keeps it working in private windows and in browsers that block
 * third-party cookies. partitioned=false builds the older unpartitioned form, used only to clear it.
 */
export function ownerSessionCookie(req: Request, value: string, maxAge: number, partitioned = true): string {
  const expires = maxAge > 0 ? new Date(ownerNow() + maxAge * 1000) : new Date(0);
  const bits = [
    OWNER_SESSION_COOKIE + '=' + encodeURIComponent(value),
    'HttpOnly',
    'Path=/',
    'SameSite=' + ownerCookieSameSite(),
    'Max-Age=' + Math.max(0, maxAge),
    'Expires=' + expires.toUTCString(),
  ];
  const secure = cookieSecure(req);
  if (secure) bits.push('Secure');
  if (secure && partitioned && ownerCookieSameSite() === 'None') bits.push('Partitioned');
  return bits.join('; ');
}

/** Every owner session cookie the browser sent: a partitioned one and an older unpartitioned one can coexist. */
function readOwnerCookies(req: Request): string[] {
  const out: string[] = [];
  for (const part of (req.headers.cookie || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key !== OWNER_SESSION_COOKIE) continue;
    try {
      const value = decodeURIComponent(rest.join('='));
      if (value) out.push(value);
    } catch {
      /* skip a malformed value */
    }
  }
  return out;
}

function cookieMode(req: Request): boolean {
  return (req.get('x-jet-session') || '').trim().toLowerCase() === 'cookie';
}

/**
 * Compare a password with a stored scrypt hash, or with the configured SHA-256 digest
 * when no scrypt hash exists yet. Unknown accounts still run one scrypt verify.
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
  const spec = accountById(ownerId);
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
  return body + '.' + signature;
}

export function verifyOwnerToken(token: string, now = ownerNow()): OwnerSession | null {
  if (legacyTokensDisabled() || !tokenSecret() || configuredAccounts().length === 0) return null;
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
  if (!spec) return null;
  if (record.ownerName !== spec.ownerName) return null;
  if (typeof record.email !== 'string') return null;
  if (typeof record.iat !== 'number' || !Number.isFinite(record.iat) || record.iat > now + 60_000) return null;
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp) || record.exp <= now || record.exp <= record.iat) return null;
  if (now >= record.iat + TOKEN_TTL_MS) return null;
  if (!safeEqual(record.email.toLowerCase(), spec.email.toLowerCase())) return null;
  return { ownerId: spec.ownerId, ownerName: spec.ownerName, email: spec.email, iat: record.iat, exp: record.exp, via: 'legacy' };
}

export function bearerToken(req: Request): string {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : '';
}

type SessionRow = { owner_id: string; email: string; csrf_token: string; expires_at: number; created_at: number };

async function sessionFromCookieToken(token: string, now = ownerNow()): Promise<OwnerSession | null> {
  if (!token) return null;
  const db = await openDatabase();
  const row = await db.get<SessionRow>(
    'SELECT owner_id, email, csrf_token, expires_at, created_at FROM owner_sessions WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!row || Number(row.expires_at) <= now) return null;
  const spec = accountById(row.owner_id);
  if (!spec) return null;
  if (!ownerSecretsEqual(String(row.email).toLowerCase(), spec.email.toLowerCase())) return null;
  return {
    ownerId: spec.ownerId,
    ownerName: spec.ownerName,
    email: spec.email,
    iat: Number(row.created_at),
    exp: Number(row.expires_at),
    csrfToken: row.csrf_token,
    via: 'cookie',
  };
}

const attached = new WeakMap<Request, OwnerSession | null>();

async function resolveOwnerSession(req: Request): Promise<OwnerSession | null> {
  try {
    for (const cookie of readOwnerCookies(req)) {
      const session = await sessionFromCookieToken(cookie);
      if (session) return session;
    }
  } catch {
    /* fall through to the bearer token */
  }
  const token = bearerToken(req);
  if (!token) return null;
  return verifyOwnerToken(token);
}

/** Resolve the owner session (cookie first, then bearer) once per request. */
export async function ownerSessionMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  attached.set(req, await resolveOwnerSession(req));
  next();
}


/** Synchronous read of the session resolved by ownerSessionMiddleware. */
export function sessionFromRequest(req: Request): OwnerSession | null {
  if (attached.has(req)) return attached.get(req) ?? null;
  const token = bearerToken(req);
  if (!token) return null;
  return verifyOwnerToken(token);
}

/** The signed-in owner. Dashboard routes must use this and ignore ?ownerId=. */
export function ownerFromRequest(req: Request): OwnerSession | null {
  return sessionFromRequest(req);
}

/** Every owner slice needs a session for that same owner. There is no open demo. */
export function authorizeOwner(req: Request, ownerId: string): { ok: true } | { ok: false; status: 401; error: string } {
  const session = ownerFromRequest(req);
  if (!session || session.ownerId !== ownerId) return { ok: false, status: 401, error: 'Sign in required.' };
  return { ok: true };
}


// Login lockout is kept in memory: it resets on restart, and one process serves the API.
const locks = new Map<string, { failures: number; lockedUntil: number }>();

function lockStatus(subject: string, now: number): { locked: boolean; retryAfter: number } {
  const row = locks.get(subject);
  if (row && row.lockedUntil > now) return { locked: true, retryAfter: Math.ceil((row.lockedUntil - now) / 1000) };
  return { locked: false, retryAfter: 0 };
}

function bumpLock(subject: string, now: number): void {
  const row = locks.get(subject) || { failures: 0, lockedUntil: 0 };
  let failures = row.failures;
  if (row.lockedUntil > now) return;
  if (row.lockedUntil > 0 && row.lockedUntil <= now) failures = 0;
  failures += 1;
  locks.set(subject, { failures, lockedUntil: failures >= LOCK_AFTER ? now + LOCK_MS : 0 });
}

function clearLocks(subjects: string[]): void {
  for (const subject of subjects) locks.delete(subject);
}

/** Tests reset the lockout counters. */
export function resetOwnerLoginLocks(): void {
  locks.clear();
}

/**
 * Owners come from OWNER_LOGINS (and the optional legacy slots). A stored scrypt hash
 * is used only while it was derived from the digest currently configured, so changing
 * the configured digest (a password reset) takes effect at once.
 */
async function loadSlots(db: Sql): Promise<Slot[]> {
  const rows = await db.all<{ owner_id: string; password_hash: string; legacy_hash: string | null }>(
    'SELECT owner_id, password_hash, legacy_hash FROM owner_credentials',
  );
  const byOwner = new Map(rows.map((row) => [row.owner_id, row]));
  return configuredAccounts().map((account) => {
    const row = byOwner.get(account.ownerId);
    const fresh = row && row.password_hash.startsWith('scrypt$') && (row.legacy_hash || '') === account.hash;
    return { ...account, legacyHash: account.hash, scryptHash: fresh ? row!.password_hash : '', usable: Boolean(account.email && account.hash) };
  });
}

function matchSlot(slots: Slot[], email: string): Slot | null {
  let matched: Slot | null = null;
  for (const slot of slots) {
    const target = slot.usable ? slot.email.toLowerCase() : email.toLowerCase() + '.';
    const emailMatch = ownerSecretsEqual(email.toLowerCase(), target);
    if (slot.usable && emailMatch && !matched) matched = slot;
  }
  return matched;
}

async function saveUpgrade(db: Sql, slot: Slot, hash: string, now: number): Promise<void> {
  await db.run(
    'INSERT INTO owner_credentials (owner_id, email, password_hash, legacy_hash, updated_at) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT(owner_id) DO UPDATE SET email = excluded.email, password_hash = excluded.password_hash, legacy_hash = excluded.legacy_hash, updated_at = excluded.updated_at',
    [slot.ownerId, slot.email, hash, slot.legacyHash, now],
  );
}

async function startCookieSession(db: Sql, req: Request, res: Response, slot: Slot, now: number): Promise<CookieLoginBody> {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  await db.run('DELETE FROM owner_sessions WHERE expires_at <= ?', [now]);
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
    if (slots.length === 0) return { ok: false, status: 503, error: 'Owner login is not configured.' };
    const wantsCookie = cookieMode(req);
    const origin = req.get('origin') || '';
    if (wantsCookie && origin && !isOwnerCredentialOrigin(origin)) {
      checkOwnerPassword(password, null, null);
      return { ok: false, status: 403, error: 'Request blocked.' };
    }
    const now = ownerNow();
    const ip = (req.ip || req.socket?.remoteAddress || 'local').replace(/^::ffff:/, '');
    const ipKey = lockSubject('ip', ip);
    const matched = matchSlot(slots, email);
    const emailKey = matched ? lockSubject('email', matched.email.toLowerCase()) : '';
    const ipLock = lockStatus(ipKey, now);
    const emailLock = emailKey ? lockStatus(emailKey, now) : { locked: false, retryAfter: 0 };
    if (ipLock.locked || emailLock.locked) {
      checkOwnerPassword(password, null, null);
      return { ok: false, status: 429, error: 'Too many sign-in attempts. Try again shortly.', retryAfter: Math.max(ipLock.retryAfter, emailLock.retryAfter, 1) };
    }
    const check = checkOwnerPassword(password, matched?.scryptHash || null, matched?.legacyHash || null);
    if (!matched || !check.ok || !check.hash) {
      bumpLock(ipKey, now);
      if (emailKey) bumpLock(emailKey, now);
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    }
    if (check.upgraded) await saveUpgrade(db, matched, check.hash, now);
    clearLocks(emailKey ? [emailKey, ipKey] : [ipKey]);
    if (wantsCookie) {
      const body = await startCookieSession(db, req, res, matched, now);
      return { ok: true, status: 200, body };
    }
    return {
      ok: true,
      status: 200,
      body: { ok: true, token: issueOwnerToken(matched.ownerId, matched.email, now), ownerId: matched.ownerId, ownerName: matched.ownerName, email: matched.email },
    };
  } catch {
    return { ok: false, status: 503, error: 'Owner login is unavailable.' };
  }
}

export async function logoutOwner(req: Request, res: Response): Promise<{ ok: true } | { ok: false; status: 503; error: string }> {
  const tokens = readOwnerCookies(req);
  try {
    if (tokens.length) {
      const db = await openDatabase();
      for (const token of tokens) await db.run('DELETE FROM owner_sessions WHERE token_hash = ?', [sha256(token)]);
    }
  } catch {
    return { ok: false, status: 503, error: 'Owner login is unavailable.' };
  }
  res.setHeader('Set-Cookie', [ownerSessionCookie(req, '', 0), ownerSessionCookie(req, '', 0, false)]);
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
    if (req.method === 'POST' && path === '/api/dashboard/auth/login') {
      next();
      return;
    }
    // A request that carries its own bearer token is not cookie-authenticated.
    if (bearerToken(req)) {
      next();
      return;
    }
    let session: OwnerSession | null = null;
    for (const cookie of readOwnerCookies(req)) {
      session = await sessionFromCookieToken(cookie);
      if (session) break;
    }
    if (!session) {
      next();
      return;
    }
    // Public lead posts never act as the owner, so they are not blocked by a stray cookie.
    if (req.method === 'POST' && path === '/api/dashboard/estimates') {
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

export function ownerProfile(session: OwnerSession): { ok: true; ownerId: string; ownerName: string; email: string; csrfToken?: string; platformOwner: boolean; trade: string | null } {
  const body: { ok: true; ownerId: string; ownerName: string; email: string; csrfToken?: string; platformOwner: boolean; trade: string | null } = {
    ok: true,
    ownerId: session.ownerId,
    ownerName: session.ownerName,
    email: session.email,
    platformOwner: isPlatformOwnerId(session.ownerId),
    trade: ownerAssignedTrade(session.ownerId),
  };
  if (session.csrfToken) body.csrfToken = session.csrfToken;
  return body;
}

