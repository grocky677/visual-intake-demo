import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cleanBusinessName, cleanPersonName, cleanPhone, DEFAULT_BUSINESS_NAME } from '../shared/clean';
import { collectSafetyAlerts, isStage, type ActivityEvent, type CrmStage, type JobQuote } from '../shared/crm';
import { priceQuote, type PriceTotals } from '../shared/pricing';
import { DEMO_TENANT_ID } from '../shared/tenant';
import type { BriefStatus, Mode, Urgency, VisualBrief } from '../shared/types';
import { openSealed, seal } from './crypto';
import { closeDatabase, dataDir, openDatabase, type Sql } from './db';
import { demoSeeds } from './demos';
import { peekRateCard, warmRateCards } from './pricebook';
import { findRecording, removeRecording } from './recording';
import { closeSpendDb } from './spend';
import { peekTenant, warmTenants } from './tenants';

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
  consent_at: number | null;
  recording_opt_out: number | null;
  share_token: string | null;
  quality_score: number | null;
  latency_ms: number | null;
  tenant_id: string;
  consent_version: number | null;
};

const BRIEF_COLUMNS = `id, mode, created_at, customer_name, customer_phone, urgency, status, headline, summary,
  fields_json, prep_notes, transcript_json, source, structured_by, stage, address, assigned_tech,
  scheduled_at, internal_notes, activity_json, quote_json, consent_at, recording_opt_out, share_token,
  quality_score, latency_ms, tenant_id, consent_version`;

let nameCache = DEFAULT_BUSINESS_NAME;

export function businessNameNow(): string {
  return nameCache;
}

export { dataDir };

export function fixturesDir(): string {
  const fromCwd = path.join(process.cwd(), 'server', 'fixtures');
  if (fs.existsSync(fromCwd)) return fromCwd;
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'fixtures');
}

function snapshotDir(id: string): string {
  return path.join(dataDir(), 'snapshots', id);
}

export function newShareToken(): string {
  return randomBytes(18).toString('base64url');
}

function asBuffer(value: unknown): Buffer | null {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value.length ? value : null;
  if (value instanceof Uint8Array) return value.length ? Buffer.from(value) : null;
  return null;
}

export async function openDb(): Promise<Sql> {
  const db = await openDatabase();
  const existing = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', ['businessName']);
  if (!existing) {
    await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['businessName', DEFAULT_BUSINESS_NAME]);
    nameCache = DEFAULT_BUSINESS_NAME;
  } else {
    nameCache = cleanBusinessName(existing.value || DEFAULT_BUSINESS_NAME);
  }
  await warmTenants(db);
  await warmRateCards(db);
  await seedSamples(db);
  await ensureShareTokens(db);
  return db;
}

async function ensureShareTokens(db: Sql): Promise<void> {
  const rows = await db.all<{ id: string }>("SELECT id FROM briefs WHERE share_token IS NULL OR share_token = ''");
  for (const row of rows) {
    await db.run('UPDATE briefs SET share_token = ? WHERE id = ?', [newShareToken(), row.id]);
  }
}

async function seedSamples(db: Sql): Promise<void> {
  const count = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM briefs');
  if ((count?.n ?? 0) > 0) return;
  const business = nameCache;
  for (const sample of demoSeeds(Date.now(), business)) {
    await insertBrief(db, sample, DEMO_TENANT_ID, '');
  }
}

export async function getBusinessName(): Promise<string> {
  await openDb();
  return nameCache;
}

export async function setBusinessName(name: string): Promise<string> {
  const cleaned = cleanBusinessName(name);
  const db = await openDb();
  await db.run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ['businessName', cleaned],
  );
  nameCache = cleaned;
  return cleaned;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function isStoredPriced(value: unknown): value is PriceTotals {
  if (!value || typeof value !== 'object') return false;
  const priced = value as Partial<PriceTotals>;
  return (
    Array.isArray(priced.lines) &&
    Number.isInteger(priced.grandLowCents) &&
    Number.isInteger(priced.grandHighCents) &&
    Number.isInteger(priced.subtotalLowCents) &&
    Number.isInteger(priced.subtotalHighCents) &&
    Number.isInteger(priced.taxLowCents) &&
    Number.isInteger(priced.taxHighCents)
  );
}

