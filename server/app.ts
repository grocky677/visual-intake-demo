import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { cleanEmail, cleanPersonName, cleanPhone } from '../shared/clean';
import { captureQualityScore, isStage } from '../shared/crm';
import { cleanIntake, intakeFields, intakeSummaryText } from '../shared/intake';
import { isMode, isStatus, isUrgency, type TranscriptLine } from '../shared/types';
import { databaseStatus } from './db';
import { integrationStatus, livekitToken, pullPricebook, pushEstimate, serviceM8WebhookSecret, serviceTitanWebhookSecret, verifyHmac } from './integrations';
import { addNote, bookPublic, crmSummary, decideApproval, editEstimate, ensureQuote, freshActivity, publicQuote, sendCustomerQuote, updateCrm } from './jobs';
import { trackRequest } from './lifecycle';
import { rateLimitTenant, reserveVisitorAi } from './limit';
import { isPublicApi, tenantOf } from './access';
import { logError, logWarn } from './log';
import { mediaDriver, readObject } from './media';
import { findRecording, saveRecording, saveRecordingPart, sendBytes, sendRecording } from './recording';
import { redact } from './redact';
import {
  TURN_DETECTION_LADDER,
  buildRealtimeClientSecret,
  cleanResumeContext,
  resolveRealtimeVoice,
  type TurnDetection,
} from '../shared/prompts';
import { buildLocalBrief } from '../shared/triage';
import { prepareFrames } from '../shared/frameSet';
import { stripPromptLeak } from '../shared/promptLeak';
import { ingestEstimateMedia, publishBriefEstimate, settleOverview } from './dashboardEstimates';
import { applyPublicCors, assignLeadOwner, isAllowedPublicOrigin, modeFitsOrigin } from './cors';
import { isProduction } from './production';
import { mountBookingRoutes } from './bookingRoutes';
import { applyDashboardCors, dashboardCorsMiddleware, mountDashboardApi } from './dashboardEstimates';
import { mountOwnerAiAgent } from './ownerAiAgent';
import { runtimeBusinessName } from './siteConfig';
import { resolveAuth } from './auth';
import { verifyFormToken } from './formToken';
import { securityHeaders } from './securityHeaders';
import { hydrateEstimates } from './dashboardEstimates';
import { ownerFromRequest, ownerSessionMiddleware } from './dashboardAuth';
import { mountAuditViewer } from './auditLog';
import { mountTwilioSms } from './smsOptOut';
import { mountUnsubscribe } from './marketingMail';
import { mountFollowups } from './followups';
import { mountOwnerOffice } from './ownerOffice';
import { briefBody, parsePublic, publicBookBody, publicError, realtimeBody } from './publicSchema';
import { demoSlugForMode } from '../shared/tenant';
import { recordingDecision } from '../shared/recordingConsent';
import { emitTenantEvent } from './hooks';
import { REALTIME_NANOS_PER_MINUTE, recordSpendNanos } from './spend';
import { capReached, noteTestCall, tenantById, tenantBySlug, updateTenant } from './tenants';
import { applyFramePolicy, mountTenantApi } from './tenantHttp';
import {
  createBrief,
  createJoinLink,
  deleteBrief,
  getBrief,
  getBusinessName,
  intakeTokenOk,
  listBriefs,
  quoteQueueDepth,
  readSnapshot,
  redeemJoinLink,
  setBusinessName,
  updateStatus,
} from './store';

type RawRequest = Request & { rawBody?: Buffer };

/** Hosts that serve only the API. PRIVATE_API_HOSTS is a comma list; api.calljetai.com by default. */
function privateApiHosts(): Set<string> {
  const raw = (process.env.PRIVATE_API_HOSTS || 'api.calljetai.com').split(',');
  return new Set(raw.map((host) => host.trim().toLowerCase()).filter(Boolean));
}

