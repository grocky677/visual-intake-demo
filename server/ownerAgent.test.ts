import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { VisualBrief } from '../shared/types';
import { JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';
import { issueFormToken } from './formToken';
import { JAYVER_OWNER_NAME, issueOwnerToken } from './dashboardAuth';
import { flushOwnerLeadAlerts } from './ownerLeadAlert';
import { buildApprovalCopy, normalizeUsE164 } from './quoteNotifications';
import { resetRateLimits } from './limit';

const DASHBOARD = 'https://noblezu-landing.onrender.com';
const HVAC_SITE = 'https://jet-hvac.onrender.com';
const AUTO_SITE = 'https://jet-auto-body.onrender.com';

test('approval copy is professional and US numbers become E.164', () => {
  assert.equal(normalizeUsE164('(555) 123-4567'), '+15551234567');
  assert.equal(normalizeUsE164('15551234567'), '+15551234567');
  assert.equal(normalizeUsE164('+15551234567'), '+15551234567');
  assert.equal(normalizeUsE164(''), null);
  const copy = buildApprovalCopy({
    businessName: "Jayver's Heating & Cooling",
    customerName: 'Nia Furnace',
    customerPhone: '5551234567',
    customerEmail: 'nia@gmail.com',
    total: 890,
    quoteLow: 800,
    quoteHigh: 1100,
    equipment: 'Carrier furnace',
    summary: 'The blower runs and the burners do not light.',
  });
  assert.equal(copy.subject, "Your quote from Jayver's Heating & Cooling is approved");
  assert.match(copy.message, /Your quote is approved/);
  assert.match(copy.message, /Nia Furnace/);
  assert.match(copy.message, /\$800/);
  assert.match(copy.message, /\$1,100/);
  assert.match(copy.message, /Carrier furnace/);
  assert.match(copy.message, /schedule/i);
  assert.doesNotMatch(copy.message, /\p{Extended_Pictographic}/u);
});

test('the owner agent module does not import customer messaging', () => {
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  const agent = fs.readFileSync(path.join(root, 'server', 'ownerAiAgent.ts'), 'utf8');
  const notices = fs.readFileSync(path.join(root, 'server', 'quoteNotifications.ts'), 'utf8');
  const form = fs.readFileSync(path.join(root, 'src', 'pages', 'CallPage.tsx'), 'utf8');
  assert.match(agent, /never connected to customer-facing FaceTime intake, quoting, or messaging agents/);
  assert.match(agent, /No slang, no filler, and no emojis/);
  assert.match(agent, /private, standalone AI operations advisor/);
  assert.doesNotMatch(agent, /quoteNotifications|twilio|resend|sendgrid|realtimeRelay|shared\/prompts/i);
  assert.match(notices, /api\.twilio\.com/);
  assert.match(notices, /api\.resend\.com/);
  assert.match(form, /Your name/);
  assert.match(form, /Phone number/);
  assert.match(form, /Email \(Gmail\)/);
  assert.match(form, /data-testid="customer-email"/);
});

test('owner agent chat is isolated per owner, and approval notices log both channels', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-owner-agent-'));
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
    openai: process.env.OPENAI_API_KEY,
    sid: process.env.TWILIO_ACCOUNT_SID,
    token: process.env.TWILIO_AUTH_TOKEN,
    from: process.env.TWILIO_FROM_NUMBER,
    msid: process.env.TWILIO_MESSAGING_SERVICE_SID,
    resend: process.env.RESEND_API_KEY,
    resendFrom: process.env.RESEND_FROM,
    sendgrid: process.env.SENDGRID_API_KEY,
    gmailUser: process.env.GMAIL_USER,
    gmailPass: process.env.GMAIL_APP_PASSWORD,
    smtpHost: process.env.SMTP_HOST,
    smtpUser: process.env.SMTP_USER,
    smtpPass: process.env.SMTP_PASS,
  };
  const email = 'jayver.owner@example.test';
  const johnEmail = 'johnpaul.owner@example.test';
  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.JAYVER_LOGIN_EMAIL = email;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = createHash('sha256').update('jayver-password').digest('hex');
  process.env.JOHNPAUL_LOGIN_EMAIL = johnEmail;
  process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256 = createHash('sha256').update('john-password').digest('hex');
  process.env.DASHBOARD_AUTH_SECRET = 'test-owner-agent-secret';
  process.env.LEAD_OWNER_MAP = JSON.stringify({
    [HVAC_SITE]: 'jayver',
    [AUTO_SITE]: 'johnpaul',
    [DASHBOARD]: 'jayver',
  });
  delete process.env.OWNER_ID;
  delete process.env.OPENAI_API_KEY;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_FROM_NUMBER;
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.SENDGRID_API_KEY;
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  resetRateLimits();
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const agent = await import('./ownerAiAgent');
  const notices = await import('./quoteNotifications');
  let noticeCalls = 0;
  notices.setQuoteNotificationFetcher(async () => {
    noticeCalls += 1;
    throw new Error('owner agent must not send customer messages');
  });
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const jayverToken = issueOwnerToken(JAYVER_OWNER_ID, email);
  const johnToken = issueOwnerToken(JOHNPAUL_OWNER_ID, johnEmail);

  async function call(url: string, init?: RequestInit & { origin?: string; token?: string }) {
    const headers = new Headers(init?.headers);
    let body = init?.body;
    const method = init?.method || 'GET';
    if (typeof body === 'string' && method === 'POST' && url.includes('/api/dashboard/estimates') && !url.includes('/media')) {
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
      body: text ? JSON.parse(text) as Record<string, unknown> : {},
    };
  }

  const line = (price: number) => [{ id: 'li_1', label: 'Diagnostic', description: 'Safety check', price }];

  try {
    const preflight = await call(`${base}/api/dashboard/ai-agent/chat`, { method: 'OPTIONS', origin: DASHBOARD });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.origin, DASHBOARD);
    assert.match(preflight.allowHeaders || '', /Content-Type/);
    assert.match(preflight.allowHeaders || '', /Authorization/);

    const nia = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'nia-session',
        customerName: 'Nia Furnace',
        customerPhone: '5551234567',
        customerEmail: 'nia.furnace@gmail.com',
        equipment: 'Carrier furnace',
        issueTitle: 'No heat upstairs',
        issueSummary: 'The blower runs and the burners do not light.',
        total: 890,
        lineItems: line(890),
        media: [
          { type: 'image', url: 'https://example.com/furnace.jpg', label: 'Data plate', timestamp: '0:04' },
          { type: 'video', url: 'https://example.com/walk.webm', label: 'Walkthrough', timestamp: '0:00' },
        ],
      }),
    });
    assert.equal(nia.status, 201);
    const niaRow = nia.body.estimate as { id: string; ownerId: string; customerPhone: string; customerEmail: string; phone: string; email: string };
    assert.equal(niaRow.ownerId, JAYVER_OWNER_ID);
    assert.equal(niaRow.customerPhone, '5551234567');
    assert.equal(niaRow.phone, '5551234567');
    assert.equal(niaRow.customerEmail, 'nia.furnace@gmail.com');
    assert.equal(niaRow.email, 'nia.furnace@gmail.com');

    const otto = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: AUTO_SITE,
      body: JSON.stringify({
        trade: 'Auto Body',
        mode: 'auto-body',
        sessionId: 'otto-session',
        customerName: 'Otto Fender',
        customerPhone: '5559876543',
        customerEmail: 'otto.fender@gmail.com',
        equipment: '2018 Honda Civic',
        issueTitle: 'Front bumper scrape',
        total: 2400,
        lineItems: line(2400),
      }),
    });
    assert.equal(otto.status, 201);
    const ottoRow = otto.body.estimate as { id: string; ownerId: string };
    assert.equal(ottoRow.ownerId, JOHNPAUL_OWNER_ID);

    const locked = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ message: 'Summarize my CRM.' }),
    });
    assert.equal(locked.status, 401);

    const swapped = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JOHNPAUL_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ message: 'Summarize my CRM.' }),
    });
    assert.equal(swapped.status, 200);
    assert.equal(String(swapped.body.reply).includes('Otto Fender'), false);
    const swappedBack = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: johnToken,
      body: JSON.stringify({ message: 'Summarize my CRM.' }),
    });
    assert.equal(swappedBack.status, 200);
    assert.match(String(swappedBack.body.reply), /Otto Fender/);

    const emptyMessage = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=demo`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ message: '   ' }),
    });
    assert.equal(emptyMessage.status, 401);

    const demoChat = await call(`${base}/api/dashboard/ai-agent/chat`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ message: 'Summarize my CRM.' }),
    });
    assert.equal(demoChat.status, 401);

    const jayverChat = await call(`${base}/api/dashboard/ai-agent/chat`, {
      method: 'POST',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({
        ownerId: JAYVER_OWNER_ID,
        message: 'Summarize my CRM and point out the bottleneck.',
        dashboardSnapshot: { totalLeads: 9, pendingApprovals: 9 },
      }),
    });
    assert.equal(jayverChat.status, 200);
    const jayverReply = String(jayverChat.body.reply);
    assert.match(jayverReply, /Total leads: 1/);
    assert.match(jayverReply, /Pending approvals: 1/);
    assert.match(jayverReply, /Saved call recordings: 1/);
    assert.match(jayverReply, /Saved photos: 1/);
    assert.match(jayverReply, /\$890/);
    assert.match(jayverReply, /Nia Furnace/);
    assert.match(jayverReply, new RegExp(niaRow.id));
    assert.match(jayverReply, /Video on file/);
    assert.match(jayverReply, /Dashboard context/);
    assert.match(jayverReply, /Live pending approvals: 1/);
    assert.equal(jayverReply.includes('Otto Fender'), false);
    assert.equal(jayverReply.includes('2400'), false);
    assert.equal(jayverReply.includes('$2,400'), false);
    assert.doesNotMatch(jayverReply, /\b(hey|gonna|awesome)\b/i);
    assert.doesNotMatch(jayverReply, /\p{Extended_Pictographic}/u);

    const paulChat = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JOHNPAUL_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: johnToken,
      body: JSON.stringify({ message: 'Summarize my CRM.' }),
    });
    assert.equal(paulChat.status, 200);
    const paulReply = String(paulChat.body.reply);
    assert.match(paulReply, /Otto Fender/);
    assert.match(paulReply, /\$2,400/);
    assert.equal(paulReply.includes('Nia Furnace'), false);
    assert.equal(paulReply.includes('$890'), false);

    const finished = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ message: `Mark ${niaRow.id} as completed` }),
    });
    assert.equal(finished.status, 200);
    const finishedActions = finished.body.actions as { type: string; summary: string; estimateId?: string; status?: string }[];
    assert.equal(finishedActions.length, 1);
    assert.equal(finishedActions[0].type, 'update_status');
    assert.equal(finishedActions[0].estimateId, niaRow.id);
    assert.equal(finishedActions[0].status, 'completed');
    assert.match(finishedActions[0].summary, /completed/);
    assert.match(String(finished.body.reply), /Finished work: 1/);

    const noted = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ message: `Add an internal note on ${niaRow.id}: Schedule the return visit.` }),
    });
    assert.equal(noted.status, 200);
    const noteActions = noted.body.actions as { type: string; estimateId?: string }[];
    assert.equal(noteActions[0]?.type, 'update_note');
    assert.equal(noteActions[0]?.estimateId, niaRow.id);

    const jayverList = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token: jayverToken });
    const jayverRows = jayverList.body.estimates as { id: string; status: string; ownerNote: string; notifications?: unknown[] }[];
    const niaSaved = jayverRows.find((row) => row.id === niaRow.id);
    assert.equal(niaSaved?.status, 'completed');
    assert.equal(niaSaved?.ownerNote, 'Schedule the return visit.');
    assert.deepEqual(niaSaved?.notifications ?? [], []);

    const cross = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ message: `Mark ${ottoRow.id} as completed` }),
    });
    assert.equal(cross.status, 200);
    assert.deepEqual(cross.body.actions, []);
    const ottoStill = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    const ottoRows = ottoStill.body.estimates as { id: string; status: string }[];
    assert.equal(ottoRows.find((row) => row.id === ottoRow.id)?.status, 'pending_approval');
    assert.equal(noticeCalls, 0);

    const bea = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'bea-session',
        customerName: 'Bea Boiler',
        equipment: 'Boiler',
        issueTitle: 'No hot water',
        total: 400,
        lineItems: line(400),
      }),
    });
    const beaId = (bea.body.estimate as { id: string }).id;
    process.env.OPENAI_API_KEY = 'sk-test-owner-agent';
    let modelCalls = 0;
    agent.setOwnerAgentFetcher(async (_url, init) => {
      modelCalls += 1;
      const payload = JSON.parse(String(init?.body || '{}')) as { model?: string; messages?: { content?: string }[] };
      assert.equal(payload.model, 'gpt-4o-mini');
      assert.match(String(payload.messages?.[0]?.content), /never connected to customer-facing FaceTime/);
      if (modelCalls === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_bea',
                type: 'function',
                function: { name: 'update_lead_status', arguments: JSON.stringify({ estimateId: beaId, status: 'completed' }) },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Bea Boiler is marked completed. Finished work now includes that lead.' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const tooled = await call(`${base}/api/dashboard/ai-agent/chat?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ message: 'Close the open item.' }),
    });
    assert.equal(tooled.status, 200);
    assert.match(String(tooled.body.reply), /Bea Boiler is marked completed/);
    const toolActions = tooled.body.actions as { estimateId?: string; status?: string }[];
    assert.equal(toolActions[0]?.estimateId, beaId);
    assert.equal(toolActions[0]?.status, 'completed');
    assert.equal(noticeCalls, 0);
    delete process.env.OPENAI_API_KEY;
    agent.setOwnerAgentFetcher(null);

    const published = dash.publishBriefEstimate({
      id: 'brief-email-1',
      mode: 'hvac',
      source: 'live',
      createdAt: 1_700_000_000_000,
      customerName: 'Ida Coil',
      customerPhone: '(555) 222-3333',
      customerEmail: 'ida.coil@gmail.com',
      urgency: 'standard',
      headline: 'Weak airflow',
      summary: 'Upstairs rooms are warm.',
      address: '4 Oak',
      fields: {},
      prepNotes: '',
      transcript: [],
      sourceNote: '',
      snapshots: [],
      hasRecording: false,
      recordingUrl: '',
      stage: 'new_call',
      status: 'new',
      structuredBy: 'local',
      assignedTech: '',
      scheduledAt: null,
      internalNotes: '',
      activity: [],
      safetyAlerts: [],
      quote: {
        scope: { procedure: ['Check the filter.'], jobSummary: [] },
        priced: { lines: [], taxLowCents: 0, creditDiagnosticFee: false, creditLowCents: 0, grandLowCents: 15000, grandHighCents: 24000 },
      },
    } as unknown as VisualBrief, JAYVER_OWNER_ID);
    assert.equal(published?.customerEmail, 'ida.coil@gmail.com');
    assert.equal(published?.email, 'ida.coil@gmail.com');
    assert.equal(published?.customerPhone, '(555) 222-3333');
    assert.equal(published?.phone, '(555) 222-3333');
    assert.equal(published?.ownerId, JAYVER_OWNER_ID);

    const dana = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({
        sessionId: 'dana-session',
        trade: 'HVAC',
        customerName: 'Dana Ruiz',
        customerPhone: '5551112222',
        customerEmail: 'dana.ruiz@gmail.com',
        equipment: 'Carrier furnace',
        issueTitle: 'No heat',
        total: 640,
        lineItems: line(640),
      }),
    });
    const danaId = (dana.body.estimate as { id: string }).id;
    const completed = await call(`${base}/api/dashboard/estimates/${danaId}?ownerId=demo`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ status: 'finished', ownerNotes: 'Finished on site.' }),
    });
    assert.equal(completed.status, 200);
    const completedRow = completed.body.estimate as { status: string; ownerNote: string; ownerNotes: string };
    assert.equal(completedRow.status, 'completed');
    assert.equal(completedRow.ownerNote, 'Finished on site.');
    assert.equal(completedRow.ownerNotes, 'Finished on site.');
    assert.equal(completed.body.notificationResult, null);
    const booked = await call(`${base}/api/dashboard/estimates/${danaId}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ status: 'booked' }),
    });
    assert.equal((booked.body.estimate as { status: string }).status, 'booked');
    const declined = await call(`${base}/api/dashboard/estimates/${danaId}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ status: 'declined' }),
    });
    assert.equal((declined.body.estimate as { status: string }).status, 'declined');
    const pending = await call(`${base}/api/dashboard/estimates/${danaId}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ status: 'pending', notes: 'Waiting on the part number.' }),
    });
    assert.equal((pending.body.estimate as { status: string; ownerNote: string }).status, 'pending');
    assert.equal((pending.body.estimate as { ownerNote: string }).ownerNote, 'Waiting on the part number.');

    const quiet = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'quiet-session',
        customerName: 'Quiet Lead',
        equipment: 'Thermostat',
        issueTitle: 'Blank screen',
        total: 120,
        lineItems: line(120),
      }),
    });
    const quietId = (quiet.body.estimate as { id: string }).id;
    process.env.TWILIO_ACCOUNT_SID = 'AC_test_sid';
    process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token';
    process.env.TWILIO_FROM_NUMBER = '+15550001111';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'quotes@example.test';
    const sent: { url: string; body: string }[] = [];
    notices.setQuoteNotificationFetcher(async (url, init) => {
      sent.push({ url: String(url), body: String(init?.body || '') });
      if (String(url).includes('twilio.com')) {
        return new Response(JSON.stringify({ sid: 'SM_test_123' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ id: 're_test_123' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const skipped = await call(`${base}/api/dashboard/estimates/${quietId}?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(skipped.status, 200);
    const skippedNote = skipped.body.notificationResult as { sms: { status: string }; email: { status: string }; event: string };
    assert.equal(skippedNote.event, 'quote_approved');
    assert.equal(skippedNote.sms.status, 'skipped');
    assert.equal(skippedNote.email.status, 'skipped');
    assert.equal(sent.length, 0);

    const quoted = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({
        trade: 'HVAC',
        mode: 'hvac',
        sessionId: 'quoted-session',
        customerName: 'Nia Furnace',
        customerPhone: '(555) 123-4567',
        customerEmail: 'nia.furnace@gmail.com',
        textConsent: true,
        textConsentText: 'Text me about my estimate. Msg & data rates may apply. Reply STOP to opt out.',
        equipment: 'Carrier furnace',
        issueTitle: 'No heat upstairs',
        issueSummary: 'The blower runs and the burners do not light.',
        total: 900,
        quoteLow: 800,
        quoteHigh: 1100,
        lineItems: line(900),
      }),
    });
    const quotedId = (quoted.body.estimate as { id: string }).id;
    const approved = await call(`${base}/api/dashboard/estimates/${quotedId}?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(approved.status, 200);
    const notice = approved.body.notificationResult as {
      event: string;
      businessName: string;
      subject: string;
      message: string;
      sms: { to: string; status: string; providerId?: string };
      email: { to: string; status: string; providerId?: string };
    };
    assert.equal(notice.event, 'quote_approved');
    assert.equal(notice.businessName, JAYVER_OWNER_NAME);
    // Approval now carries the customer booking link, so the email is the branded "Book your visit" message.
    assert.equal(notice.subject, "Book your visit - Jayver's Heating & Cooling");
    assert.match(notice.message, /finished your estimate/);
    assert.match(notice.message, /Hello Nia,/);
    assert.match(notice.message, /\$800/);
    assert.match(notice.message, /Carrier furnace/);
    assert.match(notice.message, /Book your visit:/);
    assert.match(notice.message, /https:\/\/jet-hvac\.onrender\.com\/book\//);
    assert.equal((notice as { type?: string }).type, 'quote_approved');
    assert.equal(notice.sms.status, 'sent');
    assert.equal(notice.sms.to, '+15551234567');
    assert.equal(notice.sms.providerId, 'SM_test_123');
    assert.equal(notice.email.status, 'sent');
    assert.equal(notice.email.to, 'nia.furnace@gmail.com');
    assert.equal(notice.email.providerId, 're_test_123');
    const smsCall = sent.find((item) => item.url.includes('twilio.com'));
    const emailCall = sent.find((item) => item.url.includes('resend.com') && item.body.includes('"to":["nia.furnace@gmail.com"]'));
    assert.ok(smsCall);
    assert.match(smsCall.body, /To=%2B15551234567/);
    assert.match(decodeURIComponent(smsCall.body.replace(/\+/g, ' ')), /your quote is approved/);
    assert.match(decodeURIComponent(smsCall.body.replace(/\+/g, ' ')), /\/book\//);
    assert.ok(emailCall);
    assert.match(emailCall.body, /nia\.furnace@gmail\.com/);
    assert.match(emailCall.body, /via Jet/);
    assert.match(emailCall.body, /text|html/);

    dash.resetDashboardEstimates();
    const listed = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token: jayverToken });
    const listedRows = listed.body.estimates as { id: string; notifications?: { event: string; sms: { status: string } }[]; customerEmail?: string }[];
    const storedQuote = listedRows.find((row) => row.id === quotedId);
    assert.equal(storedQuote?.notifications?.[0]?.event, 'quote_approved');
    assert.equal(storedQuote?.notifications?.[0]?.sms.status, 'sent');
    assert.equal(storedQuote?.customerEmail, 'nia.furnace@gmail.com');

    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_FROM_NUMBER;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM;
    const again = await call(`${base}/api/dashboard/estimates/${quotedId}?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token: jayverToken,
      body: JSON.stringify({ sendNotification: true }),
    });
    assert.equal(again.status, 200);
    const fallback = again.body.notificationResult as { sms: { status: string; error?: string }; email: { status: string; error?: string } };
    assert.equal(fallback.sms.status, 'not_configured');
    assert.match(fallback.sms.error || '', /TWILIO_ACCOUNT_SID/);
    assert.equal(fallback.email.status, 'not_configured');
    assert.match(fallback.email.error || '', /RESEND_API_KEY|SENDGRID_API_KEY|GMAIL_USER/);
    const after = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token: jayverToken });
    const afterRow = (after.body.estimates as { id: string; notifications?: unknown[] }[]).find((row) => row.id === quotedId);
    assert.equal(afterRow?.notifications?.length, 2);
  } finally {
    await flushOwnerLeadAlerts();
    await new Promise((resolve) => server.close(resolve));
    dash.resetDashboardEstimates();
    agent.setOwnerAgentFetcher(null);
    notices.setQuoteNotificationFetcher(null);
    const restore = (key: string, value: string | undefined) => {
      if (value) process.env[key] = value;
      else delete process.env[key];
    };
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('JAYVER_LOGIN_EMAIL', previous.email);
    restore('JAYVER_LOGIN_PASSWORD_SHA256', previous.hash);
    restore('JOHNPAUL_LOGIN_EMAIL', previous.johnEmail);
    restore('JOHNPAUL_LOGIN_PASSWORD_SHA256', previous.johnHash);
    restore('DASHBOARD_AUTH_SECRET', previous.secret);
    restore('SESSION_SECRET', previous.session);
    restore('OWNER_ID', previous.owner);
    restore('OPENAI_API_KEY', previous.openai);
    restore('TWILIO_ACCOUNT_SID', previous.sid);
    restore('TWILIO_AUTH_TOKEN', previous.token);
    restore('TWILIO_FROM_NUMBER', previous.from);
    restore('TWILIO_MESSAGING_SERVICE_SID', previous.msid);
    restore('RESEND_API_KEY', previous.resend);
    restore('RESEND_FROM', previous.resendFrom);
    restore('SENDGRID_API_KEY', previous.sendgrid);
    restore('GMAIL_USER', previous.gmailUser);
    restore('GMAIL_APP_PASSWORD', previous.gmailPass);
    restore('SMTP_HOST', previous.smtpHost);
    restore('SMTP_USER', previous.smtpUser);
    restore('SMTP_PASS', previous.smtpPass);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
