import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { VisualBrief } from '../shared/types';
import { JAYVER_OWNER_ID } from '../shared/ownerId';
import {
  deliverOwnerLeadAlert,
  flushOwnerLeadAlerts,
  ownerDashboardLink,
} from './ownerLeadAlert';
import { deliverOwnerBookingAlert } from './ownerBookingAlert';
import { ensurePendingBooking } from './bookingLink';
import { setGmailSmtpSender, sendGmailTest } from './ownerGmail';
import {
  sendBookingConfirmationNotice,
  sendQuoteApprovalNotice,
  setQuoteNotificationFetcher,
  type ApprovalNoticeInput,
} from './quoteNotifications';

const HASH = 'ab'.repeat(32);
const stamp = Date.now().toString(36);
const ownerId = `o${stamp}`.slice(0, 40);
const ownerEmail = `owner.${stamp}@example.test`;
const capOwnerId = `c${stamp}`.slice(0, 40);

const ENV_KEYS = [
  'OWNER_LOGINS',
  'OWNER_LEAD_ALERTS',
  'DAILY_SEND_LIMIT_PER_OWNER',
  'RESEND_API_KEY',
  'RESEND_FROM',
  'SENDGRID_API_KEY',
  'SENDGRID_FROM',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_FROM',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_SECURE',
  'GMAIL_USER',
  'GMAIL_APP_PASSWORD',
  'EMAIL_FROM',
  'EMAIL_FROM_NAME',
  'JAYVER_LOGIN_EMAIL',
  'JAYVER_LOGIN_PASSWORD_SHA256',
  'DASHBOARD_ESTIMATES_PATH',
];

function snapshotEnv(): () => void {
  const previous: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) previous[key] = process.env[key];
  return () => {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  };
}

function clearMailEnv(): void {
  for (const key of ENV_KEYS) {
    if (key === 'DASHBOARD_ESTIMATES_PATH') continue;
    delete process.env[key];
  }
}

function useResend(): void {
  clearMailEnv();
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.RESEND_FROM = 'quotes@example.test';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId,
    ownerName: 'Alert Co',
    email: ownerEmail,
    passwordSha256: HASH,
  }]);
}

function approvalInput(id: string): ApprovalNoticeInput {
  return {
    businessName: 'Alert Co',
    customerName: 'Sam',
    customerPhone: '555-0100',
    customerEmail: 'sam@example.test',
    total: 120,
    quoteLow: null,
    quoteHigh: null,
    equipment: 'Furnace',
    summary: 'No heat',
    headline: 'No heat',
    bookingUrl: 'https://jet-hvac.onrender.com/book/tok_test',
    ownerId: id,
  };
}

type Captured = { url: string; json: Record<string, unknown> };

