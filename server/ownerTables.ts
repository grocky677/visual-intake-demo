import type { Sql } from './db';
import { openDatabase } from './db';

async function addColumn(db: Sql, statement: string): Promise<void> {
  try {
    await db.exec(statement);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/duplicate column|already exists/i.test(message)) return;
    throw error;
  }
}

let ready: Promise<void> | null = null;

function ddl(kind: Sql['kind'], statement: string): string {
  return kind === 'sqlite' ? statement.replace(/\bBIGINT\b/g, 'INTEGER') : statement;
}

export async function ensureOwnerTables(): Promise<Sql> {
  const db = await openDatabase();
  if (!ready) {
    ready = (async () => {
      const statements = [
        `CREATE TABLE IF NOT EXISTS owner_mailboxes (
          owner_id TEXT PRIMARY KEY,
          gmail TEXT NOT NULL,
          secret TEXT NOT NULL,
          status TEXT NOT NULL,
          attention TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS owner_schedules (
          owner_id TEXT PRIMARY KEY,
          timezone TEXT NOT NULL,
          slot_minutes INTEGER NOT NULL,
          buffer_minutes INTEGER NOT NULL,
          horizon_days INTEGER NOT NULL,
          hours_json TEXT NOT NULL,
          blackouts_json TEXT NOT NULL,
          quote_followups INTEGER NOT NULL DEFAULT 1,
          appointment_reminders INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS appointments (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          estimate_id TEXT NOT NULL,
          start_ms BIGINT NOT NULL,
          end_ms BIGINT NOT NULL,
          blocked_end_ms BIGINT NOT NULL,
          status TEXT NOT NULL,
          ics_uid TEXT NOT NULL,
          ics_sequence INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS appointments_estimate ON appointments(estimate_id, status)`,
        `CREATE TABLE IF NOT EXISTS followup_jobs (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          estimate_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          run_at BIGINT NOT NULL,
          status TEXT NOT NULL,
          idempotency_key TEXT NOT NULL UNIQUE,
          claim_token TEXT NOT NULL DEFAULT '',
          locked_until BIGINT NOT NULL DEFAULT 0,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS followup_suppressions (
          email_hash TEXT PRIMARY KEY,
          at TEXT NOT NULL
        )`,
      ];
      for (const statement of statements) {
        await db.exec(ddl(db.kind, statement));
      }
      await db.exec('DROP INDEX IF EXISTS appointments_booked_start');
      await db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS appointments_active_start ON appointments(owner_id, start_ms) WHERE status IN ('booked', 'requested', 'proposed')`,
      );
      await addColumn(db, 'ALTER TABLE owner_schedules ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 1');
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  await ready;
  return db;
}

/** Tests that swap databases can force the next call to create tables again. */
export function resetOwnerTables(): void {
  ready = null;
}