export function createApp() {
  const app = express();
app.disable('x-powered-by');
// Number of proxy hops in front of the app (Render sits behind its CDN edge too).
// TRUST_PROXY_HOPS lets production use the right hop count so req.ip is the visitor, not an edge node.
const trustHops = Number.parseInt(process.env.TRUST_PROXY_HOPS || '1', 10);
app.set('trust proxy', Number.isFinite(trustHops) && trustHops >= 0 && trustHops <= 5 ? trustHops : 1);
app.use(securityHeaders);
// The dashboard's first-party API host (api.calljetai.com) only answers API calls.
// It is never indexed, has a deny-all robots.txt, and every other path is a bare 404.
app.use((req, res, next) => {
  if (!privateApiHosts().has((req.hostname || '').toLowerCase())) {
    next();
    return;
  }
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.path === '/robots.txt') {
    res.status(200).type('text/plain').send('User-agent: *\nDisallow: /\n');
    return;
  }
  if (req.path.startsWith('/api/') || req.path === '/healthz') {
    next();
    return;
  }
  res.status(404).end();
});
app.use((_req, res, next) => {
  const done = trackRequest();
  res.on('finish', done);
  res.on('close', done);
  next();
});
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use((req, res, next) => {
  if (req.path !== '/healthz' && !req.path.startsWith('/api')) {
    next();
    return;
  }
  applyPublicCors(req, res);
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use('/api/dashboard', dashboardCorsMiddleware);
app.use(ownerSessionMiddleware);
app.use((req, res, next) => {
  const path = req.path || '';
  const brief = req.method === 'POST' && path === '/api/briefs';
  const lead = req.method === 'POST' && path === '/api/dashboard/estimates';
  const limit = brief ? '12mb' : lead ? '2mb' : '256kb';
  express.json({
    limit,
    verify: (inner, _res, buf) => {
      (inner as RawRequest).rawBody = Buffer.from(buf);
    },
  })(req, res, next);
});
app.use(async (req, res, next) => {
  try {
    await applyFramePolicy(req, res);
  } catch {
    /* framing headers are best-effort */
  }
  next();
});
app.use('/api', async (req, res, next) => {
  try {
    await hydrateEstimates();
  } catch {
    /* logged in hydrate */
  }
  if (req.path !== '/health' && req.path !== '/probe') {
    const slug = (/\/tenants\/([a-z0-9-]+)/.exec(req.path) || [])[1] || '';
    const hit = rateLimitTenant(req.ip || 'local', slug);
    if (!hit.ok) {
      res.setHeader('Retry-After', String(hit.retryAfter));
      res.status(429).json({ error: 'Too many requests. Try again shortly.' });
      return;
    }
  }
  try {
    res.locals.auth = await resolveAuth(req);
  } catch {
    res.locals.auth = null;
  }
  if (!isPublicApi(req) && !res.locals.auth) {
    if (req.path === '/admin/audit-log' && ownerFromRequest(req)) {
      res.status(403).json({ error: 'Super-admin only.' });
      return;
    }
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }
  next();
});

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

async function configPayload(tenantId: string) {
  const scoped = tenantId ? await tenantById(tenantId) : null;
  const tenant = scoped || (await tenantBySlug(demoSlugForMode('hvac')));
  const business = tenant;
  return {
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    businessName: runtimeBusinessName(business?.name || (await getBusinessName())),
    accentColor: business?.accentColor || '#f8fafc',
    logoUrl: business?.logoUrl || '',
    liveModel: process.env.GEMINI_LIVE_MODEL || 'gemini-4-live',
    realtimeModel: process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1',
    realtimeVoice: resolveRealtimeVoice(),
    integrations: integrationStatus(),
    media: mediaDriver(),
  };
}

async function healthPayload() {
  const db = await databaseStatus();
  let queue = 0;
  if (db.ok) {
    try {
      queue = await quoteQueueDepth();
    } catch {
      queue = -1;
    }
  }
  return {
    ok: db.ok,
    server: 'up',
    db: db.driver,
    dbOk: db.ok,
    queue,
    uptime: Math.round(process.uptime()),
  };
}

function jpegFromDataUrl(dataUrl: unknown): string | null {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const base64 = match[1].replace(/\s/g, '');
  if (base64.length < 32 || base64.length > 2_000_000) return null;
  return base64;
}

function parseTranscript(value: unknown): TranscriptLine[] {
  if (!Array.isArray(value)) return [];
  const lines: TranscriptLine[] = [];
  for (const item of value.slice(0, 200)) {
    const record = asRecord(item);
    if (!record) continue;
    if (record.role !== 'assistant' && record.role !== 'user') continue;
    if (typeof record.text !== 'string') continue;
    const text = record.text.replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (!text) continue;
    const at = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : Date.now();
    lines.push({ role: record.role, text, at });
  }
  return lines;
}

app.get('/healthz', async (_req, res) => {
  const body = await healthPayload();
  res.status(body.ok ? 200 : 503).json(body);
});

app.get('/api/health', async (_req, res) => {
  const body = await healthPayload();
  res.status(body.ok ? 200 : 503).json(body);
});

app.get('/api/probe', async (_req, res) => {
  const body = await healthPayload();
  res.status(body.ok ? 200 : 503).json({ ...body, probe: 'synthetic', checks: { server: true, database: body.dbOk, queue: body.queue >= 0 } });
});

app.get('/api/config', async (_req, res) => {
  res.json(await configPayload(tenantOf(res)));
});

app.put('/api/settings', async (req, res) => {
  if (typeof req.body?.businessName !== 'string') {
    res.status(400).json({ error: 'Enter a business name.' });
    return;
  }
  const name = await setBusinessName(req.body.businessName);
  await updateTenant(tenantOf(res), { name });
  res.json(await configPayload(tenantOf(res)));
});

app.get('/api/crm/summary', async (_req, res) => {
  res.json(await crmSummary(tenantOf(res)));
});

app.get('/api/briefs', async (req, res) => {
  const mode = typeof req.query.mode === 'string' && isMode(req.query.mode) ? req.query.mode : '';
  const urgency = typeof req.query.urgency === 'string' && isUrgency(req.query.urgency) ? req.query.urgency : '';
  const status = typeof req.query.status === 'string' && isStatus(req.query.status) ? req.query.status : '';
  const stage = typeof req.query.stage === 'string' && isStage(req.query.stage) ? req.query.stage : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  res.json(await listBriefs({ mode, urgency, status, stage, q }, tenantOf(res)));
});

type SessionAttempt = { turnDetection: TurnDetection; transcription: boolean };
const SESSION_ATTEMPTS: SessionAttempt[] = [
  ...TURN_DETECTION_LADDER.map((turnDetection) => ({ turnDetection, transcription: true })),
  ...TURN_DETECTION_LADDER.map((turnDetection) => ({ turnDetection, transcription: false })),
];
// Remember the first shape OpenAI accepted so later calls and reconnects are a single fast request.
let acceptedAttempt = 0;

app.post('/api/realtime/session', async (req, res) => {
  if (!isMode(req.body?.mode)) {
    res.status(400).json({ error: 'Choose a trade.' });
    return;
  }
  if (!parsePublic(realtimeBody, req.body).ok) {
    res.status(400).json(publicError());
    return;
  }
  const origin = req.get('origin') || '';
  const reqHost = (req.get('host') || '').split(':')[0];
  let sameHost = false;
  if (origin && reqHost) {
    try {
      sameHost = new URL(origin).hostname === reqHost;
    } catch {
      sameHost = false;
    }
  }
  if ((origin && !isAllowedPublicOrigin(origin) && !sameHost) || (!origin && isProduction())) {
    res.status(403).json({ error: 'Origin not allowed.' });
    return;
  }
  const ai = reserveVisitorAi(req.ip || 'local', origin);
  if (!ai.ok) {
    res.setHeader('Retry-After', String(ai.retryAfter));
    res.status(429).json({ error: 'Too many requests. Try again shortly.' });
    return;
  }
  if (!modeFitsOrigin(origin || undefined, req.body.mode)) {
    res.status(400).json({ error: 'This site only handles its own trade.' });
    return;
  }
  const key = process.env.OPENAI_API_KEY?.trim() || '';
  if (!key) {
    res.status(503).json({ error: 'Live voice is temporarily unavailable. Please try again shortly.' });
    return;
  }
  const slug = typeof req.body?.tenantSlug === 'string' && req.body.tenantSlug ? req.body.tenantSlug : demoSlugForMode(req.body.mode);
  const tenant = await tenantBySlug(slug);
  if (!tenant) {
    res.status(404).json({ error: 'Unknown business.' });
    return;
  }
  if (tenant.status !== 'active' || (await capReached(tenant))) {
    res.status(403).json({ error: 'Video quotes are paused right now.' });
    return;
  }
  const voice = resolveRealtimeVoice();
  const model = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1';
  const businessName = runtimeBusinessName(tenant.name);
  const resumeContext = cleanResumeContext(req.body?.resumeContext);
  const intake = cleanIntake(req.body.mode, req.body?.intake);
  try {
    let lastError = '';
    for (let offset = 0; offset < SESSION_ATTEMPTS.length; offset += 1) {
      const index = (acceptedAttempt + offset) % SESSION_ATTEMPTS.length;
      const attempt = SESSION_ATTEMPTS[index];
      const response = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'OpenAI-Safety-Identifier': 'visual-intake',
        },
        body: JSON.stringify(
          buildRealtimeClientSecret(req.body.mode, businessName, voice, model, {
            resumeContext,
            intake,
            turnDetection: attempt.turnDetection,
            transcription: attempt.transcription,
          }),
        ),
        signal: AbortSignal.timeout(15000),
      });
      const text = await response.text();
      if (!response.ok) {
        lastError = redact(text, key).slice(0, 240);
        // A 400 means OpenAI rejected this session shape. Try the next, more compatible one.
        if (response.status === 400) {
          console.warn(`OpenAI realtime session shape ${index} rejected: ${lastError}`);
          continue;
        }
        console.error(`OpenAI realtime session failed (${response.status}): ${lastError}`);
        res.status(502).json({ error: 'Live voice is temporarily unavailable. Please try again shortly.' });
        return;
      }
      const data = JSON.parse(text) as { value?: string; expires_at?: number };
      if (!data.value) {
        res.status(502).json({ error: 'Live voice is temporarily unavailable. Please try again shortly.' });
        return;
      }
      acceptedAttempt = index;
      const minutes = Math.max(1, Math.min(tenant.maxMinutesPerCall, 15));
      await recordSpendNanos(REALTIME_NANOS_PER_MINUTE * minutes, new Date(), tenant.id, 0, minutes);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        value: data.value,
        expiresAt: data.expires_at ?? null,
        model,
        voice,
        maxMinutes: tenant.maxMinutesPerCall,
        turnDetection: attempt.turnDetection.type,
        transcription: attempt.transcription,
        resumed: Boolean(resumeContext),
      });
      return;
    }
    console.error(`OpenAI realtime session rejected every shape: ${lastError}`);
    res.status(502).json({ error: 'Live voice is temporarily unavailable. Please try again shortly.' });
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : 'realtime session failed', key));
    res.status(502).json({ error: 'Live voice is temporarily unavailable. Please try again shortly.' });
  }
});