/** Saved quotes keep the priced snapshot from the moment they were generated or edited. */
function hydrateQuote(mode: Mode, raw: unknown, tenantId: string): JobQuote | null {
  if (!raw || typeof raw !== 'object') return null;
  const quote = raw as JobQuote;
  if (!Array.isArray(quote.lines)) return null;
  if (isStoredPriced(quote.priced)) return { ...quote, priced: quote.priced };
  const card = peekRateCard(tenantId, mode);
  const priced = priceQuote(quote.lines, card, {
    taxRateBps: quote.taxRateBps,
    creditDiagnosticFee: quote.creditDiagnosticFee,
  });
  const max = card.maxQuoteCents ?? 0;
  return {
    ...quote,
    priced,
    overMax: max > 0 && priced.grandHighCents > max,
  };
}

function rowToBrief(row: BriefRow, snapshots: VisualBrief['snapshots']): VisualBrief {
  const fields = parseJson(row.fields_json, {} as Record<string, string>);
  const transcript = parseJson(row.transcript_json, [] as VisualBrief['transcript']);
  const stage = isStage(row.stage) ? row.stage : 'new_call';
  const brief: VisualBrief = {
    id: row.id,
    mode: row.mode,
    createdAt: Number(row.created_at),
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
    scheduledAt: row.scheduled_at == null ? null : Number(row.scheduled_at),
    internalNotes: row.internal_notes || '',
    activity: parseJson(row.activity_json, [] as ActivityEvent[]),
    quote: hydrateQuote(row.mode, row.quote_json ? parseJson(row.quote_json, null) : null, row.tenant_id || DEMO_TENANT_ID),
    safetyAlerts: [],
    consentAt: row.consent_at == null ? null : Number(row.consent_at),
    recordingOptOut: Boolean(row.recording_opt_out),
    shareToken: row.share_token || '',
    qualityScore: row.quality_score == null ? null : Number(row.quality_score),
    latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
    tenantId: row.tenant_id || DEMO_TENANT_ID,
    consentVersion: row.consent_version == null ? 1 : Number(row.consent_version),
  };
  brief.safetyAlerts = collectSafetyAlerts(brief);
  return brief;
}

async function snapshotsFor(db: Sql, ids: string[], tenantId: string): Promise<Map<string, VisualBrief['snapshots']>> {
  const grouped = new Map<string, VisualBrief['snapshots']>();
  if (!ids.length) return grouped;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = await db.all<{ brief_id: string; idx: number; label: string; captured_at: number | null; quality: string | null }>(
    `SELECT brief_id, idx, label, captured_at, quality FROM snapshots WHERE tenant_id = ? AND brief_id IN (${placeholders}) ORDER BY idx`,
    [tenantId, ...ids],
  );
  for (const row of rows) {
    const list = grouped.get(row.brief_id) ?? [];
    list.push({
      index: Number(row.idx),
      label: row.label,
      url: `/api/briefs/${row.brief_id}/snapshots/${row.idx}`,
      capturedAt: row.captured_at == null ? null : Number(row.captured_at),
      quality: row.quality || '',
    });
    grouped.set(row.brief_id, list);
  }
  return grouped;
}

export async function listBriefs(filters: {
  mode?: string;
  urgency?: string;
  status?: string;
  stage?: string;
  q?: string;
}, tenantId = DEMO_TENANT_ID): Promise<VisualBrief[]> {
  const db = await openDb();
  const where: string[] = ['tenant_id = ?'];
  const params: string[] = [tenantId];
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
    const op = db.kind === 'postgres' ? 'ILIKE' : 'LIKE';
    where.push(
      `(customer_name ${op} ? OR customer_phone ${op} ? OR address ${op} ? OR headline ${op} ? OR summary ${op} ? OR fields_json ${op} ?)`,
    );
    params.push(like, like, like, like, like, like);
  }
  const sql = `SELECT ${BRIEF_COLUMNS} FROM briefs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 200`;
  const rows = await db.all<BriefRow>(sql, params);
  const shots = await snapshotsFor(db, rows.map((row) => row.id), tenantId);
  return rows.map((row) => rowToBrief(row, shots.get(row.id) ?? []));
}

