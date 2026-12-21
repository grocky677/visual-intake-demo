import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { issueFormToken } from './formToken';
import { resetRateLimits } from './limit';
import { flushOwnerLeadAlerts } from './ownerLeadAlert';
import { buildInspectionMail, customerFacingBusinessName, setQuoteNotificationFetcher } from './quoteNotifications';

const ORIGIN = 'https://noblezu-landing.onrender.com';
const HVAC_SITE = 'https://jet-hvac.onrender.com';

test('inspection mail thanks the homeowner, asks for an on-site look, and carries the booking link', () => {
  const previous = { name: process.env.EMAIL_FROM_NAME, user: process.env.GMAIL_USER };
  process.env.GMAIL_USER = 'owner@example.com';
  delete process.env.EMAIL_FROM_NAME;
  try {
    const built = buildInspectionMail({
      to: 'ada@example.com',
      businessName: "Jayver's Heating & Cooling",
      customerName: 'Ada',
      bookingUrl: 'https://jet-hvac.onrender.com/book/inspect-token',
    });
    assert.equal(built.subject, "Book an on-site inspection - Jayver's Heating & Cooling");
    assert.match(built.text, /Hello Ada,/);
    assert.match(built.text, /Thank you for the live video walkthrough/);
    assert.match(built.text, /quick in-person look/);
    assert.match(built.text, /finalize an accurate quote/);
    assert.match(built.text, /https:\/\/jet-hvac\.onrender\.com\/book\/inspect-token/);
    assert.match(built.html, /Book inspection appointment/);
    assert.match(built.html, /https:\/\/jet-hvac\.onrender\.com\/book\/inspect-token/);
    assert.match(built.html, /text\/html|Book inspection appointment/);
    assert.match(built.raw, /multipart\/alternative/);
    assert.match(built.raw, /text\/plain/);
    assert.match(built.raw, /text\/html/);
    assert.doesNotMatch(`${built.html}\n${built.text}\n${built.subject}`, /Noblezu|Ember|716-402-6088/);
    assert.equal(customerFacingBusinessName('Noblezu Ember 716-402-6088'), 'Your service company');
    assert.equal(customerFacingBusinessName("Jayver's Heating & Cooling"), "Jayver's Heating & Cooling");
  } finally {
    if (previous.name) process.env.EMAIL_FROM_NAME = previous.name;
    else delete process.env.EMAIL_FROM_NAME;
    if (previous.user) process.env.GMAIL_USER = previous.user;
    else delete process.env.GMAIL_USER;
  }
});

