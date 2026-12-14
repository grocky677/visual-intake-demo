import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { buildInvite, googleCalendarUrl, validateInvite } from '../shared/ics';
import { DEFAULT_WEEK_HOURS, openSlots, zonedWallTime } from '../shared/schedule';
import { holdSlot, releaseEstimate, SlotTaken } from './appointments';
import { issueOwnerToken } from './dashboardAuth';
import { openSealed } from './crypto';
import {
  followupJobCount,
  followupUnsubscribeUrl,
  processFollowups,
  scheduleQuoteFollowups,
  setFollowupSender,
  suppressFollowups,
} from './followups';
import { resetRateLimits } from './limit';
import { setGmailSmtpSender, mailboxSecret, mailboxStatus, sendGmailTest, tryOwnerMailbox } from './ownerGmail';
import { slotsForOwner } from './ownerSchedule';
import { setQuoteNotificationFetcher, sendQuoteApprovalNotice } from './quoteNotifications';

const PASSWORD = 'abcdefghijklmnop';
const GMAIL = 'owner.desk@gmail.com';

function hashHex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

test('shop slots follow the timezone, DST, buffer, blackouts, and past times', () => {
  const winter = zonedWallTime('2026-01-12', '09:00', 'America/New_York');
  const summer = zonedWallTime('2026-03-09', '09:00', 'America/New_York');
  const afterFall = zonedWallTime('2026-11-02', '09:00', 'America/New_York');
  assert.equal(new Date(winter).toISOString(), '2026-01-12T14:00:00.000Z');
  assert.equal(new Date(summer).toISOString(), '2026-03-09T13:00:00.000Z');
  assert.equal(new Date(afterFall).toISOString(), '2026-11-02T14:00:00.000Z');

  const now = zonedWallTime('2026-01-12', '07:30', 'America/New_York');
  const slots = openSlots({
    now,
    timeZone: 'America/New_York',
    hours: DEFAULT_WEEK_HOURS,
    slotMinutes: 60,
    bufferMinutes: 15,
    horizonDays: 1,
    blackouts: [],
  });
  assert.equal(slots[0]?.label.includes('8:00'), true);
  assert.equal(slots[1]?.start, slots[0]!.start + 75 * 60_000);
  assert.equal(slots.some((slot) => slot.day === '2026-01-11'), false);

  const later = openSlots({
    now: zonedWallTime('2026-01-12', '09:05', 'America/New_York'),
    timeZone: 'America/New_York',
    hours: DEFAULT_WEEK_HOURS,
    slotMinutes: 60,
    bufferMinutes: 0,
    horizonDays: 0,
    blackouts: [],
  });
  assert.equal(later.some((slot) => slot.start === zonedWallTime('2026-01-12', '08:00', 'America/New_York')), false);
  assert.equal(later.some((slot) => slot.start === zonedWallTime('2026-01-12', '09:00', 'America/New_York')), false);
  assert.equal(later[0]?.start, zonedWallTime('2026-01-12', '10:00', 'America/New_York'));

  const closed = openSlots({
    now,
    timeZone: 'America/New_York',
    hours: DEFAULT_WEEK_HOURS,
    slotMinutes: 60,
    bufferMinutes: 0,
    horizonDays: 1,
    blackouts: ['2026-01-12'],
  });
  assert.equal(closed.some((slot) => slot.day === '2026-01-12'), false);
  assert.equal(closed.some((slot) => slot.day === '2026-01-13'), true);
  assert.equal(slots.some((slot) => slot.day === '2026-01-12'), true);
});

