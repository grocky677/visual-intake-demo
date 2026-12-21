import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { VisualBrief } from '../shared/types';
import { resetRateLimits } from './limit';
import { issueFormToken } from './formToken';
import { createHash } from 'node:crypto';

const ORIGIN = 'https://noblezu-landing.onrender.com';

const FURNACE = {
  sessionId: 'session-furnace-1',
  intakeId: 'intake-furnace-1',
  trade: 'HVAC',
  customerName: 'Dana Ruiz',
  phone: '555-0148',
  email: 'dana@example.com',
  address: '18 Maple Street',
  equipment: 'Carrier furnace, about 12 years',
  issueTitle: 'Furnace will not ignite',
  issueSummary: 'The blower runs but the burners never light.',
  urgency: 'URGENT',
  transcript: 'Homeowner: The furnace clicks and the blower starts, but there is no heat.',
  media: [{ type: 'image', url: 'https://visual-intake-demo.onrender.com/frame.jpg', label: 'Furnace data plate', timestamp: '0:12' }],
  scopeOfWork: ['Confirm the thermostat call and gas supply.', 'Inspect the igniter and flame sensor.'],
  lineItems: [
    { id: 'li_1', label: 'Diagnostic & safety check', description: 'Electrical, gas, and combustion safety', price: 129 },
    { id: 'li_2', label: 'Igniter', description: 'Hot-surface igniter', price: 186 },
    { id: 'li_3', label: 'Labor', description: 'Replace the igniter and prove ignition', price: 326 },
  ],
  total: 641,
};

