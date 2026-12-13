import fs from 'node:fs';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import type { JobQuote } from '../shared/crm';
import { MODES } from '../shared/modes';
import { DEFAULT_OWNER_ID, normalizeOwnerId } from '../shared/ownerId';
import type { Mode, VisualBrief } from '../shared/types';
import { DASHBOARD_ORIGIN, applyPublicCors, modeFromTradeLabel, ownerIdForPost, publicCorsMiddleware, publicCorsOrigin, tradeModeError } from './cors';
import { authorizeOwner, loginOwner, ownerProfile, sessionFromRequest } from './dashboardAuth';
import { logError, logInfo } from './log';
import { deliverQuote, deliveryConfig } from './notify';

/** Jet Owner Dashboard reads this store cross-origin. */
export { DASHBOARD_ORIGIN };

const DEFAULT_FILE = '/tmp/jet-dashboard-estimates.json';

export type DashboardStatus = 'pending_approval' | 'approved' | 'hold';

export type DashboardMedia = {
  type: 'image' | 'video';
  url: string;
  label: string;
  timestamp: string;
};

export type DashboardLineItem = {
  id: string;
  label: string;
  description: string;
  price: number;
};

export type DashboardEstimate = {
  id: string;
  createdAt: string;
  source: 'visual-intake-demo';
  status: DashboardStatus;
  /** Owner slice. Legacy rows without one are treated as demo. */
  ownerId: string;
  trade: string;
  customerName: string;
  phone: string;
  email: string;
  address: string;
  equipment: string;
  issueTitle: string;
  issueSummary: string;
  urgency: string;
  transcript: string;
  media: DashboardMedia[];
  scopeOfWork: string[];
  lineItems: DashboardLineItem[];
  total: number;
  ownerNote: string;
  approvedAt: string | null;
};

type StoredEstimate = DashboardEstimate & {
  sessionId: string;
  intakeId: string;
};

const TRADE: Record<Mode, string> = {
  hvac: 'HVAC',
  plumbing: 'Plumbing',
  roofing: 'Roofing',
  'auto-body': 'Auto Body',
  electrical: 'Electrical',
  'appliance-repair': 'Appliance Repair',
};

const URGENCY: Record<VisualBrief['urgency'], string> = {
  emergency: 'EMERGENCY',
  urgent: 'URGENT',
  standard: 'STANDARD',
};

let memory: StoredEstimate[] | null = null;

export function dashboardEstimatesFile(): string {
  const configured = process.env.DASHBOARD_ESTIMATES_PATH?.trim();
  return configured || DEFAULT_FILE;
}

/** Drop the in-memory cache so the next read reloads the JSON file. Does not delete the file. */
export function resetDashboardEstimates(): void {
  memory = null;
}

export function dashboardCorsOrigin(origin: string | undefined): string {
  return publicCorsOrigin(origin) ?? '';
}

export function applyDashboardCors(req: Request, res: Response): void {
  applyPublicCors(req, res);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function longText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\u0000/g, '').trim().slice(0, max);
}

function isStatus(value: unknown): value is DashboardStatus {
  return value === 'pending_approval' || value === 'approved' || value === 'hold';
}

function priceOf(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(1_000_000, Math.round(number)));
}