export async function getBrief(id: string, tenantId = DEMO_TENANT_ID): Promise<VisualBrief | null> {
  if (!isSafeId(id)) return null;
  const db = await openDb();
  const row = await db.get<BriefRow>(`SELECT ${BRIEF_COLUMNS} FROM briefs WHERE id = ? AND tenant_id = ?`, [id, tenantId]);
  if (!row) return null;
  const shots = await snapshotsFor(db, [id], tenantId);
  return rowToBrief(row, shots.get(id) ?? []);
}

export async function getBriefByToken(token: string): Promise<VisualBrief | null> {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(token)) return null;
  const db = await openDb();
  const row = await db.get<BriefRow>(`SELECT ${BRIEF_COLUMNS} FROM briefs WHERE share_token = ?`, [token]);
  if (!row) return null;
  const shots = await snapshotsFor(db, [row.id], row.tenant_id || DEMO_TENANT_ID);
  return rowToBrief(row, shots.get(row.id) ?? []);
}

export type NewBrief = Omit<VisualBrief, 'snapshots' | 'hasRecording' | 'recordingUrl'> & {
  snapshots: { label: string; base64: string; capturedAt?: number | null; quality?: string }[];
};

async function insertBrief(db: Sql, brief: NewBrief, tenantId: string, intakeHash: string): Promise<VisualBrief> {
  const shareToken = brief.shareToken || newShareToken();
  const consentVersion = peekTenant(tenantId)?.consentVersion ?? brief.consentVersion ?? 1;
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO briefs (
        id, mode, created_at, customer_name, customer_phone, urgency, status, headline,
        summary, fields_json, prep_notes, transcript_json, source, structured_by,
        stage, address, assigned_tech, scheduled_at, internal_notes, activity_json, quote_json,
        consent_at, recording_opt_out, share_token, quality_score, latency_ms, tenant_id, consent_version, intake_token_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
        brief.consentAt ?? null,
        brief.recordingOptOut ? 1 : 0,
        shareToken,
        brief.qualityScore ?? null,
        brief.latencyMs ?? null,
        tenantId,
        consentVersion,
        intakeHash,
      ],
    );
    const dir = snapshotDir(brief.id);
    fs.mkdirSync(dir, { recursive: true });
    for (let index = 0; index < brief.snapshots.length; index += 1) {
      const shot = brief.snapshots[index];
      const bytes = Buffer.from(shot.base64, 'base64');
      const stored = seal(bytes);
      fs.writeFileSync(path.join(dir, `${index}.jpg`), stored);
      await tx.run(
        'INSERT INTO snapshots (brief_id, idx, label, captured_at, quality, image, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [brief.id, index, shot.label, shot.capturedAt ?? brief.createdAt, shot.quality || '', stored, tenantId],
      );
    }
  });
  return (await getBrief(brief.id, tenantId)) as VisualBrief;
}

export async function createBrief(brief: NewBrief, tenantId = DEMO_TENANT_ID): Promise<VisualBrief> {
  const db = await openDb();
  const intakeToken = randomBytes(24).toString('base64url');
  const intakeHash = createHash('sha256').update(intakeToken).digest('hex');
  const saved = await insertBrief(
    db,
    {
      ...brief,
      customerName: cleanPersonName(brief.customerName),
      customerPhone: cleanPhone(brief.customerPhone),
    },
    tenantId,
    intakeHash,
  );
  return { ...saved, intakeToken };
}

export async function updateStatus(id: string, status: BriefStatus, tenantId = DEMO_TENANT_ID): Promise<VisualBrief | null> {
  if (!isSafeId(id)) return null;
  const db = await openDb();
  const result = await db.run('UPDATE briefs SET status = ? WHERE id = ? AND tenant_id = ?', [status, id, tenantId]);
  if (result.changes === 0) return null;
  return getBrief(id, tenantId);
}

