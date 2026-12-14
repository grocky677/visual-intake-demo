import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  CALLJET_LANDING_ORIGINS,
  CALLJET_TRADE_ORIGINS,
  DASHBOARD_ORIGIN,
  DEMO_ORIGIN,
  TRADE_SITE_ORIGINS,
  assignLeadOwner,
  isAllowedPublicOrigin,
  isOwnerCredentialOrigin,
  publicCorsOrigin,
  tradeLockedByOrigin,
} from './cors';
import { resetDashboardEstimates } from './dashboardEstimates';
import { issueFormToken } from './formToken';
import { originAllowed } from './relay';
import { resetRateLimits } from './limit';

const CALLJET_TRADES: { origin: string; mode: 'hvac' | 'plumbing' | 'appliance-repair' | 'auto-body' | 'roofing' | 'fence' }[] = [
  { origin: 'https://hvac.calljetai.com', mode: 'hvac' },
  { origin: 'https://plumbing.calljetai.com', mode: 'plumbing' },
  { origin: 'https://appliance.calljetai.com', mode: 'appliance-repair' },
  { origin: 'https://autobody.calljetai.com', mode: 'auto-body' },
  { origin: 'https://roofing.calljetai.com', mode: 'roofing' },
  { origin: 'https://fence.calljetai.com', mode: 'fence' },
];

function headerOrigin(origin: string | undefined): string | null {
  return publicCorsOrigin(origin);
}

