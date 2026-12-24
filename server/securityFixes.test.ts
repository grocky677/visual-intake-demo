import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { isAllowedPublicOrigin, tradeLockedByOrigin } from './cors';
import { issueOwnerToken } from './dashboardAuth';
import { archiveForRetention, resetDashboardEstimates } from './dashboardEstimates';
import { readMediaToken, signMediaToken } from './estimateMedia';
import { issueFormToken } from './formToken';
import { resetRateLimits } from './limit';

const QUOTE = 'https://noblezu-landing.onrender.com';
const TRADES = [
  'https://jet-hvac.onrender.com',
  'https://jet-plumbing.onrender.com',
  'https://jet-appliance-repair.onrender.com',
  'https://jet-auto-body.onrender.com',
  'https://jet-roofing.onrender.com',
  'https://jet-fence.onrender.com',
];

function sha(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

function ownerLogin(ownerId: string, email: string, password: string) {
  return { ownerId, ownerName: `Owner ${ownerId}`, email, passwordSha256: sha(password) };
}

test('real leads still reach an owner while demo is locked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-lock-'));
  const file = path.join(dir, 'estimates.json');
  const previous = {
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    map: process.env.LEAD_OWNER_MAP,
    fallback: process.env.DEFAULT_LEAD_OWNER,
    logins: process.env.OWNER_LOGINS,
    secret: process.env.DASHBOARD_AUTH_SECRET,
  };
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.DASHBOARD_AUTH_SECRET = 'test-lock-secret';
  delete process.env.LEAD_OWNER_MAP;
  delete process.env.DEFAULT_LEAD_OWNER;
  delete process.env.OWNER_LOGINS;
  resetRateLimits();
  resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function post(origin: string, name: string) {
    const response = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        customerName: name,
        sessionId: name,
        formToken: issueFormToken(origin, Date.now() - 4_000),
        lineItems: [{ id: 'li', label: 'Diagnostic', description: 'Check', price: 10 }],
        total: 10,
      }),
    });
    const body = await response.json() as { estimate?: { id: string; ownerId: string }; uploadToken?: string };
    return { status: response.status, body };
  }

  try {
    const quote = await post(QUOTE, 'Quote Homeowner');
    assert.equal(quote.status, 201);
    assert.equal(quote.body.estimate?.ownerId, 'unassigned');
    assert.ok(quote.body.uploadToken);

    for (const origin of TRADES) {
      const created = await post(origin, `Lead ${origin}`);
      assert.equal(created.status, 201, origin);
      assert.equal(created.body.estimate?.ownerId, 'unassigned', origin);
    }

    // The live /quote page sends approvedAt: null and createdAt; a public post can never self-approve.
    const shaped = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: QUOTE },
      body: JSON.stringify({
        customerName: 'Quote Shape', createdAt: new Date().toISOString(), approvedAt: null, status: 'approved',
        formToken: issueFormToken(QUOTE, Date.now() - 4_000), total: 10,
      }),
    });
    assert.equal(shaped.status, 201);
    const shapedBody = await shaped.json() as { estimate?: { status: string; approvedAt: string | null } };
    assert.equal(shapedBody.estimate?.status, 'pending_approval');
    assert.equal(shapedBody.estimate?.approvedAt, null);

    const open = await fetch(`${base}/api/dashboard/estimates?ownerId=demo`);
    assert.equal(open.status, 401);
    const spoofed = await fetch(`${base}/api/dashboard/estimates?ownerId=demo`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(spoofed.status, 401);

    process.env.OWNER_LOGINS = JSON.stringify([
      ownerLogin('ownerA', 'a@example.test', 'owner-a-password'),
      ownerLogin('ownerB', 'b@example.test', 'owner-b-password'),
    ]);
    process.env.LEAD_OWNER_MAP = JSON.stringify({ [QUOTE]: 'ownerA', [TRADES[0]]: 'ownerA', [TRADES[3]]: 'ownerB' });
    const mapped = await post(QUOTE, 'Mapped Quote MARKER-A');
    assert.equal(mapped.status, 201);
    assert.equal(mapped.body.estimate?.ownerId, 'ownera');
    const tokenA = issueOwnerToken('ownerA', 'a@example.test');
    const tokenB = issueOwnerToken('ownerB', 'b@example.test');
    const listA = await fetch(`${base}/api/dashboard/estimates?ownerId=ownerB`, { headers: { Authorization: `Bearer ${tokenA}` } });
    const bodyA = await listA.json() as { estimates: { customerName: string; ownerId: string }[] };
    assert.equal(listA.status, 200);
    assert.ok(bodyA.estimates.some((row) => row.customerName === 'Mapped Quote MARKER-A'));
    assert.equal(bodyA.estimates.every((row) => row.ownerId === 'ownera'), true);
    const listB = await fetch(`${base}/api/dashboard/estimates`, { headers: { Authorization: `Bearer ${tokenB}` } });
    const bodyB = await listB.json() as { estimates: { customerName: string }[] };
    assert.equal(bodyB.estimates.some((row) => row.customerName === 'Mapped Quote MARKER-A'), false);

    const honey = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: QUOTE },
      body: JSON.stringify({ customerName: 'Bot Honey', hp_company_site: 'filled', formToken: issueFormToken(QUOTE, Date.now() - 4_000) }),
    });
    assert.equal(honey.status, 201);
    const afterHoney = await listA.json ? bodyA : bodyA;
    const again = await (await fetch(`${base}/api/dashboard/estimates`, { headers: { Authorization: `Bearer ${tokenA}` } })).json() as { estimates: { customerName: string }[] };
    assert.equal(again.estimates.some((row) => row.customerName === 'Bot Honey'), false);
    assert.equal(afterHoney, bodyA);

    const noOrigin = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerName: 'No Origin', ownerId: 'ownerA', formToken: issueFormToken('', Date.now() - 4_000) }),
    });
    const noOriginBody = await noOrigin.json() as { estimate?: { ownerId: string } };
    assert.equal(noOrigin.status, 201);
    assert.equal(noOriginBody.estimate?.ownerId, 'unassigned');
    const ownerStill = await (await fetch(`${base}/api/dashboard/estimates`, { headers: { Authorization: `Bearer ${tokenA}` } })).json() as { estimates: { customerName: string }[] };
    assert.equal(ownerStill.estimates.some((row) => row.customerName === 'No Origin'), false);

    const upload = await fetch(`${base}/api/dashboard/estimates/${mapped.body.estimate?.id}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: QUOTE },
      body: JSON.stringify({}),
    });
    assert.equal(upload.status, 401);
    const wrong = await fetch(`${base}/api/dashboard/estimates/${mapped.body.estimate?.id}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Intake-Token': 'wrong-token', Origin: QUOTE },
      body: JSON.stringify({}),
    });
    assert.equal(wrong.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    resetDashboardEstimates();
    if (previous.path) process.env.DASHBOARD_ESTIMATES_PATH = previous.path;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    if (previous.map) process.env.LEAD_OWNER_MAP = previous.map;
    else delete process.env.LEAD_OWNER_MAP;
    if (previous.fallback) process.env.DEFAULT_LEAD_OWNER = previous.fallback;
    else delete process.env.DEFAULT_LEAD_OWNER;
    if (previous.logins) process.env.OWNER_LOGINS = previous.logins;
    else delete process.env.OWNER_LOGINS;
    if (previous.secret) process.env.DASHBOARD_AUTH_SECRET = previous.secret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
  }
});