test('holding a lead sends the inspection booking email and records the notice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-inspect-'));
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
  process.env.LEAD_OWNER_MAP = JSON.stringify({ [HVAC_SITE]: 'jayver' });
  process.env.RESEND_API_KEY = 're_inspect_key';
  process.env.RESEND_FROM = 'quotes@example.test';
  resetRateLimits();
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const notices = await import('./quoteNotifications');
  const sent: { url: string; body: string }[] = [];
  notices.setQuoteNotificationFetcher(async (url, init) => {
    sent.push({ url: String(url), body: String(init?.body || '') });
    return new Response(JSON.stringify({ id: 're_inspect_123' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function call(url: string, init?: RequestInit & { origin?: string; token?: string }) {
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
        ...(init?.token ? { Authorization: `Bearer ${init.token}` } : {}),
        ...(init?.headers || {}),
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  try {
    const created = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'inspect-session',
        customerName: 'Ada Lovelace',
        customerPhone: '(555) 010-2000',
        customerEmail: 'ada.inspect@example.com',
        address: '18 Maple Street',
        equipment: 'Carrier furnace',
        issueTitle: 'No heat upstairs',
        issueSummary: 'The blower runs and the burners do not light.',
        total: 640,
        lineItems: [{ id: 'li_1', label: 'Diagnostic', description: 'Visit', price: 640 }],
      }),
    });
    assert.equal(created.status, 201);
    const estimateId = (created.body.estimate as { id: string }).id;

    const missing = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'inspect-missing-email',
        customerName: 'No Email Homeowner',
        customerPhone: '(555) 010-2001',
        customerEmail: '',
        issueTitle: 'No cooling',
        issueSummary: 'The outdoor unit is silent.',
        total: 200,
        lineItems: [{ id: 'li_1', label: 'Diagnostic', description: 'Visit', price: 200 }],
      }),
    });
    assert.equal(missing.status, 201);
    const missingId = (missing.body.estimate as { id: string }).id;

    const loggedIn = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ email: loginEmail, password: 'jayver-test-password' }),
    });
    assert.equal(loggedIn.status, 200);
    const token = String(loggedIn.body.token);

    const held = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ status: 'hold', ownerNote: 'Need an on-site look.' }),
    });
    assert.equal(held.status, 200);
    const heldEstimate = held.body.estimate as {
      status: string;
      booking: { token: string; url: string } | null;
      notifications: { event: string; subject: string; message: string; email: { to: string; status: string } }[];
    };
    assert.equal(heldEstimate.status, 'hold');
    assert.ok(heldEstimate.booking?.token);
    assert.match(heldEstimate.booking?.url || '', /\/book\//);
    const notice = held.body.notificationResult as {
      event: string;
      subject: string;
      message: string;
      email: { to: string; status: string; providerId?: string };
    };
    assert.equal(notice.event, 'inspection_invite');
    assert.equal(notice.subject, "Book an on-site inspection - Jayver's Heating & Cooling");
    assert.match(notice.message, /Thank you for the live video walkthrough/);
    assert.match(notice.message, /Book an on-site inspection|book an on-site inspection|Please book an on-site inspection/i);
    assert.match(notice.message, /\/book\//);
    assert.equal(notice.email.status, 'sent');
    assert.equal(notice.email.to, 'ada.inspect@example.com');
    assert.equal(notice.email.providerId, 're_inspect_123');
    assert.equal(heldEstimate.notifications[0]?.event, 'inspection_invite');
    assert.equal(heldEstimate.notifications[0]?.email.status, 'sent');
    const emailCall = sent.find((item) => item.url.includes('resend.com') && item.body.includes('Book an on-site inspection') && item.body.includes('ada.inspect@example.com'));
    assert.ok(emailCall);
    assert.match(emailCall.body, /Book inspection appointment/);
    assert.match(emailCall.body, /live video walkthrough/);
    assert.doesNotMatch(emailCall.body, /Noblezu|Ember|716-402-6088/);

    const bookingView = await call(`${base}/api/booking/${heldEstimate.booking?.token}`, { origin: HVAC_SITE });
    assert.equal(bookingView.status, 200);
    assert.equal((bookingView.body as { status: string }).status, 'hold');

    const again = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ status: 'hold' }),
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.notificationResult, null);
    assert.equal(sent.filter((item) => item.body.includes('Book an on-site inspection') && item.body.includes('ada.inspect@example.com')).length, 1);

    const skipped = await call(`${base}/api/dashboard/estimates/${missingId}`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ status: 'hold' }),
    });
    assert.equal(skipped.status, 200);
    const skippedEstimate = skipped.body.estimate as { status: string; notifications: { event: string; email: { status: string; to: string } }[] };
    const skippedNotice = skipped.body.notificationResult as { event: string; email: { status: string; to: string } };
    assert.equal(skippedEstimate.status, 'hold');
    assert.equal(skippedNotice.event, 'inspection_invite');
    assert.equal(skippedNotice.email.status, 'skipped');
    assert.equal(skippedNotice.email.to, '');
    assert.equal(skippedEstimate.notifications[0]?.email.status, 'skipped');

    dash.resetDashboardEstimates();
    const listed = await call(`${base}/api/dashboard/estimates`, { token });
    const rows = listed.body.estimates as { id: string; status: string; notifications?: { event: string; email: { status: string; to: string } }[] }[];
    const stored = rows.find((row) => row.id === estimateId);
    assert.equal(stored?.status, 'hold');
    assert.equal(stored?.notifications?.[0]?.event, 'inspection_invite');
    assert.equal(stored?.notifications?.[0]?.email.status, 'sent');
    assert.equal(stored?.notifications?.[0]?.email.to, 'ada.inspect@example.com');
  } finally {
    await flushOwnerLeadAlerts();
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