export async function deleteBrief(id: string, tenantId = DEMO_TENANT_ID): Promise<boolean> {
  if (!isSafeId(id)) return false;
  const db = await openDb();
  const result = await db.run('DELETE FROM briefs WHERE id = ? AND tenant_id = ?', [id, tenantId]);
  fs.rmSync(snapshotDir(id), { recursive: true, force: true });
  removeRecording(id);
  return result.changes > 0;
}

export async function readSnapshot(id: string, index: number, tenantId = DEMO_TENANT_ID): Promise<Buffer | null> {
  if (!isSafeId(id) || !Number.isInteger(index) || index < 0 || index > 40) return null;
  const db = await openDb();
  const row = await db.get<{ image: unknown }>('SELECT image FROM snapshots WHERE brief_id = ? AND idx = ? AND tenant_id = ?', [id, index, tenantId]);
  if (!row) return null;
  const fromDb = asBuffer(row.image);
  if (fromDb) {
    try {
      return openSealed(fromDb);
    } catch {
      return fromDb;
    }
  }
  const file = path.join(snapshotDir(id), `${index}.jpg`);
  const root = path.join(dataDir(), 'snapshots');
  if (!file.startsWith(root) || !fs.existsSync(file)) return null;
  try {
    return openSealed(fs.readFileSync(file));
  } catch {
    return null;
  }
}

export async function snapshotFile(id: string, index: number): Promise<string | null> {
  const bytes = await readSnapshot(id, index);
  if (!bytes) return null;
  const file = path.join(snapshotDir(id), `${index}.jpg`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, bytes);
  return file;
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
  qualityScore?: number | null;
  consentAt?: number | null;
  recordingOptOut?: boolean;
  latencyMs?: number | null;
};

export async function writeJob(id: string, patch: JobWrite, tenantId = DEMO_TENANT_ID): Promise<VisualBrief | null> {
  if (!isSafeId(id)) return null;
  const db = await openDb();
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
  if (patch.qualityScore !== undefined) {
    sets.push('quality_score = ?');
    params.push(patch.qualityScore);
  }
  if (patch.consentAt !== undefined) {
    sets.push('consent_at = ?');
    params.push(patch.consentAt);
  }
  if (patch.recordingOptOut !== undefined) {
    sets.push('recording_opt_out = ?');
    params.push(patch.recordingOptOut ? 1 : 0);
  }
  if (patch.latencyMs !== undefined) {
    sets.push('latency_ms = ?');
    params.push(patch.latencyMs);
  }
  if (!sets.length) return getBrief(id, tenantId);
  params.push(id, tenantId);
  const result = await db.run(`UPDATE briefs SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`, params);
  if (result.changes === 0) return null;
  return getBrief(id, tenantId);
}

export async function recordAudit(event: {
  briefId?: string;
  kind: string;
  message: string;
  data?: unknown;
  at?: number;
  tenantId?: string;
}): Promise<void> {
  const db = await openDb();
  await db.run('INSERT INTO audit_events (id, at, brief_id, kind, message, data_json, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    randomUUID(),
    event.at ?? Date.now(),
    event.briefId || '',
    event.kind.slice(0, 40),
    event.message.slice(0, 500),
    JSON.stringify(event.data ?? {}),
    event.tenantId || DEMO_TENANT_ID,
  ]);
}

export async function listAudits(briefId = '', tenantId = DEMO_TENANT_ID): Promise<{ id: string; at: number; kind: string; message: string; data: unknown }[]> {
  const db = await openDb();
  const rows = briefId
    ? await db.all<{ id: string; at: number; kind: string; message: string; data_json: string }>(
        'SELECT id, at, kind, message, data_json FROM audit_events WHERE brief_id = ? AND tenant_id = ? ORDER BY at',
        [briefId, tenantId],
      )
    : await db.all<{ id: string; at: number; kind: string; message: string; data_json: string }>(
        'SELECT id, at, kind, message, data_json FROM audit_events WHERE tenant_id = ? ORDER BY at DESC LIMIT 100',
        [tenantId],
      );
  return rows.map((row) => ({
    id: row.id,
    at: Number(row.at),
    kind: row.kind,
    message: row.message,
    data: parseJson(row.data_json, {}),
  }));
}