test('hostile origins get no CORS permission and exact trade sites still lock', () => {
  for (const origin of TRADES) {
    assert.equal(isAllowedPublicOrigin(origin), true, origin);
    assert.equal(tradeLockedByOrigin(origin), origin.slice('https://jet-'.length, -'.onrender.com'.length));
  }
  for (const origin of ['https://jet-hvac-evil.onrender.com', 'https://jet-evil.onrender.com', 'http://jet-hvac.onrender.com', 'null', 'https://jet-hvac.onrender.com/']) {
    assert.equal(isAllowedPublicOrigin(origin), false, origin);
  }
  assert.equal(isAllowedPublicOrigin('https://jet-jayver-hvac.onrender.com'), false);
  assert.equal(isAllowedPublicOrigin('https://jet-johnpaul-auto-body.onrender.com'), false);
});

test('media links expire within two hours and a 14-day token is refused', () => {
  process.env.DASHBOARD_AUTH_SECRET = 'test-media-ttl';
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const token = signMediaToken('est_1', 'ownerA', now);
  const parsed = readMediaToken(token, now);
  assert.ok(parsed);
  assert.ok(parsed.exp - now < 2 * 60 * 60 * 1000);
  assert.equal(readMediaToken(token, parsed.exp + 1), null);
  const payload = `est_1|ownerA|${now + 14 * 24 * 60 * 60 * 1000}`;
  const body = Buffer.from(payload).toString('base64url');
  const sig = createHmac('sha256', 'test-media-ttl').update(payload).digest('base64url');
  assert.equal(readMediaToken(`${body}.${sig}`, now), null);
});

