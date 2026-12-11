import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer } from 'ws';
import { cleanPersonName, cleanPhone } from '../shared/clean';
import type { TranscriptLine } from '../shared/types';
import { isMode, isStatus, isUrgency } from '../shared/types';
import { findRecording, saveRecording, saveRecordingPart, sendRecording } from './recording';
import { originAllowed, attachRelay } from './relay';
import { attachRealtimeRelay } from './realtimeRelay';
import { cleanIntake, intakeFields, intakeSummaryText } from '../shared/intake';
import { redact } from './redact';
import {
  TURN_DETECTION_LADDER,
  buildRealtimeClientSecret,
  cleanResumeContext,
  resolveRealtimeVoice,
  type TurnDetection,
} from '../shared/prompts';
import { structureBrief } from './structure';
import {
  closeDb,
  createBrief,
  deleteBrief,
  getBrief,
  getBusinessName,
  listBriefs,
  openDb,
  setBusinessName,
  snapshotFile,
  updateStatus,
} from './store';

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.json({ limit: '20mb' }));

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function configPayload() {
  return {
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    businessName: getBusinessName(),
    liveModel: process.env.GEMINI_LIVE_MODEL || 'gemini-4-live',
    realtimeModel: process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1',
    realtimeVoice: resolveRealtimeVoice(),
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

app.get('/api/health', (_req, res) => {
  openDb();
  res.json({ ok: true });
});

app.get('/api/config', (_req, res) => {
  res.json(configPayload());
});

app.put('/api/settings', (req, res) => {
  if (typeof req.body?.businessName !== 'string') {
    res.status(400).json({ error: 'Enter a business name.' });
    return;
  }
  setBusinessName(req.body.businessName);
  res.json(configPayload());
});

app.get('/api/briefs', (req, res) => {
  const mode = typeof req.query.mode === 'string' && isMode(req.query.mode) ? req.query.mode : '';
  const urgency = typeof req.query.urgency === 'string' && isUrgency(req.query.urgency) ? req.query.urgency : '';
  const status = typeof req.query.status === 'string' && isStatus(req.query.status) ? req.query.status : '';
  res.json(listBriefs({ mode, urgency, status }));
});

type SessionAttempt = { turnDetection: TurnDetection; transcription: boolean };
const SESSION_ATTEMPTS: SessionAttempt[] = [
  ...TURN_DETECTION_LADDER.map((turnDetection) => ({ turnDetection, transcription: true })),
  ...TURN_DETECTION_LADDER.map((turnDetection) => ({ turnDetection, transcription: false })),
];
// Remember the first shape OpenAI accepted so later calls and reconnects are a single fast request.
let acceptedAttempt = 0;

app.post('/api/realtime/session', async (req, res) => {
  const pasted = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  const key = (pasted.startsWith('sk-') ? pasted : '') || process.env.OPENAI_API_KEY?.trim() || '';
  if (!key) {
    res.status(400).json({ error: 'No OpenAI API key is set. Add one in Settings or set OPENAI_API_KEY on the server.' });
    return;
  }
  if (!isMode(req.body?.mode)) {
    res.status(400).json({ error: 'Choose HVAC or auto body.' });
    return;
  }
  const voice = resolveRealtimeVoice();
  const model = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1';
  const businessName = typeof req.body?.businessName === 'string' ? req.body.businessName : getBusinessName();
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
        res.status(502).json({ error: 'OpenAI did not open a live session. Check the key and model name.' });
        return;
      }
      const data = JSON.parse(text) as { value?: string; expires_at?: number };
      if (!data.value) {
        res.status(502).json({ error: 'OpenAI returned no ephemeral session token.' });
        return;
      }
      acceptedAttempt = index;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        value: data.value,
        expiresAt: data.expires_at ?? null,
        model,
        voice,
        turnDetection: attempt.turnDetection.type,
        transcription: attempt.transcription,
        resumed: Boolean(resumeContext),
      });
      return;
    }
    console.error(`OpenAI realtime session rejected every shape: ${lastError}`);
    res.status(502).json({ error: 'OpenAI did not open a live session. Check the key and model name.' });
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : 'realtime session failed', key));
    res.status(502).json({ error: 'Could not reach OpenAI.' });
  }
});

app.post(
  '/api/briefs/:id/recording',
  express.raw({ type: () => true, limit: '200mb' }),
  (req, res) => {
    if (!getBrief(req.params.id)) {
      res.status(404).json({ error: 'Brief not found.' });
      return;
    }
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const mime = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'video/webm';
    const saved = saveRecording(req.params.id, body, mime);
    if (!saved) {
      res.status(400).json({ error: 'The recording was empty.' });
      return;
    }
    res.status(201).json({ ok: true, mime: saved.mime, url: `/api/briefs/${req.params.id}/recording` });
  },
);