app.post(
  '/api/briefs/:id/recording',
  express.raw({ type: () => true, limit: '200mb' }),
  async (req, res) => {
    const slug = typeof req.query.slug === 'string' ? req.query.slug : demoSlugForMode('hvac');
    const tenant = await tenantBySlug(slug);
    const token = req.get('x-intake-token') || (typeof req.query.token === 'string' ? req.query.token : '');
    if (!tenant || !(await intakeTokenOk(req.params.id, token, tenant.id))) {
      res.status(401).json({ error: 'Recording upload was not authorized.' });
      return;
    }
    const consented = await getBrief(req.params.id, tenant.id);
    if (!consented || consented.recordingOptOut || !consented.consentAt) {
      res.status(403).json({ error: 'Recording consent is required.' });
      return;
    }
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const mime = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'video/webm';
    const saved = saveRecording(req.params.id, body, mime);
    if (saved) {
      const ext = saved.mime.includes('mp4') ? 'mp4' : 'webm';
      const { storeObject } = await import('./media');
      await storeObject(`t/${tenant.id}/recordings/${req.params.id}.${ext}`, saved.mime, body);
    }
    if (!saved) {
      res.status(400).json({ error: 'The recording was empty.' });
      return;
    }
    res.status(201).json({ ok: true, mime: saved.mime, url: `/api/briefs/${req.params.id}/recording` });
  },
);

