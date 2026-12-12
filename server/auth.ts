import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { AUTO_DEMO_TENANT_ID, DEMO_TENANT_ID } from '../shared/tenant';
import { openDatabase } from './db';
import { rateLimit } from './limit';

export const DEMO_ADMIN_EMAIL = 'admin@noblezu.demo';
export const DEMO_ADMIN_PASSWORD = 'DemoAdmin-noblezu-2026';
export const DEMO_OWNER_EMAIL = 'owner@noblezu.demo';
export const DEMO_OWNER_PASSWORD = 'DemoOwner-noblezu-2026';
export const DEMO_AUTO_EMAIL = 'auto@noblezu.demo';
export const DEMO_AUTO_PASSWORD = 'DemoAuto-noblezu-2026';

export const SESSION_COOKIE = 'vi_session';
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;

export type UserRole = 'super_admin' | 'owner';

export type AuthUser = {
  userId: string;
  email: string;
  role: UserRole;
  /** Tenant the desk is currently showing. */
  tenantId: string;
  homeTenantId: string;
  viewAs: boolean;
};

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const next = scryptSync(password, salt, 32);
  const prev = Buffer.from(hash, 'hex');
  if (next.length !== prev.length) return false;
  return timingSafeEqual(next, prev);
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function demoAuthEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

function cookieSecure(req: Request): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  return Boolean(req.secure);
}

export function readCookie(req: Request, name: string): string {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const bits = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_MS / 1000)}`,
  ];
  if (cookieSecure(req)) bits.push('Secure');
  res.setHeader('Set-Cookie', bits.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const bits = [`${SESSION_COOKIE}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (cookieSecure(req)) bits.push('Secure');
  res.setHeader('Set-Cookie', bits.join('; '));
}

type SessionRow = {
  user_id: string;
  tenant_id: string;
  home_tenant_id: string;
  role: string;
  email: string;
  expires_at: number;
};

function bearer(req: Request): string {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] || '';
}

export function superAdminTokenOk(presented: string): boolean {
  const expected = process.env.SUPER_ADMIN_TOKEN?.trim() || '';
  if (!expected || !presented) return false;
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function resolveAuth(req: Request): Promise<AuthUser | null> {
  if (superAdminTokenOk(bearer(req))) {
    return {
      userId: 'token',
      email: 'automation',
      role: 'super_admin',
      tenantId: DEMO_TENANT_ID,
      homeTenantId: '',
      viewAs: false,
    };
  }
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const db = await openDatabase();
  const row = await db.get<SessionRow>(
    'SELECT user_id, tenant_id, home_tenant_id, role, email, expires_at FROM sessions WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!row || Number(row.expires_at) < Date.now()) return null;
  if (row.role !== 'super_admin' && row.role !== 'owner') return null;
  const home = row.home_tenant_id || '';
  const tenantId = row.tenant_id || (row.role === 'super_admin' ? DEMO_TENANT_ID : home);
  return {
    userId: row.user_id,
    email: row.email,
    role: row.role,
    tenantId,
    homeTenantId: home,
    viewAs: row.role === 'super_admin' && Boolean(tenantId) && tenantId !== DEMO_TENANT_ID && tenantId !== home,
  };
}

export async function loginWithPassword(email: string, password: string, req: Request, res: Response): Promise<AuthUser | null> {
  const ip = req.ip || 'local';
  const gate = rateLimit(`login:${ip}`, 8, 15 * 60_000);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' });
    return null;
  }
  const normalized = email.trim().toLowerCase();
  if (!normalized || !password) return null;
  const db = await openDatabase();
  const row = await db.get<{ id: string; tenant_id: string; email: string; password_hash: string; role: string }>(
    'SELECT id, tenant_id, email, password_hash, role FROM users WHERE email = ?',
    [normalized],
  );
  if (!row || (row.role !== 'super_admin' && row.role !== 'owner') || !verifyPassword(password, row.password_hash)) return null;
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const home = row.tenant_id || '';
  const tenantId = row.role === 'super_admin' ? DEMO_TENANT_ID : home;
  await db.run(
    'INSERT INTO sessions (token_hash, user_id, tenant_id, home_tenant_id, role, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [sha256(token), row.id, tenantId, home, row.role, row.email, now + SESSION_MS, now],
  );
  setSessionCookie(req, res, token);
  return {
    userId: row.id,
    email: row.email,
    role: row.role,
    tenantId,
    homeTenantId: home,
    viewAs: false,
  };
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) {
    const db = await openDatabase();
    await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  }
  clearSessionCookie(req, res);
}

export async function setViewTenant(req: Request, tenantId: string): Promise<boolean> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return false;
  const db = await openDatabase();
  const result = await db.run('UPDATE sessions SET tenant_id = ? WHERE token_hash = ? AND role = ?', [tenantId, sha256(token), 'super_admin']);
  return result.changes > 0;
}

export function loginBlocked(res: Response): boolean {
  return res.statusCode === 429;
}

export function publicUser(auth: AuthUser) {
  return {
    email: auth.email,
    role: auth.role,
    tenantId: auth.tenantId,
    viewAs: auth.viewAs,
  };
}

export function magicToken(): { raw: string; hash: string; expires: number } {
  const raw = randomBytes(24).toString('base64url');
  return { raw, hash: sha256(raw), expires: Date.now() + 30 * 60_000 };
}

export async function redeemMagic(raw: string, req: Request, res: Response): Promise<AuthUser | null> {
  if (!raw || raw.length < 20) return null;
  const db = await openDatabase();
  const row = await db.get<{ id: string; tenant_id: string; email: string; role: string; magic_expires: number | null }>(
    'SELECT id, tenant_id, email, role, magic_expires FROM users WHERE magic_hash = ?',
    [sha256(raw)],
  );
  if (!row || !row.magic_expires || Number(row.magic_expires) < Date.now()) return null;
  if (row.role !== 'super_admin' && row.role !== 'owner') return null;
  await db.run('UPDATE users SET magic_hash = ?, magic_expires = NULL WHERE id = ?', ['', row.id]);
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const home = row.tenant_id || '';
  const tenantId = row.role === 'super_admin' ? DEMO_TENANT_ID : home || AUTO_DEMO_TENANT_ID;
  await db.run(
    'INSERT INTO sessions (token_hash, user_id, tenant_id, home_tenant_id, role, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [sha256(token), row.id, tenantId, home, row.role, row.email, now + SESSION_MS, now],
  );
  setSessionCookie(req, res, token);
  return { userId: row.id, email: row.email, role: row.role, tenantId, homeTenantId: home, viewAs: false };
}