export async function recordQuoteAudit(entry: {
  briefId: string;
  event: string;
  catalogVersion: string;
  inputs: unknown;
  outputs: unknown;
  at?: number;
  tenantId?: string;
}): Promise<void> {
  const db = await openDb();
  await db.run(
    'INSERT INTO quote_audits (id, brief_id, at, catalog_version, event, inputs_json, outputs_json, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      randomUUID(),
      entry.briefId,
      entry.at ?? Date.now(),
      entry.catalogVersion,
      entry.event,
      JSON.stringify(entry.inputs),
      JSON.stringify(entry.outputs),
      entry.tenantId || DEMO_TENANT_ID,
    ],
  );
}

export async function listQuoteAudits(briefId: string, tenantId = DEMO_TENANT_ID): Promise<{ at: number; event: string; catalogVersion: string; inputs: unknown; outputs: unknown }[]> {
  const db = await openDb();
  const rows = await db.all<{ at: number; event: string; catalog_version: string; inputs_json: string; outputs_json: string }>(
    'SELECT at, event, catalog_version, inputs_json, outputs_json FROM quote_audits WHERE brief_id = ? AND tenant_id = ? ORDER BY at',
    [briefId, tenantId],
  );
  return rows.map((row) => ({
    at: Number(row.at),
    event: row.event,
    catalogVersion: row.catalog_version,
    inputs: parseJson(row.inputs_json, {}),
    outputs: parseJson(row.outputs_json, {}),
  }));
}

export async function enqueueQuoteJob(briefId: string, lastError = '', tenantId = DEMO_TENANT_ID): Promise<void> {
  const db = await openDb();
  const existing = await db.get<{ id: string; attempts: number }>(
    `SELECT id, attempts FROM quote_jobs WHERE brief_id = ? AND tenant_id = ? AND status IN ('pending', 'failed') AND kind = 'quote' ORDER BY created_at DESC LIMIT 1`,
    [briefId, tenantId],
  );
  const now = Date.now();
  if (existing) {
    const attempts = Number(existing.attempts);
    const delay = Math.min(300_000, 10_000 * 2 ** attempts);
    await db.run('UPDATE quote_jobs SET status = ?, attempts = ?, next_at = ?, last_error = ? WHERE id = ? AND tenant_id = ?', [
      attempts >= 4 ? 'failed' : 'pending',
      attempts,
      now + delay,
      lastError.slice(0, 300),
      existing.id,
      tenantId,
    ]);
    return;
  }
  await db.run(
    'INSERT INTO quote_jobs (id, brief_id, status, attempts, next_at, last_error, created_at, tenant_id, kind, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), briefId, 'pending', 0, now, lastError.slice(0, 300), now, tenantId, 'quote', ''],
  );
}

export async function enqueueWebhookJob(tenantId: string, event: string, payload: unknown): Promise<void> {
  const db = await openDb();
  const now = Date.now();
  await db.run(
    'INSERT INTO quote_jobs (id, brief_id, status, attempts, next_at, last_error, created_at, tenant_id, kind, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), '', 'pending', 0, now, event.slice(0, 80), now, tenantId, 'webhook', JSON.stringify(payload).slice(0, 8000)],
  );
}

export async function dueQuoteJobs(now = Date.now()): Promise<{ id: string; briefId: string; attempts: number; tenantId: string; kind: string; payload: string }[]> {
  const db = await openDb();
  const rows = await db.all<{ id: string; brief_id: string; attempts: number; tenant_id: string; kind: string; payload_json: string }>(
    `SELECT id, brief_id, attempts, tenant_id, kind, payload_json FROM quote_jobs WHERE status = 'pending' AND next_at <= ? ORDER BY next_at LIMIT 8`,
    [now],
  );
  return rows.map((row) => ({
    id: row.id,
    briefId: row.brief_id,
    attempts: Number(row.attempts),
    tenantId: row.tenant_id || DEMO_TENANT_ID,
    kind: row.kind || 'quote',
    payload: row.payload_json || '',
  }));
}