test('public CORS echoes the trade sites, jet previews, and the owner dashboard', () => {
  assert.equal(headerOrigin(undefined), '*');
  assert.equal(headerOrigin(DASHBOARD_ORIGIN), DASHBOARD_ORIGIN);
  assert.equal(headerOrigin(DEMO_ORIGIN), DEMO_ORIGIN);
  assert.equal(headerOrigin('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(headerOrigin('http://127.0.0.1:4173'), 'http://127.0.0.1:4173');
  for (const origin of TRADE_SITE_ORIGINS) assert.equal(headerOrigin(origin), origin);
  for (const origin of CALLJET_LANDING_ORIGINS) {
    assert.equal(headerOrigin(origin), origin);
    assert.equal(isAllowedPublicOrigin(origin), true);
    assert.equal(isOwnerCredentialOrigin(origin), true);
    assert.equal(tradeLockedByOrigin(origin), null);
  }
  assert.deepEqual([...CALLJET_TRADE_ORIGINS], CALLJET_TRADES.map((host) => host.origin));
  for (const host of CALLJET_TRADES) {
    assert.equal(headerOrigin(host.origin), host.origin);
    assert.equal(isAllowedPublicOrigin(host.origin), true);
    assert.equal(tradeLockedByOrigin(host.origin), host.mode);
    assert.equal(isOwnerCredentialOrigin(host.origin), false);
  }
  assert.equal(isOwnerCredentialOrigin(DASHBOARD_ORIGIN), true);
  for (const origin of [
    'https://jet-hvac-pr-42.onrender.com',
    'https://evil.example',
    'https://calljetai.com.evil.example',
    'https://hvac.calljetai.com.evil.example',
    'https://evil.calljetai.com',
    'http://calljetai.com',
    'http://hvac.calljetai.com',
    'https://calljetai.com/',
    'https://electrical.calljetai.com',
    'https://www.hvac.calljetai.com',
    'https://auto-body.calljetai.com',
    'https://appliance-repair.calljetai.com',
  ]) {
    assert.equal(headerOrigin(origin), null, origin);
    assert.equal(isAllowedPublicOrigin(origin), false, origin);
  }
  assert.equal(tradeLockedByOrigin('https://jet-hvac.onrender.com'), 'hvac');
  assert.equal(tradeLockedByOrigin('https://jet-appliance-repair.onrender.com'), 'appliance-repair');
  assert.equal(tradeLockedByOrigin('https://jet-auto-body-pr-9.onrender.com'), null);
  assert.equal(tradeLockedByOrigin(DASHBOARD_ORIGIN), null);
  assert.equal(tradeLockedByOrigin(DEMO_ORIGIN), null);
});

test('websocket origins allow the standalone sites and still allow the API host', () => {
  const allowed = (origin: string, host = 'visual-intake-demo.onrender.com') =>
    originAllowed({ headers: { origin, host } } as unknown as import('node:http').IncomingMessage);
  assert.equal(allowed('https://jet-plumbing.onrender.com'), true);
  assert.equal(allowed('https://jet-roofing.onrender.com'), true);
  assert.equal(allowed('https://jet-fence.onrender.com'), true);
  assert.equal(allowed('https://jet-electrical.onrender.com'), false);
  assert.equal(allowed(DASHBOARD_ORIGIN), true);
  assert.equal(allowed(DEMO_ORIGIN), true);
  assert.equal(allowed('https://calljetai.com'), true);
  assert.equal(allowed('https://www.calljetai.com'), true);
  for (const origin of CALLJET_TRADE_ORIGINS) assert.equal(allowed(origin), true, origin);
  assert.equal(allowed('https://electrical.calljetai.com'), false);
  assert.equal(allowed('https://hvac.calljetai.com.evil.example'), false);
  assert.equal(allowed('https://evil.example'), false);
  assert.equal(allowed('https://shop.example', 'shop.example'), true);
});

test('GET / is archived and the public API stays open to the trade sites', async () => {
  resetRateLimits();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function call(path: string, init?: RequestInit & { origin?: string }) {
    const response = await fetch(base + path, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.origin ? { Origin: init.origin } : {}),
        ...(init?.headers || {}),
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      origin: response.headers.get('access-control-allow-origin'),
      credentials: response.headers.get('access-control-allow-credentials'),
      methods: response.headers.get('access-control-allow-methods'),
      headers: response.headers.get('access-control-allow-headers'),
      text,
    };
  }

  try {
    const archived = await call('/');
    assert.equal(archived.status, 410);
    assert.match(archived.text, /Archived/);
    assert.doesNotMatch(archived.text, /Heating|Plumbing|Roofing|Electrical|Appliance|Auto Body|Noblezu|Ember/i);

    const index = await call('/index.html');
    assert.equal(index.status, 410);

    const health = await call('/api/health');
    assert.notEqual(health.status, 410);
    assert.match(health.text, /"server":"up"/);

    const live = await call('/healthz');
    assert.notEqual(live.status, 410);

    for (const origin of TRADE_SITE_ORIGINS) {
      const preflight = await call('/api/realtime/session', { method: 'OPTIONS', origin });
      assert.equal(preflight.status, 204, origin);
      assert.equal(preflight.origin, origin);
      assert.match(preflight.methods || '', /GET, POST, PUT, PATCH, DELETE, OPTIONS/);
      assert.match(preflight.headers || '', /Content-Type/);
      assert.match(preflight.headers || '', /X-Intake-Token/);

      const quotes = await call('/api/dashboard/estimates', { method: 'OPTIONS', origin });
      assert.equal(quotes.status, 204, origin);
      assert.equal(quotes.origin, origin);

      const briefs = await call('/api/briefs', { method: 'OPTIONS', origin });
      assert.equal(briefs.status, 204, origin);
      assert.equal(briefs.origin, origin);
    }

    for (const origin of CALLJET_TRADE_ORIGINS) {
      const booking = await call('/api/booking/example-token', {
        method: 'OPTIONS',
        origin,
        headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
      });
      assert.equal(booking.status, 204, origin);
      assert.equal(booking.origin, origin);
      assert.notEqual(booking.origin, '*');
      assert.match(booking.methods || '', /POST/);
    }

    const dashboard = await call('/api/dashboard/estimates', { origin: DASHBOARD_ORIGIN });
    assert.equal(dashboard.status, 401);
    assert.equal(dashboard.origin, DASHBOARD_ORIGIN);
    assert.equal(dashboard.credentials, 'true');

    const blocked = await call('/api/dashboard/estimates', { origin: 'https://evil.example' });
    assert.equal(blocked.origin, null);

    const wrongTrade = await call('/api/briefs', {
      method: 'POST',
      origin: 'https://jet-hvac.onrender.com',
      body: JSON.stringify({ mode: 'plumbing' }),
    });
    assert.equal(wrongTrade.status, 400);
    assert.match(wrongTrade.text, /own trade/);
    assert.equal(wrongTrade.origin, 'https://jet-hvac.onrender.com');
    assert.doesNotMatch(wrongTrade.text, /plumbing/i);

    const ownTrade = await call('/api/realtime/session', {
      method: 'POST',
      origin: 'https://jet-auto-body.onrender.com',
      body: JSON.stringify({ mode: 'auto-body' }),
    });
    assert.notEqual(ownTrade.status, 410);
    assert.doesNotMatch(ownTrade.text, /own trade/);
    assert.equal(ownTrade.origin, 'https://jet-auto-body.onrender.com');

    const shared = await call('/api/public/tenants/noblezu-demo/widget-config');
    assert.equal(shared.status, 200);
    assert.match(shared.text, /refrigerant/);
    assert.match(shared.text, /gas utility/);

    const plumbing = await call('/api/public/tenants/noblezu-demo/widget-config', {
      origin: 'https://jet-plumbing.onrender.com',
    });
    assert.equal(plumbing.status, 200);
    assert.match(plumbing.text, /pressurized pipes/);
    assert.match(plumbing.text, /main water valve/);
    assert.doesNotMatch(plumbing.text, /refrigerant|gas utility/);

    const roofing = await call('/api/public/tenants/noblezu-demo/widget-config', {
      origin: 'https://jet-roofing.onrender.com',
    });
    assert.match(roofing.text, /Never climb onto the roof/);
    assert.doesNotMatch(roofing.text, /refrigerant|gas utility/);

    for (const host of CALLJET_TRADES) {
      const preflight = await call('/api/realtime/session', { method: 'OPTIONS', origin: host.origin });
      assert.equal(preflight.status, 204, host.origin);
      assert.equal(preflight.origin, host.origin);
      assert.equal(preflight.credentials, null);
      const briefs = await call('/api/briefs', { method: 'OPTIONS', origin: host.origin });
      assert.equal(briefs.status, 204, host.origin);
      assert.equal(briefs.origin, host.origin);
      const part = await call('/api/briefs/brief-1/recording/part', { method: 'OPTIONS', origin: host.origin });
      assert.equal(part.status, 204, host.origin);
      assert.equal(part.origin, host.origin);
      const widget = await call('/api/public/tenants/noblezu-demo/widget-config', { origin: host.origin });
      assert.equal(widget.status, 200, host.origin);
      assert.equal(widget.origin, host.origin);
      const token = await call('/api/public/form-token', { origin: host.origin });
      assert.equal(token.status, 200, host.origin);
      assert.equal(token.origin, host.origin);
      assert.doesNotMatch(token.text, /not allowed/);
    }

    const hvacWrong = await call('/api/briefs', {
      method: 'POST',
      origin: 'https://hvac.calljetai.com',
      body: JSON.stringify({ mode: 'plumbing' }),
    });
    assert.equal(hvacWrong.status, 400);
    assert.match(hvacWrong.text, /own trade/);
    assert.equal(hvacWrong.origin, 'https://hvac.calljetai.com');

    const hvacOwn = await call('/api/realtime/session', {
      method: 'POST',
      origin: 'https://hvac.calljetai.com',
      body: JSON.stringify({ mode: 'hvac' }),
    });
    assert.doesNotMatch(hvacOwn.text, /own trade/);
    assert.equal(hvacOwn.origin, 'https://hvac.calljetai.com');

    const calljetPlumbing = await call('/api/public/tenants/noblezu-demo/widget-config', {
      origin: 'https://plumbing.calljetai.com',
    });
    assert.match(calljetPlumbing.text, /pressurized pipes/);
    assert.doesNotMatch(calljetPlumbing.text, /refrigerant|gas utility/);

    for (const origin of CALLJET_LANDING_ORIGINS) {
      const login = await call('/api/dashboard/auth/login', { method: 'OPTIONS', origin });
      assert.equal(login.status, 204, origin);
      assert.equal(login.origin, origin);
      assert.equal(login.credentials, 'true');
      const session = await call('/api/dashboard/session', { method: 'OPTIONS', origin });
      assert.equal(session.status, 204, origin);
      assert.equal(session.origin, origin);
      assert.equal(session.credentials, 'true');
      const me = await call('/api/dashboard/auth/me', { origin });
      assert.equal(me.status, 401, origin);
      assert.equal(me.origin, origin);
      assert.equal(me.credentials, 'true');
      const sessionGet = await call('/api/dashboard/session', { origin });
      assert.equal(sessionGet.origin, origin);
      assert.equal(sessionGet.credentials, 'true');
      const token = await call('/api/public/form-token', { origin });
      assert.equal(token.status, 200, origin);
      assert.equal(token.origin, origin);
      assert.equal(token.credentials, 'true');
    }

    const blockedToken = await call('/api/public/form-token', { origin: 'https://evil.calljetai.com' });
    assert.equal(blockedToken.status, 403);
    assert.equal(blockedToken.origin, null);
    assert.match(blockedToken.text, /not allowed/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('calljet landing quotes use owner jet and trade subdomains stay with the onrender trade sites', async () => {
  const previous = {
    map: process.env.LEAD_OWNER_MAP,
    fallback: process.env.DEFAULT_LEAD_OWNER,
    logins: process.env.OWNER_LOGINS,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    path: process.env.DASHBOARD_ESTIMATES_PATH,
  };
  const sha = createHash('sha256').update('jet-owner-password').digest('hex');
  process.env.OWNER_LOGINS = JSON.stringify([
    { ownerId: 'jet', ownerName: 'Jet', email: 'jet.owner@example.test', passwordSha256: sha },
    { ownerId: 'ownerA', ownerName: 'Owner A', email: 'owner.a@example.test', passwordSha256: sha },
  ]);
  process.env.DASHBOARD_AUTH_SECRET = 'test-calljet-origin-secret';
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vi-calljet-')), 'estimates.json');
  delete process.env.LEAD_OWNER_MAP;
  delete process.env.DEFAULT_LEAD_OWNER;
  resetRateLimits();
  resetDashboardEstimates();
  try {
    for (const origin of [DASHBOARD_ORIGIN, ...CALLJET_LANDING_ORIGINS]) {
      const assignment = assignLeadOwner(origin);
      assert.equal(assignment.ownerId, 'jet', origin);
      assert.equal(assignment.held, false, origin);
    }
    for (const origin of [...TRADE_SITE_ORIGINS, ...CALLJET_TRADE_ORIGINS]) {
      const assignment = assignLeadOwner(origin);
      assert.equal(assignment.ownerId, 'unassigned', origin);
      assert.equal(assignment.held, true, origin);
    }

    process.env.LEAD_OWNER_MAP = JSON.stringify({
      [DASHBOARD_ORIGIN]: 'jet',
      'https://jet-hvac.onrender.com': 'ownerA',
    });
    assert.equal(JSON.parse(process.env.LEAD_OWNER_MAP)['https://hvac.calljetai.com'], undefined);
    assert.equal(assignLeadOwner('https://calljetai.com').ownerId, 'jet');
    assert.equal(assignLeadOwner('https://www.calljetai.com').ownerId, 'jet');
    assert.equal(assignLeadOwner(DASHBOARD_ORIGIN).ownerId, 'jet');
    assert.equal(assignLeadOwner('https://hvac.calljetai.com').ownerId, 'ownera');
    assert.equal(assignLeadOwner('https://jet-hvac.onrender.com').ownerId, 'ownera');
    assert.equal(assignLeadOwner('https://plumbing.calljetai.com').ownerId, 'unassigned');
    assert.equal(assignLeadOwner('https://jet-plumbing.onrender.com').ownerId, 'unassigned');

    delete process.env.LEAD_OWNER_MAP;
    const { createApp } = await import('./app');
    const server = http.createServer(createApp());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      async function postLead(origin: string, name: string) {
        const response = await fetch(`${base}/api/dashboard/estimates`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: origin },
          body: JSON.stringify({
            customerName: name,
            sessionId: name,
            formToken: issueFormToken(origin, Date.now() - 4_000),
          }),
        });
        const body = await response.json() as { estimate?: { ownerId: string } };
        return { status: response.status, ownerId: body.estimate?.ownerId, credentials: response.headers.get('access-control-allow-credentials'), origin: response.headers.get('access-control-allow-origin') };
      }

      const apex = await postLead('https://calljetai.com', 'Apex Quote');
      assert.equal(apex.status, 201);
      assert.equal(apex.ownerId, 'jet');
      assert.equal(apex.origin, 'https://calljetai.com');
      assert.equal(apex.credentials, 'true');
      const www = await postLead('https://www.calljetai.com', 'Www Quote');
      assert.equal(www.status, 201);
      assert.equal(www.ownerId, 'jet');
      assert.equal(www.credentials, 'true');
      const landing = await postLead(DASHBOARD_ORIGIN, 'Render Quote');
      assert.equal(landing.status, 201);
      assert.equal(landing.ownerId, 'jet');
      const hvac = await postLead('https://hvac.calljetai.com', 'Hvac Subdomain');
      assert.equal(hvac.status, 201);
      assert.equal(hvac.ownerId, 'unassigned');
      assert.equal(hvac.credentials, null);
      const fence = await postLead('https://fence.calljetai.com', 'Fence Subdomain');
      assert.equal(fence.status, 201);
      assert.equal(fence.ownerId, 'unassigned');

      const login = await fetch(`${base}/api/dashboard/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://calljetai.com', 'X-Jet-Session': 'cookie' },
        body: JSON.stringify({ email: 'jet.owner@example.test', password: 'jet-owner-password' }),
      });
      assert.equal(login.status, 200);
      assert.equal(login.headers.get('access-control-allow-origin'), 'https://calljetai.com');
      assert.equal(login.headers.get('access-control-allow-credentials'), 'true');
      const setCookie = login.headers.get('set-cookie') || '';
      assert.match(setCookie, /jet_owner_session=/);
      const body = await login.json() as { csrfToken?: string; ownerId?: string };
      assert.equal(body.ownerId, 'jet');
      assert.ok(body.csrfToken);
      const cookie = setCookie.split(';')[0];
      const me = await fetch(`${base}/api/dashboard/auth/me`, { headers: { Cookie: cookie, Origin: 'https://calljetai.com' } });
      assert.equal(me.status, 200);
      assert.equal(me.headers.get('access-control-allow-credentials'), 'true');
      assert.equal(((await me.json()) as { ownerId: string }).ownerId, 'jet');
      const wwwMe = await fetch(`${base}/api/dashboard/auth/me`, { headers: { Cookie: cookie, Origin: 'https://www.calljetai.com' } });
      assert.equal(wwwMe.status, 200);
      assert.equal(wwwMe.headers.get('access-control-allow-origin'), 'https://www.calljetai.com');
      assert.equal(wwwMe.headers.get('access-control-allow-credentials'), 'true');
      const blocked = await fetch(`${base}/api/dashboard/estimates/none`, {
        method: 'DELETE',
        headers: { Cookie: cookie, Origin: 'https://calljetai.com', 'X-Jet-CSRF': body.csrfToken || '' },
      });
      assert.equal(blocked.status, 404);
      assert.equal(blocked.headers.get('access-control-allow-credentials'), 'true');
      const foreign = await fetch(`${base}/api/dashboard/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://hvac.calljetai.com', 'X-Jet-Session': 'cookie' },
        body: JSON.stringify({ email: 'jet.owner@example.test', password: 'jet-owner-password' }),
      });
      assert.equal(foreign.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    resetDashboardEstimates();
    if (previous.map) process.env.LEAD_OWNER_MAP = previous.map;
    else delete process.env.LEAD_OWNER_MAP;
    if (previous.fallback) process.env.DEFAULT_LEAD_OWNER = previous.fallback;
    else delete process.env.DEFAULT_LEAD_OWNER;
    if (previous.logins) process.env.OWNER_LOGINS = previous.logins;
    else delete process.env.OWNER_LOGINS;
    if (previous.secret) process.env.DASHBOARD_AUTH_SECRET = previous.secret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
    if (previous.path) process.env.DASHBOARD_ESTIMATES_PATH = previous.path;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
  }
});
