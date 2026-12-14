import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';
import { TRADE_SITE_ORIGINS, isAllowedPublicOrigin, modeFitsOrigin } from './cors';
import { issueFormToken } from './formToken';
import { JAYVER_OWNER_NAME, JOHNPAUL_OWNER_NAME, issueOwnerToken } from './dashboardAuth';
import { resetRateLimits } from './limit';

const DASHBOARD = 'https://noblezu-landing.onrender.com';
const RETIRED = ['https://jet-electrical.onrender.com'];
const HVAC_SITE = 'https://jet-hvac.onrender.com';
const AUTO_SITE = 'https://jet-auto-body.onrender.com';
const ACTIVE = [
  HVAC_SITE,
  'https://jet-plumbing.onrender.com',
  'https://jet-appliance-repair.onrender.com',
  AUTO_SITE,
  'https://jet-roofing.onrender.com',
  'https://jet-fence.onrender.com',
];

function labelAddress(label: string): string {
  return [label, 'example.test'].join('@');
}

test('trade origins allow roofing, fence, and the personal HVAC site, and drop electrical', () => {
  assert.deepEqual([...TRADE_SITE_ORIGINS], ACTIVE);
  for (const origin of ACTIVE) assert.equal(isAllowedPublicOrigin(origin), true);
  for (const origin of RETIRED) {
    assert.equal(TRADE_SITE_ORIGINS.includes(origin), false);
    assert.equal(isAllowedPublicOrigin(origin), false);
  }
  assert.equal(isAllowedPublicOrigin(DASHBOARD), true);
  assert.equal(isAllowedPublicOrigin('http://localhost:5173'), true);
  assert.equal(JAYVER_OWNER_NAME, "Jayver's Heating & Cooling");
  assert.equal(JOHNPAUL_OWNER_NAME, "JohnPaul's Auto Body & Detailing");
  assert.equal(modeFitsOrigin(HVAC_SITE, 'hvac'), true);
  assert.equal(modeFitsOrigin(AUTO_SITE, 'auto-body'), true);
  assert.equal(modeFitsOrigin(AUTO_SITE, 'hvac'), false);
  assert.equal(isAllowedPublicOrigin('https://jet-hvac-evil.onrender.com'), false);
  assert.equal(isAllowedPublicOrigin('https://jet-evil.onrender.com'), false);
  assert.equal(modeFitsOrigin('https://jet-hvac.onrender.com', 'hvac'), true);
  assert.equal(modeFitsOrigin('https://jet-plumbing.onrender.com', 'plumbing'), true);
  assert.equal(modeFitsOrigin('https://jet-appliance-repair.onrender.com', 'appliance-repair'), true);
  assert.equal(modeFitsOrigin('https://jet-auto-body.onrender.com', 'auto-body'), true);
  for (const mode of ['plumbing', 'appliance-repair', 'auto-body', 'roofing', 'electrical', 'fence']) {
    assert.equal(modeFitsOrigin(HVAC_SITE, mode), mode === 'hvac');
    assert.equal(modeFitsOrigin('https://jet-hvac.onrender.com', mode), false);
  }
  assert.equal(modeFitsOrigin(DASHBOARD, 'plumbing'), true);
  assert.equal(modeFitsOrigin('', 'plumbing'), true);
});

test('owner login secrets are not hardcoded', () => {
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  const authSource = fs.readFileSync(path.join(root, 'server', 'dashboardAuth.ts'), 'utf8');
  assert.doesNotMatch(authSource, /@/);
  assert.doesNotMatch(authSource, /[a-f0-9]{64}/i);
  const skip = new Set(['node_modules', 'dist', '.git', 'data', 'coverage']);
  const offenders: string[] = [];
  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name === 'package-lock.json') continue;
      const ext = path.extname(entry.name);
      if (!['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.html', '.css', '.example', '.svg', '.txt'].includes(ext) && entry.name !== '.env.example') continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/(?:JAYVER|JOHNPAUL)_LOGIN_(?:EMAIL|PASSWORD(?:_SHA256)?)\s*[:=]\s*['"][^'"]+['"]/.test(text)) offenders.push(full);
      if (/['"][a-fA-F0-9]{64}['"]/.test(text)) offenders.push(`${full} hash`);
    }
  }
  walk(root);
  assert.deepEqual(offenders, []);
});