app.post('/api/briefs/:id/recording/part', express.raw({ type: () => true, limit: '8mb' }), async (req, res) => {
  const slug = typeof req.query.slug === 'string' ? req.query.slug : demoSlugForMode('hvac');
  const tenant = await tenantBySlug(slug);
  const token = req.get('x-intake-token') || (typeof req.query.token === 'string' ? req.query.token : '');
  if (!tenant || !(await intakeTokenOk(req.params.id, token, tenant.id))) {
    res.status(401).json({ error: 'Recording upload was not authorized.' });
    return;
  }
  const consented = await getBrief(req.params.id, tenant.id);
  if (!consented || consented.recordingOptOut || !consented.consentAt) {
    res.status(403).json({ error: 'Recording consent is required.' });
    return;
  }
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const mime = typeof req.query.mime === 'string' ? req.query.mime : 'video/webm';
  const saved = saveRecordingPart(req.params.id, Number(req.query.index), Number(req.query.total), body, mime);
  if (!saved) {
    res.status(400).json({ error: 'That part of the recording was not valid.' });
    return;
  }
  if (saved === 'partial') {
    res.status(202).json({ ok: true, complete: false });
    return;
  }
  res.status(201).json({ ok: true, complete: true, mime: saved.mime, url: `/api/briefs/${req.params.id}/recording` });
});

