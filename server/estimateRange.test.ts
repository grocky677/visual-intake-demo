import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { MOCK_SCENARIOS } from '../shared/mockCall';
import { issueFormToken } from './formToken';
import { resetRateLimits } from './limit';
import { seedMockCalls } from './seedMockCalls';
import { analyzeDeterministic } from './analyze';
import { briefFromEstimate, ensureDashboardQuote } from './dashboardQuote';
import { approvalAmountLabel, setQuoteNotificationFetcher } from './quoteNotifications';
import type { VisualBrief } from '../shared/types';

const ORIGIN = 'https://noblezu-landing.onrender.com';

test('approval amount label formats a two-number range and a single total', () => {
  assert.equal(approvalAmountLabel({ total: 1500, quoteLow: 1500, quoteHigh: 1800 }), '$1,500 – $1,800');
  assert.equal(approvalAmountLabel({ total: 641, quoteLow: null, quoteHigh: null }), '$641');
  assert.equal(approvalAmountLabel({ total: 0, quoteLow: 0, quoteHigh: 0 }), '');
});

test('plumbing and appliance analyzers stay on their own trade catalogs', () => {
  const plumbing = analyzeDeterministic({
    id: 'plumb-1',
    mode: 'plumbing',
    customerName: 'Pat',
    headline: 'Kitchen sink leaking',
    summary: 'The hot supply line under the sink is dripping.',
    fields: {},
    transcript: [{ role: 'user', text: 'The kitchen sink is dripping under the cabinet.', at: 1 }],
    snapshots: [],
    prepNotes: '',
  } as unknown as VisualBrief, 'Jet Plumbing');
  assert.equal(plumbing.lines.some((line) => line.code === 'SUPPLY-LINE'), true);
  assert.equal(plumbing.lines.some((line) => line.code === 'CAPACITOR' || line.code === 'IGNITER'), false);

  const appliance = analyzeDeterministic({
    id: 'appl-1',
    mode: 'appliance-repair',
    customerName: 'Pat',
    headline: 'Washer will not drain',
    summary: 'The washer fills but will not drain.',
    fields: {},
    transcript: [{ role: 'user', text: 'The washer will not drain.', at: 1 }],
    snapshots: [],
    prepNotes: '',
  } as unknown as VisualBrief, 'Jet Appliance Repair');
  assert.equal(appliance.lines.some((line) => line.code === 'DRAIN-PUMP'), true);
});

test('seeding mock calls writes realistic ranges once and does not duplicate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-mock-quote-'));
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.DATA_DIR = dir;
  process.env.OWNER_LEAD_ALERTS = 'off';
  process.env.OWNER_LOGINS = JSON.stringify([
    { ownerId: 'zutai', ownerName: 'Jet Platform', email: 'zutais03@gmail.com', passwordSha256: createHash('sha256').update('platform-password-1').digest('hex'), trade: '' },
  ]);
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const first = await seedMockCalls('zutais03@gmail.com');
  const second = await seedMockCalls('zutais03@gmail.com');
  assert.equal(first.calls.length, MOCK_SCENARIOS.length);
  assert.equal(second.calls.length, MOCK_SCENARIOS.length);
  const ids = new Set(second.calls.map((call) => call.id));
  assert.equal(ids.size, 7);
  for (const call of first.calls) {
    assert.ok((call.quoteLow ?? 0) > 0, `${call.issueTitle} quoteLow`);
    assert.ok((call.quoteHigh ?? 0) > (call.quoteLow ?? 0) || (call.quoteHigh ?? 0) === (call.quoteLow ?? 0), `${call.issueTitle} quoteHigh`);
    assert.ok((call.quoteHigh ?? 0) >= (call.quoteLow ?? 0));
    assert.ok(call.total > 0, `${call.issueTitle} total`);
  }
  const fence = first.calls.find((call) => /fence/i.test(call.trade));
  assert.ok((fence?.quoteLow ?? 0) >= 750, 'fence range should reflect a full run, not a blank diagnostic');
});

