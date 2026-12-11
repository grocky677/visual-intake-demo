import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer } from 'ws';
import { cleanPersonName, cleanPhone } from '../shared/clean';
import type { TranscriptLine } from '../shared/types';
import { isMode, isStatus, isUrgency } from '../shared/types';
import { originAllowed, attachRelay } from './relay';
import { redact } from './redact';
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
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    businessName: getBusinessName(),
    liveModel: process.env.GEMINI_LIVE_MODEL || 'gemini-4-live',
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
    const structured = await structureBrief({
      mode: req.body.mode,
      customerName,
      transcript,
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
      fields: structured.fields,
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
const sockets = new WebSocketServer({ server, path: '/api/live', maxPayload: 3 * 1024 * 1024 });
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