test('calendar invites are REQUEST and CANCEL with a stable organizer', () => {
  const start = Date.parse('2026-04-02T13:00:00.000Z');
  const end = start + 60 * 60_000;
  const request = buildInvite({
    uid: 'visit-stable@jet',
    sequence: 0,
    method: 'REQUEST',
    start,
    end,
    summary: 'Visit with Test Plumbing Co',
    description: 'Booked in Jet',
    organizerEmail: GMAIL,
    organizerName: 'Test Plumbing Co',
    attendeeEmail: 'ada@example.test',
    attendeeName: 'Ada',
  }, start);
  assert.deepEqual(validateInvite(request), []);
  assert.match(request, /METHOD:REQUEST/);
  assert.match(request, /ORGANIZER;CN=Test Plumbing Co:mailto:owner\.desk@gmail\.com/);
  assert.match(request, /UID:visit-stable@jet/);
  assert.doesNotMatch(request, /Noblezu|Ember/);
  const moved = buildInvite({
    uid: 'visit-stable@jet',
    sequence: 1,
    method: 'REQUEST',
    start: start + 3600_000,
    end: end + 3600_000,
    summary: 'Visit with Test Plumbing Co',
    description: 'Moved',
    organizerEmail: GMAIL,
    organizerName: 'Test Plumbing Co',
    attendeeEmail: 'ada@example.test',
    attendeeName: 'Ada',
  }, start);
  assert.match(moved, /SEQUENCE:1/);
  assert.equal(moved.includes('UID:visit-stable@jet'), true);
  const cancel = buildInvite({
    uid: 'visit-stable@jet',
    sequence: 2,
    method: 'CANCEL',
    start,
    end,
    summary: 'Cancelled visit with Test Plumbing Co',
    description: 'Cancelled',
    organizerEmail: GMAIL,
    organizerName: 'Test Plumbing Co',
    attendeeEmail: 'ada@example.test',
    attendeeName: 'Ada',
  }, start);
  assert.deepEqual(validateInvite(cancel), []);
  assert.match(cancel, /METHOD:CANCEL/);
  assert.match(cancel, /STATUS:CANCELLED/);
  const link = googleCalendarUrl({ title: 'Visit', start, end, details: 'Jet' });
  assert.match(link, /^https:\/\/calendar\.google\.com\/calendar\/render\?/);
  assert.match(link, /action=TEMPLATE/);
});

test('a taken slot cannot be booked twice, including a race', async () => {
  const ownerId = `race${Date.now().toString(36)}`;
  const start = Date.UTC(2026, 5, 2, 14, 0, 0);
  await holdSlot({
    ownerId,
    estimateId: `${ownerId}-a`,
    startMs: start,
    endMs: start + 60 * 60_000,
    blockedEndMs: start + 75 * 60_000,
    uid: `${ownerId}@jet`,
    sequence: 0,
  });
  await assert.rejects(
    () => holdSlot({
      ownerId,
      estimateId: `${ownerId}-overlap`,
      startMs: start + 30 * 60_000,
      endMs: start + 90 * 60_000,
      blockedEndMs: start + 105 * 60_000,
      uid: `${ownerId}-b@jet`,
      sequence: 0,
    }),
    (error: unknown) => error instanceof SlotTaken,
  );
  const raceStart = start + 3 * 60 * 60_000;
  const raced = await Promise.allSettled([
    holdSlot({
      ownerId,
      estimateId: `${ownerId}-c`,
      startMs: raceStart,
      endMs: raceStart + 60 * 60_000,
      blockedEndMs: raceStart + 60 * 60_000,
      uid: `${ownerId}-c@jet`,
      sequence: 0,
    }),
    holdSlot({
      ownerId,
      estimateId: `${ownerId}-d`,
      startMs: raceStart,
      endMs: raceStart + 60 * 60_000,
      blockedEndMs: raceStart + 60 * 60_000,
      uid: `${ownerId}-d@jet`,
      sequence: 0,
    }),
  ]);
  assert.equal(raced.filter((item) => item.status === 'fulfilled').length, 1);
  const nine = zonedWallTime('2026-01-12', '09:00', 'America/New_York');
  await holdSlot({
    ownerId,
    estimateId: `${ownerId}-nine`,
    startMs: nine,
    endMs: nine + 60 * 60_000,
    blockedEndMs: nine + 60 * 60_000,
    uid: `${ownerId}-nine@jet`,
    sequence: 0,
  });
  const { slots } = await slotsForOwner(ownerId, { now: zonedWallTime('2026-01-12', '07:00', 'America/New_York') });
  assert.equal(slots.some((slot) => slot.start === nine), false);
});

