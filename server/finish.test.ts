import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { issueOwnerToken } from './dashboardAuth';
import { readLocalEstimates } from './estimateDb';
import { resetDashboardEstimates } from './dashboardEstimates';
import { rateLimit, reloadRateLimits, reserveVisitorAi, resetRateLimits } from './limit';
import { sendMarketingEmail, emailFromUnsubscribeToken, suppressEmail, isEmailSuppressed, unsubscribeToken } from './marketingMail';
import { twilioSignature, setDoNotText, isDoNotText } from './smsOptOut';
import { twilioBasicAuth } from './notify';

test('the route inventory lists every route the server registers', () => {
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  execFileSync(process.execPath, ['scripts/list-routes.mjs', '--check'], { cwd: root, stdio: 'pipe' });
});

test('rate limits and the visitor AI cap survive a reload', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vi-limit-')), 'limits.sqlite');
  process.env.RATE_LIMIT_PATH = file;
  resetRateLimits();
  assert.equal(rateLimit('persist-key', 2, 10_000, 1_000).ok, true);
  assert.equal(rateLimit('persist-key', 2, 10_000, 1_010).ok, true);
  reloadRateLimits();
  assert.equal(rateLimit('persist-key', 2, 10_000, 1_020).ok, false);
  process.env.DAILY_AI_CALLS_PER_VISITOR = '2';
  assert.equal(reserveVisitorAi('203.0.113.5', 'https://jet-hvac.onrender.com', Date.parse('2026-06-01T12:00:00Z')).ok, true);
  assert.equal(reserveVisitorAi('203.0.113.5', 'https://jet-hvac.onrender.com', Date.parse('2026-06-01T12:00:01Z')).ok, true);
  reloadRateLimits();
  assert.equal(reserveVisitorAi('203.0.113.5', 'https://jet-hvac.onrender.com', Date.parse('2026-06-01T13:00:00Z')).ok, false);
  delete process.env.DAILY_AI_CALLS_PER_VISITOR;
  delete process.env.RATE_LIMIT_PATH;
  resetRateLimits();
});

test('a realistic JSON lead file is imported once and left unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-import-'));
  const file = path.join(dir, 'estimates.json');
  const realistic = [{
    id: 'est_import_1',
    createdAt: '2026-01-02T15:04:05.000Z',
    source: 'visual-intake-demo',
    status: 'pending_approval',
    ownerId: 'demo',
    trade: 'HVAC',
    customerName: 'Pat Homeowner',
    phone: '555-0100',
    customerPhone: '555-0100',
    email: 'pat@example.test',
    customerEmail: 'pat@example.test',
    address: '18 Maple Street',
    equipment: 'Carrier furnace',
    issueTitle: 'No heat',
    issueSummary: 'The blower runs and the burners do not light.',
    lineItems: [{ id: 'li_1', label: 'Diagnostic', description: 'Safety check', price: 89 }],
    total: 89,
    approvedAt: null,
  }];
  fs.writeFileSync(file, JSON.stringify(realistic));
  const before = fs.readFileSync(file);
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  fs.rmSync(`${file}.sqlite`, { force: true });
  resetDashboardEstimates();
  const rows = readLocalEstimates();
  assert.equal(fs.readFileSync(file).equals(before), true);
  assert.equal(rows.some((row) => row.customerName === 'Pat Homeowner'), true);
  assert.equal(fs.existsSync(`${file}.sqlite`), true);
  delete process.env.DASHBOARD_ESTIMATES_PATH;
  resetDashboardEstimates();
});

test('marketing email waits for an address and an unsubscribe token cannot cross recipients', async () => {
  delete process.env.JET_MAILING_ADDRESS;
  assert.equal(await sendMarketingEmail('a@example.test', 'Hello', 'A note'), 'skipped');
  const tokenA = unsubscribeToken('a@example.test');
  const tokenB = unsubscribeToken('b@example.test');
  assert.equal(emailFromUnsubscribeToken(tokenA), 'a@example.test');
  assert.notEqual(emailFromUnsubscribeToken(tokenA), 'b@example.test');
  assert.equal(emailFromUnsubscribeToken(tokenB), 'b@example.test');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-mail-'));
  process.env.DATA_DIR = dir;
  const { closeDatabase } = await import('./db');
  await closeDatabase();
  await suppressEmail('a@example.test');
  assert.equal(await isEmailSuppressed('a@example.test'), true);
  assert.equal(await isEmailSuppressed('b@example.test'), false);
  await closeDatabase();
});