test('owner can save a low-high range and approval email uses both numbers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-range-'));
  const file = path.join(dir, 'estimates.json');
  const previous = {
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    email: process.env.JAYVER_LOGIN_EMAIL,
    hash: process.env.JAYVER_LOGIN_PASSWORD_SHA256,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    resend: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM,
    map: process.env.LEAD_OWNER_MAP,
  };
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.DASHBOARD_AUTH_SECRET = 'test-dashboard-secret';
  const loginEmail = ['jayver', 'example.test'].join('@');
  process.env.JAYVER_LOGIN_EMAIL = loginEmail;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = createHash('sha256').update('jayver-test-password').digest('hex');
  process.env.LEAD_OWNER_MAP = JSON.stringify({ 'https://jet-hvac.onrender.com': 'jayver' });
  process.env.RESEND_API_KEY = 're_range_key';
  process.env.RESEND_FROM = 'quotes@example.test';
  resetRateLimits();
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const sent: string[] = [];
  setQuoteNotificationFetcher(async (_url, init) => {
    sent.push(String(init?.body || ''));
    return new Response(JSON.stringify({ id: 're_range_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const { createApp } = await import('./app');
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function call(url: string, init?: RequestInit & { origin?: string; token?: string }) {
    let body = init?.body;
    const method = init?.method || 'GET';
    const origin = init?.origin ?? ORIGIN;
    if (typeof body === 'string' && method === 'POST' && url.endsWith('/api/dashboard/estimates')) {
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
        ...(init?.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : {} };
  }

  try {
    const created = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: 'https://jet-hvac.onrender.com',
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'range-session',
        customerName: 'Ada Lovelace',
        customerEmail: 'ada.range@example.com',
        issueTitle: 'No heat',
        issueSummary: 'The blower runs and the burners do not light.',
        transcript: 'Homeowner: no heat upstairs',
      }),
    });
    assert.equal(created.status, 201);
    const estimate = created.body.estimate as { id: string; quoteLow: number; quoteHigh: number; total: number };
    assert.ok(estimate.quoteLow > 0);
    assert.ok(estimate.quoteHigh >= estimate.quoteLow);

    const login = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ email: loginEmail, password: 'jayver-test-password' }),
    });
    const token = String(login.body.token);
    const patched = await call(`${base}/api/dashboard/estimates/${estimate.id}`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ quoteLow: 1500, quoteHigh: 1800, total: 1500 }),
    });
    assert.equal(patched.status, 200);
    const saved = patched.body.estimate as { quoteLow: number; quoteHigh: number; total: number };
    assert.equal(saved.quoteLow, 1500);
    assert.equal(saved.quoteHigh, 1800);

    const approved = await call(`${base}/api/dashboard/estimates/${estimate.id}`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ status: 'approved', quoteLow: 1500, quoteHigh: 1800 }),
    });
    assert.equal(approved.status, 200);
    const notice = approved.body.notificationResult as { message: string; subject: string };
    assert.match(notice.message, /\$1,500 – \$1,800/);
    assert.equal(sent.some((body) => body.includes('$1,500 – $1,800') || body.includes('$1,500')), true);

    const legacy = dash.saveDashboardEstimate({
      sessionId: 'legacy-single',
      intakeId: 'legacy-single',
      ownerId: 'jayver',
      trade: 'HVAC',
      customerName: 'Legacy',
      customerEmail: 'legacy@example.com',
      issueTitle: 'Old quote',
      issueSummary: 'Single number quote',
      total: 641,
      lineItems: [{ id: 'li_1', label: 'Repair', description: '', price: 641 }],
    }, { silent: true });
    const filled = await ensureDashboardQuote(legacy.estimate.id);
    assert.equal(filled?.quoteLow, 641);
    assert.equal(filled?.quoteHigh, 641);
    const brief = briefFromEstimate(filled!);
    assert.equal(brief.mode, 'hvac');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    dash.resetDashboardEstimates();
    setQuoteNotificationFetcher(null);
    const restore = (key: string, value: string | undefined) => {
      if (value) process.env[key] = value;
      else delete process.env[key];
    };
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('JAYVER_LOGIN_EMAIL', previous.email);
    restore('JAYVER_LOGIN_PASSWORD_SHA256', previous.hash);
    restore('DASHBOARD_AUTH_SECRET', previous.secret);
    restore('RESEND_API_KEY', previous.resend);
    restore('RESEND_FROM', previous.from);
    restore('LEAD_OWNER_MAP', previous.map);
  }
});