function newId(): string {
  return `est_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function ownerOf(row: { ownerId?: string }): string {
  return normalizeOwnerId(row.ownerId);
}

function publicEstimate(row: StoredEstimate): DashboardEstimate {
  return {
    id: row.id,
    createdAt: row.createdAt,
    source: 'visual-intake-demo',
    status: row.status,
    ownerId: ownerOf(row),
    trade: row.trade,
    customerName: row.customerName,
    phone: row.phone,
    email: row.email,
    address: row.address,
    equipment: row.equipment,
    issueTitle: row.issueTitle,
    issueSummary: row.issueSummary,
    urgency: row.urgency,
    transcript: row.transcript,
    media: row.media,
    scopeOfWork: row.scopeOfWork,
    lineItems: row.lineItems,
    total: row.total,
    ownerNote: row.ownerNote,
    approvedAt: row.approvedAt,
  };
}

function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function publicBase(): string {
  const fromEnv = (process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/$/, '');
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'production') return 'https://visual-intake-demo.onrender.com';
  return '';
}

function absoluteUrl(url: string): string {
  if (!url || /^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  const base = publicBase();
  if (!base) return url;
  return base + (url.startsWith('/') ? url : `/${url}`);
}

function load(): StoredEstimate[] {
  if (memory) return memory;
  memory = [];
  try {
    const file = dashboardEstimatesFile();
    if (!fs.existsSync(file)) return memory;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return memory;
    memory = parsed.flatMap((item) => {
      const row = readStored(item);
      return row ? [row] : [];
    });
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard estimates file could not be read');
    memory = [];
  }
  return memory;
}

function persist(): void {
  const rows = load();
  const file = dashboardEstimatesFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows));
    fs.renameSync(tmp, file);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard estimates file could not be written');
  }
}

function readStored(value: unknown): StoredEstimate | null {
  const record = asRecord(value);
  if (!record || typeof record.id !== 'string' || !record.id) return null;
  const normalized = normalizeBody(record, {
    id: record.id,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
    sessionId: text(record.sessionId, 80),
    intakeId: text(record.intakeId, 80),
  });
  return normalized;
}

function strings(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const line = text(item, maxLen);
    if (!line) continue;
    out.push(line);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseMedia(value: unknown): DashboardMedia[] {
  if (!Array.isArray(value)) return [];
  const media: DashboardMedia[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const url = text(record.url, 2000);
    if (!url) continue;
    const type = record.type === 'video' ? 'video' : 'image';
    media.push({
      type,
      url,
      label: text(record.label, 120) || (type === 'video' ? 'Walkthrough' : 'Photo'),
      timestamp: text(record.timestamp, 16) || '0:00',
    });
    if (media.length >= 12) break;
  }
  return media;
}

function parseLineItems(value: unknown): DashboardLineItem[] | null {
  if (!Array.isArray(value)) return null;
  const items: DashboardLineItem[] = [];
  for (const item of value.slice(0, 24)) {
    const record = asRecord(item);
    if (!record) return null;
    const label = text(record.label, 200) || text(record.description, 200);
    if (!label) return null;
    const price = priceOf(record.price);
    if (price === null) return null;
    items.push({
      id: text(record.id, 40) || `li_${items.length + 1}`,
      label,
      description: text(record.description, 500) || text(record.detail, 500),
      price,
    });
  }
  return items;
}

function transcriptText(value: unknown): string {
  if (typeof value === 'string') return longText(value, 20_000);
  if (!Array.isArray(value)) return '';
  const lines: string[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.text !== 'string') continue;
    const who = record.role === 'assistant' ? 'Assistant' : 'Homeowner';
    const line = text(record.text, 2000);
    if (line) lines.push(`${who}: ${line}`);
  }
  return lines.join('\n').slice(0, 20_000);
}

function normalizeBody(
  body: Record<string, unknown>,
  identity: { id: string; createdAt: string; sessionId: string; intakeId: string },
): StoredEstimate {
  const lineItems = parseLineItems(body.lineItems) ?? parseLineItems(body.lines) ?? [];
  const explicitTotal = priceOf(body.total);
  const total = explicitTotal === null ? lineItems.reduce((sum, item) => sum + item.price, 0) : explicitTotal;
  const status = isStatus(body.status) ? body.status : 'pending_approval';
  const createdAt = identity.createdAt || new Date().toISOString();
  const scopeOfWork = strings(body.scopeOfWork, 24, 500);
  return {
    id: identity.id,
    createdAt,
    source: 'visual-intake-demo',
    status,
    ownerId: normalizeOwnerId(body.ownerId),
    trade: text(body.trade, 40) || 'Home Services',
    customerName: text(body.customerName, 120) || text(body.name, 120),
    phone: text(body.phone, 40) || text(body.customerPhone, 40),
    email: text(body.email, 160),
    address: text(body.address, 200),
    equipment: text(body.equipment, 200),
    issueTitle: text(body.issueTitle, 200) || text(body.issue, 200),
    issueSummary: text(body.issueSummary, 2000) || text(body.summary, 2000),
    urgency: (text(body.urgency, 24) || 'STANDARD').toUpperCase(),
    transcript: transcriptText(body.transcript),
    media: parseMedia(body.media),
    scopeOfWork: scopeOfWork.length ? scopeOfWork : strings(body.scope, 24, 500),
    lineItems,
    total,
    ownerNote: text(body.ownerNote, 2000) || text(body.note, 2000),
    approvedAt: status === 'approved' ? (typeof body.approvedAt === 'string' && body.approvedAt ? body.approvedAt : new Date().toISOString()) : null,
    sessionId: identity.sessionId,
    intakeId: identity.intakeId,
  };
}

function listNewest(ownerId = DEFAULT_OWNER_ID): DashboardEstimate[] {
  const owner = normalizeOwnerId(ownerId);
  return load()
    .filter((item) => ownerOf(item) === owner)
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .map(publicEstimate);
}

export function requestedOwnerId(body: unknown, queryOwner: unknown): string {
  const record = asRecord(body) ?? {};
  const fromBody = typeof record.ownerId === 'string' ? record.ownerId : '';
  const fromQuery = typeof queryOwner === 'string' ? queryOwner : '';
  return normalizeOwnerId(fromBody.trim() ? fromBody : fromQuery);
}

function requestOrigin(req: Request): string {
  return typeof req.headers.origin === 'string' ? req.headers.origin : '';
}

function estimateMode(body: unknown): string | null {
  const record = asRecord(body);
  if (!record) return null;
  if (typeof record.mode === 'string' && record.mode.trim()) return modeFromTradeLabel(record.mode);
  if (typeof record.trade === 'string' && record.trade.trim()) return modeFromTradeLabel(record.trade);
  return null;
}

function findByLink(sessionId: string, intakeId: string): StoredEstimate | undefined {
  if (!sessionId && !intakeId) return undefined;
  return load().find((item) => {
    if (sessionId && (item.sessionId === sessionId || item.intakeId === sessionId)) return true;
    if (intakeId && (item.intakeId === intakeId || item.sessionId === intakeId)) return true;
    return false;
  });
}

export function saveDashboardEstimate(body: unknown): { created: boolean; estimate: DashboardEstimate } {
  const record = asRecord(body) ?? {};
  const sessionId = text(record.sessionId, 80);
  const intakeId = text(record.intakeId, 80);
  const existing = findByLink(sessionId, intakeId);
  const fresh = normalizeBody(record, {
    id: existing?.id || newId(),
    createdAt: existing?.createdAt || '',
    sessionId: sessionId || existing?.sessionId || '',
    intakeId: intakeId || existing?.intakeId || '',
  });
  const rows = load();
  if (!existing) {
    rows.unshift(fresh);
    memory = rows;
    persist();
    logInfo(`dashboard estimate created ${fresh.id}`);
    return { created: true, estimate: publicEstimate(fresh) };
  }
  const reviewed = existing.status !== 'pending_approval';
  const sentLines = record.lineItems !== undefined || record.lines !== undefined;
  const sentTotal = record.total !== undefined && priceOf(record.total) !== null;
  const sentMedia = record.media !== undefined;
  const sentScope = record.scopeOfWork !== undefined || record.scope !== undefined;
  const sentTranscript = record.transcript !== undefined;
  const sentStatus = isStatus(record.status);
  const keep = (incoming: string, previous: string) => incoming || previous;
  const next: StoredEstimate = {
    ...existing,
    id: existing.id,
    createdAt: existing.createdAt,
    source: 'visual-intake-demo',
    sessionId: fresh.sessionId || existing.sessionId,
    intakeId: fresh.intakeId || existing.intakeId,
    ownerId: ownerOf(existing),
    trade: typeof record.trade === 'string' && fresh.trade ? fresh.trade : existing.trade,
    customerName: keep(fresh.customerName, existing.customerName),
    phone: keep(fresh.phone, existing.phone),
    email: keep(fresh.email, existing.email),
    address: keep(fresh.address, existing.address),
    equipment: keep(fresh.equipment, existing.equipment),
    issueTitle: keep(fresh.issueTitle, existing.issueTitle),
    issueSummary: keep(fresh.issueSummary, existing.issueSummary),
    urgency: typeof record.urgency === 'string' && fresh.urgency ? fresh.urgency : existing.urgency,
    transcript: sentTranscript && fresh.transcript ? fresh.transcript : existing.transcript,
    media: sentMedia ? fresh.media : existing.media,
    scopeOfWork: sentScope ? fresh.scopeOfWork : existing.scopeOfWork,
    ownerNote: fresh.ownerNote || existing.ownerNote,
    status: reviewed || !sentStatus ? existing.status : fresh.status,
    approvedAt: reviewed || !sentStatus ? existing.approvedAt : fresh.status === 'approved' ? fresh.approvedAt : null,
    lineItems: reviewed || !sentLines ? existing.lineItems : fresh.lineItems,
    total: reviewed ? existing.total : sentTotal ? fresh.total : sentLines ? fresh.lineItems.reduce((sum, item) => sum + item.price, 0) : existing.total,
  };
  memory = rows.map((item) => (item.id === existing.id ? next : item));
  persist();
  logInfo(`dashboard estimate updated ${next.id}`);
  return { created: false, estimate: publicEstimate(next) };
}

export function patchDashboardEstimate(id: string, body: unknown): { ok: true; estimate: DashboardEstimate } | { ok: false; status: number; error: string } {
  const safeId = text(id, 80);
  const existing = load().find((item) => item.id === safeId);
  if (!existing) return { ok: false, status: 404, error: 'Estimate not found.' };
  const record = asRecord(body);
  if (!record) return { ok: false, status: 400, error: 'Missing estimate updates.' };
  if (record.status !== undefined && !isStatus(record.status)) {
    return { ok: false, status: 400, error: 'Status must be pending_approval, approved, or hold.' };
  }
  let lineItems = existing.lineItems;
  if (record.lineItems !== undefined) {
    const parsed = parseLineItems(record.lineItems);
    if (!parsed) return { ok: false, status: 400, error: 'Line items need a label and a price.' };
    lineItems = parsed;
  }
  let total = existing.total;
  if (record.total !== undefined) {
    const parsed = priceOf(record.total);
    if (parsed === null) return { ok: false, status: 400, error: 'Total must be a number.' };
    total = parsed;
  } else if (record.lineItems !== undefined) {
    total = lineItems.reduce((sum, item) => sum + item.price, 0);
  }
  const status = isStatus(record.status) ? record.status : existing.status;
  const ownerNote = typeof record.ownerNote === 'string' ? text(record.ownerNote, 2000) : existing.ownerNote;
  const approvedAt = status === 'approved' ? (existing.status === 'approved' && existing.approvedAt ? existing.approvedAt : new Date().toISOString()) : null;
  const next: StoredEstimate = { ...existing, status, lineItems, total, ownerNote, approvedAt };
  memory = load().map((item) => (item.id === existing.id ? next : item));
  persist();
  if (status === 'approved' && existing.status !== 'approved') void notifyApproved(publicEstimate(next));
  return { ok: true, estimate: publicEstimate(next) };
}

export function clearDashboardEstimates(ownerId = DEFAULT_OWNER_ID): void {
  const owner = normalizeOwnerId(ownerId);
  memory = load().filter((item) => ownerOf(item) !== owner);
  persist();
  logInfo(`dashboard estimates cleared for ${owner}`);
}

async function notifyApproved(estimate: DashboardEstimate): Promise<void> {
  try {
    const config = deliveryConfig();
    if (!config.twilio && !config.smtp && !config.webhook) return;
    await deliverQuote({
      toPhone: estimate.phone,
      toEmail: estimate.email,
      smsBody: `Your ${estimate.trade} estimate was approved. Total $${estimate.total}.`,
      emailSubject: `Your ${estimate.trade} estimate was approved`,
      emailBody: `${estimate.customerName || 'Hello'}, your estimate for ${estimate.issueTitle || estimate.trade} was approved. Total $${estimate.total}.`,
      payload: { id: estimate.id, status: 'approved', total: estimate.total, source: estimate.source },
    });
  } catch {
    /* Approval is already stored. A missing mailbox or SMS sender must not undo it. */
  }
}

function emailIn(values: string[]): string {
  const match = values.join('\n').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].slice(0, 160) : '';
}

function equipmentFrom(brief: VisualBrief): string {
  const fields = brief.fields || {};
  const parts = [
    fields['Pre-call: System type'],
    fields['Pre-call: Brand and about how old'],
    fields['Pre-call: Vehicle (year, make, model)'],
    fields['Pre-call: What fixture'],
    fields['Pre-call: Appliance'],
    fields['Pre-call: Brand and model if you can see it'],
    fields['Pre-call: What is affected'],
    fields.equipmentType,
    fields.model,
  ].map((item) => (item || '').trim()).filter(Boolean);
  return [...new Set(parts)].join(' · ').slice(0, 200);
}

function lineItemsFromQuote(quote: JobQuote): { lineItems: DashboardLineItem[]; total: number } {
  const priced = quote.priced;
  const credited = Boolean(priced?.creditDiagnosticFee) && (priced?.creditLowCents ?? 0) > 0;
  const lines = priced?.lines ?? [];
  const base = lines.filter((line) => line.scenario !== 'contingent');
  const paying = base.filter((line) => !(credited && line.creditsTowardRepair));
  const chosen = (paying.length ? paying : base).filter((line) => (line.lowCents || 0) > 0 || (line.highCents || 0) > 0);
  const lineItems: DashboardLineItem[] = chosen.slice(0, 23).map((line, index) => ({
    id: `li_${index + 1}`,
    label: (line.description || line.code || 'Line').slice(0, 200),
    description: (line.notes || line.kind || '').slice(0, 500),
    price: Math.max(0, Math.round((line.lowCents || 0) / 100)),
  }));
  const tax = Math.max(0, Math.round((priced?.taxLowCents || 0) / 100));
  if (tax > 0 && lineItems.length < 24) {
    lineItems.push({ id: `li_${lineItems.length + 1}`, label: 'Tax', description: 'Sales tax', price: tax });
  }
  return { lineItems, total: lineItems.reduce((sum, item) => sum + item.price, 0) };
}

function mediaFromBrief(brief: VisualBrief): DashboardMedia[] {
  const media: DashboardMedia[] = [];
  for (const shot of brief.snapshots || []) {
    if (!shot?.url) continue;
    const at = typeof shot.capturedAt === 'number' ? shot.capturedAt - brief.createdAt : 0;
    media.push({
      type: 'image',
      url: absoluteUrl(shot.url),
      label: (shot.label || 'Photo').slice(0, 120),
      timestamp: clock(at),
    });
    if (media.length >= 11) break;
  }
  if (brief.hasRecording && brief.recordingUrl) {
    media.push({ type: 'video', url: absoluteUrl(brief.recordingUrl), label: 'Walkthrough', timestamp: '0:00' });
  }
  return media;
}

/** Upsert the free estimate for a real homeowner brief. Sample seeds are ignored. Never throws. */
export function publishBriefEstimate(brief: VisualBrief, ownerId?: string): DashboardEstimate | null {
  try {
    if (!brief?.quote || brief.source === 'sample') return null;
    const quote = brief.quote;
    const priced = lineItemsFromQuote(quote);
    const scope = quote.scope?.procedure?.length ? quote.scope.procedure : quote.scope?.jobSummary || [];
    const fieldValues = Object.values(brief.fields || {});
    const transcript = (brief.transcript || [])
      .map((line) => `${line.role === 'assistant' ? 'Assistant' : 'Homeowner'}: ${line.text}`)
      .join('\n');
    const saved = saveDashboardEstimate({
      sessionId: brief.id,
      intakeId: brief.id,
      ownerId: normalizeOwnerId(ownerId),
      trade: TRADE[brief.mode] || MODES[brief.mode]?.label || 'Home Services',
      customerName: brief.customerName || '',
      phone: brief.customerPhone || '',
      email: emailIn([...fieldValues, transcript]),
      address: brief.address || '',
      equipment: equipmentFrom(brief),
      issueTitle: brief.headline || fieldValues.find((item) => item.length > 0) || '',
      issueSummary: brief.summary || '',
      urgency: URGENCY[brief.urgency] || 'STANDARD',
      transcript,
      media: mediaFromBrief(brief),
      scopeOfWork: scope,
      lineItems: priced.lineItems,
      total: priced.total,
      ownerNote: '',
      status: 'pending_approval',
    });
    return saved.estimate;
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard estimate sync failed');
    return null;
  }
}

function queryOwner(value: unknown): string {
  return normalizeOwnerId(typeof value === 'string' ? value : '');
}

export function mountDashboardApi(app: Express): void {
  app.post('/api/dashboard/auth/login', (req, res) => {
    const result = loginOwner(req.body);
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    logInfo('dashboard owner login ok');
    res.status(200).json(result.body);
  });

  app.get('/api/dashboard/auth/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = sessionFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    res.json(ownerProfile(session));
  });

  app.get('/api/dashboard/estimates', (req, res) => {
    const ownerId = queryOwner(req.query.ownerId);
    const guard = authorizeOwner(req, ownerId);
    if (!guard.ok) {
      res.status(guard.status).json({ error: guard.error });
      return;
    }
    res.json({ estimates: listNewest(ownerId) });
  });

  app.post('/api/dashboard/estimates', (req, res) => {
    const origin = requestOrigin(req);
    const locked = tradeModeError(origin, estimateMode(req.body));
    if (locked) {
      res.status(400).json({ error: locked });
      return;
    }
    const ownerId = ownerIdForPost(origin, requestedOwnerId(req.body, req.query.ownerId));
    const record = asRecord(req.body) ?? {};
    const saved = saveDashboardEstimate({ ...record, ownerId });
    res.status(201).json({ estimate: saved.estimate });
  });

  app.patch('/api/dashboard/estimates/:id', (req, res) => {
    const existing = load().find((item) => item.id === text(req.params.id, 80));
    if (existing) {
      const guard = authorizeOwner(req, ownerOf(existing));
      if (!guard.ok) {
        res.status(guard.status).json({ error: guard.error });
        return;
      }
    }
    const result = patchDashboardEstimate(req.params.id, req.body);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ estimate: result.estimate });
  });

  app.delete('/api/dashboard/estimates', (req, res) => {
    const ownerId = queryOwner(req.query.ownerId);
    const guard = authorizeOwner(req, ownerId);
    if (!guard.ok) {
      res.status(guard.status).json({ error: guard.error });
      return;
    }
    clearDashboardEstimates(ownerId);
    res.json({ ok: true, estimates: [] });
  });
}

export function dashboardCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  publicCorsMiddleware(req, res, next);
}