test('dashboard estimates API is empty, cors-open, and persists real quotes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-dash-'));
  const file = path.join(dir, 'estimates.json');
  const previous = process.env.DASHBOARD_ESTIMATES_PATH;
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.DASHBOARD_AUTH_SECRET = 'test-dashboard-secret';
  const loginEmail = ['jayver', 'example.test'].join('@');
  process.env.JAYVER_LOGIN_EMAIL = loginEmail;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = createHash('sha256').update('jayver-test-password').digest('hex');
  process.env.LEAD_OWNER_MAP = JSON.stringify({ [ORIGIN]: 'jayver' });
  resetRateLimits();
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function call(url: string, init?: RequestInit & { origin?: string }) {
    let body = init?.body;
    const method = init?.method || 'GET';
    const origin = init?.origin ?? ORIGIN;
    if (typeof body === 'string' && method === 'POST' && url.includes('/api/dashboard/estimates')) {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (!parsed.formToken) parsed.formToken = issueFormToken(origin, Date.now() - 4_000);
      body = JSON.stringify(parsed);
    }
    const response = await fetch(url, {
      ...init,
      body,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        Origin: origin,
        ...(init?.headers || {}),
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      origin: response.headers.get('access-control-allow-origin'),
      methods: response.headers.get('access-control-allow-methods'),
      headers: response.headers.get('access-control-allow-headers'),
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  try {
    const preflight = await call(`${base}/api/dashboard/estimates`, { method: 'OPTIONS', origin: 'http://localhost:5173' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.origin, 'http://localhost:5173');
    assert.match(preflight.methods || '', /GET, POST, PUT, PATCH, DELETE, OPTIONS/);
    assert.match(preflight.headers || '', /Content-Type/);

    const empty = await call(`${base}/api/dashboard/estimates`);
    assert.equal(empty.status, 401);
    assert.equal(empty.origin, ORIGIN);

    const local = await call(`${base}/api/dashboard/estimates`, { origin: 'http://127.0.0.1:4173' });
    assert.equal(local.origin, 'http://127.0.0.1:4173');

    const created = await call(`${base}/api/dashboard/estimates`, { method: 'POST', body: JSON.stringify(FURNACE) });
    assert.equal(created.status, 201);
    const estimate = created.body.estimate as Record<string, unknown>;
    assert.match(String(estimate.id), /^est_[0-9a-f-]{36}$/);
    assert.equal(estimate.source, 'visual-intake-demo');
    assert.equal(estimate.status, 'pending_approval');
    assert.equal(estimate.customerName, 'Dana Ruiz');
    assert.equal(estimate.trade, 'HVAC');
    assert.equal(estimate.total, 641);
    assert.equal(estimate.approvedAt, null);
    assert.equal('sessionId' in estimate, false);
    assert.equal((estimate.lineItems as { price: number }[])[0].price, 129);

    const again = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      body: JSON.stringify({ sessionId: 'session-furnace-1', intakeId: 'intake-furnace-1', issueSummary: 'Updated after a second submit.' }),
    });
    assert.equal(again.status, 201);
    const updated = again.body.estimate as { id: string; total: number; trade: string; lineItems: { price: number }[]; issueSummary: string };
    assert.equal(updated.id, estimate.id);
    assert.equal(updated.total, 641);
    assert.equal(updated.trade, 'HVAC');
    assert.equal(updated.lineItems.length, 3);
    assert.equal(updated.issueSummary, 'Updated after a second submit.');

    const loggedIn = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ email: loginEmail, password: 'jayver-test-password' }),
    });
    assert.equal(loggedIn.status, 200);
    const token = String(loggedIn.body.token);
    const auth = { Authorization: `Bearer ${token}` };
    dash.resetDashboardEstimates();
    const listed = await call(`${base}/api/dashboard/estimates`, { headers: auth });
    const rows = listed.body.estimates as { id: string; issueSummary: string }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, estimate.id);
    assert.equal(rows[0].issueSummary, 'Updated after a second submit.');
    assert.equal(fs.existsSync(file), true);

    const patched = await call(`${base}/api/dashboard/estimates/${estimate.id}`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({
        status: 'approved',
        ownerNote: 'Approved for tomorrow morning.',
        lineItems: [
          { id: 'li_1', label: 'Diagnostic & safety check', description: 'Electrical, gas, and combustion safety', price: 129 },
          { id: 'li_2', label: 'Igniter', description: 'Hot-surface igniter', price: 210 },
          { id: 'li_3', label: 'Labor', description: 'Replace the igniter and prove ignition', price: 326 },
        ],
        total: 665,
      }),
    });
    assert.equal(patched.status, 200);
    const approved = patched.body.estimate as { status: string; total: number; approvedAt: string; ownerNote: string };
    assert.equal(approved.status, 'approved');
    assert.equal(approved.total, 665);
    assert.equal(approved.ownerNote, 'Approved for tomorrow morning.');
    assert.ok(approved.approvedAt);

    const missing = await call(`${base}/api/dashboard/estimates/est_missing`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ status: 'hold' }),
    });
    assert.equal(missing.status, 404);

    const cleared = await call(`${base}/api/dashboard/estimates`, { method: 'DELETE', headers: auth });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.ok, true);
    assert.equal(typeof cleared.body.count, 'number');
    const after = await call(`${base}/api/dashboard/estimates`, { headers: auth });
    assert.deepEqual(after.body.estimates, []);

    const published = dash.publishBriefEstimate({
      id: 'live-brief-1',
      mode: 'hvac',
      source: 'live',
      createdAt: 1_700_000_000_000,
      customerName: 'Dana Ruiz',
      customerPhone: '555-0148',
      urgency: 'urgent',
      headline: 'Furnace will not ignite',
      summary: 'Blower runs, burners do not light.',
      address: '18 Maple Street',
      fields: {
        'Pre-call: System type': 'Furnace',
        'Pre-call: Brand and about how old': 'Carrier, about 12 years',
        email: 'dana.ruiz@example.com',
      },
      transcript: [{ role: 'user', text: 'No heat since this morning.', at: 1_700_000_000_000 }],
      snapshots: [{ index: 0, label: 'Data plate', url: '/api/briefs/live-brief-1/snapshots/0', capturedAt: 1_700_000_012_000 }],
      hasRecording: false,
      recordingUrl: '',
      quote: {
        scope: { procedure: ['Inspect the igniter and flame sensor.'], jobSummary: ['No heat'] },
        priced: {
          creditDiagnosticFee: true,
          creditLowCents: 8900,
          taxLowCents: 0,
          lines: [
            { scenario: 'base', creditsTowardRepair: true, lowCents: 8900, highCents: 8900, description: 'Diagnostic', code: 'DIAG', notes: 'Credited', kind: 'diagnostic' },
            { scenario: 'base', creditsTowardRepair: false, lowCents: 18600, highCents: 22000, description: 'Igniter', code: 'IGNITER', notes: 'Hot-surface igniter', kind: 'part' },
            { scenario: 'base', creditsTowardRepair: false, lowCents: 32600, highCents: 32600, description: 'Labor', code: 'LABOR', notes: 'Prove ignition', kind: 'labor' },
          ],
        },
      },
    } as unknown as VisualBrief);
    assert.ok(published);
    assert.equal(published?.trade, 'HVAC');
    assert.equal(published?.urgency, 'URGENT');
    assert.equal(published?.equipment, 'Furnace · Carrier, about 12 years');
    const extracted = dash.publishBriefEstimate({
      id: 'live-brief-age',
      mode: 'hvac',
      source: 'live',
      createdAt: 1_700_000_100_000,
      customerName: 'Dana Ruiz',
      customerPhone: '555-0148',
      urgency: 'standard',
      headline: 'Not cooling · Carrier',
      summary: 'Caller showed the data plate.',
      fields: {
        'Pre-call: System type': 'Central AC',
        brand: 'Carrier',
        model: '24ACC636A003',
        age: '12 years',
      },
      transcript: [{ role: 'user', text: 'It is a Carrier, about 12 years old.', at: 1_700_000_100_000 }],
      snapshots: [],
      hasRecording: false,
      recordingUrl: '',
      quote: {
        scope: { procedure: ['Inspect the condenser.'], jobSummary: ['Not cooling'] },
        priced: { creditDiagnosticFee: false, creditLowCents: 0, taxLowCents: 0, lines: [] },
      },
    } as unknown as VisualBrief);
    assert.equal(extracted?.equipment, 'Central AC · Carrier · 24ACC636A003 · 12 years');
    assert.equal(published?.email, 'dana.ruiz@example.com');
    assert.equal(published?.total, 186 + 326);
    assert.equal(published?.quoteLow, 186 + 326);
    assert.equal(published?.quoteHigh, 220 + 326);
    assert.equal(published?.media[0]?.timestamp, '0:12');
    assert.deepEqual(published?.scopeOfWork, ['Inspect the igniter and flame sensor.']);
    const duplicate = dash.publishBriefEstimate({
      id: 'live-brief-1',
      mode: 'hvac',
      source: 'live',
      createdAt: 1_700_000_000_000,
      customerName: 'Dana Ruiz',
      customerPhone: '555-0148',
      urgency: 'urgent',
      headline: 'Furnace will not ignite',
      summary: 'Second pass from the same call.',
      address: '18 Maple Street',
      fields: {},
      transcript: [],
      snapshots: [],
      hasRecording: false,
      recordingUrl: '',
      quote: { scope: { procedure: ['Inspect the igniter and flame sensor.'], jobSummary: [] }, priced: { lines: [], taxLowCents: 0, creditDiagnosticFee: false, creditLowCents: 0 } },
    } as unknown as VisualBrief);
    assert.equal(duplicate?.id, published?.id);
    assert.equal(dash.publishBriefEstimate({ id: 'sample-1', source: 'sample', quote: { priced: { lines: [] } } } as unknown as VisualBrief), null);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { id: string; deletedAt?: string | null }[];
    assert.equal(stored.filter((row) => !row.deletedAt).length, 2);
    assert.equal(stored.some((row) => row.id === published?.id && !row.deletedAt), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    dash.resetDashboardEstimates();
    if (previous) process.env.DASHBOARD_ESTIMATES_PATH = previous;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