app.get('/api/briefs/:id/recording', async (req, res) => {
  const tenantId = tenantOf(res);
  const brief = await getBrief(req.params.id, tenantId);
  if (!brief) {
    res.status(404).json({ error: 'No walkthrough video for this brief.' });
    return;
  }
  const found = findRecording(req.params.id);
  if (found) {
    sendRecording(req, res, found.file, found.mime);
    return;
  }
  const webm = await readObject(`t/${tenantId}/recordings/${req.params.id}.webm`);
  const mp4 = webm ? null : await readObject(`t/${tenantId}/recordings/${req.params.id}.mp4`);
  const bytes = webm || mp4;
  if (!bytes) {
    res.status(404).json({ error: 'No walkthrough video for this brief.' });
    return;
  }
  sendBytes(req, res, bytes, webm ? 'video/webm' : 'video/mp4');
});

app.get('/api/briefs/:id/snapshots/:index', async (req, res) => {
  const index = Number(req.params.index);
  const bytes = await readSnapshot(req.params.id, index, tenantOf(res));
  if (!bytes) {
    res.status(404).json({ error: 'Snapshot not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.type('jpeg').send(bytes);
});

app.get('/api/briefs/:id', async (req, res) => {
  const brief = await getBrief(req.params.id, tenantOf(res));
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.json(brief);
});

app.post('/api/briefs', async (req, res) => {
  const secret = '';
  try {
    if (!isMode(req.body?.mode)) {
      res.status(400).json({ error: 'Choose a trade.' });
      return;
    }
    if (!parsePublic(briefBody, req.body).ok) {
      res.status(400).json(publicError());
      return;
    }
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const ai = reserveVisitorAi(req.ip || 'local', origin);
    if (!ai.ok) {
      res.setHeader('Retry-After', String(ai.retryAfter));
      res.status(429).json({ error: 'Too many requests. Try again shortly.' });
      return;
    }
    if (!modeFitsOrigin(origin, req.body.mode)) {
      res.status(400).json({ error: 'This site only handles its own trade.' });
      return;
    }
    const record = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    if (typeof record.hp_company_site === 'string' && record.hp_company_site.trim()) {
      res.status(201).json({ id: randomUUID(), mode: req.body.mode, status: 'new' });
      return;
    }
    const formToken = typeof record.formToken === 'string' ? record.formToken : '';
    if (!verifyFormToken(formToken, origin)) {
      res.status(400).json({ error: 'Refresh the page and try again.' });
      return;
    }
    const assignment = assignLeadOwner(origin);
    if (assignment.held) logWarn('lead stored as unassigned because this origin has no configured owner');
    const ownerId = assignment.ownerId;
    const choice = req.body?.consentChoice === 'yes' || req.body?.consentChoice === 'no' ? req.body.consentChoice : null;
    const decision = recordingDecision(choice, Date.now());
    if (!decision) {
      res.status(400).json({ error: 'Choose Yes or No for recording consent.' });
      return;
    }
    const slug = typeof req.body?.tenantSlug === 'string' && req.body.tenantSlug ? req.body.tenantSlug : demoSlugForMode(req.body.mode);
    const tenant = await tenantBySlug(slug);
    if (!tenant) {
      res.status(404).json({ error: 'Unknown business.' });
      return;
    }
    if (tenant.status !== 'active') {
      res.status(403).json({ error: 'This business is not taking video quotes yet.' });
      return;
    }
    if (await capReached(tenant)) {
      res.status(403).json({ error: 'Video quotes are paused for today.' });
      return;
    }
    const transcript = parseTranscript(req.body.transcript).map((line) => ({ ...line, text: stripPromptLeak(line.text) })).filter((line) => line.text);
    const rawShots = Array.isArray(req.body.snapshots) ? req.body.snapshots.slice(0, 24) : [];
    const snapshots: { label: string; base64: string; capturedAt: number; quality: string }[] = [];
    for (const shot of rawShots) {
      const record = asRecord(shot);
      const base64 = jpegFromDataUrl(record?.dataUrl);
      if (!base64) continue;
      const label = typeof record?.label === 'string' && record.label.trim() ? record.label.trim().slice(0, 80) : 'Frame';
      const capturedAt = typeof record?.capturedAt === 'number' && Number.isFinite(record.capturedAt) ? record.capturedAt : Date.now();
      const quality = typeof record?.quality === 'string' ? record.quality.slice(0, 16) : '';
      snapshots.push({ label, base64, capturedAt, quality });
    }
    const earliest = snapshots.reduce((min, shot) => Math.min(min, shot.capturedAt), snapshots[0]?.capturedAt ?? Date.now());
    const preparedShots = prepareFrames(req.body.mode, snapshots.map((shot) => ({
      ...shot,
      token: shot.base64,
      timestampSec: Math.max(0, Math.round((shot.capturedAt - earliest) / 1000)),
    }))).slice(0, 12);
    const customerName = typeof req.body.customerName === 'string' ? cleanPersonName(req.body.customerName) : '';
    const customerEmail = cleanEmail(
      typeof req.body.customerEmail === 'string' ? req.body.customerEmail : typeof req.body.email === 'string' ? req.body.email : '',
    );
    const intake = cleanIntake(req.body.mode, req.body.intake);
    const intakeText = intakeSummaryText(req.body.mode, intake);
    const spoken = intake && intakeText
      ? [{ role: 'user' as const, text: stripPromptLeak(intake.problem.replace(/[.\s]+$/, '') + ' (' + intake.duration.toLowerCase() + ').'), at: Date.now() }, ...transcript]
      : transcript;
    // Local structure returns immediately. Quoting and the OpenAI overview run after the 201.
    const structured = buildLocalBrief({
      mode: req.body.mode,
      customerName,
      transcript: spoken,
      snapshotLabels: preparedShots.map((shot) => shot.label),
    });
    const createdAt = Date.now();
    const brief = await createBrief({
      id: randomUUID(),
      mode: req.body.mode,
      createdAt,
      customerName,
      customerPhone: typeof req.body.customerPhone === 'string' ? cleanPhone(req.body.customerPhone) : '',
      urgency: structured.urgency,
      status: 'new',
      headline: structured.headline,
      summary: structured.summary,
      fields: {
        ...structured.fields,
        ...intakeFields(req.body.mode, intake),
        ...(customerEmail ? { email: customerEmail } : {}),
      },
      prepNotes: structured.prepNotes,
      transcript,
      source: req.body.practice ? 'practice' : 'live',
      structuredBy: 'local',
      snapshots: preparedShots.map((shot) => ({ label: shot.label, base64: shot.base64, capturedAt: shot.capturedAt, quality: shot.quality })),
      stage: 'new_call',
      address: '',
      assignedTech: '',
      scheduledAt: null,
      internalNotes: '',
      activity: freshActivity(createdAt),
      quote: null,
      safetyAlerts: [],
      consentAt: decision.consentAt,
      recordingOptOut: decision.recordingOptOut,
      qualityScore: typeof req.body.qualityScore === 'number' ? req.body.qualityScore : captureQualityScore(req.body.mode, preparedShots.map((shot) => shot.label), { intake, spoken: transcript.map((line) => line.text).join('\n') }),
      latencyMs: typeof req.body.latencyMs === 'number' && Number.isFinite(req.body.latencyMs) ? Math.round(req.body.latencyMs) : null,
    }, tenant.id);
    await recordSpendNanos(0, new Date(), tenant.id, 1, 0);
    await noteTestCall(tenant.id);
    void emitTenantEvent(tenant.id, 'call.completed', { briefId: brief.id, mode: brief.mode });
    const estimate = publishBriefEstimate({ ...brief, customerEmail }, ownerId, { allowUnquoted: true });
    if (estimate) {
      ingestEstimateMedia(estimate.id, {
        photos: preparedShots.map((shot) => ({
          label: shot.label,
          dataUrl: `data:image/jpeg;base64,${shot.base64}`,
          timestampSec: shot.timestampSec,
        })),
      });
    }
    const syncQuote = req.query.syncAnalysis === 'true' || Boolean(req.body.practice);
    if (syncQuote) {
      if (estimate) await settleOverview(estimate.id, true);
      const quoted = await ensureQuote(brief.id, false, tenant.id, ownerId);
      if (estimate && !quoted?.quote) {
        const { ensureDashboardQuote } = await import('./dashboardQuote');
        await ensureDashboardQuote(estimate.id);
      }
      console.log(`brief created ${brief.id} ${brief.mode} ${brief.urgency} ${brief.source}`);
      res.status(201).json({ ...(quoted ?? brief), customerEmail, intakeToken: brief.intakeToken, estimateId: estimate?.id || '' });
      return;
    }
    if (estimate) void settleOverview(estimate.id, false);
    void ensureQuote(brief.id, false, tenant.id, ownerId).then(async (quoted) => {
      if (quoted?.quote || !estimate) return;
      const { ensureDashboardQuote } = await import('./dashboardQuote');
      await ensureDashboardQuote(estimate.id);
    }).catch((error) => {
      console.error(redact(error instanceof Error ? error.message : 'quote after save failed', secret));
    });
    console.log(`brief created ${brief.id} ${brief.mode} ${brief.urgency} ${brief.source}`);
    res.status(201).json({ ...brief, customerEmail, intakeToken: brief.intakeToken, estimateId: estimate?.id || '' });
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : 'brief create failed', secret));
    res.status(500).json({ error: 'Could not save the visual brief.' });
  }
});

app.patch('/api/briefs/:id', async (req, res) => {
  if (!isStatus(req.body?.status)) {
    res.status(400).json({ error: 'Unknown status.' });
    return;
  }
  const brief = await updateStatus(req.params.id, req.body.status, tenantOf(res));
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.json(brief);
});

app.post('/api/briefs/:id/quote', async (req, res) => {
  const brief = await ensureQuote(req.params.id, true, tenantOf(res));
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.json(brief);
});

app.patch('/api/briefs/:id/estimate', async (req, res) => {
  const result = await editEstimate(req.params.id, req.body, tenantOf(res));
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result.brief);
});