test('a requested hold is busy and a release opens the slot', async () => {
  const ownerId = `req${Date.now().toString(36)}`;
  const start = zonedWallTime('2027-01-11', '11:00', 'America/New_York');
  const now = zonedWallTime('2027-01-11', '07:00', 'America/New_York');
  const estimateId = `${ownerId}-held`;
  await holdSlot({
    ownerId,
    estimateId,
    startMs: start,
    endMs: start + 60 * 60_000,
    blockedEndMs: start + 60 * 60_000,
    uid: `${ownerId}@jet`,
    sequence: 0,
    status: 'requested',
  });
  const raced = await Promise.allSettled([
    holdSlot({
      ownerId,
      estimateId: `${ownerId}-a`,
      startMs: start + 3 * 60 * 60_000,
      endMs: start + 4 * 60 * 60_000,
      blockedEndMs: start + 4 * 60 * 60_000,
      uid: `${ownerId}-a@jet`,
      sequence: 0,
      status: 'requested',
    }),
    holdSlot({
      ownerId,
      estimateId: `${ownerId}-b`,
      startMs: start + 3 * 60 * 60_000,
      endMs: start + 4 * 60 * 60_000,
      blockedEndMs: start + 4 * 60 * 60_000,
      uid: `${ownerId}-b@jet`,
      sequence: 0,
      status: 'requested',
    }),
  ]);
  assert.equal(raced.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(raced.filter((item) => item.status === 'rejected' && item.reason instanceof SlotTaken).length, 1);
  const held = await slotsForOwner(ownerId, { now });
  assert.equal(held.slots.some((slot) => slot.start === start), false);
  await releaseEstimate(estimateId);
  const open = await slotsForOwner(ownerId, { now });
  assert.equal(open.slots.some((slot) => slot.start === start), true);
});

test('a deleted lead frees its held time', async () => {
  const ownerId = `del${Date.now().toString(36)}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-del-'));
  const previousEstimates = process.env.DASHBOARD_ESTIMATES_PATH;
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  const { deleteOneEstimate, resetDashboardEstimates, saveDashboardEstimate } = await import('./dashboardEstimates');
  resetDashboardEstimates();
  try {
    const { estimate } = saveDashboardEstimate({ ownerId, sessionId: `lead-${ownerId}`, customerName: 'Del', customerEmail: 'del@example.test', trade: 'Plumbing', issueSummary: 'Leak' });
    const start = zonedWallTime('2027-02-08', '10:00', 'America/New_York');
    const now = zonedWallTime('2027-02-08', '07:00', 'America/New_York');
    await holdSlot({ ownerId, estimateId: estimate.id, startMs: start, endMs: start + 60 * 60_000, blockedEndMs: start + 60 * 60_000, uid: `${ownerId}@jet`, sequence: 0 });
    assert.equal((await slotsForOwner(ownerId, { now })).slots.some((slot) => slot.start === start), false);
    assert.equal(deleteOneEstimate(estimate.id).ok, true);
    assert.equal((await slotsForOwner(ownerId, { now })).slots.some((slot) => slot.start === start), true);
    await holdSlot({ ownerId, estimateId: `${ownerId}-next`, startMs: start, endMs: start + 60 * 60_000, blockedEndMs: start + 60 * 60_000, uid: `${ownerId}-next@jet`, sequence: 0 });
  } finally {
    resetDashboardEstimates();
    if (previousEstimates) process.env.DASHBOARD_ESTIMATES_PATH = previousEstimates;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
  }
});

test('gmail app passwords are encrypted, never returned, and only saved after a successful test', async () => {
  const ownerId = `mail${Date.now().toString(36)}`;
  const previousKey = process.env.DATA_ENCRYPTION_KEY;
  const previousLogins = process.env.OWNER_LOGINS;
  const previousSecret = process.env.DASHBOARD_AUTH_SECRET;
  process.env.DATA_ENCRYPTION_KEY = 'test-encryption-key-for-gmail-32';
  process.env.DASHBOARD_AUTH_SECRET = 'office-test-secret';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId,
    ownerName: 'Mail Co',
    email: `${ownerId}@example.test`,
    passwordSha256: hashHex('not-used'),
  }]);
  const logs: string[] = [];
  const warn = console.warn;
  const error = console.error;
  const info = console.log;
  console.warn = (message?: unknown) => { logs.push(String(message)); };
  console.error = (message?: unknown) => { logs.push(String(message)); };
  console.log = (message?: unknown) => { logs.push(String(message)); };
  const sent: { pass: string; to: string; host: string; port: number; secure: boolean }[] = [];
  setGmailSmtpSender(async (input) => {
    sent.push({ pass: input.pass, to: input.to, host: input.host, port: input.port, secure: input.secure });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-office-'));
  const previousEstimates = process.env.DASHBOARD_ESTIMATES_PATH;
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  resetRateLimits();
  try {
    const refused = await sendGmailTest(ownerId, GMAIL, 'short');
    assert.equal(refused.ok, false);
    assert.equal(await mailboxSecret(ownerId), '');

    setGmailSmtpSender(async () => {
      throw new Error('smtp auth');
    });
    const failed = await sendGmailTest(ownerId, GMAIL, `abcd efgh ijkl mnop`);
    assert.equal(failed.ok, false);
    assert.equal(await mailboxSecret(ownerId), '');
    assert.equal((await mailboxStatus(ownerId)).status, 'not_connected');

    let lastRaw = '';
    setGmailSmtpSender(async (input) => {
      lastRaw = input.data;
      sent.push({ pass: input.pass, to: input.to, host: input.host, port: input.port, secure: input.secure });
    });
    const saved = await sendGmailTest(ownerId, GMAIL, 'abcd efgh ijkl mnop');
    assert.equal(saved.ok, true);
    assert.equal(sent.at(-1)?.pass, PASSWORD);
    assert.equal(sent.at(-1)?.to, GMAIL);
    assert.equal(sent.at(-1)?.host, 'smtp.gmail.com');
    assert.equal(sent.at(-1)?.port, 465);
    assert.equal(sent.at(-1)?.secure, true);
    const secret = await mailboxSecret(ownerId);
    assert.equal(secret.includes(PASSWORD), false);
    assert.equal(openSealed(Buffer.from(secret, 'base64')).toString('utf8'), PASSWORD);
    const view = await mailboxStatus(ownerId);
    assert.equal(view.status, 'connected');
    assert.equal(view.address, GMAIL);
    assert.equal(JSON.stringify(view).includes(PASSWORD), false);

    const customerMail = await tryOwnerMailbox({
      ownerId,
      to: 'customer@example.test',
      subject: 'Book your visit - Mail Co',
      text: 'Book your visit:\nhttps://plumbing.calljetai.com/book/abc',
      html: '<p><a href="https://plumbing.calljetai.com/book/abc">Book your visit</a></p>',
      fromName: 'Mail Co',
    });
    assert.equal(customerMail?.status, 'sent');
    assert.match(lastRaw, new RegExp('^From: "?Mail Co"? <' + GMAIL.replace('.', '\\.') + '>', 'm'));
    assert.match(lastRaw, new RegExp('^Reply-To: ' + GMAIL.replace('.', '\\.') + '$', 'm'));
    assert.match(lastRaw, new RegExp('^List-Unsubscribe: <mailto:' + GMAIL.replace('.', '\\.') + '\\?subject=Unsubscribe>$', 'm'));
    assert.match(lastRaw, /^Message-ID: <[^>]+@gmail\.com>$/m);
    assert.match(lastRaw, /Content-Type: multipart\/alternative/);
    assert.match(lastRaw, /Content-Type: text\/plain; charset=utf-8/);
    assert.equal(lastRaw.includes('onrender.com'), false);

    const { resetDashboardEstimates, saveDashboardEstimate } = await import('./dashboardEstimates');
    resetDashboardEstimates();
    saveDashboardEstimate({
      ownerId,
      sessionId: `lead-${ownerId}`,
      customerName: 'Ada',
      customerEmail: 'ada@example.test',
      trade: 'Plumbing',
      issueSummary: 'Leak',
    });
    const { createApp } = await import('./app');
    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const token = issueOwnerToken(ownerId, `${ownerId}@example.test`);
    const office = await fetch(`http://127.0.0.1:${port}/api/dashboard/office`, { headers: { Authorization: `Bearer ${token}` } });
    const officeBody = await office.text();
    assert.equal(office.status, 200);
    assert.equal(officeBody.includes(PASSWORD), false);
    assert.match(officeBody, /Connected|connected/);
    const exported = await fetch(`http://127.0.0.1:${port}/api/dashboard/export`, { headers: { Authorization: `Bearer ${token}` } });
    const exportBody = await exported.text();
    assert.equal(exported.status, 200);
    assert.equal(exportBody.includes(PASSWORD), false);
    assert.equal(exportBody.includes(secret), false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetDashboardEstimates();
    assert.equal(logs.some((line) => line.includes(PASSWORD)), false);
  } finally {
    setGmailSmtpSender(null);
    console.warn = warn;
    console.error = error;
    console.log = info;
    if (previousKey) process.env.DATA_ENCRYPTION_KEY = previousKey;
    else delete process.env.DATA_ENCRYPTION_KEY;
    if (previousLogins) process.env.OWNER_LOGINS = previousLogins;
    else delete process.env.OWNER_LOGINS;
    if (previousSecret) process.env.DASHBOARD_AUTH_SECRET = previousSecret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
    if (previousEstimates) process.env.DASHBOARD_ESTIMATES_PATH = previousEstimates;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auth failures fall back to the Jet sender and mark Gmail for attention', async () => {
  const ownerId = `fall${Date.now().toString(36)}`;
  const previous = {
    key: process.env.DATA_ENCRYPTION_KEY,
    logins: process.env.OWNER_LOGINS,
    resend: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM,
  };
  process.env.DATA_ENCRYPTION_KEY = 'test-encryption-key-for-gmail-32';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId,
    ownerName: 'Fallback Co',
    email: 'fallback.owner@example.test',
    passwordSha256: hashHex('not-used'),
  }]);
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (message?: unknown) => { logs.push(String(message)); };
  setGmailSmtpSender(async () => undefined);
  try {
    assert.equal((await sendGmailTest(ownerId, GMAIL, PASSWORD)).ok, true);
    setGmailSmtpSender(async () => {
      throw new Error('smtp auth');
    });
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'quotes@example.test';
    const calls: string[] = [];
    setQuoteNotificationFetcher(async (_url, init) => {
      calls.push(String(init?.body || ''));
      return new Response(JSON.stringify({ id: 're_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const notice = await sendQuoteApprovalNotice({
      businessName: 'Fallback Co',
      customerName: 'Ada',
      customerPhone: '',
      customerEmail: 'ada@example.test',
      total: 120,
      quoteLow: 100,
      quoteHigh: 140,
      equipment: 'Furnace',
      summary: 'No heat',
      bookingUrl: 'https://jet-hvac.onrender.com/book/tok_fallback_token_value_123456',
      ownerId,
    });
    assert.equal(notice.email.status, 'sent');
    assert.equal(notice.email.providerId, 're_1');
    assert.equal(calls.length > 0, true);
    assert.match(calls[0] || '', /reply_to":"fallback\.owner@example\.test/);
    assert.match(calls[0] || '', /quotes@example\.test/);
    assert.equal((calls[0] || '').includes(PASSWORD), false);
    assert.equal((await mailboxStatus(ownerId)).status, 'needs_attention');
    assert.equal(logs.some((line) => line.includes(PASSWORD)), false);
    assert.equal(logs.some((line) => line.includes('needs attention')), true);
  } finally {
    setGmailSmtpSender(null);
    setQuoteNotificationFetcher(null);
    console.warn = warn;
    if (previous.key) process.env.DATA_ENCRYPTION_KEY = previous.key;
    else delete process.env.DATA_ENCRYPTION_KEY;
    if (previous.logins) process.env.OWNER_LOGINS = previous.logins;
    else delete process.env.OWNER_LOGINS;
    if (previous.resend) process.env.RESEND_API_KEY = previous.resend;
    else delete process.env.RESEND_API_KEY;
    if (previous.from) process.env.RESEND_FROM = previous.from;
    else delete process.env.RESEND_FROM;
  }
});

test('quote follow-ups send once, survive a second pass, and stop after unsubscribe', async () => {
  const ownerId = `follow${Date.now().toString(36)}`.slice(0, 40);
  const previous = process.env.DASHBOARD_ESTIMATES_PATH;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-follow-'));
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  const { resetDashboardEstimates, saveDashboardEstimate, updateEstimateRecord } = await import('./dashboardEstimates');
  resetDashboardEstimates();
  let sends = 0;
  setFollowupSender(async () => {
    sends += 1;
    return 'sent';
  });
  try {
    const saved = saveDashboardEstimate({
      ownerId,
      sessionId: `quote-${ownerId}`,
      customerName: 'Ada Lovelace',
      customerEmail: `ada.${ownerId}@example.test`,
      trade: 'Plumbing',
      issueSummary: 'Leak under the sink',
    });
    const notifiedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    updateEstimateRecord(saved.estimate.id, { notifiedAt, email: `ada.${ownerId}@example.test` });
    await scheduleQuoteFollowups(saved.estimate.id);
    await scheduleQuoteFollowups(saved.estimate.id);
    assert.equal(await followupJobCount(saved.estimate.id), 2);
    const now = Date.now();
    await Promise.all([processFollowups(now), processFollowups(now)]);
    assert.equal(sends, 1);
    await processFollowups(now);
    assert.equal(sends, 1);
    await suppressFollowups(`ada.${ownerId}@example.test`);
    await processFollowups(now + 80 * 60 * 60 * 1000);
    assert.equal(sends, 1);
    const url = followupUnsubscribeUrl(`ada.${ownerId}@example.test`);
    assert.match(url, /\/api\/followups\/unsubscribe\//);
  } finally {
    setFollowupSender(null);
    resetDashboardEstimates();
    if (previous) process.env.DASHBOARD_ESTIMATES_PATH = previous;
    else delete process.env.DASHBOARD_ESTIMATES_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gmail connect attempts are rate limited', async () => {
  const ownerId = `rate${Date.now().toString(36)}`;
  const previous = {
    logins: process.env.OWNER_LOGINS,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    limits: process.env.RATE_LIMIT_PATH,
  };
  const limitFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vi-rate-')), 'limits.sqlite');
  process.env.RATE_LIMIT_PATH = limitFile;
  process.env.DASHBOARD_AUTH_SECRET = 'office-rate-secret';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId,
    ownerName: 'Rate Co',
    email: `${ownerId}@example.test`,
    passwordSha256: hashHex('not-used'),
  }]);
  resetRateLimits();
  setGmailSmtpSender(async () => undefined);
  try {
    const { createApp } = await import('./app');
    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const token = issueOwnerToken(ownerId, `${ownerId}@example.test`);
    let limited = 0;
    for (let i = 0; i < 6; i += 1) {
      const response = await fetch(`http://127.0.0.1:${port}/api/dashboard/gmail`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ gmail: 'not-an-email', appPassword: 'nope' }),
      });
      if (response.status === 429) limited += 1;
      else assert.equal(response.status, 400);
    }
    assert.equal(limited, 1);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    setGmailSmtpSender(null);
    resetRateLimits();
    if (previous.logins) process.env.OWNER_LOGINS = previous.logins;
    else delete process.env.OWNER_LOGINS;
    if (previous.secret) process.env.DASHBOARD_AUTH_SECRET = previous.secret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
    if (previous.limits) process.env.RATE_LIMIT_PATH = previous.limits;
    else delete process.env.RATE_LIMIT_PATH;
  }
});

