import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db';

const TABLE = `CREATE TABLE IF NOT EXISTS dashboard_estimates (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  deleted_at TEXT,
  archived_at TEXT,
  restored_at TEXT,
  upload_token_hash TEXT NOT NULL DEFAULT ''
)`;

export type EstimatePayload = Record<string, unknown> & { id?: string; ownerId?: string };

function jsonPath(): string {
  return process.env.DASHBOARD_ESTIMATES_PATH?.trim() || '/tmp/jet-dashboard-estimates.json';
}

export function estimatesSqlitePath(): string {
  return `${jsonPath()}.sqlite`;
}

function readJsonFile(): unknown[] {
  const file = jsonPath();
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function openLocal(): DatabaseSync {
  const file = estimatesSqlitePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(TABLE);
  db.exec('CREATE INDEX IF NOT EXISTS dashboard_estimates_owner_idx ON dashboard_estimates(owner_id)');
  return db;
}

function insertPayload(db: DatabaseSync, item: EstimatePayload): void {
  const id = typeof item.id === 'string' ? item.id : '';
  if (!id) return;
  const ownerId = typeof item.ownerId === 'string' && item.ownerId ? item.ownerId : 'demo';
  db.prepare(
    `INSERT INTO dashboard_estimates (id, owner_id, payload, deleted_at, archived_at, restored_at, upload_token_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       owner_id = excluded.owner_id,
       payload = excluded.payload,
       deleted_at = excluded.deleted_at,
       archived_at = excluded.archived_at,
       restored_at = excluded.restored_at,
       upload_token_hash = excluded.upload_token_hash`,
  ).run(
    id,
    ownerId,
    JSON.stringify(item),
    typeof item.deletedAt === 'string' ? item.deletedAt : null,
    typeof item.archivedAt === 'string' ? item.archivedAt : null,
    typeof item.restoredAt === 'string' ? item.restoredAt : null,
    typeof item.uploadTokenHash === 'string' ? item.uploadTokenHash : '',
  );
}

/** Copy the legacy JSON file into an empty database. The file itself is not modified. */
export function importLegacyEstimates(db: DatabaseSync = openLocal()): { imported: number; close: boolean } {
  const rows = readJsonFile();
  const existing = db.prepare('SELECT COUNT(*) AS n FROM dashboard_estimates').get() as { n: number };
  if (Number(existing.n) > 0) return { imported: 0, close: false };
  db.exec('BEGIN');
  for (const item of rows) {
    if (item && typeof item === 'object') insertPayload(db, item as EstimatePayload);
  }
  db.exec('COMMIT');
  return { imported: rows.length, close: false };
}

export function readLocalEstimates(): EstimatePayload[] {
  const db = openLocal();
  try {
    importLegacyEstimates(db);
    const rows = db.prepare('SELECT payload FROM dashboard_estimates').all() as { payload: string }[];
    return rows.map((row) => JSON.parse(row.payload) as EstimatePayload);
  } finally {
    db.close();
  }
}

export function writeLocalEstimates(rows: EstimatePayload[]): void {
  const db = openLocal();
  try {
    db.exec('BEGIN');
    db.exec('DELETE FROM dashboard_estimates');
    for (const row of rows) insertPayload(db, row);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function writeEstimateBackup(rows: unknown[]): void {
  const file = jsonPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rows));
  fs.renameSync(tmp, file);
}

let remoteChain: Promise<void> = Promise.resolve();

export function queueRemoteEstimates(rows: EstimatePayload[]): void {
  if (!process.env.DATABASE_URL?.trim()) return;
  remoteChain = remoteChain.then(() => writeRemoteEstimates(rows)).catch(() => undefined);
}

export function remoteEstimatesReady(): Promise<void> {
  return remoteChain;
}

export async function readRemoteEstimates(): Promise<EstimatePayload[]> {
  await remoteChain;
  const db = await openDatabase();
  await db.exec(TABLE);
  const count = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM dashboard_estimates');
  if (Number(count?.n || 0) === 0) {
    const legacy = readJsonFile();
    for (const item of legacy) {
      if (!item || typeof item !== 'object') continue;
      const row = item as EstimatePayload;
      const id = typeof row.id === 'string' ? row.id : '';
      if (!id) continue;
      await db.run(
        `INSERT INTO dashboard_estimates (id, owner_id, payload, deleted_at, archived_at, restored_at, upload_token_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
        [
          id,
          typeof row.ownerId === 'string' && row.ownerId ? row.ownerId : 'demo',
          JSON.stringify(row),
          typeof row.deletedAt === 'string' ? row.deletedAt : null,
          typeof row.archivedAt === 'string' ? row.archivedAt : null,
          typeof row.restoredAt === 'string' ? row.restoredAt : null,
          typeof row.uploadTokenHash === 'string' ? row.uploadTokenHash : '',
        ],
      );
    }
  }
  const rows = await db.all<{ payload: string }>('SELECT payload FROM dashboard_estimates');
  return rows.map((row) => JSON.parse(row.payload) as EstimatePayload);
}

async function writeRemoteEstimates(rows: EstimatePayload[]): Promise<void> {
  const db = await openDatabase();
  await db.exec(TABLE);
  await db.exec('DELETE FROM dashboard_estimates');
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : '';
    if (!id) continue;
    await db.run(
      `INSERT INTO dashboard_estimates (id, owner_id, payload, deleted_at, archived_at, restored_at, upload_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        typeof row.ownerId === 'string' && row.ownerId ? row.ownerId : 'demo',
        JSON.stringify(row),
        typeof row.deletedAt === 'string' ? row.deletedAt : null,
        typeof row.archivedAt === 'string' ? row.archivedAt : null,
        typeof row.restoredAt === 'string' ? row.restoredAt : null,
        typeof row.uploadTokenHash === 'string' ? row.uploadTokenHash : '',
      ],
    );
  }
}

/** @deprecated kept so older imports still compile */
export function mirrorEstimates(rows: EstimatePayload[]): void {
  if (process.env.DATABASE_URL?.trim()) queueRemoteEstimates(rows);
  else writeLocalEstimates(rows);
}