test('jayver estimates stay isolated and login is verified on the server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-jayver-'));
  const file = path.join(dir, 'estimates.json');
  const previous = {
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    email: process.env.JAYVER_LOGIN_EMAIL,
    hash: process.env.JAYVER_LOGIN_PASSWORD_SHA256,
    johnEmail: process.env.JOHNPAUL_LOGIN_EMAIL,
    johnHash: process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    session: process.env.SESSION_SECRET,
    owner: process.env.OWNER_ID,
  };
  const email = labelAddress('jayver.owner');
  const johnEmail = labelAddress('johnpaul.owner');
  const otherEmail = labelAddress('someone.else');
  const password = ['correct', 'horse', 'battery'].join('-');
  const johnPassword = ['paint', 'booth', 'key'].join('-');
  const wrongPassword = ['wrong', 'secret'].join('-');
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.JAYVER_LOGIN_EMAIL = email;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = createHash('sha256').update(password).digest('hex');
  process.env.JOHNPAUL_LOGIN_EMAIL = johnEmail;
  process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256 = createHash('sha256').update(johnPassword).digest('hex');
  process.env.DASHBOARD_AUTH_SECRET = ['test', 'dashboard', 'secret'].join('-');
  process.env.LEAD_OWNER_MAP = JSON.stringify({
    [HVAC_SITE]: 'jayver',
    [AUTO_SITE]: 'johnpaul',
  });
  delete process.env.OWNER_ID;
  resetRateLimits();
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function call(url: string, init?: RequestInit & { origin?: string; token?: string }) {
    const headers = new Headers(init?.headers);
    let body = init?.body;
    const method = init?.method || 'GET';
    if (typeof body === 'string' && method === 'POST' && (url.includes('/api/dashboard/estimates') || url.endsWith('/api/briefs')) && !url.includes('/media')) {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        if (!parsed.formToken) parsed.formToken = issueFormToken(init?.origin || DASHBOARD, Date.now() - 4_000);
        body = JSON.stringify(parsed);
      } catch {
        /* not json */
      }
    }
    if (body && typeof body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    if (init?.origin) headers.set('Origin', init.origin);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    const response = await fetch(url, { ...init, body, headers });
    const text = await response.text();
    return {
      status: response.status,
      origin: response.headers.get('access-control-allow-origin'),
      allowHeaders: response.headers.get('access-control-allow-headers'),
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  const quote = {
    trade: 'HVAC',
    customerName: 'Ada Lovelace',
    issueTitle: 'No heat',
    lineItems: [{ id: 'li_1', label: 'Diagnostic', description: 'Safety check', price: 89 }],
    total: 89,
  };

  try {
    const preflight = await call(`${base}/api/dashboard/auth/login`, { method: 'OPTIONS', origin: DASHBOARD });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.origin, DASHBOARD);
    assert.match(preflight.allowHeaders || '', /Authorization/);
    assert.match(preflight.allowHeaders || '', /Content-Type/);

    const jayverPreflight = await call(`${base}/api/dashboard/estimates`, { method: 'OPTIONS', origin: HVAC_SITE });
    assert.equal(jayverPreflight.status, 204);
    assert.equal(jayverPreflight.origin, HVAC_SITE);

    delete process.env.JAYVER_LOGIN_EMAIL;
    delete process.env.JOHNPAUL_LOGIN_EMAIL;
    const unconfigured = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email, password }),
    });
    assert.equal(unconfigured.status, 503);
    process.env.JAYVER_LOGIN_EMAIL = email;
    process.env.JOHNPAUL_LOGIN_EMAIL = johnEmail;

    const badPassword = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email, password: wrongPassword }),
    });
    assert.equal(badPassword.status, 401);
    assert.equal(badPassword.body.error, 'Invalid email or password.');

    const badEmail = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email: otherEmail, password }),
    });
    assert.equal(badEmail.status, 401);
    assert.equal(badEmail.body.error, 'Invalid email or password.');

    const loggedIn = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email: email.toUpperCase(), password }),
    });
    assert.equal(loggedIn.status, 200);
    assert.equal(loggedIn.body.ok, true);
    assert.equal(loggedIn.body.ownerId, JAYVER_OWNER_ID);
    assert.equal(loggedIn.body.ownerName, JAYVER_OWNER_NAME);
    assert.equal(loggedIn.body.email, email);
    const token = String(loggedIn.body.token);
    assert.match(token, /^[^.]+\.[^.]+$/);
    const claims = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as { ownerId: string; ownerName: string; email: string; iat: number; exp: number };
    assert.equal(claims.ownerId, JAYVER_OWNER_ID);
    assert.equal(claims.ownerName, JAYVER_OWNER_NAME);
    assert.equal(claims.email, email);
    assert.equal(typeof claims.iat, 'number');
    assert.ok(claims.exp > claims.iat);

    const johnLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email: johnEmail, password: johnPassword }),
    });
    assert.equal(johnLogin.status, 200);
    assert.equal(johnLogin.body.ownerId, JOHNPAUL_OWNER_ID);
    assert.equal(johnLogin.body.ownerName, JOHNPAUL_OWNER_NAME);
    assert.equal(johnLogin.body.email, johnEmail);
    const johnToken = String(johnLogin.body.token);
    const johnWrong = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email: johnEmail, password: wrongPassword }),
    });
    assert.equal(johnWrong.status, 401);

    const meDenied = await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD });
    assert.equal(meDenied.status, 401);
    const me = await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD, token });
    assert.equal(me.status, 200);
    assert.equal(me.body.ownerId, JAYVER_OWNER_ID);
    assert.equal(me.body.email, email);
    const [tokenBody, tokenSig] = token.split('.');
    const flipped = tokenSig.slice(-1) === 'a' ? 'b' : 'a';
    const tampered = await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD, token: `${tokenBody}.${tokenSig.slice(0, -1)}${flipped}` });
    assert.equal(tampered.status, 401);
    const expired = issueOwnerToken(JAYVER_OWNER_ID, email, Date.now() - 31 * 24 * 60 * 60 * 1000);
    const stale = await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD, token: expired });
    assert.equal(stale.status, 401);

    const demo = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ ...quote, customerName: 'Demo Customer', sessionId: 'demo-session' }),
    });
    assert.equal(demo.status, 201);
    const demoEstimate = demo.body.estimate as { id: string; ownerId: string; customerName: string };
    assert.equal(demoEstimate.ownerId, 'unassigned');
    assert.equal(demoEstimate.customerName, 'Demo Customer');

    const jayver = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ ...quote, customerName: 'Jayver Customer', sessionId: 'jayver-session', ownerId: 'demo' }),
    });
    assert.equal(jayver.status, 201);
    const jayverEstimate = jayver.body.estimate as { id: string; ownerId: string; customerName: string };
    assert.equal(jayverEstimate.ownerId, JAYVER_OWNER_ID);
    assert.notEqual(jayverEstimate.id, demoEstimate.id);

    const listedDemo = await call(`${base}/api/dashboard/estimates`, { origin: DASHBOARD });
    assert.equal(listedDemo.status, 401);

    const hidden = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD });
    assert.equal(hidden.status, 401);
    const listedJayver = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    const jayverRows = listedJayver.body.estimates as { id: string; ownerId: string }[];
    assert.equal(listedJayver.status, 200);
    assert.equal(jayverRows.length, 1);
    assert.equal(jayverRows[0].id, jayverEstimate.id);

    const johnpaul = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: AUTO_SITE,
      body: JSON.stringify({ ...quote, trade: 'Auto Body', mode: 'auto-body', customerName: 'JohnPaul Customer', sessionId: 'johnpaul-session', ownerId: JAYVER_OWNER_ID }),
    });
    assert.equal(johnpaul.status, 201);
    const johnpaulEstimate = johnpaul.body.estimate as { id: string; ownerId: string };
    assert.equal(johnpaulEstimate.ownerId, JOHNPAUL_OWNER_ID);

    const johnpaulWrongTrade = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: AUTO_SITE,
      body: JSON.stringify({ ...quote, mode: 'hvac', sessionId: 'johnpaul-hvac' }),
    });
    assert.equal(johnpaulWrongTrade.status, 400);
    assert.match(String(johnpaulWrongTrade.body.error), /own trade/);
    const johnpaulRealtime = await call(`${base}/api/realtime/session`, {
      method: 'POST',
      origin: AUTO_SITE,
      body: JSON.stringify({ mode: 'hvac' }),
    });
    assert.equal(johnpaulRealtime.status, 400);
    assert.match(String(johnpaulRealtime.body.error), /own trade/);

    const jayverSeesPaul = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token });
    assert.equal(jayverSeesPaul.status, 200);
    assert.equal((jayverSeesPaul.body.estimates as { id: string }[]).some((row) => row.id === johnpaulEstimate.id), false);
    const paulSeesJayver = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.equal(paulSeesJayver.status, 200);
    assert.equal((paulSeesJayver.body.estimates as { id: string }[]).some((row) => row.id === jayverEstimate.id), false);
    const paulList = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    const paulRows = paulList.body.estimates as { id: string; ownerId: string }[];
    assert.equal(paulList.status, 200);
    assert.deepEqual(paulRows.map((row) => row.id), [johnpaulEstimate.id]);
    assert.equal(paulRows[0].ownerId, JOHNPAUL_OWNER_ID);
    const demoAfter = await call(`${base}/api/dashboard/estimates`, { origin: DASHBOARD });
    assert.equal(demoAfter.status, 401);

    const crossPatch = await call(`${base}/api/dashboard/estimates/${johnpaulEstimate.id}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token,
      body: JSON.stringify({ status: 'hold', ownerNote: 'Wrong owner.' }),
    });
    assert.equal(crossPatch.status, 404);
    const paulStill = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.equal((paulStill.body.estimates as { id: string }[]).some((row) => row.id === johnpaulEstimate.id), true);
    const futureOwner = await call(`${base}/api/dashboard/estimates?ownerId=futureowner`, { origin: DASHBOARD, token });
    assert.equal(futureOwner.status, 200);
    assert.equal((futureOwner.body.estimates as { ownerId: string }[]).every((row) => row.ownerId === JAYVER_OWNER_ID), true);

    const wrongTrade = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ ...quote, trade: 'Plumbing', mode: 'plumbing', sessionId: 'wrong-trade' }),
    });
    assert.equal(wrongTrade.status, 400);
    assert.match(String(wrongTrade.body.error), /own trade/);

    const hvacSite = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: 'https://jet-hvac.onrender.com',
      body: JSON.stringify({ ...quote, mode: 'plumbing', sessionId: 'hvac-site-plumbing' }),
    });
    assert.equal(hvacSite.status, 400);

    const realtime = await call(`${base}/api/realtime/session`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ mode: 'plumbing' }),
    });
    assert.equal(realtime.status, 400);
    assert.match(String(realtime.body.error), /own trade/);

    const brief = await call(`${base}/api/briefs`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ mode: 'electrical' }),
    });
    assert.equal(brief.status, 400);

    const fromSite = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ ...quote, customerName: 'From the site', sessionId: 'site-session' }),
    });
    assert.equal(fromSite.status, 201);
    assert.equal((fromSite.body.estimate as { ownerId: string }).ownerId, JAYVER_OWNER_ID);

    const spoof = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: 'https://evil.example',
      body: JSON.stringify({ ...quote, customerName: 'Spoofed', ownerId: JAYVER_OWNER_ID, sessionId: 'spoof-session' }),
    });
    assert.equal(spoof.status, 201);
    assert.equal((spoof.body.estimate as { ownerId: string }).ownerId, 'unassigned');

    const patchDenied = await call(`${base}/api/dashboard/estimates/${jayverEstimate.id}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      body: JSON.stringify({ status: 'hold', ownerNote: 'Should not land.', ownerId: 'demo' }),
    });
    assert.equal(patchDenied.status, 401);
    const patched = await call(`${base}/api/dashboard/estimates/${jayverEstimate.id}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token,
      body: JSON.stringify({ status: 'hold', ownerNote: 'Call them tomorrow.', ownerId: 'demo' }),
    });
    assert.equal(patched.status, 200);
    const patchedEstimate = patched.body.estimate as { status: string; ownerId: string; ownerNote: string };
    assert.equal(patchedEstimate.status, 'hold');
    assert.equal(patchedEstimate.ownerId, JAYVER_OWNER_ID);
    assert.equal(patchedEstimate.ownerNote, 'Call them tomorrow.');

    const clearDemo = await call(`${base}/api/dashboard/estimates`, { method: 'DELETE', origin: DASHBOARD });
    assert.equal(clearDemo.status, 401);
    const afterDemoClear = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    const stillJayver = afterDemoClear.body.estimates as { id: string }[];
    assert.ok(stillJayver.some((row) => row.id === jayverEstimate.id));

    const clearDenied = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { method: 'DELETE', origin: DASHBOARD });
    assert.equal(clearDenied.status, 401);
    const stillThere = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    assert.ok((stillThere.body.estimates as { id: string }[]).some((row) => row.id === jayverEstimate.id));

    const cleared = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { method: 'DELETE', origin: DASHBOARD, token });
    assert.equal(cleared.status, 200);
    assert.equal(typeof cleared.body.count, 'number');
    const emptyJayver = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    assert.deepEqual(emptyJayver.body.estimates, []);
    const paulAfterJayverClear = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.equal((paulAfterJayverClear.body.estimates as { id: string }[]).some((row) => row.id === johnpaulEstimate.id), true);
    const paulCleared = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { method: 'DELETE', origin: DASHBOARD, token: johnToken });
    assert.equal(paulCleared.status, 200);
    const paulGone = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.deepEqual(paulGone.body.estimates, []);
    const jayverStillHidden = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.equal(jayverStillHidden.status, 200);
    assert.equal((jayverStillHidden.body.estimates as { id: string }[]).some((row) => row.id === jayverEstimate.id), false);

    const published = dash.publishBriefEstimate({
      id: 'live-jayver-1',
      mode: 'hvac',
      source: 'live',
      createdAt: 1_700_000_000_000,
      customerName: 'Site Caller',
      customerPhone: '555-0100',
      urgency: 'standard',
      headline: 'No heat',
      summary: 'Furnace is quiet.',
      address: '1 Main',
      fields: {},
      transcript: [],
      snapshots: [],
      hasRecording: false,
      recordingUrl: '',
      quote: {
        scope: { procedure: ['Check the igniter.'], jobSummary: [] },
        priced: { lines: [{ scenario: 'base', creditsTowardRepair: false, lowCents: 8900, highCents: 8900, description: 'Diagnostic', code: 'DIAG', notes: '', kind: 'diagnostic' }], taxLowCents: 0, creditDiagnosticFee: false, creditLowCents: 0 },
      },
    } as unknown as import('../shared/types').VisualBrief, JAYVER_OWNER_ID);
    assert.equal(published?.ownerId, JAYVER_OWNER_ID);
    const again = dash.publishBriefEstimate({
      id: 'live-jayver-1',
      mode: 'hvac',
      source: 'live',
      createdAt: 1_700_000_000_000,
      customerName: 'Site Caller',
      customerPhone: '555-0100',
      urgency: 'standard',
      headline: 'No heat',
      summary: 'Second pass.',
      address: '1 Main',
      fields: {},
      transcript: [],
      snapshots: [],
      hasRecording: false,
      recordingUrl: '',
      quote: { scope: { procedure: ['Check the igniter.'], jobSummary: [] }, priced: { lines: [], taxLowCents: 0, creditDiagnosticFee: false, creditLowCents: 0 } },
    } as unknown as import('../shared/types').VisualBrief);
    assert.equal(again?.id, published?.id);
    assert.equal(again?.ownerId, JAYVER_OWNER_ID);
    const demoList = await call(`${base}/api/dashboard/estimates`, { origin: DASHBOARD });
    assert.equal(demoList.status, 401);

    fs.writeFileSync(file, JSON.stringify([{ id: 'est_legacy', createdAt: '2020-01-01T00:00:00.000Z', customerName: 'Legacy Person', trade: 'HVAC' }]));
    dash.resetDashboardEstimates();
    const legacy = await call(`${base}/api/dashboard/estimates`, { origin: DASHBOARD });
    assert.equal(legacy.status, 401);
    const legacyHidden = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    assert.equal((legacyHidden.body.estimates as { id: string }[]).some((row) => row.id === 'est_legacy'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    dash.resetDashboardEstimates();
    if (previous.path) process.env.DASHBOARD_ESTIMATES_PATH = previous.path;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    if (previous.email) process.env.JAYVER_LOGIN_EMAIL = previous.email;
    else delete process.env.JAYVER_LOGIN_EMAIL;
    if (previous.hash) process.env.JAYVER_LOGIN_PASSWORD_SHA256 = previous.hash;
    else delete process.env.JAYVER_LOGIN_PASSWORD_SHA256;
    if (previous.johnEmail) process.env.JOHNPAUL_LOGIN_EMAIL = previous.johnEmail;
    else delete process.env.JOHNPAUL_LOGIN_EMAIL;
    if (previous.johnHash) process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256 = previous.johnHash;
    else delete process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256;
    if (previous.secret) process.env.DASHBOARD_AUTH_SECRET = previous.secret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
    if (previous.session) process.env.SESSION_SECRET = previous.session;
    else delete process.env.SESSION_SECRET;
    if (previous.owner) process.env.OWNER_ID = previous.owner;
    else delete process.env.OWNER_ID;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