function captureJson(): Captured[] {
  const calls: Captured[] = [];
  setQuoteNotificationFetcher(async (url, init) => {
    const raw = String(init?.body || '');
    calls.push({ url: String(url), json: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
    if (String(url).includes('sendgrid.com')) {
      return new Response('', { status: 202, headers: { 'x-message-id': 'sg_test' } });
    }
    return new Response(JSON.stringify({ id: 're_test' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}

function listenSmtp(): Promise<{ port: number; bodies: string[]; close: () => Promise<void> }> {
  const bodies: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let mode: 'cmd' | 'data' = 'cmd';
    socket.write('220 jet.test ESMTP\r\n');
    const pump = () => {
      for (;;) {
        if (mode === 'data') {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          bodies.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          mode = 'cmd';
          socket.write('250 queued\r\n');
          continue;
        }
        const index = buffer.indexOf('\r\n');
        if (index < 0) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) socket.write('250 jet.test\r\n');
        else if (upper.startsWith('MAIL FROM')) socket.write('250 OK\r\n');
        else if (upper.startsWith('RCPT TO')) socket.write('250 OK\r\n');
        else if (upper === 'DATA') {
          mode = 'data';
          socket.write('354 Go ahead\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 bye\r\n');
          socket.end();
        } else socket.write('250 OK\r\n');
      }
    };
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      pump();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        bodies,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function withEstimates(fn: (dash: typeof import('./dashboardEstimates')) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-owner-mail-'));
  const previous = process.env.DASHBOARD_ESTIMATES_PATH;
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  try {
    await fn(dash);
  } finally {
    await flushOwnerLeadAlerts();
    dash.resetDashboardEstimates();
    if (previous) process.env.DASHBOARD_ESTIMATES_PATH = previous;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('customer mail sets Reply-To to the owner email and keeps From', async () => {
  const restore = snapshotEnv();
  const smtp = await listenSmtp();
  try {
    useResend();
    const resendCalls = captureJson();
    const approved = await sendQuoteApprovalNotice(approvalInput(ownerId));
    assert.equal(approved.email.status, 'sent');
    const resend = resendCalls.find((call) => call.url.includes('resend.com'));
    assert.ok(resend);
    assert.equal(resend.json.reply_to, ownerEmail);
    assert.match(String(resend.json.from), /<quotes@example\.test>/);
    assert.equal(String(resend.json.from).includes(ownerEmail), false);

    const booked = await sendBookingConfirmationNotice({
      to: 'sam@example.test',
      businessName: 'Alert Co',
      customerName: 'Sam',
      approvedAmount: 120,
      equipment: 'Furnace',
      headline: 'No heat',
      summary: 'No heat',
      bookingUrl: 'https://jet-hvac.onrender.com/book/tok_test',
      date: '2026-12-20',
      window: 'morning',
      notes: 'Gate',
      ownerId,
    });
    assert.equal(booked.email.status, 'sent');
    const confirmation = resendCalls.filter((call) => call.url.includes('resend.com')).at(-1);
    assert.equal(confirmation?.json.reply_to, ownerEmail);
    assert.match(String(confirmation?.json.from), /<quotes@example\.test>/);

    clearMailEnv();
    process.env.SENDGRID_API_KEY = 'sg_test_key';
    process.env.SENDGRID_FROM = 'quotes@example.test';
    process.env.OWNER_LOGINS = JSON.stringify([{
      ownerId,
      ownerName: 'Alert Co',
      email: ownerEmail,
      passwordSha256: HASH,
    }]);
    const sendgridCalls = captureJson();
    const grid = await sendQuoteApprovalNotice(approvalInput(ownerId));
    assert.equal(grid.email.status, 'sent');
    const sentGrid = sendgridCalls.find((call) => call.url.includes('sendgrid.com'));
    assert.deepEqual(sentGrid?.json.reply_to, { email: ownerEmail });
    assert.deepEqual(sentGrid?.json.from, { email: 'quotes@example.test', name: 'Alert Co via Jet' });

    clearMailEnv();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(smtp.port);
    process.env.SMTP_FROM = 'quotes@example.test';
    process.env.OWNER_LOGINS = JSON.stringify([{
      ownerId,
      ownerName: 'Alert Co',
      email: ownerEmail,
      passwordSha256: HASH,
    }]);
    await sendQuoteApprovalNotice(approvalInput(ownerId));
    await sendQuoteApprovalNotice(approvalInput('unassigned'));
    const known = smtp.bodies[0] || '';
    const unknown = smtp.bodies[1] || '';
    assert.match(known, /From: "Alert Co via Jet" <quotes@example\.test>/);
    assert.equal(known.includes(`Reply-To: ${ownerEmail}`), true);
    assert.match(unknown, /From: "Alert Co via Jet" <quotes@example\.test>/);
    assert.equal(unknown.includes('Reply-To:'), false);
  } finally {
    setQuoteNotificationFetcher(null);
    await smtp.close();
    restore();
  }
});

test('Reply-To is omitted when the owner email is unknown or the owner is unassigned', async () => {
  const restore = snapshotEnv();
  try {
    useResend();
    delete process.env.OWNER_LOGINS;
    const calls = captureJson();
    await sendQuoteApprovalNotice(approvalInput('missing-owner'));
    await sendBookingConfirmationNotice({
      to: 'sam@example.test',
      businessName: 'Alert Co',
      customerName: 'Sam',
      approvedAmount: 120,
      equipment: 'Furnace',
      headline: 'No heat',
      summary: 'No heat',
      bookingUrl: 'https://jet-hvac.onrender.com/book/tok_test',
      date: '2026-12-20',
      window: 'morning',
      notes: '',
      ownerId: 'unassigned',
    });
    assert.equal(calls.length, 2);
    assert.equal('reply_to' in calls[0].json, false);
    assert.equal('reply_to' in calls[1].json, false);
    assert.match(String(calls[0].json.from), /<quotes@example\.test>/);
  } finally {
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('Reply-To uses a legacy owner login slot when OWNER_LOGINS is unset', async () => {
  const restore = snapshotEnv();
  try {
    clearMailEnv();
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'quotes@example.test';
    process.env[`JAYVER_LOGIN_${'EMAIL'}`] = 'jayver.slot@example.test';
    process.env[`JAYVER_LOGIN_${'PASSWORD_SHA256'}`] = HASH;
    const calls = captureJson();
    await sendQuoteApprovalNotice(approvalInput(JAYVER_OWNER_ID));
    assert.equal(calls[0]?.json.reply_to, 'jayver.slot@example.test');
    assert.equal(String(calls[0]?.json.from).includes('jayver.slot@example.test'), false);
  } finally {
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('a new lead emails the owner once, with contact details and the dashboard link', async () => {
  const restore = snapshotEnv();
  try {
    useResend();
    const calls = captureJson();
    await withEstimates(async (dash) => {
      const saved = dash.saveDashboardEstimate({
        ownerId,
        sessionId: `ada-${stamp}`,
        customerName: 'Ada Lovelace',
        customerPhone: '555-0148',
        customerEmail: 'ada@example.test',
        trade: 'HVAC',
        issueSummary: 'No heat upstairs',
      });
      assert.equal(saved.created, true);
      dash.updateEstimateRecord(saved.estimate.id, {
        frames: [
          { id: 'frame-1', label: 'Plate', timestampSec: 1 },
          { id: 'frame-2', label: 'Unit', timestampSec: 4 },
        ],
      });
      const again = dash.saveDashboardEstimate({
        ownerId,
        sessionId: `ada-${stamp}`,
        customerName: 'Ada Lovelace',
        issueSummary: 'No heat upstairs',
      });
      assert.equal(again.created, false);
      await flushOwnerLeadAlerts();
      await deliverOwnerLeadAlert(saved.estimate.id);

      const nameless = dash.saveDashboardEstimate({
        ownerId,
        sessionId: `blank-${stamp}`,
        customerName: '',
        trade: 'Plumbing',
        issueTitle: 'Dripping valve',
      });
      await flushOwnerLeadAlerts();

      const brief = {
        id: `brief-${stamp}`,
        mode: 'hvac',
        source: 'live',
        createdAt: Date.now(),
        customerName: 'Dana Ruiz',
        customerPhone: '555-0199',
        customerEmail: 'dana@example.test',
        urgency: 'standard',
        headline: 'Furnace will not ignite',
        summary: 'Blower runs.',
        fields: {},
        transcript: [],
        snapshots: [{ index: 0, label: 'Plate', url: '/api/briefs/x/snapshots/0', capturedAt: Date.now() }],
        hasRecording: false,
        recordingUrl: '',
        quote: null,
      } as unknown as VisualBrief;
      dash.publishBriefEstimate(brief, ownerId, { allowUnquoted: true });
      dash.publishBriefEstimate(brief, ownerId, { allowUnquoted: true });
      await flushOwnerLeadAlerts();

      const subjects = calls.map((call) => String(call.json.subject));
      assert.equal(subjects.filter((subject) => subject.startsWith('New lead: Ada Lovelace')).length, 1);
      const ada = calls.find((call) => String(call.json.subject).includes('Ada Lovelace'));
      assert.ok(ada);
      assert.deepEqual(ada.json.to, [ownerEmail]);
      assert.equal('reply_to' in ada.json, false);
      assert.match(String(ada.json.subject), /New lead: Ada Lovelace — No heat upstairs/);
      const text = String(ada.json.text);
      const html = String(ada.json.html);
      assert.match(text, /Customer: Ada Lovelace/);
      assert.match(text, /Phone: 555-0148/);
      assert.match(text, /Email: ada@example\.test/);
      assert.match(text, /Trade: HVAC/);
      assert.match(text, /Summary: No heat upstairs/);
      assert.match(text, /Photos: 2/);
      assert.match(text, new RegExp(ownerDashboardLink().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(ownerDashboardLink(), 'https://calljetai.com/dashboard');
      assert.match(html, /https:\/\/calljetai\.com\/dashboard/);
      assert.doesNotMatch(`${text}\n${html}\n${ada.json.subject}`, /Noblezu|Ember|uploadToken|formToken/);
      assert.match(subjects.join('\n'), /New lead: New customer — Dripping valve/);
      assert.equal(subjects.filter((subject) => subject.includes('Dana Ruiz')).length, 1);
      assert.equal(nameless.created, true);
    });
  } finally {
    await flushOwnerLeadAlerts();
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('lead alerts skip unassigned owners and owners with no email', async () => {
  const restore = snapshotEnv();
  try {
    useResend();
    const calls = captureJson();
    await withEstimates(async (dash) => {
      dash.saveDashboardEstimate({
        ownerId: 'unassigned',
        sessionId: `held-${stamp}`,
        customerName: 'Held Lead',
        customerEmail: 'held@example.test',
        trade: 'HVAC',
        issueSummary: 'No heat',
      });
      dash.saveDashboardEstimate({
        ownerId: 'ghostowner',
        sessionId: `ghost-${stamp}`,
        customerName: 'Ghost Lead',
        customerEmail: 'ghost@example.test',
        trade: 'HVAC',
        issueSummary: 'No heat',
      });
      await flushOwnerLeadAlerts();
      assert.equal(calls.length, 0);
    });
  } finally {
    await flushOwnerLeadAlerts();
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('a failing lead alert does not block lead creation and is not retried', async () => {
  const restore = snapshotEnv();
  const rejections: unknown[] = [];
  const onReject = (error: unknown) => {
    rejections.push(error);
  };
  process.on('unhandledRejection', onReject);
  try {
    useResend();
    let attempts = 0;
    setQuoteNotificationFetcher(async () => {
      attempts += 1;
      throw new Error('mailbox down');
    });
    await withEstimates(async (dash) => {
      const saved = dash.saveDashboardEstimate({
        ownerId,
        sessionId: `fail-${stamp}`,
        customerName: 'Fail Lead',
        customerEmail: 'fail@example.test',
        trade: 'HVAC',
        issueSummary: 'No heat',
      });
      assert.equal(saved.created, true);
      assert.equal(dash.findEstimate(saved.estimate.id)?.customerName, 'Fail Lead');
      await flushOwnerLeadAlerts();
      assert.equal(attempts, 1);
      const again = await deliverOwnerLeadAlert(saved.estimate.id);
      assert.equal(again, 'skipped');
      assert.equal(attempts, 1);
      assert.equal(rejections.length, 0);
    });
  } finally {
    process.off('unhandledRejection', onReject);
    await flushOwnerLeadAlerts();
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('OWNER_LEAD_ALERTS=off sends nothing', async () => {
  const restore = snapshotEnv();
  try {
    useResend();
    process.env.OWNER_LEAD_ALERTS = 'off';
    const calls = captureJson();
    await withEstimates(async (dash) => {
      const saved = dash.saveDashboardEstimate({
        ownerId,
        sessionId: `off-${stamp}`,
        customerName: 'Quiet Lead',
        customerEmail: 'quiet@example.test',
        trade: 'HVAC',
        issueSummary: 'No heat',
      });
      await flushOwnerLeadAlerts();
      const direct = await deliverOwnerLeadAlert(saved.estimate.id);
      assert.equal(direct, 'skipped');
      assert.equal(calls.length, 0);
    });
  } finally {
    await flushOwnerLeadAlerts();
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('lead alerts stop after the per-owner daily cap', async () => {
  const restore = snapshotEnv();
  try {
    useResend();
    process.env.DAILY_SEND_LIMIT_PER_OWNER = '1';
    process.env.OWNER_LOGINS = JSON.stringify([{
      ownerId: capOwnerId,
      ownerName: 'Cap Co',
      email: `cap.${stamp}@example.test`,
      passwordSha256: HASH,
    }]);
    const calls = captureJson();
    await withEstimates(async (dash) => {
      dash.saveDashboardEstimate({
        ownerId: capOwnerId,
        sessionId: `cap-a-${stamp}`,
        customerName: 'First Cap',
        trade: 'HVAC',
        issueSummary: 'First',
      });
      await flushOwnerLeadAlerts();
      dash.saveDashboardEstimate({
        ownerId: capOwnerId,
        sessionId: `cap-b-${stamp}`,
        customerName: 'Second Cap',
        trade: 'HVAC',
        issueSummary: 'Second',
      });
      await flushOwnerLeadAlerts();
    assert.equal(calls.length, 1);
    assert.match(String(calls[0]?.json.subject), /First Cap/);
    });
  } finally {
    await flushOwnerLeadAlerts();
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('owner booking alerts dedupe, fall back when Gmail is not connected, and respect the cap', async () => {
  const restore = snapshotEnv();
  const alertOwner = `b${stamp}`.slice(0, 40);
  const alertEmail = `bookings.${stamp}@example.test`;
  const capId = `k${stamp}`.slice(0, 40);
  try {
    clearMailEnv();
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'quotes@example.test';
    process.env.OWNER_LEAD_ALERTS = 'off';
    process.env.OWNER_LOGINS = JSON.stringify([{
      ownerId: alertOwner,
      ownerName: 'Zutai Test Plumbing',
      email: alertEmail,
      passwordSha256: HASH,
    }]);
    const calls = captureJson();
    await withEstimates(async (dash) => {
      const firstAt = '2026-12-17T20:00:00.000Z';
      const saved = dash.saveDashboardEstimate({
        ownerId: alertOwner,
        sessionId: `book-alert-${stamp}`,
        customerName: 'Hannah Cole',
        customerEmail: 'hannah@example.test',
        phone: '555-0199',
        address: '18 Maple Street',
        trade: 'Plumbing',
        issueTitle: 'Leaking pipe',
        total: 240,
      });
      dash.updateEstimateRecord(saved.estimate.id, {
        booking: {
          ...ensurePendingBooking(null),
          status: 'requested',
          requestedAt: firstAt,
          startAt: firstAt,
          endAt: '2026-12-17T21:00:00.000Z',
        },
      });
      assert.equal(await deliverOwnerBookingAlert(saved.estimate.id), 'sent');
      assert.equal(await deliverOwnerBookingAlert(saved.estimate.id), 'skipped');
      assert.equal(calls.length, 1);
      const mail = calls[0]?.json;
      assert.match(String(mail?.subject), /New booking request - Hannah Cole/);
      assert.match(String(mail?.text), /not confirmed|Leaking pipe|18 Maple Street|555-0199|\$240/);
      assert.match(String(mail?.text), /https:\/\/calljetai\.com\/dashboard#\/bookings\?request=/);
      assert.match(String(mail?.html), /Review and approve/);
      assert.match(String(mail?.html), /text\/html|Georgia|Sent with Jet/);
      assert.equal(String(mail?.text).includes('BEGIN:VCALENDAR'), false);
      assert.equal(mail?.attachments, undefined);
      assert.equal(mail?.reply_to, alertEmail);
      assert.equal((mail?.to as string[])?.[0], alertEmail);
      assert.doesNotMatch(`${mail?.subject}\n${mail?.text}\n${mail?.html}`, /Noblezu|Ember/);
      const nextAt = '2026-12-18T20:00:00.000Z';
      const current = dash.findEstimate(saved.estimate.id);
      assert.ok(current?.booking);
      dash.updateEstimateRecord(saved.estimate.id, {
        booking: { ...current.booking, requestedAt: nextAt, startAt: nextAt },
      });
      assert.equal(await deliverOwnerBookingAlert(saved.estimate.id), 'sent');
      assert.equal(calls.length, 2);

      process.env.OWNER_BOOKING_ALERTS = 'off';
      dash.updateEstimateRecord(saved.estimate.id, {
        booking: { ...dash.findEstimate(saved.estimate.id)!.booking!, requestedAt: '2026-12-19T20:00:00.000Z' },
      });
      assert.equal(await deliverOwnerBookingAlert(saved.estimate.id), 'skipped');
      assert.equal(calls.length, 2);
      delete process.env.OWNER_BOOKING_ALERTS;

      process.env.DAILY_SEND_LIMIT_PER_OWNER = '1';
      process.env.OWNER_LOGINS = JSON.stringify([
        { ownerId: alertOwner, ownerName: 'Zutai Test Plumbing', email: alertEmail, passwordSha256: HASH },
        { ownerId: capId, ownerName: 'Cap Plumbing', email: `capbook.${stamp}@example.test`, passwordSha256: HASH },
      ]);
      const capped = dash.saveDashboardEstimate({
        ownerId: capId,
        sessionId: `cap-book-a-${stamp}`,
        customerName: 'First Request',
        trade: 'Plumbing',
        issueTitle: 'Drain',
        total: 80,
      });
      const second = dash.saveDashboardEstimate({
        ownerId: capId,
        sessionId: `cap-book-b-${stamp}`,
        customerName: 'Second Request',
        trade: 'Plumbing',
        issueTitle: 'Drain',
        total: 90,
      });
      for (const item of [capped, second]) {
        dash.updateEstimateRecord(item.estimate.id, {
          booking: {
            ...ensurePendingBooking(null),
            status: 'requested',
            requestedAt: new Date().toISOString(),
            startAt: firstAt,
            endAt: '2026-12-17T21:00:00.000Z',
          },
        });
      }
      const before = calls.length;
      assert.equal(await deliverOwnerBookingAlert(capped.estimate.id), 'sent');
      assert.equal(await deliverOwnerBookingAlert(second.estimate.id), 'skipped');
      assert.equal(calls.length, before + 1);
    });
  } finally {
    setQuoteNotificationFetcher(null);
    restore();
  }
});

test('a connected Gmail sends the booking alert from the owner mailbox', async () => {
  const restore = snapshotEnv();
  const previousKey = process.env.DATA_ENCRYPTION_KEY;
  const gmailOwner = `g${stamp}`.slice(0, 40);
  process.env.DATA_ENCRYPTION_KEY = 'test-encryption-key-for-gmail-32';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId: gmailOwner,
    ownerName: 'Gmail Plumbing',
    email: `desk.${stamp}@example.test`,
    passwordSha256: HASH,
  }]);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  const sent: string[] = [];
  setGmailSmtpSender(async (input) => {
    sent.push(input.data);
  });
  const calls = captureJson();
  try {
    assert.equal((await sendGmailTest(gmailOwner, `owner.${stamp}@gmail.com`, 'abcd efgh ijkl mnop')).ok, true);
    sent.length = 0;
    process.env.OWNER_LEAD_ALERTS = 'off';
    await withEstimates(async (dash) => {
      const saved = dash.saveDashboardEstimate({
        ownerId: gmailOwner,
        sessionId: `gmail-book-${stamp}`,
        customerName: 'Hannah Cole',
        trade: 'Plumbing',
        issueTitle: 'Leaking pipe',
        total: 240,
      });
      dash.updateEstimateRecord(saved.estimate.id, {
        booking: {
          ...ensurePendingBooking(null),
          status: 'requested',
          requestedAt: '2026-12-17T20:00:00.000Z',
          startAt: '2026-12-17T20:00:00.000Z',
          endAt: '2026-12-17T21:00:00.000Z',
        },
      });
      assert.equal(await deliverOwnerBookingAlert(saved.estimate.id), 'sent');
      const held = dash.findEstimate(saved.estimate.id);
      assert.ok(held?.booking);
      dash.updateEstimateRecord(saved.estimate.id, {
        booking: {
          ...held.booking,
          status: 'requested',
          requestedAt: '2026-12-20T15:00:00.000Z',
          startAt: '2026-12-20T15:00:00.000Z',
          endAt: '2026-12-20T16:00:00.000Z',
          previousStartAt: '2026-12-17T20:00:00.000Z',
          approvedAt: null,
          decidedAt: null,
        },
      });
      assert.equal(await deliverOwnerBookingAlert(saved.estimate.id), 'sent');
    });
    assert.equal(calls.length, 0);
    assert.equal(sent.length, 2);
    assert.match(sent[0] || '', /text\/plain/);
    assert.match(sent[0] || '', /New booking request/);
    assert.match(sent[0] || '', /Review and approve/);
    assert.doesNotMatch(sent[0] || '', /BEGIN:VCALENDAR|Noblezu|Ember/);
    assert.match(sent[1] || '', /wants to move their visit to/);
    assert.match(sent[1] || '', /Review and approve/);
    assert.match(sent[1] || '', /dashboard#\/bookings\?request=/);
    assert.doesNotMatch(sent[1] || '', /BEGIN:VCALENDAR|Noblezu|Ember/);
  } finally {
    setGmailSmtpSender(null);
    setQuoteNotificationFetcher(null);
    if (previousKey) process.env.DATA_ENCRYPTION_KEY = previousKey;
    else delete process.env.DATA_ENCRYPTION_KEY;
    restore();
  }
});
