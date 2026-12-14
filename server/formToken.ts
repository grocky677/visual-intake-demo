import { createHmac, timingSafeEqual } from 'node:crypto';
import { isProduction } from './production';

const MIN_AGE_MS = 3_000;
const MAX_AGE_MS = 30 * 60 * 1000;

function secret(): string {
  const configured = (process.env.DASHBOARD_AUTH_SECRET || process.env.SESSION_SECRET || '').trim();
  if (configured) return configured;
  if (isProduction()) return '';
  return 'dev-form-token';
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** HMAC token proving the form was loaded at least 3 seconds before submit. */
export function issueFormToken(site: string, issuedAt = Date.now()): string {
  const key = secret();
  if (!key) return '';
  const payload = Buffer.from(JSON.stringify({ site, iat: issuedAt })).toString('base64url');
  const sig = createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyFormToken(token: string, site: string, now = Date.now()): boolean {
  const key = secret();
  if (!key || !token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;
  const expected = createHmac('sha256', key).update(payload).digest('base64url');
  if (!safeEqual(sig, expected)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object') return false;
  const record = parsed as Record<string, unknown>;
  if (record.site !== site) return false;
  if (typeof record.iat !== 'number' || !Number.isFinite(record.iat)) return false;
  const age = now - record.iat;
  return age >= MIN_AGE_MS && age <= MAX_AGE_MS;
}

export const FORM_TOKEN_MIN_AGE_MS = MIN_AGE_MS;