test('soft delete hides a lead, keeps the file, and recover restores it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-soft-'));
  const file = path.join(dir, 'estimates.json');
  const media = path.join(dir, 'media');
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.MEDIA_DIR = media;
  process.env.DASHBOARD_AUTH_SECRET = 'test-soft-secret';
  process.env.OWNER_LOGINS = JSON.stringify([ownerLogin('ownerA', 'a@example.test', 'owner-a-password'), ownerLogin('ownerB', 'b@example.test', 'owner-b-password')]);
  process.env.LEAD_OWNER_MAP = JSON.stringify({ 'https://noblezu-landing.onrender.com': 'ownerA' });
  delete process.env.RETENTION_DAYS;
  resetRateLimits();
  resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tokenA = issueOwnerToken('ownerA', 'a@example.test');
  const tokenB = issueOwnerToken('ownerB', 'b@example.test');
  try {
    assert.ok(tokenA && tokenB);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2]);
    const created = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://noblezu-landing.onrender.com' },
      body: JSON.stringify({
        customerName: 'Soft Delete',
        trade: 'HVAC',
        sessionId: 'soft-1',
        recordingConsent: true,
        formToken: issueFormToken('https://noblezu-landing.onrender.com', Date.now() - 4_000),
        photos: [{ label: 'Plate', dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, timestampSec: 1 }],
      }),
    });
    const createdBody = await created.json() as { estimate: { id: string } };
    const id = createdBody.estimate.id;
    const removed = await fetch(`${base}/api/dashboard/estimates/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokenA}` } });
    const removedBody = await removed.json() as { ok: boolean; deletedAt: string };
    assert.equal(removed.status, 200);
    assert.equal(removedBody.ok, true);
    assert.ok(removedBody.deletedAt);
    const active = await (await fetch(`${base}/api/dashboard/estimates`, { headers: { Authorization: `Bearer ${tokenA}` } })).json() as { estimates: { id: string }[] };
    assert.equal(active.estimates.some((row) => row.id === id), false);
    const deleted = await (await fetch(`${base}/api/dashboard/estimates?view=deleted`, { headers: { Authorization: `Bearer ${tokenA}` } })).json() as { estimates: { id: string; deletedAt: string }[] };
    assert.equal(deleted.estimates.some((row) => row.id === id && row.deletedAt), true);
    const db = new DatabaseSync(`${file}.sqlite`);
    const count = db.prepare('SELECT COUNT(*) AS n FROM dashboard_estimates').get() as { n: number };
    assert.equal(Number(count.n), 1);
    db.close();
    const frames = fs.readdirSync(path.join(media, id.replace(/[^a-zA-Z0-9_-]/g, '')));
    assert.ok(frames.length > 0);
    const stranger = await fetch(`${base}/api/dashboard/estimates/${id}/recover`, { method: 'POST', headers: { Authorization: `Bearer ${tokenB}` } });
    assert.equal(stranger.status, 404);
    const recovered = await fetch(`${base}/api/dashboard/estimates/${id}/recover`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}` } });
    const recoveredBody = await recovered.json() as { estimate: { deletedAt: string | null; restoredAt: string; customerName: string } };
    assert.equal(recovered.status, 200);
    assert.equal(recoveredBody.estimate.deletedAt, null);
    assert.ok(recoveredBody.estimate.restoredAt);
    assert.equal(recoveredBody.estimate.customerName, 'Soft Delete');
    const twice = await fetch(`${base}/api/dashboard/estimates/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokenA}` } });
    const again = await fetch(`${base}/api/dashboard/estimates/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokenA}` } });
    const againBody = await again.json() as { deletedAt: string };
    const twiceBody = await twice.json() as { deletedAt: string };
    assert.equal(againBody.deletedAt, twiceBody.deletedAt);

    const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as { id: string; createdAt: string; deletedAt: string | null; restoredAt: string | null }[];
    const row = rows.find((item) => item.id === id);
    assert.ok(row);
    row.deletedAt = null;
    row.restoredAt = null;
    row.createdAt = new Date(Date.now() - 731 * 24 * 60 * 60 * 1000).toISOString();
    fs.rmSync(`${file}.sqlite`, { force: true });
    fs.writeFileSync(file, JSON.stringify(rows));
    resetDashboardEstimates();
    const archived = archiveForRetention(Date.now());
    assert.equal(archived, 1);
    assert.equal(archiveForRetention(Date.now()), 0);
    const hidden = await (await fetch(`${base}/api/dashboard/estimates`, { headers: { Authorization: `Bearer ${tokenA}` } })).json() as { estimates: { id: string }[] };
    assert.equal(hidden.estimates.some((item) => item.id === id), false);
    const brought = await fetch(`${base}/api/dashboard/estimates/${id}/recover`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}` } });
    assert.equal(brought.status, 200);
    process.env.RETENTION_DAYS = '0';
    resetDashboardEstimates();
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as { id: string; createdAt: string; archivedAt: string | null; deletedAt: string | null }[];
    const target = kept.find((item) => item.id === id);
    assert.ok(target);
    target.archivedAt = null;
    target.deletedAt = null;
    target.createdAt = new Date(Date.now() - 800 * 24 * 60 * 60 * 1000).toISOString();
    fs.rmSync(`${file}.sqlite`, { force: true });
    fs.writeFileSync(file, JSON.stringify(kept));
    resetDashboardEstimates();
    assert.equal(archiveForRetention(Date.now()), 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    resetDashboardEstimates();
    delete process.env.RETENTION_DAYS;
    delete process.env.OWNER_LOGINS;
    delete process.env.LEAD_OWNER_MAP;
  }
});