app.post('/api/briefs/:id/recording/part', express.raw({ type: () => true, limit: '8mb' }), (req, res) => {
  if (!getBrief(req.params.id)) {
    res.status(404).json({ error: 'Brief not found.' });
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

app.get('/api/briefs/:id/recording', (req, res) => {
  const found = findRecording(req.params.id);
  if (!found) {
    res.status(404).json({ error: 'No walkthrough video for this brief.' });
    return;
  }
  sendRecording(req, res, found.file, found.mime);
});

app.get('/api/briefs/:id/snapshots/:index', (req, res) => {
  const index = Number(req.params.index);
  const file = snapshotFile(req.params.id, index);
  if (!file) {
    res.status(404).json({ error: 'Snapshot not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('jpeg').sendFile(file);
});

app.get('/api/briefs/:id', (req, res) => {
  const brief = getBrief(req.params.id);
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.json(brief);
});

app.post('/api/briefs', async (req, res) => {
  const secret = typeof req.body?.apiKey === 'string' ? req.body.apiKey : '';
  try {
    if (!isMode(req.body?.mode)) {
      res.status(400).json({ error: 'Choose HVAC or auto body.' });
      return;
    }
    const transcript = parseTranscript(req.body.transcript);
    const rawShots = Array.isArray(req.body.snapshots) ? req.body.snapshots.slice(0, 12) : [];
    const snapshots: { label: string; base64: string }[] = [];
    for (const shot of rawShots) {
      const record = asRecord(shot);
      const base64 = jpegFromDataUrl(record?.dataUrl);
      if (!base64) continue;
      const label = typeof record?.label === 'string' && record.label.trim() ? record.label.trim().slice(0, 80) : 'Frame';
      snapshots.push({ label, base64 });
    }
    const customerName = typeof req.body.customerName === 'string' ? cleanPersonName(req.body.customerName) : '';
    const intake = cleanIntake(req.body.mode, req.body.intake);
    const intakeText = intakeSummaryText(req.body.mode, intake);
    const structured = await structureBrief({
      mode: req.body.mode,
      customerName,
      // The pre-call form counts as the customer's own words when structuring the brief.
      transcript: intake && intakeText ? [{ role: 'user', text: intake.problem.replace(/[.\s]+$/, '') + ' (' + intake.duration.toLowerCase() + ').', at: Date.now() }, ...transcript] : transcript,
      snapshotLabels: snapshots.map((shot) => shot.label),
      images: snapshots,
      apiKey: secret,
      practice: Boolean(req.body.practice),
    });
    const brief = createBrief({
      id: randomUUID(),
      mode: req.body.mode,
      createdAt: Date.now(),
      customerName,
      customerPhone: typeof req.body.customerPhone === 'string' ? cleanPhone(req.body.customerPhone) : '',
      urgency: structured.urgency,
      status: 'new',
      headline: structured.headline,
      summary: structured.summary,
      fields: { ...structured.fields, ...intakeFields(req.body.mode, intake) },
      prepNotes: structured.prepNotes,
      transcript,
      source: req.body.practice ? 'practice' : 'live',
      structuredBy: structured.structuredBy,
      snapshots,
    });
    console.log(`brief created ${brief.id} ${brief.mode} ${brief.urgency} ${brief.source}`);
    res.status(201).json(brief);
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : 'brief create failed', secret));
    res.status(500).json({ error: 'Could not save the visual brief.' });
  }
});

app.patch('/api/briefs/:id', (req, res) => {
  if (!isStatus(req.body?.status)) {
    res.status(400).json({ error: 'Unknown status.' });
    return;
  }
  const brief = updateStatus(req.params.id, req.body.status);
  if (!brief) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.json(brief);
});

app.delete('/api/briefs/:id', (req, res) => {
  if (!deleteBrief(req.params.id)) {
    res.status(404).json({ error: 'Brief not found.' });
    return;
  }
  res.status(204).end();
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

const clientDir = path.join(process.cwd(), 'dist', 'client');
if (fs.existsSync(clientDir)) {
  app.use(express.static(clientDir));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(clientDir, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.status(503).type('text/plain').send('Build the client first: npm run build');
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const tooLarge = /entity too large/i.test(message);
  if (!tooLarge) console.error(message);
  res.status(tooLarge ? 413 : 500).json({ error: tooLarge ? 'That upload is too large.' : 'Something went wrong.' });
});

const server = http.createServer(app);
const sockets = new WebSocketServer({ noServer: true, maxPayload: 3 * 1024 * 1024 });
const realtimeSockets = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
let realtimeSessions = 0;

server.on('upgrade', (request, socket, head) => {
  const pathname = (request.url || '').split('?')[0];
  const target = pathname === '/api/live' ? sockets : pathname === '/api/realtime/ws' ? realtimeSockets : null;
  if (!target) {
    socket.destroy();
    return;
  }
  target.handleUpgrade(request, socket, head, (ws) => target.emit('connection', ws, request));
});

realtimeSockets.on('connection', (socket, request) => {
  if (!originAllowed(request)) {
    socket.close(1008, 'origin');
    return;
  }
  if (realtimeSessions >= 20) {
    socket.close(1013, 'busy');
    return;
  }
  realtimeSessions += 1;
  socket.on('close', () => {
    realtimeSessions = Math.max(0, realtimeSessions - 1);
  });
  attachRealtimeRelay(socket, {
    apiKey: () => process.env.OPENAI_API_KEY?.trim() || '',
    model: () => process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1',
    businessName: getBusinessName,
  });
});
let liveSessions = 0;

sockets.on('connection', (socket, request) => {
  if (!originAllowed(request)) {
    socket.close(1008, 'origin');
    return;
  }
  if (liveSessions >= 20) {
    socket.close(1013, 'busy');
    return;
  }
  liveSessions += 1;
  socket.on('close', () => {
    liveSessions = Math.max(0, liveSessions - 1);
  });
  attachRelay(socket, {
    businessName: getBusinessName,
    serverApiKey: () => process.env.GEMINI_API_KEY || '',
  });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => {
  console.log(`Visual Intake listening on http://0.0.0.0:${port}`);
});

function shutdown(): void {
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
