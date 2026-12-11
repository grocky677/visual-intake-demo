import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { cleanBusinessName, cleanPersonName, cleanPhone, DEFAULT_BUSINESS_NAME } from '../shared/clean';
import { collectSafetyAlerts, isStage, type ActivityEvent, type CrmStage, type JobQuote } from '../shared/crm';
import { priceQuote, rateCardFor } from '../shared/pricing';
import type { BriefStatus, Mode, Urgency, VisualBrief } from '../shared/types';
import { demoSeeds } from './demos';
import { findRecording, removeRecording } from './recording';
import { closeSpendDb } from './spend';

type BriefRow = {
  id: string;
  mode: Mode;
  created_at: number;
  customer_name: string;
  customer_phone: string;
  urgency: Urgency;
  status: BriefStatus;
  headline: string;
  summary: string;
  fields_json: string;
  prep_notes: string;
  transcript_json: string;
  source: VisualBrief['source'];
  structured_by: VisualBrief['structuredBy'];
  stage: string;
  address: string;
  assigned_tech: string;
  scheduled_at: number | null;
  internal_notes: string;
  activity_json: string;
  quote_json: string;
};

let db: DatabaseSync | null = null;

export function dataDir(): string {
  return process.env.DATA_DIR || path.join(process.cwd(), 'data');
}

export function fixturesDir(): string {
  const fromCwd = path.join(process.cwd(), 'server', 'fixtures');
  if (fs.existsSync(fromCwd)) return fromCwd;
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'fixtures');
}

function snapshotDir(id: string): string {
  return path.join(dataDir(), 'snapshots', id);
}

