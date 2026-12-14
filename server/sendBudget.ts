import { openDatabase } from './db';

const TABLE = `CREATE TABLE IF NOT EXISTS owner_send_daily (
  owner_id TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, day)
)`;

export function dailySendLimit(): number {
  const raw = (process.env.DAILY_SEND_LIMIT_PER_OWNER || '').trim();
  if (!raw) return 50;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 50;
  return Math.floor(parsed);
}

/** Persisted per-owner daily cap. Returns false when the cap is already used up. */
export async function reserveOwnerSend(ownerId: string, now = new Date()): Promise<boolean> {
  const cap = dailySendLimit();
  const day = now.toISOString().slice(0, 10);
  const db = await openDatabase();
  await db.exec(TABLE);
  const row = await db.get<{ count: number }>('SELECT count FROM owner_send_daily WHERE owner_id = ? AND day = ?', [ownerId, day]);
  const count = Number(row?.count || 0);
  if (count >= cap) return false;
  if (!row) await db.run('INSERT INTO owner_send_daily (owner_id, day, count) VALUES (?, ?, 1)', [ownerId, day]);
  else await db.run('UPDATE owner_send_daily SET count = count + 1 WHERE owner_id = ? AND day = ? AND count < ?', [ownerId, day, cap]);
  return true;
}