test('a signed STOP opts the number out and a bad signature does not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-sms-'));
  process.env.DATA_DIR = dir;
  process.env.TWILIO_AUTH_TOKEN = 'test-twilio-token';
  process.env.PUBLIC_BASE_URL = 'https://visual-intake-demo.onrender.com';
  const { closeDatabase } = await import('./db');
  await closeDatabase();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const params = { From: '+15555550100', Body: 'STOP', To: '+15555550999' };
  const url = 'https://visual-intake-demo.onrender.com/api/webhooks/twilio/sms';
  const good = twilioSignature(url, params, 'test-twilio-token');
  try {
    const denied = await fetch(`${base}/api/webhooks/twilio/sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'nope' },
      body: new URLSearchParams(params),
    });
    assert.equal(denied.status, 403);
    assert.equal(await isDoNotText('+15555550100'), false);
    const accepted = await fetch(`${base}/api/webhooks/twilio/sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': good },
      body: new URLSearchParams(params),
    });
    assert.equal(accepted.status, 200);
    assert.match(await accepted.text(), /opted out of Jet texts/);
    assert.equal(await isDoNotText('+15555550100'), true);
    await setDoNotText('+15555550100', false, 'test');
    assert.equal(await isDoNotText('+15555550100'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeDatabase();
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.PUBLIC_BASE_URL;
  }
});

test('Twilio can use an API key without putting the auth token in the request', async () => {
  process.env.TWILIO_ACCOUNT_SID = 'ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  process.env.TWILIO_FROM_NUMBER = '+15555550111';
  process.env.TWILIO_API_KEY_SID = 'SKbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  process.env.TWILIO_API_KEY_SECRET = 'api-key-secret-value';
  delete process.env.TWILIO_AUTH_TOKEN;
  const creds = twilioBasicAuth();
  assert.ok(creds);
  assert.equal(creds.user.startsWith('SK'), true);
  assert.notEqual(creds.user, process.env.TWILIO_ACCOUNT_SID);
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const header = new Headers(init?.headers).get('authorization') || '';
    seen.push(header.startsWith('Basic ') ? 'basic' : 'other');
    const decoded = Buffer.from(header.replace(/^Basic /, ''), 'base64').toString('utf8');
    assert.equal(decoded.startsWith('SK'), true);
    assert.equal(decoded.includes('ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:'), false);
    return new Response('{}', { status: 201 });
  };
  try {
    const { deliverQuote } = await import('./notify');
    const result = await deliverQuote({
      toPhone: '+15555550100',
      toEmail: '',
      smsBody: 'hello',
      emailSubject: '',
      emailBody: '',
      payload: {},
    });
    assert.equal(result.sms, 'sent');
    assert.deepEqual(seen, ['basic']);
  } finally {
    globalThis.fetch = real;
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_FROM_NUMBER;
    delete process.env.TWILIO_API_KEY_SID;
    delete process.env.TWILIO_API_KEY_SECRET;
  }
});

test('the audit log records a sign-in without secrets and hides it from an owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-audit-'));
  process.env.DATA_DIR = dir;
  process.env.SUPER_ADMIN_EMAIL = 'admin@example.test';
  process.env.SUPER_ADMIN_PASSWORD = 'Test-Admin-Password-not-real';
  process.env.DASHBOARD_AUTH_SECRET = 'test-audit-secret';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId: 'ownera',
    ownerName: 'Owner A',
    email: 'a@example.test',
    passwordSha256: createHash('sha256').update('owner-a-password').digest('hex'),
  }]);
  const { closeDatabase } = await import('./db');
  await closeDatabase();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const denied = await fetch(`${base}/api/admin/audit-log`);
    assert.equal(denied.status, 401);
    const owner = await fetch(`${base}/api/admin/audit-log`, {
      headers: { Authorization: `Bearer ${issueOwnerToken('ownera', 'a@example.test')}` },
    });
    assert.equal(owner.status, 403);
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'Test-Admin-Password-not-real', extra: 'nope' }),
    });
    assert.equal(login.status, 400);
    const ok = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'Test-Admin-Password-not-real' }),
    });
    assert.equal(ok.status, 200);
    const cookie = (ok.headers.get('set-cookie') || '').split(';')[0];
    const log = await fetch(`${base}/api/admin/audit-log`, { headers: { Cookie: cookie } });
    const body = await log.json() as { entries: { action: string; details: Record<string, unknown> }[] };
    assert.equal(log.status, 200);
    assert.ok(body.entries.some((entry) => entry.action === 'sign_in'));
    const dumped = JSON.stringify(body);
    assert.equal(dumped.includes('Test-Admin-Password-not-real'), false);
    assert.equal(dumped.includes('passwordSha256'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeDatabase();
    delete process.env.OWNER_LOGINS;
    delete process.env.SUPER_ADMIN_EMAIL;
    delete process.env.SUPER_ADMIN_PASSWORD;
  }
});

test('unknown public fields are rejected', async () => {
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://noblezu-landing.onrender.com' },
      body: JSON.stringify({ customerName: 'Pat', unexpectedField: true }),
    });
    const body = await response.json() as { error: string };
    assert.equal(response.status, 400);
    assert.equal(body.error, 'Check the form and try again.');
    assert.equal(JSON.stringify(body).includes('unexpectedField'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