export function openDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(dataDir(), { recursive: true });
  const database = new DatabaseSync(path.join(dataDir(), 'visual-intake.sqlite'), { timeout: 3000 });
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS briefs (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      customer_name TEXT NOT NULL DEFAULT '',
      customer_phone TEXT NOT NULL DEFAULT '',
      urgency TEXT NOT NULL,
      status TEXT NOT NULL,
      headline TEXT NOT NULL,
      summary TEXT NOT NULL,
      fields_json TEXT NOT NULL,
      prep_notes TEXT NOT NULL,
      transcript_json TEXT NOT NULL,
      source TEXT NOT NULL,
      structured_by TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'new_call',
      address TEXT NOT NULL DEFAULT '',
      assigned_tech TEXT NOT NULL DEFAULT '',
      scheduled_at INTEGER,
      internal_notes TEXT NOT NULL DEFAULT '',
      activity_json TEXT NOT NULL DEFAULT '[]',
      quote_json TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS openai_spend (
      day TEXT PRIMARY KEY,
      nanos INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      brief_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      label TEXT NOT NULL,
      PRIMARY KEY (brief_id, idx),
      FOREIGN KEY (brief_id) REFERENCES briefs(id) ON DELETE CASCADE
    );
  `);
  const existing = database.prepare('SELECT value FROM settings WHERE key = ?').get('businessName') as
    | { value: string }
    | undefined;
  if (!existing) {
    database.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('businessName', DEFAULT_BUSINESS_NAME);
  }
  ensureBriefColumns(database);
  db = database;
  seedSamples(database);
  return database;
}

function ensureBriefColumns(database: DatabaseSync): void {
  const cols = database.prepare('PRAGMA table_info(briefs)').all() as { name: string }[];
  const have = new Set(cols.map((col) => col.name));
  const add: [string, string][] = [
    ['stage', `TEXT NOT NULL DEFAULT 'new_call'`],
    ['address', `TEXT NOT NULL DEFAULT ''`],
    ['assigned_tech', `TEXT NOT NULL DEFAULT ''`],
    ['scheduled_at', 'INTEGER'],
    ['internal_notes', `TEXT NOT NULL DEFAULT ''`],
    ['activity_json', `TEXT NOT NULL DEFAULT '[]'`],
    ['quote_json', `TEXT NOT NULL DEFAULT ''`],
  ];
  for (const [name, ddl] of add) {
    if (!have.has(name)) database.exec(`ALTER TABLE briefs ADD COLUMN ${name} ${ddl}`);
  }
}

function seedSamples(database: DatabaseSync): void {
  const count = database.prepare('SELECT COUNT(*) AS n FROM briefs').get() as { n: number };
  if (count.n > 0) return;
  for (const sample of demoSeeds(Date.now(), cleanBusinessName(
    (database.prepare('SELECT value FROM settings WHERE key = ?').get('businessName') as { value: string } | undefined)?.value ||
      DEFAULT_BUSINESS_NAME,
  ))) {
    insertBrief(database, sample);
  }
}

export function getBusinessName(): string {
  const database = openDb();
  const row = database.prepare('SELECT value FROM settings WHERE key = ?').get('businessName') as
    | { value: string }
    | undefined;
  return cleanBusinessName(row?.value || DEFAULT_BUSINESS_NAME);
}

export function setBusinessName(name: string): string {
  const cleaned = cleanBusinessName(name);
  openDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('businessName', cleaned);
  return cleaned;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function hydrateQuote(mode: Mode, raw: unknown): JobQuote | null {
  if (!raw || typeof raw !== 'object') return null;
  const quote = raw as JobQuote;
  if (!Array.isArray(quote.lines)) return null;
  const card = rateCardFor(mode);
  return {
    ...quote,
    priced: priceQuote(quote.lines, card, {
      taxRateBps: quote.taxRateBps,
      creditDiagnosticFee: quote.creditDiagnosticFee,
    }),
  };
}

function rowToBrief(row: BriefRow, snapshots: VisualBrief['snapshots']): VisualBrief {
  const fields = parseJson(row.fields_json, {} as Record<string, string>);
  const transcript = parseJson(row.transcript_json, [] as VisualBrief['transcript']);
  const stage = isStage(row.stage) ? row.stage : 'new_call';
  const brief: VisualBrief = {
    id: row.id,
    mode: row.mode,
    createdAt: row.created_at,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    urgency: row.urgency,
    status: row.status,
    headline: row.headline,
    summary: row.summary,
    fields,
    prepNotes: row.prep_notes,
    transcript,
    source: row.source,
    structuredBy: row.structured_by,
    snapshots,
    hasRecording: Boolean(findRecording(row.id)),
    recordingUrl: findRecording(row.id) ? `/api/briefs/${row.id}/recording` : '',
    stage,
    address: row.address || '',
    assignedTech: row.assigned_tech || '',
    scheduledAt: row.scheduled_at ?? null,
    internalNotes: row.internal_notes || '',
    activity: parseJson(row.activity_json, [] as ActivityEvent[]),
    quote: hydrateQuote(row.mode, row.quote_json ? parseJson(row.quote_json, null) : null),
    safetyAlerts: [],
  };
  brief.safetyAlerts = collectSafetyAlerts(brief);
  return brief;
}

function snapshotsFor(database: DatabaseSync, ids: string[]): Map<string, VisualBrief['snapshots']> {
  const grouped = new Map<string, VisualBrief['snapshots']>();
  if (!ids.length) return grouped;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = database
    .prepare(`SELECT brief_id, idx, label FROM snapshots WHERE brief_id IN (${placeholders}) ORDER BY idx`)
    .all(...ids) as { brief_id: string; idx: number; label: string }[];
  for (const row of rows) {
    const list = grouped.get(row.brief_id) ?? [];
    list.push({
      index: row.idx,
      label: row.label,
      url: `/api/briefs/${row.brief_id}/snapshots/${row.idx}`,
    });
    grouped.set(row.brief_id, list);
  }
  return grouped;
}

export function listBriefs(filters: { mode?: string; urgency?: string; status?: string; stage?: string; q?: string }): VisualBrief[] {
  const database = openDb();
  const where: string[] = [];
  const params: string[] = [];
  if (filters.mode) {
    where.push('mode = ?');
    params.push(filters.mode);
  }
  if (filters.urgency) {
    where.push('urgency = ?');
    params.push(filters.urgency);
  }
  if (filters.status) {
    where.push('status = ?');
    params.push(filters.status);
  }
  if (filters.stage) {
    where.push('stage = ?');
    params.push(filters.stage);
  }
  if (filters.q) {
    const like = `%${filters.q.replace(/[%_]/g, '')}%`;
    where.push('(customer_name LIKE ? OR customer_phone LIKE ? OR address LIKE ? OR headline LIKE ? OR summary LIKE ? OR fields_json LIKE ?)');
    params.push(like, like, like, like, like, like);
  }
  const sql = `SELECT * FROM briefs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 200`;
  const rows = database.prepare(sql).all(...params) as BriefRow[];
  const shots = snapshotsFor(database, rows.map((row) => row.id));
  return rows.map((row) => rowToBrief(row, shots.get(row.id) ?? []));
}

export function getBrief(id: string): VisualBrief | null {
  if (!isSafeId(id)) return null;
  const database = openDb();
  const row = database.prepare('SELECT * FROM briefs WHERE id = ?').get(id) as BriefRow | undefined;
  if (!row) return null;
  const shots = snapshotsFor(database, [id]);
  return rowToBrief(row, shots.get(id) ?? []);
}

export type NewBrief = Omit<VisualBrief, 'snapshots' | 'hasRecording' | 'recordingUrl'> & {
  snapshots: { label: string; base64: string }[];
};

function insertBrief(database: DatabaseSync, brief: NewBrief): VisualBrief {
  database.exec('BEGIN');
  try {
    database
      .prepare(
        `INSERT INTO briefs (
          id, mode, created_at, customer_name, customer_phone, urgency, status, headline,
          summary, fields_json, prep_notes, transcript_json, source, structured_by,
          stage, address, assigned_tech, scheduled_at, internal_notes, activity_json, quote_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        brief.id,
        brief.mode,
        brief.createdAt,
        brief.customerName,
        brief.customerPhone,
        brief.urgency,
        brief.status,
        brief.headline,
        brief.summary,
        JSON.stringify(brief.fields),
        brief.prepNotes,
        JSON.stringify(brief.transcript),
        brief.source,
        brief.structuredBy,
        brief.stage || 'new_call',
        brief.address || '',
        brief.assignedTech || '',
        brief.scheduledAt ?? null,
        brief.internalNotes || '',
        JSON.stringify(brief.activity || []),
        brief.quote ? JSON.stringify(brief.quote) : '',
      );
    const insertShot = database.prepare('INSERT INTO snapshots (brief_id, idx, label) VALUES (?, ?, ?)');
    const dir = snapshotDir(brief.id);
    fs.mkdirSync(dir, { recursive: true });
    brief.snapshots.forEach((shot, index) => {
      fs.writeFileSync(path.join(dir, `${index}.jpg`), Buffer.from(shot.base64, 'base64'));
      insertShot.run(brief.id, index, shot.label);
    });
    database.exec('COMMIT');
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      /* already closed */
    }
    throw error;
  }
  return getBrief(brief.id) as VisualBrief;
}

