import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db';

const buckets = new Map<string, number[]>();

function storePath(): string {
  const configured = process.env.RATE_LIMIT_PATH?.trim();
  if (configured) return configured;
  return path.join(dataDir(), 'rate-limits.sqlite');
}

function openStore(): DatabaseSync | null {
  try {
    const file = storePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT NOT NULL,
      at INTEGER NOT NULL
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS rate_limits_key_idx ON rate_limits(key, at)');
    return db;
  } catch {
    return null;
  }
}

function persistedHits(key: string, windowMs: number, now: number): number[] {
  const db = openStore();
  if (!db) return buckets.get(key) ?? [];
  try {
    const floor = now - windowMs;
    db.prepare('DELETE FROM rate_limits WHERE key = ? AND at < ?').run(key, floor);
    const rows = db.prepare('SELECT at FROM rate_limits WHERE key = ? AND at >= ? ORDER BY at ASC').all(key, floor) as { at: number }[];
    return rows.map((row) => Number(row.at));
  } finally {
    db.close();
  }
}

function rememberHit(key: string, at: number): void {
  const db = openStore();
  if (!db) return;
  try {
    db.prepare('INSERT INTO rate_limits (key, at) VALUES (?, ?)').run(key, at);
  } finally {
    db.close();
  }
}

export function rateLimit(
  key: string,
  limit = 180,
  windowMs = 60_000,
  now = Date.now(),
): { ok: boolean; retryAfter: number } {
  const hits = persistedHits(key, windowMs, now);
  if (hits.length >= limit) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
    buckets.set(key, hits);
    return { ok: false, retryAfter };
  }
  hits.push(now);
  buckets.set(key, hits);
  rememberHit(key, now);
  return { ok: true, retryAfter: 0 };
}

/** Drop the in-memory copy so the next check reads the database again. */
export function reloadRateLimits(): void {
  buckets.clear();
}

/** Per IP and, when a tenant is known, per tenant. The fixes suite still calls rateLimit directly. */
export function rateLimitTenant(ip: string, tenantKey = '', now = Date.now()): { ok: boolean; retryAfter: number } {
  const ipHit = rateLimit(`ip:${ip || 'local'}`, 180, 60_000, now);
  if (!ipHit.ok || !tenantKey) return ipHit;
  return rateLimit(`tenant:${tenantKey}`, 240, 60_000, now);
}

export function visitorAiLimit(): number {
  const raw = (process.env.DAILY_AI_CALLS_PER_VISITOR || '').trim();
  if (!raw) return 10;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 10;
  return Math.floor(parsed);
}

/** Calendar-day cap for one visitor (IP + site). Persisted in the rate-limit database. */
export function reserveVisitorAi(ip: string, site: string, now = Date.now()): { ok: boolean; retryAfter: number } {
  const day = new Date(now).toISOString().slice(0, 10);
  return rateLimit(`ai:${ip || 'local'}:${site || 'unknown'}:${day}`, visitorAiLimit(), 48 * 60 * 60 * 1000, now);
}

export function resetRateLimits(): void {
  buckets.clear();
  const db = openStore();
  if (!db) return;
  try {
    db.exec('DELETE FROM rate_limits');
  } finally {
    db.close();
  }
}