test('owner:create documents the env steps and refuses production', () => {
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-owner-create-'));
  const baseEnv = { ...process.env, DATA_DIR: dir, DATABASE_URL: '', RENDER: '', NODE_ENV: 'test' };
  const output = execFileSync(process.execPath, [
    tsx,
    path.join(root, 'scripts', 'owner-create.ts'),
    '--id', 'testco',
    '--name', 'Test Plumbing Co',
    '--email', 'owner@example.test',
    '--trade', 'plumbing',
    '--password', 'correct-horse',
  ], { cwd: root, env: baseEnv, encoding: 'utf8' });
  assert.match(output, /OWNER_LOGINS/);
  assert.match(output, /LEAD_OWNER_MAP/);
  assert.match(output, /https:\/\/jet-plumbing\.onrender\.com/);
  assert.match(output, /DATA_ENCRYPTION_KEY/);
  assert.match(output, /data-business="testco"/);
  assert.match(output, new RegExp(hashHex('correct-horse')));
  assert.doesNotMatch(output, /Noblezu|Ember/);
  assert.throws(() => {
    execFileSync(process.execPath, [
      tsx,
      path.join(root, 'scripts', 'owner-create.ts'),
      '--id', 'prodco',
      '--name', 'Nope',
      '--email', 'nope@example.test',
      '--trade', 'plumbing',
    ], { cwd: root, env: { ...baseEnv, RENDER: 'true' }, encoding: 'utf8' });
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('calljetai.com can preflight PUT and an unknown origin cannot', async () => {
  const previous = {
    logins: process.env.OWNER_LOGINS,
    secret: process.env.DASHBOARD_AUTH_SECRET,
  };
  const ownerId = `cors${Date.now().toString(36)}`;
  process.env.DASHBOARD_AUTH_SECRET = 'office-cors-secret';
  process.env.OWNER_LOGINS = JSON.stringify([{
    ownerId,
    ownerName: 'CORS Co',
    email: `${ownerId}@example.test`,
    passwordSha256: hashHex('desk-password'),
  }]);
  resetRateLimits();
  const { createApp } = await import('./app');
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = 'https://calljetai.com';
  try {
    const allowed = await fetch(`${base}/api/dashboard/office`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type,x-jet-csrf',
      },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), origin);
    assert.notEqual(allowed.headers.get('access-control-allow-origin'), '*');
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
    assert.match(allowed.headers.get('access-control-allow-methods') || '', /GET, POST, PUT, PATCH, DELETE, OPTIONS/);
    assert.match(allowed.headers.get('access-control-allow-headers') || '', /X-Jet-CSRF/);

    const blocked = await fetch(`${base}/api/dashboard/office`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'PUT' },
    });
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);
    assert.notEqual(blocked.headers.get('access-control-allow-origin'), '*');

    const login = await fetch(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Jet-Session': 'cookie' },
      body: JSON.stringify({ email: `${ownerId}@example.test`, password: 'desk-password' }),
    });
    assert.equal(login.status, 200);
    assert.equal(login.headers.get('access-control-allow-origin'), origin);
    const session = await login.json() as { csrfToken?: string };
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(session.csrfToken);
    const headers = {
      Origin: origin,
      Cookie: cookie,
      'Content-Type': 'application/json',
      'X-Jet-CSRF': session.csrfToken || '',
    };
    const missingCsrf = await fetch(`${base}/api/dashboard/office`, {
      method: 'PUT',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slotMinutes: 45 }),
    });
    assert.equal(missingCsrf.status, 403);
    const saved = await fetch(`${base}/api/dashboard/office`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ slotMinutes: 45, quoteFollowups: false }),
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('access-control-allow-origin'), origin);
    assert.equal(saved.headers.get('access-control-allow-credentials'), 'true');
    const office = await saved.json() as { gmail: { status: string }; schedule: { slotMinutes: number; quoteFollowups: boolean } };
    assert.equal(office.gmail.status, 'not_connected');
    assert.equal(office.schedule.slotMinutes, 45);
    assert.equal(office.schedule.quoteFollowups, false);
    assert.equal(JSON.stringify(office).includes('desk-password'), false);
    const calendar = await fetch(`${base}/api/dashboard/calendar`, { headers: { Origin: origin, Cookie: cookie } });
    assert.equal(calendar.status, 200);
    assert.ok(Array.isArray((await calendar.json() as { visits: unknown[] }).visits));
    const connect = await fetch(`${base}/api/dashboard/gmail`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ gmail: 'owner@gmail.com', appPassword: 'short' }),
    });
    assert.equal(connect.status, 400);
    const disconnect = await fetch(`${base}/api/dashboard/gmail/disconnect`, { method: 'POST', headers });
    assert.equal(disconnect.status, 200);
    assert.equal((await disconnect.json() as { gmail: { status: string } }).gmail.status, 'not_connected');
    const cancel = await fetch(`${base}/api/dashboard/calendar/est_missing/cancel`, { method: 'POST', headers });
    assert.equal(cancel.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previous.logins) process.env.OWNER_LOGINS = previous.logins;
    else delete process.env.OWNER_LOGINS;
    if (previous.secret) process.env.DASHBOARD_AUTH_SECRET = previous.secret;
    else delete process.env.DASHBOARD_AUTH_SECRET;
    resetRateLimits();
  }
});
