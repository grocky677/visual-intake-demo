import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type { Express, NextFunction, Request, Response } from 'express';
import type { BookingProposal, EstimateBooking, EstimateNotification } from '../shared/booking';
import type { JobQuote } from '../shared/crm';
import { MODES } from '../shared/modes';
import { cleanEmail } from '../shared/clean';
import { DEFAULT_OWNER_ID, JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID, normalizeOwnerId } from '../shared/ownerId';
import type { Mode, VisualBrief } from '../shared/types';
import { prepareFrames } from '../shared/frameSet';
import { stripPromptLeak } from '../shared/promptLeak';
import { DASHBOARD_ORIGIN, PUBLIC_CORS_HEADERS, applyPublicCors, assignLeadOwner, isAllowedPublicOrigin, isOwnerCredentialOrigin, modeFromTradeLabel, publicCorsMiddleware, publicCorsOrigin, tradeModeError } from './cors';
import { JAYVER_OWNER_NAME, JOHNPAUL_OWNER_NAME, loginOwner, logoutOwner, ownerFromRequest, ownerProfile, ownerSessionCsrfMiddleware, sessionFromRequest } from './dashboardAuth';
import { FORM_TOKEN_MIN_AGE_MS, issueFormToken, verifyFormToken } from './formToken';
import { rateLimit } from './limit';
import { recordSecurityAudit } from './auditLog';
import { dashboardEstimateBody, mediaJsonBody, parsePublic, publicError } from './publicSchema';
import { isPlatformOwnerId, ownerAssignedTrade, UNASSIGNED_OWNER_ID } from './ownerRegistry';
import { isProduction } from './production';
import {
  chaptersFor,
  decodeDataUrl,
  frameFile,
  looksLikeJpeg,
  parseMultipart,
  publicBaseFor,
  readMediaToken,
  sendFrame,
  sendVideo,
  signMediaToken,
  verifyMediaToken,
  videoFile,
  videoMetaForFile,
  writeFrameFiles,
  writeVideoFile,
  type StoredFrame,
} from './estimateMedia';
import { bookingPageUrl, ensurePendingBooking, reviseOwnerBooking } from './bookingLink';
import { queueRemoteEstimates, readLocalEstimates, readRemoteEstimates, writeEstimateBackup, writeLocalEstimates } from './estimateDb';
import { logError, logInfo, logWarn } from './log';
import { deterministicOverview, generateOverview, looksLikeKeywordSoup, type CallOverview, type OverviewInput } from './overview';
import { queueOwnerLeadAlert } from './ownerLeadAlert';
import { sendInspectionInviteNotice, sendQuoteApprovalNotice, type QuoteNotification } from './quoteNotifications';

/** Jet Owner Dashboard reads this store cross-origin. */
export { DASHBOARD_ORIGIN };

const DEFAULT_FILE = '/tmp/jet-dashboard-estimates.json';

export type DashboardStatus = 'pending_approval' | 'pending' | 'approved' | 'hold' | 'booked' | 'declined' | 'completed';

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
  /** Same value as phone. Stored so the dashboard can read either name. */
  customerPhone: string;
  email: string;
  /** Same value as email. Stored so the dashboard can read either name. */
  customerEmail: string;
  businessName: string;
  quoteLow: number | null;
  quoteHigh: number | null;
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
  /** Same value as ownerNote. */
  ownerNotes: string;
  approvedAt: string | null;
  deletedAt: string | null;
  archivedAt: string | null;
  archiveReason: 'retention' | null;
  restoredAt: string | null;
  /** Null until the owner approves, holds for more info, or asks to send the booking email. `url` is the customer booking link. */
  booking: (EstimateBooking & { url: string }) | null;
  notifications: EstimateNotification[];
};

export type StoredEstimate = Omit<DashboardEstimate, 'booking'> & {
  sessionId: string;
  intakeId: string;
  videoExt?: string;
  videoMimeType?: string;
  videoDurationSec?: number;
  hasAudio?: boolean;
  frames?: StoredFrame[];
  overview?: CallOverview | null;
  analysisPending?: boolean;
  booking: EstimateBooking | null;
  notifications: EstimateNotification[];
  uploadTokenHash: string;
  notifiedAt: string | null;
  textConsent: boolean;
  textConsentText: string;
  textConsentAt: string | null;
  recordingConsent: boolean;
};

const TRADE: Record<Mode, string> = {
  hvac: 'HVAC',
  plumbing: 'Plumbing',
  roofing: 'Roofing',
  'auto-body': 'Auto Body',
  electrical: 'Electrical',
  'appliance-repair': 'Appliance Repair',
  fence: 'Fence & Gate Pros',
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
  res.setHeader('Access-Control-Allow-Headers', PUBLIC_CORS_HEADERS);
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (origin && isOwnerCredentialOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    return;
  }
  res.removeHeader('Access-Control-Allow-Credentials');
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

function canonicalStatus(value: unknown): DashboardStatus | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'finished' || key === 'complete' || key === 'done') return 'completed';
  if (key === 'rejected') return 'declined';
  if (
    key === 'pending_approval'
    || key === 'pending'
    || key === 'approved'
    || key === 'hold'
    || key === 'booked'
    || key === 'declined'
    || key === 'completed'
  ) return key;
  return null;
}

function optionalDollars(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  return priceOf(value);
}

function priceOf(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(1_000_000, Math.round(number)));
}