app.post('/api/briefs/:id/approval', async (req, res) => {
  const result = await decideApproval(req.params.id, req.body, tenantOf(res));
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result.brief);
});

app.patch('/api/briefs/:id/crm', async (req, res) => {
  const result = await updateCrm(req.params.id, req.body, tenantOf(res));
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result.brief);
});

app.post('/api/briefs/:id/notes', async (req, res) => {
  const result = await addNote(req.params.id, req.body, tenantOf(res));
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result.brief);
});

app.delete('/api/briefs/:id', async (req, res) => {
  if (!(await deleteBrief(req.params.id, tenantOf(res)))) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.status(204).end();
});

app.get('/api/public/quotes/:token', async (req, res) => {
  const quote = await publicQuote(req.params.token);
  if (!quote) {
    res.status(404).json({ error: 'This quote link is not valid.' });
    return;
  }
  res.json(quote);
});

app.post('/api/public/quotes/:token/book', async (req, res) => {
  if (!parsePublic(publicBookBody, req.body).ok) {
    res.status(400).json(publicError());
    return;
  }
  const slotStart = typeof req.body?.slotStart === 'number' ? req.body.slotStart : Number(req.body?.slotStart);
  const result = await bookPublic(req.params.token, slotStart);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result.quote);
});

app.post('/api/briefs/:id/send', async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  const result = await sendCustomerQuote(req.params.id, origin, tenantOf(res));
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ brief: result.brief, url: result.url, delivery: result.delivery });
});