export function createBrief(brief: NewBrief): VisualBrief {
  return insertBrief(openDb(), {
    ...brief,
    customerName: cleanPersonName(brief.customerName),
    customerPhone: cleanPhone(brief.customerPhone),
  });
}

export function updateStatus(id: string, status: BriefStatus): VisualBrief | null {
  if (!isSafeId(id)) return null;
  const database = openDb();
  const result = database.prepare('UPDATE briefs SET status = ? WHERE id = ?').run(status, id);
  if (result.changes === 0) return null;
  return getBrief(id);
}

export function deleteBrief(id: string): boolean {
  if (!isSafeId(id)) return false;
  const database = openDb();
  const result = database.prepare('DELETE FROM briefs WHERE id = ?').run(id);
  fs.rmSync(snapshotDir(id), { recursive: true, force: true });
  removeRecording(id);
  return result.changes > 0;
}

export function snapshotFile(id: string, index: number): string | null {
  if (!isSafeId(id) || !Number.isInteger(index) || index < 0 || index > 20) return null;
  const database = openDb();
  const row = database.prepare('SELECT 1 AS ok FROM snapshots WHERE brief_id = ? AND idx = ?').get(id, index) as
    | { ok: number }
    | undefined;
  if (!row) return null;
  const file = path.join(snapshotDir(id), `${index}.jpg`);
  const root = path.join(dataDir(), 'snapshots');
  if (!file.startsWith(root)) return null;
  return fs.existsSync(file) ? file : null;
}

export type JobWrite = {
  stage?: CrmStage;
  status?: BriefStatus;
  address?: string;
  assignedTech?: string;
  scheduledAt?: number | null;
  internalNotes?: string;
  activity?: ActivityEvent[];
  quote?: JobQuote | null;
};

export function writeJob(id: string, patch: JobWrite): VisualBrief | null {
  if (!isSafeId(id)) return null;
  const database = openDb();
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  if (patch.stage) {
    sets.push('stage = ?');
    params.push(patch.stage);
  }
  if (patch.status) {
    sets.push('status = ?');
    params.push(patch.status);
  }
  if (patch.address !== undefined) {
    sets.push('address = ?');
    params.push(patch.address);
  }
  if (patch.assignedTech !== undefined) {
    sets.push('assigned_tech = ?');
    params.push(patch.assignedTech);
  }
  if (patch.scheduledAt !== undefined) {
    sets.push('scheduled_at = ?');
    params.push(patch.scheduledAt);
  }
  if (patch.internalNotes !== undefined) {
    sets.push('internal_notes = ?');
    params.push(patch.internalNotes);
  }
  if (patch.activity) {
    sets.push('activity_json = ?');
    params.push(JSON.stringify(patch.activity));
  }
  if (patch.quote !== undefined) {
    sets.push('quote_json = ?');
    params.push(patch.quote ? JSON.stringify(patch.quote) : '');
  }
  if (!sets.length) return getBrief(id);
  params.push(id);
  const result = database.prepare(`UPDATE briefs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  if (result.changes === 0) return null;
  return getBrief(id);
}

export function closeDb(): void {
  db?.close();
  db = null;
  closeSpendDb();
}

function isSafeId(id: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(id);
}
