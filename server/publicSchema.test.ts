import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { briefBody, dashboardEstimateBody, realtimeBody } from './publicSchema';

// The live /quote page sends approvedAt: null and createdAt on every new lead.
const base = {
  id: 'est_test', createdAt: '2026-12-14T03:00:00.000Z', customerName: 'Test', phone: '716-555-0142',
  email: 'test@example.test', address: '1 Test St', trade: 'HVAC', issueTitle: 'T', issueSummary: 'T',
  status: 'new', approvedAt: null, total: 100, media: [], lineItems: [], scopeOfWork: [], urgency: 'normal',
  transcript: '', ownerNote: '', textConsent: false, textConsentText: '', recordingConsent: false,
  hp_company_site: '', formToken: 'x', source: 'visual-intake-demo',
};

test('public lead schema accepts the live /quote payload shape', () => {
  assert.equal(dashboardEstimateBody.safeParse(base).success, true);
});

test('public lead schema still rejects unknown keys', () => {
  assert.equal(dashboardEstimateBody.safeParse({ ...base, isAdmin: true }).success, false);
});

// The six Jet trade sites post this shape to POST /api/realtime/session.
const tradeSession = {
  mode: 'hvac',
  businessName: 'Jet HVAC',
  apiKey: 'sk-client-ignored',
  intake: { problem: 'No heat', duration: 'A few days', extras: { system: 'furnace' } },
  resumeContext: 'Customer: the furnace is off.',
};

test('realtime schema accepts the businessName the trade sites send', () => {
  const parsed = realtimeBody.safeParse(tradeSession);
  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.businessName, 'Jet HVAC');
  assert.equal(realtimeBody.safeParse({ ...tradeSession, businessName: 'J'.repeat(120) }).success, true);
  assert.equal(realtimeBody.safeParse({ ...tradeSession, businessName: 'J'.repeat(121) }).success, false);
});

test('realtime schema still rejects unknown keys', () => {
  assert.equal(realtimeBody.safeParse({ ...tradeSession, voice: 'cedar' }).success, false);
});

// Declining the recording sends consentAt: null. A call with no measured latency sends latencyMs: null.
const tradeBrief = {
  mode: 'hvac',
  customerName: 'Ada Lovelace',
  customerPhone: '716-555-0142',
  customerEmail: 'ada@example.test',
  transcript: [{ role: 'user', text: 'No heat', at: 1_700_000_000_000 }],
  snapshots: [{ label: 'Thermostat', dataUrl: 'data:image/jpeg;base64,AA==', capturedAt: 1_700_000_000_000, quality: 'ok' }],
  practice: false,
  intake: { problem: 'No heat', duration: 'A few days', extras: {} },
  consentAt: null,
  recordingOptOut: true,
  consentChoice: 'no',
  tenantSlug: 'noblezu-demo',
  ownerId: 'demo',
  latencyMs: null,
};

test('brief schema accepts the null consent and latency the trade sites send', () => {
  assert.equal(briefBody.safeParse(tradeBrief).success, true);
  assert.equal(briefBody.safeParse({ ...tradeBrief, consentAt: 1_700_000_000_000, latencyMs: 640, recordingOptOut: false, consentChoice: 'yes' }).success, true);
});

test('brief schema still rejects unknown keys', () => {
  assert.equal(briefBody.safeParse({ ...tradeBrief, businessName: 'Jet HVAC' }).success, false);
});

test('a trade-site session is accepted and the agent is still named from the tenant', async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousBusiness = process.env.BUSINESS_NAME;
  delete process.env.BUSINESS_NAME;
  process.env.OPENAI_API_KEY = 'sk-test-realtime-schema';
  const originalFetch = globalThis.fetch;
  const postedName = 'Posted Name Must Not Change The Agent';
  let sessionBody = '';
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('api.openai.com')) {
      sessionBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ value: 'ek_test', expires_at: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  const { resetRateLimits } = await import('./limit');
  const { runtimeBusinessName } = await import('./siteConfig');
  const { tenantBySlug } = await import('./tenants');
  const { demoSlugForMode } = await import('../shared/tenant');
  const { createApp } = await import('./app');
  resetRateLimits();
  const tenant = await tenantBySlug(demoSlugForMode('hvac'));
  assert.ok(tenant);
  const expectedName = runtimeBusinessName(tenant.name);
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const response = await originalFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://jet-hvac.onrender.com' },
      body: JSON.stringify({ ...tradeSession, businessName: postedName }),
    });
    const body = await response.json() as { error?: string; value?: string };
    assert.equal(body.error, undefined);
    assert.equal(response.status, 200);
    assert.equal(body.value, 'ek_test');
    assert.match(sessionBody, new RegExp(expectedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(sessionBody.includes(postedName), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousBusiness === undefined) delete process.env.BUSINESS_NAME;
    else process.env.BUSINESS_NAME = previousBusiness;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