app.get('/api/briefs/:id/audits', async (req, res) => {
  const brief = await getBrief(req.params.id, tenantOf(res));
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  const { listQuoteAudits } = await import('./store');
  res.json(await listQuoteAudits(req.params.id, tenantOf(res)));
});

app.post('/api/join-links', async (req, res) => {
  if (!isMode(req.body?.mode)) {
    res.status(400).json({ error: 'Choose HVAC or auto body.' });
    return;
  }
  const link = await createJoinLink(req.body.mode, '', tenantOf(res));
  res.status(201).json(link);
});

app.post('/api/join/:token/redeem', async (req, res) => {
  const link = await redeemJoinLink(req.params.token);
  if (!link || !isMode(link.mode)) {
    res.status(404).json({ error: 'This join link was already used or has expired.' });
    return;
  }
  res.json(link);
});

app.get('/api/integrations/status', (_req, res) => {
  res.json(integrationStatus());
});

app.post('/api/integrations/pricebook/pull', async (_req, res) => {
  res.json(await pullPricebook());
});

app.post('/api/integrations/estimates/:id/push', async (req, res) => {
  const brief = await getBrief(req.params.id, tenantOf(res));
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.json(await pushEstimate(brief.id, brief.quote));
});

app.get('/api/livekit/token', (req, res) => {
  const room = typeof req.query.room === 'string' ? req.query.room : 'intake';
  const token = livekitToken(room, 'customer');
  if (!token) {
    res.json({ enabled: false, token: null });
    return;
  }
  res.json({ enabled: true, token });
});

