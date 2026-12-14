import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db';

type MirrorRow = {
  id: string;
  ownerId: string;
  deletedAt: string | null;
  archivedAt: string | null;
  restoredAt: string | null;
  uploadTokenHash: string;
};

const TABLE = `CREATE TABLE IF NOT EXISTS dashboard_estimates (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  deleted_at TEXT,
  archived_at TEXT,
  restored_at TEXT,
  upload_token_hash TEXT NOT NULL DEFAULT ''
)`;

function estimatesFile(): string {
  return process.env.DASHBOARD_ESTIMATES_PATH?.trim() || '/tmp/jet-dashboard-estimates.json';
}

function writeRows(db: { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): unknown } }, rows: MirrorRow[]): void {
  db.exec(TABLE);
  db.exec('CREATE INDEX IF NOT EXISTS dashboard_estimates_owner_idx ON dashboard_estimates(owner_id)');
  db.exec('BEGIN');
  const insert = db.prepare(
    `INSERT INTO dashboard_estimates (id, owner_id, payload, deleted_at, archived_at, restored_at, upload_token_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       owner_id = excluded.owner_id,
       payload = excluded.payload,
       deleted_at = excluded.deleted_at,
       archived_at = excluded.archived_at,
       restored_at = excluded.restored_at,
       upload_token_hash = excluded.upload_token_hash`,
  );
  for (const row of rows) {
    insert.run(row.id, row.ownerId, JSON.stringify(row), row.deletedAt, row.archivedAt, row.restoredAt, row.uploadTokenHash || '');
  }
  db.exec('COMMIT');
}

/** Mirrors the in-memory lead list into SQLite beside the legacy JSON file, or into Postgres when DATABASE_URL is set. The JSON file is left in place. */
export function mirrorEstimates(rows: MirrorRow[]): void {
  if (process.env.DATABASE_URL?.trim()) {
    void mirrorRemote(rows);
    return;
  }
  const file = `${estimatesFile()}.sqlite`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    writeRows(db, rows);
  } finally {
    db.close();
  }
}

async function mirrorRemote(rows: MirrorRow[]): Promise<void> {
  const db = await openDatabase();
  await db.exec(TABLE);
  await db.exec('CREATE INDEX IF NOT EXISTS dashboard_estimates_owner_idx ON dashboard_estimates(owner_id)');
  for (const row of rows) {
    await db.run(
      `INSERT INTO dashboard_estimates (id, owner_id, payload, deleted_at, archived_at, restored_at, upload_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         owner_id = excluded.owner_id,
         payload = excluded.payload,
         deleted_at = excluded.deleted_at,
         archived_at = excluded.archived_at,
         restored_at = excluded.restored_at,
         upload_token_hash = excluded.upload_token_hash`,
      [row.id, row.ownerId, JSON.stringify(row), row.deletedAt, row.archivedAt, row.restoredAt, row.uploadTokenHash || ''],
    );
  }
}