function newId(): string {
  return `est_${randomUUID()}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function issueUploadToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString('base64url');
  return { token, hash: sha256(token) };
}

export function uploadTokenMatches(hash: string, presented: string): boolean {
  if (!hash || !presented) return false;
  const digest = sha256(presented);
  const left = Buffer.from(hash);
  const right = Buffer.from(digest);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function isInactiveEstimate(row: { deletedAt?: string | null; archivedAt?: string | null }): boolean {
  return Boolean(row.deletedAt || row.archivedAt);
}

function ownerOf(row: { ownerId?: string }): string {
  return normalizeOwnerId(row.ownerId);
}

/** Regular owners stay on their one trade. The platform owner may inspect every trade on their slice. */
export function ownerCanSeeTrade(ownerId: string, trade: string): boolean {
  if (isPlatformOwnerId(ownerId)) return true;
  const assigned = ownerAssignedTrade(ownerId);
  if (!assigned) return true;
  const mode = modeFromTradeLabel(trade);
  return mode === assigned || trade.trim().toLowerCase() === assigned;
}

function ownerCanAccess(ownerId: string, row: StoredEstimate): boolean {
  return ownerOf(row) === normalizeOwnerId(ownerId) && ownerCanSeeTrade(ownerId, row.trade);
}

function displayBusinessName(row: { ownerId?: string; businessName?: string; trade?: string }): string {
  const stored = text(row.businessName, 80);
  if (stored) return stored;
  const owner = ownerOf(row);
  if (owner === JAYVER_OWNER_ID) return JAYVER_OWNER_NAME;
  if (owner === JOHNPAUL_OWNER_ID) return JOHNPAUL_OWNER_NAME;
  const fromEnv = text(process.env.BUSINESS_NAME, 80);
  if (fromEnv) return fromEnv;
  return text(row.trade, 40) || 'Your service company';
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
    customerPhone: row.customerPhone || row.phone,
    email: row.email,
    customerEmail: row.customerEmail || row.email,
    businessName: displayBusinessName(row),
    quoteLow: row.quoteLow ?? null,
    quoteHigh: row.quoteHigh ?? null,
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
    ownerNotes: row.ownerNotes || row.ownerNote,
    approvedAt: row.approvedAt,
    deletedAt: row.deletedAt,
    archivedAt: row.archivedAt,
    archiveReason: row.archiveReason,
    restoredAt: row.restoredAt,
    booking: presentedBooking(row),
    notifications: row.notifications || [],
  };
}

function presentedBooking(row: StoredEstimate): (EstimateBooking & { url: string }) | null {
  if (!row.booking?.token) return null;
  return { ...row.booking, url: bookingPageUrl(ownerOf(row), row.trade, row.booking.token) };
}

function readProposal(value: unknown): BookingProposal | null {
  const record = asRecord(value);
  if (!record) return null;
  const startAt = typeof record.startAt === 'string' ? record.startAt.slice(0, 40) : '';
  const endAt = typeof record.endAt === 'string' ? record.endAt.slice(0, 40) : '';
  const proposedAt = typeof record.proposedAt === 'string' ? record.proposedAt.slice(0, 40) : '';
  if (!startAt || !endAt || !proposedAt) return null;
  return { startAt, endAt, note: text(record.note, 500), proposedAt };
}

function isoField(value: unknown): string | null {
  return typeof value === 'string' && value ? value.slice(0, 40) : null;
}

function readBooking(value: unknown): EstimateBooking | null {
  const record = asRecord(value);
  if (!record || typeof record.token !== 'string' || record.token.length < 32) return null;
  const status = record.status === 'booked' || record.status === 'cancelled' || record.status === 'requested' || record.status === 'proposed'
    ? record.status
    : 'pending';
  const window = record.window === 'morning' || record.window === 'afternoon' || record.window === 'evening' ? record.window : '';
  const history: EstimateBooking['history'] = [];
  if (Array.isArray(record.history)) {
    for (const item of record.history) {
      const entry = asRecord(item);
      if (!entry) continue;
      const entryWindow = entry.window === 'morning' || entry.window === 'afternoon' || entry.window === 'evening' ? entry.window : '';
      const entryStart = typeof entry.startAt === 'string' ? entry.startAt.slice(0, 40) : '';
      if (!entryWindow && !entryStart) continue;
      if (typeof entry.date !== 'string' || typeof entry.bookedAt !== 'string') continue;
      history.push({
        date: entry.date.slice(0, 10),
        window: entryWindow,
        notes: text(entry.notes, 500),
        bookedAt: entry.bookedAt.slice(0, 40),
        ...(entryStart ? { startAt: entryStart } : {}),
        ...(typeof entry.endAt === 'string' && entry.endAt ? { endAt: entry.endAt.slice(0, 40) } : {}),
      });
      if (history.length >= 12) break;
    }
  }
  return {
    token: record.token.slice(0, 200),
    status,
    createdAt: typeof record.createdAt === 'string' && record.createdAt ? record.createdAt.slice(0, 40) : new Date().toISOString(),
    date: typeof record.date === 'string' ? record.date.slice(0, 10) : '',
    window,
    notes: typeof record.notes === 'string' ? record.notes.replace(/\u0000/g, '').slice(0, 500) : '',
    bookedAt: typeof record.bookedAt === 'string' && record.bookedAt ? record.bookedAt.slice(0, 40) : null,
    cancelledAt: typeof record.cancelledAt === 'string' && record.cancelledAt ? record.cancelledAt.slice(0, 40) : null,
    history,
    ...(typeof record.startAt === 'string' && record.startAt ? { startAt: record.startAt.slice(0, 40) } : {}),
    ...(typeof record.endAt === 'string' && record.endAt ? { endAt: record.endAt.slice(0, 40) } : {}),
    ...(typeof record.icsUid === 'string' && record.icsUid ? { icsUid: record.icsUid.slice(0, 200) } : {}),
    ...(typeof record.icsSequence === 'number' && Number.isFinite(record.icsSequence) ? { icsSequence: Math.max(0, Math.floor(record.icsSequence)) } : {}),
    ...(isoField(record.requestedAt) ? { requestedAt: isoField(record.requestedAt) } : {}),
    ...(isoField(record.decidedAt) ? { decidedAt: isoField(record.decidedAt) } : {}),
    ...(isoField(record.approvedAt) ? { approvedAt: isoField(record.approvedAt) } : {}),
    ...(isoField(record.previousStartAt) ? { previousStartAt: isoField(record.previousStartAt) } : {}),
    ...(readProposal(record.proposal) ? { proposal: readProposal(record.proposal) } : {}),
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
  if (isProduction()) return 'https://visual-intake-demo.onrender.com';
  return '';
}

function absoluteUrl(url: string): string {
  if (!url || /^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  const base = publicBase();
  if (!base) return url;
  return base + (url.startsWith('/') ? url : `/${url}`);
}

function rowsFromPayloads(payloads: unknown[]): StoredEstimate[] {
  return payloads.flatMap((item) => {
    const row = readStored(item);
    return row ? [row] : [];
  });
}

function load(): StoredEstimate[] {
  if (memory) return memory;
  memory = [];
  if (process.env.DATABASE_URL?.trim()) return memory;
  try {
    memory = rowsFromPayloads(readLocalEstimates());
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard estimates could not be read');
    memory = [];
  }
  return memory;
}

/** Reload leads from SQLite, or from Postgres when DATABASE_URL is set. */
export async function hydrateEstimates(): Promise<void> {
  if (process.env.DATABASE_URL?.trim()) {
    try {
      memory = rowsFromPayloads(await readRemoteEstimates());
    } catch (error) {
      logError(error instanceof Error ? error.message : 'dashboard estimates could not be read');
      memory = memory || [];
    }
    return;
  }
  memory = null;
  load();
}

function persist(): void {
  const rows = memory === null ? load() : memory;
  try {
    if (process.env.DATABASE_URL?.trim()) queueRemoteEstimates(rows);
    else writeLocalEstimates(rows);
    writeEstimateBackup(rows);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard estimates could not be written');
  }
}

function finiteNumber(value: unknown): number {
  const number = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(number) ? number : 0;
}

function readFrames(value: unknown): StoredFrame[] {
  if (!Array.isArray(value)) return [];
  const frames: StoredFrame[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.id !== 'string' || !/^frame-\d+$/.test(record.id)) continue;
    frames.push({
      id: record.id,
      label: text(record.label, 80) || 'Photo',
      timestampSec: Math.max(0, Math.round(finiteNumber(record.timestampSec))),
    });
    if (frames.length >= 12) break;
  }
  return frames;
}

function readChannel(value: unknown): QuoteNotification['sms'] {
  const record = asRecord(value) ?? {};
  const status = record.status === 'sent' || record.status === 'skipped' || record.status === 'not_configured' || record.status === 'failed'
    ? record.status
    : 'failed';
  const channel: QuoteNotification['sms'] = { to: text(record.to, 160), status };
  if (typeof record.providerId === 'string' && record.providerId.trim()) channel.providerId = text(record.providerId, 120);
  if (typeof record.error === 'string' && record.error.trim()) channel.error = text(record.error, 500);
  return channel;
}

function readNotifications(value: unknown): QuoteNotification[] {
  if (!Array.isArray(value)) return [];
  const out: QuoteNotification[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const kind = record.event === 'booking_confirmed' || record.type === 'booking_confirmed'
      ? 'booking_confirmed'
      : record.event === 'inspection_invite' || record.type === 'inspection_invite'
        ? 'inspection_invite'
        : record.event === 'quote_approved' || record.type === 'quote_approved'
          ? 'quote_approved'
          : '';
    if (!kind) continue;
    const at = text(record.at, 40) || text(record.sentAt, 40) || new Date(0).toISOString();
    // Older booking-branch rows stored a flat { channel, to, result }; lift them into email + sms.
    const legacyStatus = record.result === 'sent' ? 'sent' : record.result === 'error' ? 'failed' : 'skipped';
    const email = asRecord(record.email) ? readChannel(record.email) : { to: text(record.to, 160), status: legacyStatus as 'sent' | 'failed' | 'skipped' };
    const sms = asRecord(record.sms) ? readChannel(record.sms) : { to: '', status: 'skipped' as const };
    const result = email.status === 'sent' ? 'sent' : email.status === 'failed' ? 'error' : 'skipped';
    const bookingUrl = text(record.bookingUrl, 400);
    out.push({
      id: text(record.id, 80) || `ntf_${at}`,
      type: kind,
      event: kind,
      at,
      sentAt: at,
      businessName: text(record.businessName, 80),
      subject: text(record.subject, 200),
      message: longText(record.message, 4000),
      sms,
      email,
      channel: 'email',
      to: email.to,
      result,
      ...(bookingUrl ? { bookingUrl } : {}),
    });
    if (out.length >= 40) break;
  }
  return out.slice(-40);
}

function readOverview(value: unknown): CallOverview | null {
  const record = asRecord(value);
  if (!record || typeof record.headline !== 'string' || typeof record.problemSummary !== 'string') return null;
  return {
    headline: text(record.headline, 160),
    problemSummary: text(record.problemSummary, 600),
    affectedAreas: strings(record.affectedAreas, 6, 80),
    keyFindings: strings(record.keyFindings, 6, 240),
    recommendedAction: text(record.recommendedAction, 240),
    vehicleOrEquipment: text(record.vehicleOrEquipment, 140),
    transcriptSummary: text(record.transcriptSummary, 320),
    source: record.source === 'openai' ? 'openai' : 'deterministic',
  };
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
  return {
    ...normalized,
    videoExt: text(record.videoExt, 8),
    videoMimeType: text(record.videoMimeType, 80),
    videoDurationSec: Math.max(0, Math.round(finiteNumber(record.videoDurationSec))),
    hasAudio: record.hasAudio === true,
    frames: readFrames(record.frames),
    overview: readOverview(record.overview),
    analysisPending: record.analysisPending === true,
    booking: readBooking(record.booking),
    notifications: readNotifications(record.notifications),
    deletedAt: normalized.deletedAt,
    archivedAt: normalized.archivedAt,
    archiveReason: normalized.archiveReason,
    restoredAt: normalized.restoredAt,
    uploadTokenHash: normalized.uploadTokenHash,
    notifiedAt: normalized.notifiedAt,
    textConsent: normalized.textConsent,
    textConsentText: normalized.textConsentText,
    textConsentAt: normalized.textConsentAt,
    recordingConsent: normalized.recordingConsent,
  };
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
    if (!url || url.startsWith('data:')) continue;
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
  if (typeof value === 'string') return stripPromptLeak(longText(value, 20_000)).slice(0, 20_000);
  if (!Array.isArray(value)) return '';
  const lines: string[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.text !== 'string') continue;
    const who = record.role === 'assistant' ? 'Assistant' : 'Homeowner';
    const line = stripPromptLeak(text(record.text, 2000));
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
  const status = canonicalStatus(body.status) ?? 'pending_approval';
  const createdAt = identity.createdAt || new Date().toISOString();
  const scopeOfWork = strings(body.scopeOfWork, 24, 500);
  const phone = text(body.phone, 40) || text(body.customerPhone, 40);
  const email = cleanEmail(text(body.email, 160) || text(body.customerEmail, 160));
  const ownerNote = text(body.ownerNotes, 2000) || text(body.ownerNote, 2000) || text(body.notes, 2000) || text(body.note, 2000);
  return {
    id: identity.id,
    createdAt,
    source: 'visual-intake-demo',
    status,
    ownerId: normalizeOwnerId(body.ownerId),
    trade: text(body.trade, 40) || 'Home Services',
    customerName: text(body.customerName, 120) || text(body.name, 120),
    phone,
    customerPhone: phone,
    email,
    customerEmail: email,
    businessName: text(body.businessName, 80),
    quoteLow: optionalDollars(body.quoteLow),
    quoteHigh: optionalDollars(body.quoteHigh),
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
    ownerNote,
    ownerNotes: ownerNote,
    approvedAt: status === 'approved' || status === 'booked'
      ? (typeof body.approvedAt === 'string' && body.approvedAt ? body.approvedAt : status === 'approved' ? new Date().toISOString() : null)
      : null,
    deletedAt: isoOrNull(body.deletedAt),
    archivedAt: isoOrNull(body.archivedAt),
    archiveReason: body.archiveReason === 'retention' ? 'retention' : null,
    restoredAt: isoOrNull(body.restoredAt),
    sessionId: identity.sessionId,
    intakeId: identity.intakeId,
    booking: null,
    notifications: [],
    uploadTokenHash: text(body.uploadTokenHash, 128),
    notifiedAt: isoOrNull(body.notifiedAt),
    textConsent: body.textConsent === true,
    textConsentText: text(body.textConsentText, 500),
    textConsentAt: isoOrNull(body.textConsentAt),
    recordingConsent: body.recordingConsent === true,
  };
}

function csvCell(value: string): string {
  let cell = value ?? '';
  if (/^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  if (/[",\r\n]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
  return cell;
}

function recordingLinks(rows: StoredEstimate[], req: Request): { estimateId: string; kind: 'video' | 'photo'; url: string; expiresAt: string }[] {
  const links: { estimateId: string; kind: 'video' | 'photo'; url: string; expiresAt: string }[] = [];
  for (const row of rows) {
    const base = publicBaseFor(req);
    const token = signMediaToken(row.id, ownerOf(row));
    const parsed = token ? readMediaToken(token) : null;
    const expiresAt = parsed ? new Date(parsed.exp).toISOString() : '';
    const query = token ? `?t=${encodeURIComponent(token)}` : '';
    if (row.videoExt && videoFile(row.id, row.videoExt)) {
      links.push({
        estimateId: row.id,
        kind: 'video',
        url: `${base}/api/dashboard/media/${encodeURIComponent(row.id)}/video${query}`,
        expiresAt,
      });
    }
    for (const frame of row.frames || []) {
      links.push({
        estimateId: row.id,
        kind: 'photo',
        url: `${base}/api/dashboard/media/${encodeURIComponent(row.id)}/frames/${frame.id}${query}`,
        expiresAt,
      });
    }
  }
  return links;
}

function leadsToCsv(rows: StoredEstimate[], req: Request, withMedia: boolean): string {
  const header = ['id', 'createdAt', 'status', 'trade', 'customerName', 'customerPhone', 'customerEmail', 'address', 'issueSummary', 'total', 'approvedAt', 'deletedAt', 'archivedAt', 'videoUrl', 'photoUrls'];
  const lines = [header.join(',')];
  const media = withMedia ? recordingLinks(rows, req) : [];
  for (const row of rows) {
    const videos = media.filter((item) => item.estimateId === row.id && item.kind === 'video').map((item) => item.url);
    const photos = media.filter((item) => item.estimateId === row.id && item.kind === 'photo').map((item) => item.url);
    const cells = [
      row.id,
      row.createdAt,
      row.status,
      row.trade,
      row.customerName,
      row.customerPhone || row.phone,
      row.customerEmail || row.email,
      row.address,
      row.issueSummary,
      String(row.total),
      row.approvedAt || '',
      row.deletedAt || '',
      row.archivedAt || '',
      videos.join(' '),
      photos.join(' '),
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.slice(0, 40) : null;
}

export type OwnerCrmLead = {
  id: string;
  ownerId: string;
  customerName: string;
  equipment: string;
  trade: string;
  status: DashboardStatus;
  total: number;
  quoteLow: number | null;
  quoteHigh: number | null;
  issueTitle: string;
  issueSummary: string;
  overviewHeadline: string;
  ownerNote: string;
  hasVideo: boolean;
  photoCount: number;
  createdAt: string;
};

export function listOwnerCrm(ownerId = DEFAULT_OWNER_ID): OwnerCrmLead[] {
  return listStored(ownerId).map((row) => ({
    id: row.id,
    ownerId: ownerOf(row),
    customerName: row.customerName,
    equipment: row.equipment || row.overview?.vehicleOrEquipment || '',
    trade: row.trade,
    status: row.status,
    total: row.total,
    quoteLow: row.quoteLow ?? null,
    quoteHigh: row.quoteHigh ?? null,
    issueTitle: row.issueTitle,
    issueSummary: row.issueSummary,
    overviewHeadline: row.overview?.headline || row.issueTitle,
    ownerNote: row.ownerNote,
    hasVideo: Boolean(row.videoExt) || row.media.some((item) => item.type === 'video'),
    photoCount: (row.frames?.length || 0) + row.media.filter((item) => item.type === 'image').length,
    createdAt: row.createdAt,
  }));
}

export function patchOwnerEstimate(
  ownerId: string,
  id: string,
  body: unknown,
): { ok: true; estimate: DashboardEstimate } | { ok: false; status: number; error: string } {
  const owner = normalizeOwnerId(ownerId);
  const existing = findEstimate(id);
  if (!existing || !ownerCanAccess(owner, existing)) return { ok: false, status: 404, error: 'Estimate not found.' };
  return patchDashboardEstimate(id, body);
}

export function listOwnerEstimates(ownerId: string): StoredEstimate[] {
  return listStored(ownerId, 'active');
}

function listStored(ownerId = DEFAULT_OWNER_ID, view: 'active' | 'deleted' = 'active'): StoredEstimate[] {
  const owner = normalizeOwnerId(ownerId);
  return load()
    .filter((item) => ownerOf(item) === owner)
    .filter((item) => ownerCanSeeTrade(owner, item.trade))
    .filter((item) => (view === 'deleted' ? isInactiveEstimate(item) : !isInactiveEstimate(item)))
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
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

export function saveDashboardEstimate(body: unknown, options?: { silent?: boolean }): { created: boolean; estimate: DashboardEstimate } {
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
    if (!options?.silent) queueOwnerLeadAlert(fresh.id);
    return { created: true, estimate: publicEstimate(fresh) };
  }
  const reviewed = existing.status !== 'pending_approval';
  const sentLines = record.lineItems !== undefined || record.lines !== undefined;
  const sentTotal = record.total !== undefined && priceOf(record.total) !== null;
  const sentMedia = record.media !== undefined;
  const sentScope = record.scopeOfWork !== undefined || record.scope !== undefined;
  const sentTranscript = record.transcript !== undefined;
  const sentStatus = canonicalStatus(record.status);
  const sentTitle = record.issueTitle !== undefined || record.issue !== undefined;
  const sentSummary = record.issueSummary !== undefined || record.summary !== undefined || record.issue !== undefined;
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
    customerPhone: keep(fresh.phone, existing.customerPhone || existing.phone),
    email: keep(fresh.email, existing.email),
    customerEmail: keep(fresh.email, existing.customerEmail || existing.email),
    businessName: fresh.businessName || existing.businessName,
    quoteLow: fresh.quoteLow ?? existing.quoteLow ?? null,
    quoteHigh: fresh.quoteHigh ?? existing.quoteHigh ?? null,
    address: keep(fresh.address, existing.address),
    equipment: keep(fresh.equipment, existing.equipment),
    issueTitle: sentTitle && fresh.issueTitle && !looksLikeKeywordSoup(fresh.issueTitle) ? fresh.issueTitle : existing.issueTitle || fresh.issueTitle,
    issueSummary: sentSummary && fresh.issueSummary && !looksLikeKeywordSoup(fresh.issueSummary) ? fresh.issueSummary : existing.issueSummary || fresh.issueSummary,
    urgency: typeof record.urgency === 'string' && fresh.urgency ? fresh.urgency : existing.urgency,
    transcript: sentTranscript && fresh.transcript ? fresh.transcript : existing.transcript,
    media: sentMedia ? fresh.media : existing.media,
    scopeOfWork: sentScope ? fresh.scopeOfWork : existing.scopeOfWork,
    ownerNote: fresh.ownerNote || existing.ownerNote,
    ownerNotes: fresh.ownerNote || existing.ownerNotes || existing.ownerNote,
    uploadTokenHash: fresh.uploadTokenHash || existing.uploadTokenHash,
    textConsent: fresh.textConsent || existing.textConsent,
    textConsentText: fresh.textConsentText || existing.textConsentText,
    textConsentAt: fresh.textConsentAt || existing.textConsentAt,
    recordingConsent: fresh.recordingConsent || existing.recordingConsent,
    status: reviewed || !sentStatus ? existing.status : fresh.status,
    approvedAt: reviewed || !sentStatus ? existing.approvedAt : fresh.status === 'approved' ? fresh.approvedAt : null,
    lineItems: reviewed || !sentLines ? existing.lineItems : fresh.lineItems,
    total: reviewed ? existing.total : sentTotal ? fresh.total : sentLines ? fresh.lineItems.reduce((sum, item) => sum + item.price, 0) : existing.total,
    analysisPending: sentSummary && fresh.issueSummary && !looksLikeKeywordSoup(fresh.issueSummary) ? false : existing.analysisPending,
    booking: existing.booking ?? null,
    notifications: existing.notifications || [],
  };
  memory = rows.map((item) => (item.id === existing.id ? next : item));
  persist();
  logInfo(`dashboard estimate updated ${next.id}`);
  return { created: false, estimate: publicEstimate(next) };
}

export function patchDashboardEstimate(id: string, body: unknown): { ok: true; estimate: DashboardEstimate; notify: boolean } | { ok: false; status: number; error: string } {
  const safeId = text(id, 80);
  const existing = load().find((item) => item.id === safeId);
  if (!existing) return { ok: false, status: 404, error: 'Estimate not found.' };
  if (isInactiveEstimate(existing)) return { ok: false, status: 409, error: 'Recover this lead before editing it.' };
  const record = asRecord(body);
  if (!record) return { ok: false, status: 400, error: 'Missing estimate updates.' };
  const parsedStatus = canonicalStatus(record.status);
  if (typeof record.status === 'string' && record.status.trim().toLowerCase() === 'paid') {
    return { ok: false, status: 400, error: 'Paid status is not accepted from this form.' };
  }
  if (record.status !== undefined && !parsedStatus) {
    return { ok: false, status: 400, error: 'Status must be pending, pending_approval, approved, booked, declined, completed, or hold.' };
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
  let quoteLow = existing.quoteLow ?? null;
  let quoteHigh = existing.quoteHigh ?? null;
  if (record.quoteLow !== undefined) {
    const parsed = optionalDollars(record.quoteLow);
    if (parsed === null && record.quoteLow !== null && record.quoteLow !== '') {
      return { ok: false, status: 400, error: 'Low estimate must be a number.' };
    }
    quoteLow = parsed;
  }
  if (record.quoteHigh !== undefined) {
    const parsed = optionalDollars(record.quoteHigh);
    if (parsed === null && record.quoteHigh !== null && record.quoteHigh !== '') {
      return { ok: false, status: 400, error: 'High estimate must be a number.' };
    }
    quoteHigh = parsed;
  }
  if (typeof quoteLow === 'number' && typeof quoteHigh === 'number' && quoteHigh < quoteLow) {
    return { ok: false, status: 400, error: 'High estimate must be at least the low estimate.' };
  }
  if (record.quoteLow !== undefined && record.total === undefined && typeof quoteLow === 'number') {
    total = quoteLow;
  }
  let status: DashboardStatus = parsedStatus ?? existing.status;
  const noteSource = record.ownerNotes !== undefined ? record.ownerNotes : record.ownerNote !== undefined ? record.ownerNote : record.notes;
  const ownerNote = typeof noteSource === 'string' ? text(noteSource, 2000) : existing.ownerNote;
  let approvedAt = status === 'approved'
    ? (existing.approvedAt && (existing.status === 'approved' || existing.status === 'booked') ? existing.approvedAt : new Date().toISOString())
    : status === 'booked'
      ? (existing.approvedAt || new Date().toISOString())
      : status === 'completed'
        ? existing.approvedAt
        : null;
  const sendNotification = record.sendNotification === true;
  const becameApproved = status === 'approved' && existing.status !== 'approved';
  const notify = becameApproved || sendNotification;
  let booking = existing.booking ?? null;
  if (notify || status === 'hold') booking = ensurePendingBooking(booking);
  if (record.booking !== undefined) {
    const revised = reviseOwnerBooking(booking, record.booking);
    if (!revised.ok) return { ok: false, status: 400, error: revised.error };
    booking = revised.booking;
    if (revised.cancel && record.status === undefined) {
      status = 'approved';
      approvedAt = existing.approvedAt || new Date().toISOString();
    }
    if (revised.schedule && record.status === undefined) {
      status = 'booked';
      approvedAt = existing.approvedAt || new Date().toISOString();
    }
  }
  const next: StoredEstimate = {
    ...existing,
    status,
    lineItems,
    total,
    quoteLow,
    quoteHigh,
    ownerNote,
    ownerNotes: ownerNote,
    approvedAt,
    booking,
    notifications: existing.notifications || [],
  };
  memory = load().map((item) => (item.id === existing.id ? next : item));
  persist();
  return { ok: true, estimate: publicEstimate(next), notify };
}

export function deleteOneEstimate(id: string): { ok: true; id: string; deletedAt: string } | { ok: false; status: number; error: string } {
  const safeId = text(id, 80);
  const rows = load();
  const existing = rows.find((item) => item.id === safeId);
  if (!existing) return { ok: false, status: 404, error: 'Estimate not found.' };
  if (existing.deletedAt) return { ok: true, id: existing.id, deletedAt: existing.deletedAt };
  const deletedAt = new Date().toISOString();
  memory = rows.map((item) => (item.id === existing.id ? { ...item, deletedAt } : item));
  persist();
  logInfo(`dashboard estimate soft-deleted ${existing.id}`);
  return { ok: true, id: existing.id, deletedAt };
}

export function findEstimateByBookingToken(token: string): StoredEstimate | undefined {
  if (!/^[A-Za-z0-9_-]{32,200}$/.test(token)) return undefined;
  return load().find((item) => item.booking?.token === token);
}

export function saveCustomerBooking(
  id: string,
  booking: EstimateBooking,
  contact: { email: string; phone: string },
  notification: EstimateNotification,
): StoredEstimate | null {
  const existing = findEstimate(id);
  if (!existing || isInactiveEstimate(existing)) return null;
  const saved = updateEstimateRecord(id, {
    booking,
    status: 'booked',
    approvedAt: existing.approvedAt || new Date().toISOString(),
    email: existing.email || contact.email,
    phone: existing.phone || contact.phone,
    notifications: [...(existing.notifications || []), notification].slice(-40),
  });
  void import('./followups').then((mod) => mod.onBookingChanged(id)).catch((error) => {
    logError(error instanceof Error ? error.message : 'follow-up schedule failed');
  });
  return saved;
}

/** Saves a requested, proposed, or released hold without a booked notification. */
export async function saveHeldBooking(
  id: string,
  booking: EstimateBooking,
  contact: { email: string; phone: string },
): Promise<StoredEstimate | null> {
  const existing = findEstimate(id);
  if (!existing || isInactiveEstimate(existing)) return null;
  const nextStatus = booking.status === 'booked'
    ? 'booked'
    : existing.status === 'booked'
      ? 'approved'
      : existing.status;
  const saved = updateEstimateRecord(id, {
    booking,
    status: nextStatus,
    approvedAt: existing.approvedAt || (nextStatus === 'booked' || nextStatus === 'approved' ? new Date().toISOString() : existing.approvedAt),
    email: existing.email || contact.email,
    phone: existing.phone || contact.phone,
  });
  if (!saved) return null;
  try {
    const mod = await import('./followups');
    await mod.onBookingChanged(id);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'follow-up schedule failed');
  }
  return findEstimate(id) || saved;
}

export function clearDashboardEstimates(ownerId = DEFAULT_OWNER_ID): number {
  const owner = normalizeOwnerId(ownerId);
  const deletedAt = new Date().toISOString();
  let count = 0;
  memory = load().map((item) => {
    if (ownerOf(item) !== owner || isInactiveEstimate(item)) return item;
    count += 1;
    return { ...item, deletedAt };
  });
  persist();
  logInfo(`dashboard estimates soft-deleted ${count} for ${owner}`);
  return count;
}

export function retentionDays(): number | null {
  if (!Object.prototype.hasOwnProperty.call(process.env, 'RETENTION_DAYS')) return 730;
  const raw = (process.env.RETENTION_DAYS ?? '').trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const days = Number(raw);
  if (!Number.isFinite(days) || days <= 0) return null;
  return days;
}

/** Archives leads older than RETENTION_DAYS. Never deletes rows or media files. */
export function archiveForRetention(now = Date.now()): number {
  const days = retentionDays();
  if (days === null) return 0;
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  const archivedAt = new Date(now).toISOString();
  let count = 0;
  memory = load().map((item) => {
    if (item.archivedAt || item.deletedAt) return item;
    const restored = item.restoredAt ? Date.parse(item.restoredAt) : 0;
    const created = Date.parse(item.createdAt);
    const ageFrom = Math.max(Number.isFinite(created) ? created : 0, Number.isFinite(restored) ? restored : 0);
    if (ageFrom > cutoff) return item;
    count += 1;
    return { ...item, archivedAt, archiveReason: 'retention' as const };
  });
  if (count) {
    persist();
    void recordSecurityAudit({ actor: 'system', action: 'retention_archive', result: 'ok', details: { count } });
  }
  return count;
}

export function recoverEstimate(id: string, ownerId: string): { ok: true; estimate: StoredEstimate } | { ok: false; status: number; error: string } {
  const owner = normalizeOwnerId(ownerId);
  const existing = findEstimate(id);
  if (!existing || !ownerCanAccess(owner, existing)) return { ok: false, status: 404, error: 'Estimate not found.' };
  if (!isInactiveEstimate(existing)) return { ok: false, status: 409, error: 'This lead is not deleted.' };
  const restoredAt = new Date().toISOString();
  const next = updateEstimateRecord(id, { deletedAt: null, archivedAt: null, archiveReason: null, restoredAt });
  if (!next) return { ok: false, status: 404, error: 'Estimate not found.' };
  return { ok: true, estimate: next };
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
    fields['Pre-call: About how old is the roof'],
    fields['Pre-call: Vehicle (year, make, model)'],
    fields['Pre-call: What fixture'],
    fields['Pre-call: Appliance'],
    fields['Pre-call: Brand and model if you can see it'],
    fields['Pre-call: What is affected'],
    fields['Pre-call: Fence material'],
    fields['Pre-call: Height'],
    fields['Pre-call: How big is the run'],
    fields.brand,
    fields.make,
    fields.equipmentType,
    fields.model,
    fields.year,
    fields.age,
  ].map((item) => (item || '').trim()).filter(Boolean);
  return [...new Set(parts)].join(' · ').slice(0, 200);
}

function quoteRangeFromPriced(priced: JobQuote['priced'] | undefined): { low: number | null; high: number | null } {
  if (!priced) return { low: null, high: null };
  if (typeof priced.grandLowCents === 'number' && typeof priced.grandHighCents === 'number') {
    const low = Math.max(0, Math.round(priced.grandLowCents / 100));
    const high = Math.max(low, Math.round(priced.grandHighCents / 100));
    return { low, high };
  }
  const credited = Boolean(priced.creditDiagnosticFee) && (priced.creditLowCents ?? 0) > 0;
  const lines = priced.lines ?? [];
  const base = lines.filter((line) => line.scenario !== 'contingent');
  const paying = base.filter((line) => !(credited && line.creditsTowardRepair));
  const chosen = paying.length ? paying : base;
  if (!chosen.length) return { low: null, high: null };
  const low = Math.max(0, Math.round(chosen.reduce((sum, line) => sum + (line.lowCents || 0), 0) / 100) + Math.round((priced.taxLowCents || 0) / 100));
  const high = Math.max(low, Math.round(chosen.reduce((sum, line) => sum + (line.highCents || line.lowCents || 0), 0) / 100) + Math.round((priced.taxHighCents || priced.taxLowCents || 0) / 100));
  return { low, high };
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

export function findEstimateBySession(sessionId: string): StoredEstimate | undefined {
  const safe = text(sessionId, 80);
  if (!safe) return undefined;
  return findByLink(safe, safe);
}

export function findEstimate(id: string): StoredEstimate | undefined {
  const safe = text(id, 80);
  if (!safe) return undefined;
  return load().find((item) => item.id === safe);
}

export function updateEstimateRecord(id: string, patch: Partial<StoredEstimate>): StoredEstimate | null {
  const safe = text(id, 80);
  const rows = load();
  const existing = rows.find((item) => item.id === safe);
  if (!existing) return null;
  const next: StoredEstimate = { ...existing, ...patch, id: existing.id, ownerId: existing.ownerId, createdAt: existing.createdAt };
  memory = rows.map((item) => (item.id === safe ? next : item));
  persist();
  return next;
}

function overviewInput(row: StoredEstimate, images: { label: string; base64: string }[] = []): OverviewInput {
  const photoLabels = (row.frames || []).map((frame) => frame.label);
  for (const item of row.media) {
    if (item.type === 'image' && item.label) photoLabels.push(item.label);
  }
  return {
    trade: row.trade,
    mode: modeFromTradeLabel(row.trade),
    customerName: row.customerName,
    equipment: row.equipment,
    transcript: row.transcript,
    intakeText: '',
    photoLabels,
    images,
  };
}

function frameImages(row: StoredEstimate): { label: string; base64: string }[] {
  const images: { label: string; base64: string }[] = [];
  for (const frame of (row.frames || []).slice(0, 4)) {
    const file = frameFile(row.id, frame.id);
    if (!file) continue;
    try {
      const bytes = fs.readFileSync(file);
      if (bytes.length > 1_500_000) continue;
      images.push({ label: frame.label, base64: bytes.toString('base64') });
    } catch {
      /* a missing frame does not block the overview */
    }
  }
  return images;
}

function polishStoredOverview(row: StoredEstimate): StoredEstimate {
  if (row.overview?.source === 'openai') return row;
  const overview = deterministicOverview(overviewInput(row));
  const title = !row.issueTitle || looksLikeKeywordSoup(row.issueTitle) ? overview.headline : row.issueTitle;
  const summary = !row.issueSummary || looksLikeKeywordSoup(row.issueSummary) ? overview.problemSummary : row.issueSummary;
  return updateEstimateRecord(row.id, {
    overview,
    issueTitle: title,
    issueSummary: summary,
    analysisPending: Boolean(process.env.OPENAI_API_KEY?.trim()),
  }) || row;
}
export function publishBriefEstimate(brief: VisualBrief, ownerId?: string, options?: { allowUnquoted?: boolean }): DashboardEstimate | null {
  try {
    if (!brief || brief.source === 'sample') return null;
    if (!brief.quote && !options?.allowUnquoted) return null;
    const quote = brief.quote;
    const priced = quote ? lineItemsFromQuote(quote) : { lineItems: [], total: 0 };
    const scope = quote?.scope?.procedure?.length ? quote.scope.procedure : quote?.scope?.jobSummary || [];
    const fieldValues = Object.values(brief.fields || {});
    const transcript = stripPromptLeak((brief.transcript || [])
      .map((line) => `${line.role === 'assistant' ? 'Assistant' : 'Homeowner'}: ${line.text}`)
      .join('\n'));
    const email = cleanEmail(brief.customerEmail || '') || emailIn([...fieldValues, transcript]);
    const phone = brief.customerPhone || '';
    const range = quoteRangeFromPriced(quote?.priced);
    const grandLow = range.low;
    const grandHigh = range.high;
    const saved = saveDashboardEstimate({
      sessionId: brief.id,
      intakeId: brief.id,
      ownerId: normalizeOwnerId(ownerId),
      trade: TRADE[brief.mode] || MODES[brief.mode]?.label || 'Home Services',
      customerName: brief.customerName || '',
      phone,
      customerPhone: phone,
      email,
      customerEmail: email,
      quoteLow: grandLow,
      quoteHigh: grandHigh,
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
    const row = findEstimate(saved.estimate.id);
    if (row) polishStoredOverview(row);
    return publicEstimate(findEstimate(saved.estimate.id) || row || (saved.estimate as StoredEstimate));
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard estimate sync failed');
    return null;
  }
}

function presentEstimate(row: StoredEstimate, req: Request): Record<string, unknown> {
  const pub = publicEstimate(row);
  const base = publicBaseFor(req);
  const token = signMediaToken(row.id, ownerOf(row));
  const query = token ? `?t=${encodeURIComponent(token)}` : '';
  const videoReady = Boolean(row.videoExt && videoFile(row.id, row.videoExt));
  const videoUrl = videoReady ? `${base}/api/dashboard/media/${encodeURIComponent(row.id)}/video${query}` : '';
  const photos = (row.frames || []).map((frame) => ({
    id: frame.id,
    url: `${base}/api/dashboard/media/${encodeURIComponent(row.id)}/frames/${frame.id}${query}`,
    label: frame.label,
    timestampSec: frame.timestampSec,
  }));
  const duration = row.videoDurationSec || 0;
  const mime = row.videoMimeType || (videoReady ? (row.videoExt === 'mp4' ? 'video/mp4' : 'video/webm') : '');
  const problem = row.overview?.problemSummary || pub.issueSummary;
  return {
    ...pub,
    issueTitle: row.overview && looksLikeKeywordSoup(pub.issueTitle) ? row.overview.headline : pub.issueTitle,
    issueSummary: row.overview && looksLikeKeywordSoup(pub.issueSummary) ? problem : pub.issueSummary,
    issue: problem,
    summary: problem,
    overview: row.overview ?? null,
    videoUrl,
    videoMimeType: mime,
    videoDurationSec: duration,
    hasAudio: row.hasAudio === true,
    photos,
    media: { videoUrl, videoMimeType: mime, videoDurationSec: duration, hasAudio: row.hasAudio === true, photos, chapters: chaptersFor(duration) },
  };
}

function asNumber(value: unknown, fallback = 0): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : fallback;
}

function photosFrom(record: Record<string, unknown>, mode: string): { label: string; token: string; timestampSec: number; bytes: Buffer }[] {
  const value = record.photos ?? record.frames;
  if (!Array.isArray(value)) return [];
  const photos: { label: string; token: string; timestampSec: number; bytes: Buffer }[] = [];
  for (const item of value) {
    const photo = asRecord(item);
    if (!photo) continue;
    const raw = photo.dataUrl ?? photo.base64;
    const bytes = decodeDataUrl(raw, 'image', 2_000_000);
    if (!bytes || !looksLikeJpeg(bytes)) continue;
    photos.push({
      label: text(photo.label, 80) || 'Photo',
      token: bytes.toString('base64'),
      timestampSec: Math.max(0, Math.round(asNumber(photo.timestampSec, photos.length * 4))),
      bytes,
    });
  }
  return prepareFrames(mode, photos);
}

export function ingestEstimateMedia(id: string, body: unknown, query: Request['query'] = {}): StoredEstimate | null {
  const row = findEstimate(id);
  if (!row) return null;
  const record = asRecord(body) ?? {};
  let next = row;
  const videoRaw = record.videoBase64 ?? record.video;
  const videoBytes = typeof videoRaw === 'string' ? decodeDataUrl(videoRaw, 'video', 40_000_000) : null;
  if (videoBytes && videoBytes.length > 32) {
    const mime = text(record.videoMimeType, 80) || text(query.mime, 80) || 'video/webm';
    const written = writeVideoFile(id, videoBytes, mime);
    const duration = Math.max(0, Math.round(asNumber(record.videoDurationSec ?? query.durationSec, 0)));
    const hasAudio = record.hasAudio === true || record.hasAudio === 'true' || query.hasAudio === '1' || query.hasAudio === 'true';
    next = updateEstimateRecord(id, { videoExt: written.ext, videoMimeType: written.mime, videoDurationSec: duration, hasAudio }) || next;
  }
  const photos = photosFrom(record, modeFromTradeLabel(row.trade) || row.trade || 'hvac');
  if (photos.length) {
    const frames = writeFrameFiles(id, photos.map((photo) => ({ label: photo.label, bytes: photo.bytes, timestampSec: photo.timestampSec })));
    next = updateEstimateRecord(id, { frames }) || next;
  }
  return findEstimate(id) || next;
}

export function attachEstimateVideo(id: string, bytes: Buffer, mime: string, durationSec: number, hasAudio: boolean): StoredEstimate | null {
  if (!findEstimate(id) || bytes.length < 32) return null;
  const written = writeVideoFile(id, bytes, mime || 'video/webm');
  return updateEstimateRecord(id, {
    videoExt: written.ext,
    videoMimeType: written.mime,
    videoDurationSec: Math.max(0, Math.round(durationSec)),
    hasAudio,
  });
}

async function finishOverview(id: string): Promise<void> {
  const latest = findEstimate(id);
  if (!latest) return;
  const overview = await generateOverview(overviewInput(latest, frameImages(latest)));
  const after = findEstimate(id);
  if (!after || after.analysisPending === false) return;
  if (overview.source !== 'openai') {
    updateEstimateRecord(id, { analysisPending: false });
    return;
  }
  updateEstimateRecord(id, {
    overview,
    issueTitle: overview.headline,
    issueSummary: overview.problemSummary,
    analysisPending: false,
  });
}

export async function settleOverview(id: string, sync: boolean): Promise<void> {
  const row = findEstimate(id);
  if (!row) return;
  if (row.overview?.source !== 'openai') polishStoredOverview(row);
  const pending = Boolean(process.env.OPENAI_API_KEY?.trim()) && findEstimate(id)?.overview?.source !== 'openai';
  if (!pending) {
    updateEstimateRecord(id, { analysisPending: false });
    return;
  }
  if (sync) {
    await finishOverview(id);
    return;
  }
  void finishOverview(id).catch((error) => logError(error instanceof Error ? error.message : 'overview failed'));
}

function canWriteEstimate(req: Request, row: StoredEstimate): boolean {
  const session = ownerFromRequest(req);
  if (session && session.ownerId === ownerOf(row)) return true;
  const presented = req.get('x-intake-token') || '';
  return uploadTokenMatches(row.uploadTokenHash, presented);
}

function readRawBody(req: Request, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('payload'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function mediaDenied(req: Request, res: Response, row: StoredEstimate): boolean {
  const token = typeof req.query.t === 'string' ? req.query.t : '';
  const parsed = readMediaToken(token);
  if (parsed && parsed.estimateId === row.id && parsed.ownerId !== ownerOf(row)) {
    applyPublicCors(req, res);
    res.status(403).json({ error: 'This recording belongs to another owner.' });
    return true;
  }
  if (!verifyMediaToken(token, row.id, ownerOf(row))) {
    applyPublicCors(req, res);
    res.status(401).json({ error: 'Sign in required.' });
    return true;
  }
  return false;
}

export function mountDashboardApi(app: Express): void {
  app.use('/api/dashboard', ownerSessionCsrfMiddleware);

  app.post('/api/dashboard/auth/login', async (req, res) => {
    const result = await loginOwner(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) {
      if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
      void recordSecurityAudit({ actor: 'public', action: 'owner_login', ip: req.ip, result: 'denied' });
      res.status(result.status).json({ error: result.error });
      return;
    }
    void recordSecurityAudit({ actor: result.body.ownerId, action: 'owner_login', ip: req.ip, result: 'ok' });
    logInfo('dashboard owner login ok');
    res.status(200).json(result.body);
  });

  app.post('/api/dashboard/auth/logout', async (req, res) => {
    const result = await logoutOwner(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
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
    const session = ownerFromRequest(req);
    const admin = res.locals.auth && (res.locals.auth as { role?: string }).role === 'super_admin';
    if (!session && !admin) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const ownerId = session ? session.ownerId : UNASSIGNED_OWNER_ID;
    const view = req.query.view === 'deleted' ? 'deleted' : 'active';
    const tradeQuery = typeof req.query.trade === 'string' ? req.query.trade.trim() : '';
    const tradeMode = tradeQuery ? modeFromTradeLabel(tradeQuery) : null;
    const rows = listStored(ownerId, view).filter((row) => !tradeQuery || (tradeMode !== null && modeFromTradeLabel(row.trade) === tradeMode));
    res.json({ estimates: rows.map((row) => presentEstimate(row, req)) });
  });

  app.get('/api/dashboard/estimates/:id', (req, res) => {
    const session = ownerFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const existing = findEstimate(req.params.id);
    if (!existing || !ownerCanAccess(session.ownerId, existing) || isInactiveEstimate(existing)) {
      res.status(404).json({ error: 'Estimate not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ estimate: presentEstimate(existing, req) });
  });

  app.post('/api/dashboard/estimates', async (req, res) => {
    const origin = requestOrigin(req);
    if (!parsePublic(dashboardEstimateBody, req.body).ok) {
      res.status(400).json(publicError());
      return;
    }
    const locked = tradeModeError(origin, estimateMode(req.body));
    if (locked) {
      res.status(400).json({ error: locked });
      return;
    }
    const record = asRecord(req.body) ?? {};
    if (typeof record.hp_company_site === 'string' && record.hp_company_site.trim()) {
      res.status(201).json({ estimate: { id: newId(), status: 'pending_approval' } });
      return;
    }
    const formToken = typeof record.formToken === 'string' ? record.formToken : '';
    if (!verifyFormToken(formToken, origin)) {
      res.status(400).json({ error: 'Refresh the page and try again.' });
      return;
    }
    const assignment = assignLeadOwner(origin);
    if (assignment.held) logWarn('lead stored as unassigned because this origin has no configured owner');
    const issued = issueUploadToken();
    const saved = saveDashboardEstimate({ ...record, status: 'pending_approval', approvedAt: null, ownerId: assignment.ownerId, uploadTokenHash: issued.hash });
    const storedForMedia = findEstimate(saved.estimate.id);
    const mediaBody = storedForMedia?.recordingConsent ? req.body : { ...record, videoBase64: undefined, video: undefined };
    ingestEstimateMedia(saved.estimate.id, mediaBody, req.query);
    const sync = req.query.syncAnalysis === 'true';
    await settleOverview(saved.estimate.id, sync);
    const { ensureDashboardQuote } = await import('./dashboardQuote');
    await ensureDashboardQuote(saved.estimate.id);
    const row = findEstimate(saved.estimate.id);
    void recordSecurityAudit({ actor: assignment.ownerId, action: 'lead_create', target: saved.estimate.id, ip: req.ip, result: 'ok' });
    res.status(201).json({ estimate: row ? presentEstimate(row, req) : saved.estimate, uploadToken: issued.token });
  });

  app.post('/api/dashboard/estimates/:id/media', async (req, res) => {
    const existing = findEstimate(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Estimate not found.' });
      return;
    }
    if (!canWriteEstimate(req, existing)) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    if (isInactiveEstimate(existing)) {
      res.status(409).json({ error: 'Recover this lead before editing it.' });
      return;
    }
    const type = (req.get('content-type') || '').toLowerCase();
    const videoUpload = type.startsWith('video/') || type.startsWith('application/octet-stream') || type.includes('multipart/form-data');
    if (videoUpload && !existing.recordingConsent) {
      res.status(403).json({ error: 'Recording consent is required.' });
      return;
    }
    try {
      if (type.startsWith('video/') || type.startsWith('application/octet-stream')) {
        const bytes = await readRawBody(req, 50 * 1024 * 1024);
        const duration = asNumber(req.query.durationSec, 0);
        const hasAudio = req.query.hasAudio !== '0' && req.query.hasAudio !== 'false';
        attachEstimateVideo(existing.id, bytes, type.startsWith('video/') ? type.split(';')[0] : 'video/webm', duration, hasAudio);
      } else if (type.includes('multipart/form-data')) {
        const bytes = await readRawBody(req, 50 * 1024 * 1024);
        const parsed = parseMultipart(bytes, type);
        const video = parsed.files.find((file) => file.name === 'video' || file.mime.startsWith('video/'));
        if (video) {
          const duration = asNumber(parsed.fields.videoDurationSec || req.query.durationSec, 0);
          const hasAudio = parsed.fields.hasAudio !== '0' && parsed.fields.hasAudio !== 'false';
          attachEstimateVideo(existing.id, video.data, video.mime || 'video/webm', duration, hasAudio);
        }
        if (parsed.fields.photos) {
          try {
            ingestEstimateMedia(existing.id, { photos: JSON.parse(parsed.fields.photos) }, req.query);
          } catch {
            /* photos field was not JSON */
          }
        }
      } else {
        if ((req.get('content-type') || '').includes('json') && !parsePublic(mediaJsonBody, req.body).ok) {
          res.status(400).json(publicError());
          return;
        }
        ingestEstimateMedia(existing.id, req.body, req.query);
      }
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error && error.status === 413 ? 413 : 400;
      res.status(status).json({ error: status === 413 ? 'Video is too large.' : 'Could not save the call media.' });
      return;
    }
    const row = findEstimate(existing.id);
    res.status(201).json({ estimate: row ? presentEstimate(row, req) : { id: existing.id } });
  });

  app.get('/api/dashboard/media/:estimateId/video', (req, res) => {
    const row = findEstimate(req.params.estimateId);
    if (!row || !row.videoExt) {
      applyPublicCors(req, res);
      res.status(404).json({ error: 'No call video for this estimate.' });
      return;
    }
    if (mediaDenied(req, res, row)) return;
    const file = videoFile(row.id, row.videoExt);
    if (!file) {
      applyPublicCors(req, res);
      res.status(404).json({ error: 'No call video for this estimate.' });
      return;
    }
    const meta = videoMetaForFile(file, row.videoMimeType || 'video/webm');
    sendVideo(req, res, file, meta.mime, meta.filename);
  });

  app.get('/api/dashboard/media/:estimateId/frames/:frameId', (req, res) => {
    const row = findEstimate(req.params.estimateId);
    if (!row) {
      applyPublicCors(req, res);
      res.status(404).json({ error: 'Photo not found.' });
      return;
    }
    if (mediaDenied(req, res, row)) return;
    const file = frameFile(row.id, req.params.frameId);
    if (!file) {
      applyPublicCors(req, res);
      res.status(404).json({ error: 'Photo not found.' });
      return;
    }
    sendFrame(req, res, file);
  });

  app.patch('/api/dashboard/estimates/:id', async (req, res) => {
    const session = ownerFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const existing = load().find((item) => item.id === text(req.params.id, 80));
    if (!existing || !ownerCanAccess(session.ownerId, existing)) {
      res.status(404).json({ error: 'Estimate not found.' });
      return;
    }
    const result = patchDashboardEstimate(req.params.id, req.body);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const record = asRecord(req.body) ?? {};
    const explicitSend = record.sendNotification === true;
    const alreadySent = Boolean(existing.notifiedAt);
    const inspectionAlreadySent = (existing.notifications || []).some((item) => item.event === 'inspection_invite' && item.email.status === 'sent');
    const shouldInspect = result.estimate.status === 'hold' && !inspectionAlreadySent;
    const shouldNotify = !shouldInspect && result.notify && (!alreadySent || explicitSend);
    let notificationResult: QuoteNotification | null = null;
    if (shouldInspect) {
      const current = findEstimate(result.estimate.id);
      if (current && !isInactiveEstimate(current)) {
        try {
          const { reserveOwnerSend } = await import('./sendBudget');
          const allowed = await reserveOwnerSend(session.ownerId);
          if (!allowed) {
            logWarn(`daily send limit reached for ${session.ownerId}`);
          } else {
            const bookingUrl = current.booking?.token ? bookingPageUrl(ownerOf(current), current.trade, current.booking.token) : '';
            notificationResult = await sendInspectionInviteNotice({
              businessName: displayBusinessName(current),
              customerName: current.customerName,
              customerEmail: current.customerEmail || current.email,
              bookingUrl,
              ownerId: session.ownerId,
            });
            const latest = findEstimate(current.id) || current;
            updateEstimateRecord(current.id, {
              notifications: [...(latest.notifications || []), notificationResult].slice(-40),
            });
            logInfo(`inspection invite ${current.id} owner ${session.ownerId} email ${notificationResult.email.status}`);
          }
        } catch (error) {
          logError(error instanceof Error ? error.message : 'inspection invite notice failed');
        }
      }
    } else if (shouldNotify) {
      const current = findEstimate(result.estimate.id);
      if (current && !isInactiveEstimate(current)) {
        try {
          const { reserveOwnerSend } = await import('./sendBudget');
          const allowed = await reserveOwnerSend(session.ownerId);
          if (!allowed) {
            logWarn(`daily send limit reached for ${session.ownerId}`);
          } else {
            const bookingUrl = current.booking?.token ? bookingPageUrl(ownerOf(current), current.trade, current.booking.token) : '';
            notificationResult = await sendQuoteApprovalNotice({
              businessName: displayBusinessName(current),
              customerName: current.customerName,
              customerPhone: current.customerPhone || current.phone,
              customerEmail: current.customerEmail || current.email,
              total: current.total,
              quoteLow: current.quoteLow ?? null,
              quoteHigh: current.quoteHigh ?? null,
              equipment: current.equipment || current.overview?.vehicleOrEquipment || '',
              summary: current.issueSummary || current.overview?.problemSummary || current.issueTitle,
              headline: current.overview?.headline || current.issueTitle,
              allowSms: current.textConsent === true,
              ownerId: session.ownerId,
              ...(bookingUrl ? { bookingUrl } : {}),
            });
            const latest = findEstimate(current.id) || current;
            updateEstimateRecord(current.id, {
              notifiedAt: latest.notifiedAt || new Date().toISOString(),
              notifications: [...(latest.notifications || []), notificationResult].slice(-40),
            });
            if (notificationResult.email.status === 'sent') {
              void import('./followups').then((mod) => mod.scheduleQuoteFollowups(current.id)).catch((error) => {
                logError(error instanceof Error ? error.message : 'follow-up schedule failed');
              });
            }
            logInfo(`quote notice ${current.id} owner ${session.ownerId} email ${notificationResult.email.status}`);
          }
        } catch (error) {
          logError(error instanceof Error ? error.message : 'quote approval notice failed');
        }
      }
    }
    const row = findEstimate(result.estimate.id);
    if (row?.booking?.status === 'cancelled') {
      void import('./appointments').then((mod) => mod.releaseEstimate(row.id)).catch(() => undefined);
      void import('./followups').then((mod) => mod.onBookingChanged(row.id)).catch(() => undefined);
    }
    res.json({ estimate: row ? presentEstimate(row, req) : result.estimate, notificationResult });
  });

  app.delete('/api/dashboard/estimates/:id', (req, res) => {
    const session = ownerFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const existing = load().find((item) => item.id === text(req.params.id, 80));
    if (!existing || !ownerCanAccess(session.ownerId, existing)) {
      res.status(404).json({ error: 'Estimate not found.' });
      return;
    }
    const result = deleteOneEstimate(existing.id);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    // Free any held or booked time and stop reminders for the deleted lead.
    void import('./appointments').then((mod) => mod.releaseEstimate(result.id)).catch(() => undefined);
    void import('./followups').then((mod) => mod.onBookingChanged(result.id)).catch(() => undefined);
    void recordSecurityAudit({ actor: session.ownerId, action: 'lead_delete', target: result.id, ip: req.ip, result: 'ok' });
    res.json({ ok: true, id: result.id, deletedAt: result.deletedAt });
  });

  app.post('/api/dashboard/estimates/:id/recover', (req, res) => {
    const session = ownerFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const result = recoverEstimate(req.params.id, session.ownerId);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    void recordSecurityAudit({ actor: session.ownerId, action: 'lead_recover', target: result.estimate.id, ip: req.ip, result: 'ok' });
    res.json({ estimate: presentEstimate(result.estimate, req) });
  });

  app.get('/api/public/form-token', (req, res) => {
    const origin = requestOrigin(req);
    if (origin && !isAllowedPublicOrigin(origin)) {
      res.status(403).json({ error: 'This site is not allowed.' });
      return;
    }
    const hit = rateLimit(`form-token:${req.ip || 'local'}`, 30, 60_000);
    if (!hit.ok) {
      res.setHeader('Retry-After', String(hit.retryAfter));
      res.status(429).json({ error: 'Too many requests. Try again shortly.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ formToken: issueFormToken(origin), minAgeMs: FORM_TOKEN_MIN_AGE_MS });
  });

  app.get('/api/dashboard/export', (req, res) => {
    const session = ownerFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const hit = rateLimit(`export:${session.ownerId}`, 10, 60 * 60 * 1000);
    if (!hit.ok) {
      res.setHeader('Retry-After', String(hit.retryAfter));
      res.status(429).json({ error: 'Too many exports. Try again shortly.' });
      return;
    }
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const include = typeof req.query.include === 'string' && req.query.include.trim()
      ? req.query.include.split(',').map((part) => part.trim())
      : ['leads', 'recordings'];
    const withDeleted = req.query.deleted === '1';
    const leads = load()
      .filter((row) => ownerCanAccess(session.ownerId, row))
      .filter((row) => withDeleted || !isInactiveEstimate(row))
      .slice(0, 10_000);
    const wantLeads = include.includes('leads');
    const wantRecordings = include.includes('recordings');
    const day = new Date().toISOString().slice(0, 10);
    const filename = `jet-leads-${session.ownerId}-${day}.${format}`;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    void recordSecurityAudit({
      actor: session.ownerId,
      action: 'lead_export',
      ip: req.ip,
      result: 'ok',
      details: { count: leads.length, format },
    });
    if (format === 'csv') {
      res.type('text/csv; charset=utf-8');
      res.send(leadsToCsv(leads, req, wantRecordings));
      return;
    }
    const recordings = wantRecordings ? recordingLinks(leads, req) : [];
    res.json({
      exportedAt: new Date().toISOString(),
      owner: { ownerId: session.ownerId, ownerName: session.ownerName },
      leads: wantLeads ? leads.map((row) => publicEstimate(row)) : [],
      recordings,
      truncated: leads.length === 10_000,
    });
  });

  app.delete('/api/dashboard/estimates', (req, res) => {
    const session = ownerFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const count = clearDashboardEstimates(session.ownerId);
    res.json({ ok: true, count });
  });
}

export function dashboardCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  publicCorsMiddleware(req, res, next);
}