export async function markQuoteJob(id: string, status: 'pending' | 'done' | 'failed', attempts: number, lastError = '', nextAt = Date.now(), tenantId = DEMO_TENANT_ID): Promise<void> {
  const db = await openDb();
  await db.run('UPDATE quote_jobs SET status = ?, attempts = ?, last_error = ?, next_at = ? WHERE id = ? AND tenant_id = ?', [
    status,
    attempts,
    lastError.slice(0, 300),
    nextAt,
    id,
    tenantId,
  ]);
}

export async function quoteQueueDepth(): Promise<number> {
  const db = await openDb();
  const row = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM quote_jobs WHERE status = 'pending'`);
  return Number(row?.n ?? 0);
}

export async function putMedia(key: string, mime: string, bytes: Buffer, tenantId = DEMO_TENANT_ID): Promise<void> {
  if (!/^[a-zA-Z0-9/_.-]{1,180}$/.test(key)) throw new Error('Invalid media key.');
  const db = await openDb();
  const stored = seal(bytes);
  await db.run(
    `INSERT INTO media_objects (key, mime, bytes, created_at, tenant_id) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes, created_at = excluded.created_at, tenant_id = excluded.tenant_id`,
    [key, mime.slice(0, 80), stored, Date.now(), tenantId],
  );
}

export async function getMedia(key: string, tenantId = DEMO_TENANT_ID): Promise<{ mime: string; bytes: Buffer } | null> {
  if (!/^[a-zA-Z0-9/_.-]{1,180}$/.test(key)) return null;
  const db = await openDb();
  const row = await db.get<{ mime: string; bytes: unknown }>('SELECT mime, bytes FROM media_objects WHERE key = ? AND tenant_id = ?', [key, tenantId]);
  const bytes = asBuffer(row?.bytes);
  if (!row || !bytes) return null;
  try {
    return { mime: row.mime, bytes: openSealed(bytes) };
  } catch {
    return { mime: row.mime, bytes };
  }
}

export async function createJoinLink(mode: string, briefId = '', tenantId = DEMO_TENANT_ID): Promise<{ token: string; expiresAt: number }> {
  const db = await openDb();
  const token = randomBytes(18).toString('base64url');
  const createdAt = Date.now();
  const expiresAt = createdAt + 24 * 60 * 60 * 1000;
  await db.run('INSERT INTO join_links (token, mode, brief_id, created_at, expires_at, used_at, tenant_id) VALUES (?, ?, ?, ?, ?, NULL, ?)', [
    token,
    mode,
    briefId,
    createdAt,
    expiresAt,
    tenantId,
  ]);
  return { token, expiresAt };
}

export async function redeemJoinLink(token: string): Promise<{ mode: string; briefId: string; tenantId: string } | null> {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(token)) return null;
  const db = await openDb();
  const row = await db.get<{ mode: string; brief_id: string; expires_at: number; used_at: number | null; tenant_id: string }>(
    'SELECT mode, brief_id, expires_at, used_at, tenant_id FROM join_links WHERE token = ?',
    [token],
  );
  if (!row || row.used_at || Number(row.expires_at) < Date.now()) return null;
  const updated = await db.run('UPDATE join_links SET used_at = ? WHERE token = ? AND used_at IS NULL', [Date.now(), token]);
  if (updated.changes === 0) return null;
  return { mode: row.mode, briefId: row.brief_id || '', tenantId: row.tenant_id || DEMO_TENANT_ID };
}

export async function intakeTokenOk(id: string, token: string, tenantId = DEMO_TENANT_ID): Promise<boolean> {
  if (!isSafeId(id) || !token) return false;
  const db = await openDb();
  const row = await db.get<{ intake_token_hash: string }>('SELECT intake_token_hash FROM briefs WHERE id = ? AND tenant_id = ?', [id, tenantId]);
  if (!row?.intake_token_hash) return false;
  const hash = createHash('sha256').update(token).digest('hex');
  return hash === row.intake_token_hash;
}

export async function closeDb(): Promise<void> {
  await closeSpendDb();
  await closeDatabase();
}

function isSafeId(id: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(id);
}