test('an owner export contains only that owner and neutralises spreadsheet formulas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-export-'));
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.DASHBOARD_AUTH_SECRET = 'test-export-secret';
  process.env.OWNER_LOGINS = JSON.stringify([
    ownerLogin('ownerA', 'a@example.test', 'owner-a-password'),
    ownerLogin('ownerB', 'b@example.test', 'owner-b-password'),
  ]);
  process.env.LEAD_OWNER_MAP = JSON.stringify({
    'https://jet-hvac.onrender.com': 'ownerA',
    'https://jet-auto-body.onrender.com': 'ownerB',
  });
  resetRateLimits();
  resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  async function lead(origin: string, name: string) {
    const response = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        customerName: name,
        sessionId: name,
        formToken: issueFormToken(origin, Date.now() - 4_000),
      }),
    });
    assert.equal(response.status, 201);
  }
  try {
    await lead('https://jet-hvac.onrender.com', 'MARKER-A');
    await lead('https://jet-auto-body.onrender.com', '=MARKER-B');
    const tokenA = issueOwnerToken('ownerA', 'a@example.test');
    const open = await fetch(`${base}/api/dashboard/export`);
    assert.equal(open.status, 401);
    const csv = await fetch(`${base}/api/dashboard/export?format=csv&ownerId=ownerB`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const text = await csv.text();
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-disposition') || '', /jet-leads-ownera-/);
    assert.match(text, /MARKER-A/);
    assert.equal(text.includes('MARKER-B'), false);
    const tokenB = issueOwnerToken('ownerB', 'b@example.test');
    const sheet = await (await fetch(`${base}/api/dashboard/export?format=csv`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    })).text();
    assert.match(sheet, /'=MARKER-B/);
    assert.equal(sheet.includes('MARKER-A'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    resetDashboardEstimates();
    delete process.env.OWNER_LOGINS;
    delete process.env.LEAD_OWNER_MAP;
  }
});

test('visible copy does not introduce Noblezu or Ember', () => {
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  const files = ['src/pages/BookPage.tsx', 'src/pages/CallPage.tsx', 'src/pages/QuotePage.tsx', 'shared/greeting.ts'];
  for (const relative of files) {
    const text = fs.readFileSync(path.join(root, relative), 'utf8');
    assert.equal(/\bNoblezu\b|\bEmber\b/.test(text), false, relative);
  }
});

test('public widget-config never exposes openai key status and realtime rejects disallowed origins', async () => {
  const { publicTenantConfig } = await import('./tenants');
  const { originAllowed } = await import('./relay');
  const { createApp } = await import('./app');
  const { resetRateLimits } = await import('./limit');
  const http = await import('node:http');

  const cfg = await publicTenantConfig('noblezu-demo');
  assert.ok(cfg);
  assert.equal('openaiConfigured' in cfg, false);
  assert.equal(typeof cfg.voiceReady, 'boolean');
  assert.equal(JSON.stringify(cfg).toLowerCase().includes('openai'), false);

  const prevNodeEnv = process.env.NODE_ENV;
  const prevOpenai = process.env.OPENAI_API_KEY;
  resetRateLimits();
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  try {
    // Disallowed origin is rejected even outside production
    const evilRes = await fetch(`http://127.0.0.1:${port}/api/realtime/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil-attacker.example' },
      body: JSON.stringify({ mode: 'hvac' }),
    });
    assert.equal(evilRes.status, 403);

    // Missing Origin is rejected in production on both HTTP realtime session and WS originAllowed
    process.env.NODE_ENV = 'production';
    assert.equal(originAllowed({ headers: {} } as import('node:http').IncomingMessage), false);
    const noOriginRes = await fetch(`http://127.0.0.1:${port}/api/realtime/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'hvac' }),
    });
    assert.equal(noOriginRes.status, 403);

    // Missing server key returns generic error without mentioning OpenAI or OPENAI_API_KEY
    delete process.env.OPENAI_API_KEY;
    const noKeyRes = await fetch(`http://127.0.0.1:${port}/api/realtime/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://hvac.calljetai.com' },
      body: JSON.stringify({ mode: 'hvac' }),
    });
    assert.equal(noKeyRes.status, 503);
    const noKeyText = await noKeyRes.text();
    assert.equal(/openai|api_key/i.test(noKeyText), false);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevOpenai === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenai;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
