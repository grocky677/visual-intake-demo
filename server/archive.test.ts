import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { TRADE_SITE_ORIGINS, publicCorsOrigin, tradeLockedByOrigin } from './cors';
import { originAllowed } from './relay';
import { resetRateLimits } from './limit';

function headerOrigin(origin: string | undefined): string | null {
  return publicCorsOrigin(origin);
}

test('public CORS echoes the trade sites, jet previews, and the owner dashboard', () => {
  assert.equal(headerOrigin(undefined), '*');
  assert.equal(headerOrigin('https://noblezu-landing.onrender.com'), 'https://noblezu-landing.onrender.com');
  assert.equal(headerOrigin('https://visual-intake-demo.onrender.com'), 'https://visual-intake-demo.onrender.com');
  assert.equal(headerOrigin('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(headerOrigin('http://127.0.0.1:4173'), 'http://127.0.0.1:4173');
  for (const origin of TRADE_SITE_ORIGINS) assert.equal(headerOrigin(origin), origin);
  assert.equal(headerOrigin('https://jet-hvac-pr-42.onrender.com'), 'https://jet-hvac-pr-42.onrender.com');
  assert.equal(headerOrigin('https://evil.example'), null);
  assert.equal(tradeLockedByOrigin('https://jet-hvac.onrender.com'), 'hvac');
  assert.equal(tradeLockedByOrigin('https://jet-appliance-repair.onrender.com'), 'appliance-repair');
  assert.equal(tradeLockedByOrigin('https://jet-auto-body-pr-9.onrender.com'), 'auto-body');
  assert.equal(tradeLockedByOrigin('https://noblezu-landing.onrender.com'), null);
  assert.equal(tradeLockedByOrigin('https://visual-intake-demo.onrender.com'), null);
});

test('websocket origins allow the standalone sites and still allow the API host', () => {
  const allowed = (origin: string, host = 'visual-intake-demo.onrender.com') =>
    originAllowed({ headers: { origin, host } } as unknown as import('node:http').IncomingMessage);
  assert.equal(allowed('https://jet-plumbing.onrender.com'), true);
  assert.equal(allowed('https://jet-roofing.onrender.com'), true);
  assert.equal(allowed('https://jet-fence.onrender.com'), true);
  assert.equal(allowed('https://jet-electrical.onrender.com'), false);
  assert.equal(allowed('https://noblezu-landing.onrender.com'), true);
  assert.equal(allowed('https://visual-intake-demo.onrender.com'), true);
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
      assert.match(preflight.methods || '', /GET, POST, PATCH, DELETE, OPTIONS/);
      assert.match(preflight.headers || '', /Content-Type/);
      assert.match(preflight.headers || '', /X-Intake-Token/);

      const quotes = await call('/api/dashboard/estimates', { method: 'OPTIONS', origin });
      assert.equal(quotes.status, 204, origin);
      assert.equal(quotes.origin, origin);

      const briefs = await call('/api/briefs', { method: 'OPTIONS', origin });
      assert.equal(briefs.status, 204, origin);
      assert.equal(briefs.origin, origin);
    }

    const dashboard = await call('/api/dashboard/estimates', { origin: 'https://noblezu-landing.onrender.com' });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.origin, 'https://noblezu-landing.onrender.com');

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
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