function webhookOk(secret: string, req: RawRequest, res: Response): boolean {
  if (!secret) {
    res.status(503).json({ error: 'Webhook secret is not configured.' });
    return false;
  }
  const header = req.get('x-signature') || req.get('x-servicetitan-signature') || '';
  if (!verifyHmac(secret, req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {})), header)) {
    res.status(401).json({ error: 'Invalid signature.' });
    return false;
  }
  return true;
}

app.post('/api/integrations/servicetitan/webhook', (req, res) => {
  if (!webhookOk(serviceTitanWebhookSecret(), req, res)) return;
  res.json({ ok: true, vendor: 'servicetitan' });
});

app.post('/api/integrations/servicem8/webhook', (req, res) => {
  if (!webhookOk(serviceM8WebhookSecret(), req, res)) return;
  res.json({ ok: true, vendor: 'servicem8' });
});

mountTenantApi(app);
mountDashboardApi(app);
mountOwnerOffice(app);
mountFollowups(app);
mountBookingRoutes(app);
mountOwnerAiAgent(app);
mountTwilioSms(app);
mountUnsubscribe(app);
mountAuditViewer(app);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

const ARCHIVED_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Archived</title>
</head>
<body>
<p>Archived</p>
</body>
</html>
`;

function sendArchived(_req: Request, res: Response): void {
  res.status(410).type('html').send(ARCHIVED_HTML);
}

app.get('/', sendArchived);
app.head('/', sendArchived);
app.get('/index.html', sendArchived);
app.head('/index.html', sendArchived);

const clientDir = path.join(process.cwd(), 'dist', 'client');
if (fs.existsSync(clientDir)) {
  app.use((req, res, next) => {
    if (req.path === '/index.html') {
      sendArchived(req, res);
      return;
    }
    next();
  });
  app.use(express.static(clientDir, { index: false }));
  app.get(/^(?!\/api\/).*/, (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    res.sendFile(path.join(clientDir, 'index.html'));
  });
}

app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (req.path === '/healthz' || req.path.startsWith('/api')) applyPublicCors(req, res);
  if (req.path.startsWith('/api/dashboard')) applyDashboardCors(req, res);
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const tooLarge = /entity too large/i.test(message);
  if (!tooLarge) logError(message);
  res.status(tooLarge ? 413 : 500).json({ error: tooLarge ? 'That upload is too large.' : 'Something went wrong.' });
});
  return app;
}
