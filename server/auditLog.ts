import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { openDatabase } from './db';
import { requireAdmin } from './access';

const TABLE = `CREATE TABLE IF NOT EXISTS security_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}'
)`;

const SECRET_KEY = /password|token|secret|authorization|api[_-]?key|cookie|hash|signature|url/i;

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 4) return null;
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') {
    if (value.length > 200) return value.slice(0, 200);
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrub(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key)) continue;
      out[key] = scrub(item, depth + 1);
    }
    return out;
  }
  return null;
}

let ready: Promise<void> | null = null;

async function ensureTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const db = await openDatabase();
      await db.exec(TABLE);
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  await ready;
}

/** Append-only. There is no update or delete. */
export async function recordSecurityAudit(entry: {
  actor: string;
  action: string;
  target?: string;
  ip?: string;
  result: 'ok' | 'denied' | 'error';
  details?: unknown;
}): Promise<void> {
  try {
    await ensureTable();
    const db = await openDatabase();
    await db.run(
      'INSERT INTO security_audit (id, at, actor, action, target, ip, result, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        randomUUID(),
        new Date().toISOString(),
        entry.actor.slice(0, 80),
        entry.action.slice(0, 80),
        (entry.target || '').slice(0, 120),
        (entry.ip || '').slice(0, 80),
        entry.result,
        JSON.stringify(scrub(entry.details || {})),
      ],
    );
  } catch {
    /* an audit failure must not break the request */
  }
}

export async function listSecurityAudit(limit = 50, before = ''): Promise<Record<string, unknown>[]> {
  await ensureTable();
  const db = await openDatabase();
  const capped = Math.max(1, Math.min(200, Math.floor(limit) || 50));
  if (before) {
    return db.all(
      'SELECT id, at, actor, action, target, ip, result, details FROM security_audit WHERE at < ? ORDER BY at DESC LIMIT ?',
      [before, capped],
    );
  }
  return db.all(
    'SELECT id, at, actor, action, target, ip, result, details FROM security_audit ORDER BY at DESC LIMIT ?',
    [capped],
  );
}

export function mountAuditViewer(app: { get: Function }): void {
  app.get('/api/admin/audit-log', async (req: Request, res: Response) => {
    if (!requireAdmin(res)) return;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
    const before = typeof req.query.before === 'string' ? req.query.before : '';
    const rows = await listSecurityAudit(limit, before);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      entries: rows.map((row) => ({
        ...row,
        details: typeof row.details === 'string' ? JSON.parse(row.details || '{}') : row.details,
      })),
    });
  });
}
