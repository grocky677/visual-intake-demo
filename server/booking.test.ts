import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';
import { bookingBaseUrl, bookingPageUrl } from './bookingLink';
import { issueFormToken } from './formToken';
import { JAYVER_OWNER_NAME } from './dashboardAuth';
import { resetRateLimits } from './limit';
import { flushOwnerLeadAlerts } from './ownerLeadAlert';
import { buildApprovalMail } from './quoteNotifications';

const DASHBOARD = 'https://noblezu-landing.onrender.com';
const HVAC_SITE = 'https://jet-hvac.onrender.com';

function labelAddress(label: string): string {
  return [label, 'example.test'].join('@');
}

function utcDay(offset: number): string {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

test('booking links follow the owner, then the trade, then an env override', () => {
  const previous = {
    shared: process.env.BOOKING_BASE_URL,
    jayver: process.env.BOOKING_BASE_URL_JAYVER,
  };
  delete process.env.BOOKING_BASE_URL;
  delete process.env.BOOKING_BASE_URL_JAYVER;
  try {
    assert.equal(bookingBaseUrl('jayver', 'Plumbing'), 'https://jet-plumbing.onrender.com');
    assert.equal(bookingBaseUrl('johnpaul', 'HVAC'), 'https://jet-hvac.onrender.com');
    assert.equal(bookingBaseUrl('demo', 'Plumbing'), 'https://jet-plumbing.onrender.com');
    assert.equal(bookingBaseUrl('demo', 'Appliance Repair'), 'https://jet-appliance-repair.onrender.com');
    assert.equal(bookingBaseUrl('demo', 'Auto Body'), 'https://jet-auto-body.onrender.com');
    assert.equal(bookingBaseUrl('demo', 'Roofing'), 'https://jet-roofing.onrender.com');
    assert.equal(bookingBaseUrl('demo', 'Fence & Gate Pros'), 'https://jet-fence.onrender.com');
    assert.equal(bookingPageUrl('demo', 'fence', 'tok_fence'), 'https://jet-fence.onrender.com/book/tok_fence');
    assert.equal(bookingPageUrl('jayver', 'HVAC', 'tok_1'), 'https://jet-hvac.onrender.com/book/tok_1');
    process.env.BOOKING_BASE_URL = 'https://booking.example/root/';
    assert.equal(bookingBaseUrl('demo', 'HVAC'), 'https://booking.example/root');
    assert.equal(bookingBaseUrl('jayver', 'HVAC'), 'https://booking.example/root');
    process.env.BOOKING_BASE_URL_JAYVER = 'https://jayver.example';
    assert.equal(bookingBaseUrl('jayver', 'HVAC'), 'https://jayver.example');
    assert.equal(bookingBaseUrl('demo', 'HVAC'), 'https://booking.example/root');
  } finally {
    if (previous.shared) process.env.BOOKING_BASE_URL = previous.shared;
    else delete process.env.BOOKING_BASE_URL;
    if (previous.jayver) process.env.BOOKING_BASE_URL_JAYVER = previous.jayver;
    else delete process.env.BOOKING_BASE_URL_JAYVER;
  }
});

test('approval mail is multipart, names the business, and carries the booking link', () => {
  const previous = { name: process.env.EMAIL_FROM_NAME, user: process.env.GMAIL_USER };
  process.env.GMAIL_USER = 'owner@example.com';
  process.env.EMAIL_FROM_NAME = 'Front Desk via Jet';
  try {
    const built = buildApprovalMail({
      to: 'ada@example.com',
      businessName: JAYVER_OWNER_NAME,
      customerName: 'Ada',
      approvedAmount: 665,
      equipment: 'Carrier furnace, about 12 years',
      headline: 'Furnace will not ignite',
      summary: 'The blower runs but the burners never light.',
      bookingUrl: 'https://jet-hvac.onrender.com/book/abc',
    });
    assert.match(built.raw, /From: "Front Desk via Jet" <owner@example\.com>/);
    assert.equal(built.raw.includes('MAIL FROM:'), false);
    assert.match(built.raw, /multipart\/alternative/);
    assert.match(built.raw, /text\/plain/);
    assert.match(built.raw, /text\/html/);
    assert.match(built.html, /https:\/\/jet-hvac\.onrender\.com\/book\/abc/);
    assert.match(built.html, /Book your visit/);
    assert.match(built.html, /Sent with Jet/);
    assert.match(built.html, /\$665/);
    assert.match(built.html, /Carrier furnace/);
    assert.match(built.text, /https:\/\/jet-hvac\.onrender\.com\/book\/abc/);
    assert.doesNotMatch(built.html, /Your quote is approved/);
    assert.doesNotMatch(built.text, /Your quote is approved/);
    assert.doesNotMatch(`${built.html}\n${built.text}\n${built.subject}`, /Noblezu|Ember/);
  } finally {
    if (previous.name) process.env.EMAIL_FROM_NAME = previous.name;
    else delete process.env.EMAIL_FROM_NAME;
    if (previous.user) process.env.GMAIL_USER = previous.user;
    else delete process.env.GMAIL_USER;
  }
});

test('approval creates a booking token, customers can book, and delete stays per owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-book-'));
  const file = path.join(dir, 'estimates.json');
  const media = path.join(dir, 'media');
  const previous = {
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    media: process.env.MEDIA_DIR,
    email: process.env.JAYVER_LOGIN_EMAIL,
    hash: process.env.JAYVER_LOGIN_PASSWORD_SHA256,
    johnEmail: process.env.JOHNPAUL_LOGIN_EMAIL,
    johnHash: process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    zone: process.env.BOOKING_TIMEZONE,
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    user: process.env.GMAIL_USER,
    gmailPass: process.env.GMAIL_APP_PASSWORD,
    from: process.env.SMTP_FROM,
    smtpUser: process.env.SMTP_USER,
    name: process.env.EMAIL_FROM_NAME,
    base: process.env.BOOKING_BASE_URL,
  };
  const email = labelAddress('jayver.owner');
  const johnEmail = labelAddress('johnpaul.owner');
  const mailbox = labelAddress('ada.customer');
  const password = ['correct', 'horse', 'battery'].join('-');
  const johnPassword = ['paint', 'booth', 'key'].join('-');
  const commands: string[] = [];
  const bodies: string[] = [];
  const smtp = net.createServer((socket) => {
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
        commands.push(line);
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
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve()));
  const smtpPort = (smtp.address() as AddressInfo).port;

  process.env.DASHBOARD_ESTIMATES_PATH = file;
  process.env.MEDIA_DIR = media;
  process.env.JAYVER_LOGIN_EMAIL = email;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = createHash('sha256').update(password).digest('hex');
  process.env.JOHNPAUL_LOGIN_EMAIL = johnEmail;
  process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256 = createHash('sha256').update(johnPassword).digest('hex');
  process.env.DASHBOARD_AUTH_SECRET = ['test', 'dashboard', 'secret'].join('-');
  process.env.LEAD_OWNER_MAP = JSON.stringify({
    'https://jet-hvac.onrender.com': 'jayver',
    'https://jet-auto-body.onrender.com': 'johnpaul',
    'https://noblezu-landing.onrender.com': 'jayver',
  });
  process.env.BOOKING_TIMEZONE = 'UTC';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpPort);
  process.env.GMAIL_USER = 'owner@example.com';
  delete process.env.GMAIL_APP_PASSWORD;
  delete process.env.SMTP_FROM;
  delete process.env.SMTP_USER;
  delete process.env.EMAIL_FROM_NAME;
  delete process.env.BOOKING_BASE_URL;
  resetRateLimits();

  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function call(url: string, init?: RequestInit & { origin?: string; token?: string }) {
    const headers = new Headers(init?.headers);
    let body = init?.body;
    if (typeof body === 'string' && (init?.method || 'GET') === 'POST' && url.includes('/api/dashboard/estimates') && !url.includes('/media')) {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        if (!parsed.formToken) parsed.formToken = issueFormToken(init?.origin || DASHBOARD, Date.now() - 4_000);
        body = JSON.stringify(parsed);
      } catch {
        /* not json */
      }
    }
    if (body && !headers.has('Content-Type') && typeof body === 'string') headers.set('Content-Type', 'application/json');
    if (init?.origin) headers.set('Origin', init.origin);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    const response = await fetch(url, { ...init, body, headers });
    const text = await response.text();
    return {
      status: response.status,
      origin: response.headers.get('access-control-allow-origin'),
      type: response.headers.get('content-type'),
      disposition: response.headers.get('content-disposition'),
      body: text && (response.headers.get('content-type') || '').includes('json') ? JSON.parse(text) as Record<string, unknown> : {},
      raw: text,
    };
  }

  const quote = {
    trade: 'HVAC',
    customerName: 'Ada Lovelace',
    phone: '555-0148',
    email: mailbox,
    address: '18 Maple Street',
    equipment: 'Carrier furnace, about 12 years',
    issueTitle: 'Furnace will not ignite',
    issueSummary: 'The blower runs but the burners never light.',
    lineItems: [{ id: 'li_1', label: 'Diagnostic', description: 'Safety check', price: 89 }],
    total: 89,
  };

  try {
    const loggedIn = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email, password }),
    });
    assert.equal(loggedIn.status, 200);
    const token = String(loggedIn.body.token);
    const johnLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({ email: johnEmail, password: johnPassword }),
    });
    const johnToken = String(johnLogin.body.token);

    const created = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: HVAC_SITE,
      token,
      body: JSON.stringify({ ...quote, sessionId: 'ada-visit' }),
    });
    assert.equal(created.status, 201);
    const estimate = created.body.estimate as { id: string; booking: null };
    assert.equal(estimate.booking, null);

    const other = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: 'https://jet-auto-body.onrender.com',
      body: JSON.stringify({ ...quote, trade: 'Auto Body', mode: 'auto-body', customerName: 'Grace Hopper', sessionId: 'grace-visit', email: labelAddress('grace'), recordingConsent: true }),
    });
    assert.equal(other.status, 201);
    const johnEstimate = other.body.estimate as { id: string; ownerId: string };
    assert.equal(johnEstimate.ownerId, JOHNPAUL_OWNER_ID);

    const approved = await call(`${base}/api/dashboard/estimates/${estimate.id}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token,
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(approved.status, 200);
    const booking = (approved.body.estimate as { booking: { token: string; status: string; createdAt: string; url: string; history: unknown[] } }).booking;
    assert.equal(booking.status, 'pending');
    assert.ok(booking.createdAt);
    assert.deepEqual(booking.history, []);
    assert.ok(Buffer.from(booking.token, 'base64url').length >= 24);
    assert.equal(booking.url, `https://jet-hvac.onrender.com/book/${booking.token}`);
    assert.equal(commands.some((line) => line === 'MAIL FROM:<owner@example.com>'), true);
    assert.equal(commands.some((line) => /via Jet|Jayver/.test(line)), false);
    const approvalMail = bodies.find((body) => body.includes(`/book/${booking.token}`) && body.includes('Book your visit')) || '';
    assert.match(approvalMail, new RegExp(`From: "${JAYVER_OWNER_NAME.replace(/"/g, '')} via Jet" <owner@example.com>`));
    assert.match(approvalMail, new RegExp(`https://jet-hvac\\.onrender\\.com/book/${booking.token}`));
    assert.match(approvalMail, /Book your visit/);
    assert.match(approvalMail, /Sent with Jet/);
    assert.match(approvalMail, /text\/html/);
    assert.equal(approvalMail.includes(`Reply-To: ${email}`), true);
    assert.doesNotMatch(approvalMail, /Your quote is approved/);
    const notices = (approved.body.estimate as { notifications: { type: string; channel: string; result: string }[] }).notifications;
    assert.equal(notices.some((item) => item.type === 'quote_approved' && item.channel === 'email' && item.result === 'sent'), true);

    const again = await call(`${base}/api/dashboard/estimates/${estimate.id}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token,
      body: JSON.stringify({ sendNotification: true }),
    });
    const reused = (again.body.estimate as { booking: { token: string } }).booking;
    assert.equal(reused.token, booking.token);
    assert.equal(bodies.filter((body) => body.includes(`/book/${booking.token}`) && body.includes('Book your visit')).length, 2);

    const hidden = await call(`${base}/api/booking/not-a-real-token`, { origin: HVAC_SITE });
    assert.equal(hidden.status, 404);
    assert.equal(hidden.origin, HVAC_SITE);

    const view = await call(`${base}/api/booking/${booking.token}`, { origin: HVAC_SITE });
    assert.equal(view.status, 200);
    assert.equal(view.origin, HVAC_SITE);
    const pub = view.body as {
      ok: boolean;
      businessName: string;
      customerName: string;
      headline: string;
      approvedAmount: number;
      status: string;
      booking: { status: string; date: string; window: string; notes: string };
      availableWindows: { id: string }[];
    };
    assert.equal(pub.ok, true);
    assert.equal(pub.businessName, JAYVER_OWNER_NAME);
    assert.equal(pub.customerName, 'Ada');
    assert.equal(pub.headline, 'Furnace will not ignite');
    assert.equal(pub.approvedAmount, 89);
    assert.equal(pub.status, 'approved');
    assert.equal(pub.booking.status, 'pending');
    assert.deepEqual(pub.availableWindows.map((item) => item.id), ['morning', 'afternoon', 'evening']);
    const leaked = JSON.stringify(pub);
    assert.equal(leaked.includes('Lovelace'), false);
    assert.equal(leaked.includes(mailbox), false);
    assert.equal(leaked.includes('555-0148'), false);
    assert.equal(leaked.includes('Maple'), false);
    assert.equal(leaked.includes('ownerId'), false);
    assert.equal(leaked.includes(booking.token), false);
    assert.doesNotMatch(leaked, /Noblezu|Ember/);

    const badDate = await call(`${base}/api/booking/${booking.token}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ date: '2020-01-01', window: 'morning' }),
    });
    assert.equal(badDate.status, 400);
    const far = await call(`${base}/api/booking/${booking.token}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ date: utcDay(61), window: 'morning' }),
    });
    assert.equal(far.status, 400);
    const badWindow = await call(`${base}/api/booking/${booking.token}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ date: utcDay(1), window: 'night' }),
    });
    assert.equal(badWindow.status, 400);
    const longNotes = await call(`${base}/api/booking/${booking.token}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ date: utcDay(1), window: 'morning', notes: 'x'.repeat(501) }),
    });
    assert.equal(longNotes.status, 400);

    const firstDay = utcDay(1);
    const booked = await call(`${base}/api/booking/${booking.token}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ date: firstDay, window: 'morning', notes: 'Gate code 1234' }),
    });
    assert.equal(booked.status, 200);
    const bookedBody = booked.body as { status: string; booking: { status: string; date: string; window: string; notes: string } };
    assert.equal(bookedBody.status, 'booked');
    assert.equal(bookedBody.booking.status, 'booked');
    assert.equal(bookedBody.booking.date, firstDay);
    assert.equal(bookedBody.booking.window, 'morning');
    assert.equal(bookedBody.booking.notes, 'Gate code 1234');
    const confirmation = bodies.find((body) => body.includes('Your visit is booked') && body.includes('Gate code 1234')) || '';
    assert.match(confirmation, /Your visit is booked/);
    assert.match(confirmation, /Gate code 1234/);
    assert.match(confirmation, new RegExp(`/book/${booking.token}`));
    assert.equal(confirmation.includes(`Reply-To: ${email}`), true);

    const secondDay = utcDay(3);
    const moved = await call(`${base}/api/booking/${booking.token}`, {
      method: 'POST',
      origin: HVAC_SITE,
      body: JSON.stringify({ date: secondDay, window: 'afternoon', notes: 'Afternoon works better' }),
    });
    assert.equal(moved.status, 200);
    assert.equal((moved.body as { booking: { date: string; window: string } }).booking.date, secondDay);
    assert.equal((moved.body as { booking: { window: string } }).booking.window, 'afternoon');

    const listed = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    const rows = listed.body.estimates as { id: string; status: string; booking: { token: string; status: string; date: string; window: string; history: { date: string; window: string }[]; url: string } }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, estimate.id);
    assert.equal(rows[0].status, 'booked');
    assert.equal(rows[0].booking.token, booking.token);
    assert.equal(rows[0].booking.date, secondDay);
    assert.equal(rows[0].booking.window, 'afternoon');
    assert.equal(rows[0].booking.history.length, 1);
    assert.equal(rows[0].booking.history[0].date, firstDay);
    assert.equal(rows[0].booking.history[0].window, 'morning');
    assert.equal(rows[0].booking.url, booking.url);
    const ownerNotes = (listed.body.estimates as { notifications: { type: string; channel: string }[] }[])[0].notifications;
    assert.equal(ownerNotes.some((item) => item.type === 'booking_confirmed' && item.channel === 'email'), true);

    const demoList = await call(`${base}/api/dashboard/estimates`, { origin: DASHBOARD });
    assert.equal(demoList.status, 401);
    const paulList = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    const paulRows = paulList.body.estimates as { id: string; booking: unknown }[];
    assert.equal(paulRows.some((row) => row.id === estimate.id), false);
    assert.equal(paulRows.some((row) => row.id === johnEstimate.id), true);

    const cancelled = await call(`${base}/api/dashboard/estimates/${estimate.id}`, {
      method: 'PATCH',
      origin: DASHBOARD,
      token,
      body: JSON.stringify({ booking: { status: 'cancelled' } }),
    });
    const cancelledEstimate = cancelled.body.estimate as { status: string; booking: { status: string; token: string } };
    assert.equal(cancelledEstimate.status, 'approved');
    assert.equal(cancelledEstimate.booking.status, 'cancelled');
    assert.equal(cancelledEstimate.booking.token, booking.token);

    const mp4 = Buffer.alloc(48, 2);
    mp4.write('ftyp', 4, 'ascii');
    mp4.write('isom', 8, 'ascii');
    const uploaded = await call(`${base}/api/dashboard/estimates`, {
      method: 'POST',
      origin: DASHBOARD,
      body: JSON.stringify({
        sessionId: 'mp4-visit',
        trade: 'HVAC',
        recordingConsent: true,
        customerName: 'Video Customer',
        videoBase64: mp4.toString('base64'),
        videoMimeType: 'video/webm',
        videoDurationSec: 3,
      }),
    });
    assert.equal(uploaded.status, 201);
    const videoEstimate = uploaded.body.estimate as { id: string; videoUrl: string; videoMimeType: string };
    assert.equal(videoEstimate.videoMimeType, 'video/mp4');
    const video = await fetch(videoEstimate.videoUrl, { headers: { Origin: DASHBOARD } });
    assert.equal(video.status, 200);
    assert.equal(video.headers.get('content-type'), 'video/mp4');
    assert.equal(video.headers.get('content-disposition'), 'inline; filename="walkthrough.mp4"');

    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(32, 1)]);
    const webmUpload = await call(`${base}/api/dashboard/estimates/${johnEstimate.id}/media`, {
      method: 'POST',
      origin: 'https://jet-auto-body.onrender.com',
      token: johnToken,
      headers: { 'Content-Type': 'video/mp4' },
      body: webm,
    });
    assert.equal(webmUpload.status, 201);
    const webmEstimate = webmUpload.body.estimate as { videoUrl: string; videoMimeType: string };
    assert.equal(webmEstimate.videoMimeType, 'video/webm');
    const webmResponse = await fetch(webmEstimate.videoUrl);
    assert.equal(webmResponse.status, 200);
    assert.equal(webmResponse.headers.get('content-type'), 'video/webm');
    assert.equal(webmResponse.headers.get('content-disposition'), 'inline; filename="walkthrough.webm"');
    const mediaDir = path.join(media, johnEstimate.id);
    assert.equal(fs.existsSync(path.join(mediaDir, 'video.webm')), true);

    const crossDelete = await call(`${base}/api/dashboard/estimates/${johnEstimate.id}?ownerId=${JOHNPAUL_OWNER_ID}`, {
      method: 'DELETE',
      origin: DASHBOARD,
      token,
    });
    assert.equal(crossDelete.status, 404);
    assert.equal(fs.existsSync(path.join(mediaDir, 'video.webm')), true);
    const stillThere = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.equal((stillThere.body.estimates as { id: string }[]).some((row) => row.id === johnEstimate.id), true);

    const removed = await call(`${base}/api/dashboard/estimates/${johnEstimate.id}?ownerId=${JOHNPAUL_OWNER_ID}`, {
      method: 'DELETE',
      origin: DASHBOARD,
      token: johnToken,
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.ok, true);
    assert.equal(fs.existsSync(mediaDir), true);
    const afterDelete = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD, token: johnToken });
    assert.equal((afterDelete.body.estimates as { id: string }[]).some((row) => row.id === johnEstimate.id), false);
    const jayverStill = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD, token });
    assert.equal((jayverStill.body.estimates as { id: string }[]).some((row) => row.id === estimate.id), true);

    const page = fs.readFileSync(path.join(path.resolve(new URL('..', import.meta.url).pathname), 'src', 'pages', 'BookPage.tsx'), 'utf8');
    const tradeApp = fs.readFileSync(path.join(path.resolve(new URL('..', import.meta.url).pathname), 'src', 'TradeApp.tsx'), 'utf8');
    assert.match(tradeApp, /\/book\/:token/);
    assert.match(page, /type="date"/);
    assert.match(page, /Request sent/);
    assert.match(page, /Reschedule requested – waiting for the shop to confirm/);
    assert.match(page, /Held for you/);
    assert.match(page, /Suggested time/);
    assert.match(page, /You're booked/);
    assert.doesNotMatch(page, /useCallSession|getUserMedia|Noblezu|Ember/);
    assert.doesNotMatch(tradeApp, /Noblezu|Ember/);
  } finally {
    await flushOwnerLeadAlerts();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => smtp.close(() => resolve()));
    dash.resetDashboardEstimates();
    const restore = (key: string, value: string | undefined) => {
      if (value) process.env[key] = value;
      else delete process.env[key];
    };
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('MEDIA_DIR', previous.media);
    restore('JAYVER_LOGIN_EMAIL', previous.email);
    restore('JAYVER_LOGIN_PASSWORD_SHA256', previous.hash);
    restore('JOHNPAUL_LOGIN_EMAIL', previous.johnEmail);
    restore('JOHNPAUL_LOGIN_PASSWORD_SHA256', previous.johnHash);
    restore('DASHBOARD_AUTH_SECRET', previous.secret);
    restore('BOOKING_TIMEZONE', previous.zone);
    restore('SMTP_HOST', previous.host);
    restore('SMTP_PORT', previous.port);
    restore('GMAIL_USER', previous.user);
    restore('GMAIL_APP_PASSWORD', previous.gmailPass);
    restore('SMTP_FROM', previous.from);
    restore('SMTP_USER', previous.smtpUser);
    restore('EMAIL_FROM_NAME', previous.name);
    restore('BOOKING_BASE_URL', previous.base);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('owner approval holds a slot, then approve, propose, accept, decline, and expiry', async () => {
  const stamp = Date.now().toString(36);
  const ownerId = `appr${stamp}`.slice(0, 40);
  const otherId = `oth${stamp}`.slice(0, 40);
  const ownerEmail = `owner.${stamp}@example.test`;
  const otherEmail = `other.${stamp}@example.test`;
  const hash = 'ab'.repeat(32);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-approve-'));
  const previous = {
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    logins: process.env.OWNER_LOGINS,
    resend: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM,
    alerts: process.env.OWNER_BOOKING_ALERTS,
    cap: process.env.DAILY_SEND_LIMIT_PER_OWNER,
  };
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.DASHBOARD_AUTH_SECRET = 'approval-test-secret';
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.RESEND_FROM = 'quotes@example.test';
  process.env.DAILY_SEND_LIMIT_PER_OWNER = '200';
  delete process.env.OWNER_BOOKING_ALERTS;
  process.env.OWNER_LOGINS = JSON.stringify([
    { ownerId, ownerName: 'Zutai Test Plumbing', email: ownerEmail, passwordSha256: hash },
    { ownerId: otherId, ownerName: 'Other Co', email: otherEmail, passwordSha256: hash },
  ]);
  resetRateLimits();
  const mails: { to: string; subject: string; text: string; html: string; replyTo: string; attachments: number }[] = [];
  const quotes = await import('./quoteNotifications');
  quotes.setQuoteNotificationFetcher(async (_url, init) => {
    const json = JSON.parse(String(init?.body || '{}')) as {
      to?: string[];
      subject?: string;
      text?: string;
      html?: string;
      reply_to?: string;
      attachments?: unknown[];
    };
    mails.push({
      to: String(json.to?.[0] || ''),
      subject: String(json.subject || ''),
      text: String(json.text || ''),
      html: String(json.html || ''),
      replyTo: String(json.reply_to || ''),
      attachments: Array.isArray(json.attachments) ? json.attachments.length : 0,
    });
    return new Response(JSON.stringify({ id: 're_approval' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  const link = await import('./bookingLink');
  const follow = await import('./followups');
  const holds = await import('./bookingHolds');
  const scheduleMod = await import('./ownerSchedule');
  const auth = await import('./dashboardAuth');
  let nudges = 0;
  follow.setFollowupSender(async () => {
    nudges += 1;
    return 'sent';
  });
  const { createApp } = await import('./app');
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const bearer = auth.issueOwnerToken(ownerId, ownerEmail);
  const otherBearer = auth.issueOwnerToken(otherId, otherEmail);

  function customerMail(to: string) {
    return mails.filter((mail) => mail.to === to);
  }
  function withInvite(to: string) {
    return customerMail(to).filter((mail) => mail.attachments > 0);
  }

  function seed(name: string, email: string) {
    const saved = dash.saveDashboardEstimate({
      ownerId,
      sessionId: `visit-${email}`,
      customerName: name,
      customerEmail: email,
      email,
      phone: '555-0148',
      customerPhone: '555-0148',
      address: '18 Maple Street',
      trade: 'Plumbing',
      issueTitle: 'Leaking pipe',
      issueSummary: 'Pipe under the sink',
      total: 240,
      status: 'approved',
    });
    const booking = link.ensurePendingBooking(null);
    dash.updateEstimateRecord(saved.estimate.id, {
      status: 'approved',
      email,
      customerEmail: email,
      phone: '555-0148',
      customerPhone: '555-0148',
      address: '18 Maple Street',
      total: 240,
      issueTitle: 'Leaking pipe',
      booking,
    });
    return { id: saved.estimate.id, token: booking.token, email };
  }

  async function api(url: string, init?: RequestInit & { token?: string }) {
    const head = new Headers(init?.headers);
    if (init?.body && !head.has('Content-Type')) head.set('Content-Type', 'application/json');
    if (init?.token) head.set('Authorization', `Bearer ${init.token}`);
    const response = await fetch(url, { ...init, headers: head });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? JSON.parse(text) as Record<string, unknown> : {},
    };
  }

  try {
    assert.equal(holds.HOLD_REMINDER_HOURS, 4);
    assert.equal(holds.HOLD_EXPIRY_HOURS, 24);
    const office = await api(`${base}/api/dashboard/office`, { token: bearer });
    assert.equal(office.status, 200);
    assert.equal((office.body.schedule as { requireBookingApproval: boolean }).requireBookingApproval, true);

    const ada = seed('Ada Lovelace', `ada.${stamp}@example.test`);
    dash.updateEstimateRecord(ada.id, { notifiedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() });
    await follow.scheduleQuoteFollowups(ada.id);
    const open = await api(`${base}/api/booking/${ada.token}`);
    assert.equal(open.status, 200);
    assert.equal(open.body.requiresApproval, true);
    const slots = (open.body.slots as { start: number; label: string }[]).filter((slot) => slot.start > Date.now() + 26 * 60 * 60 * 1000);
    assert.ok(slots.length >= 12);
    const beforeRequest = mails.length;
    const requested = await api(`${base}/api/booking/${ada.token}`, {
      method: 'POST',
      body: JSON.stringify({ start: slots[0].start, notes: 'Gate code 1234' }),
    });
    assert.equal(requested.status, 200);
    const requestedBooking = (requested.body.booking as { status: string; notes: string });
    assert.equal(requestedBooking.status, 'requested');
    assert.equal(requestedBooking.notes, 'Gate code 1234');
    assert.equal((requested.body as { status: string }).status, 'approved');
    const freshMails = mails.slice(beforeRequest);
    const adaRequest = freshMails.find((mail) => mail.to === ada.email);
    assert.ok(adaRequest);
    assert.match(adaRequest.text, /not confirmed yet/);
    assert.match(adaRequest.text, /View or change/);
    assert.equal(adaRequest.attachments, 0);
    assert.equal(adaRequest.replyTo, ownerEmail);
    assert.doesNotMatch(`${adaRequest.subject}\n${adaRequest.text}`, /Your visit is booked|BEGIN:VCALENDAR/);
    const alert = freshMails.find((mail) => mail.to === ownerEmail && mail.subject.startsWith('New booking request'));
    assert.ok(alert);
    assert.match(alert.text, /https:\/\/calljetai\.com\/dashboard#\/bookings\?request=/);
    assert.match(alert.html, /Review and approve/);
    assert.equal(alert.attachments, 0);
    assert.doesNotMatch(`${alert.text}\n${alert.html}`, /Noblezu|Ember/);
    await follow.processFollowups(Date.now());
    assert.equal(nudges, 0);
    const tables = await import('./ownerTables');
    const db = await tables.ensureOwnerTables();
    const quoteJobs = await db.all<{ kind: string; status: string }>(
      'SELECT kind, status FROM followup_jobs WHERE estimate_id = ?',
      [ada.id],
    );
    assert.equal(quoteJobs.some((job) => job.kind.startsWith('quote_') && job.status === 'pending'), false);

    const hidden = await scheduleMod.slotsForOwner(ownerId);
    assert.equal(hidden.slots.some((slot) => slot.start === slots[0].start), false);
    const ownView = await api(`${base}/api/booking/${ada.token}`);
    const ownSlots = ownView.body.slots as { start: number }[];
    assert.equal(ownSlots.some((slot) => slot.start === slots[0].start), true);

    const unauth = await api(`${base}/api/dashboard/calendar/${ada.id}/approve`, { method: 'POST' });
    assert.equal(unauth.status, 401);
    const cross = await api(`${base}/api/dashboard/calendar/${ada.id}/approve`, { method: 'POST', token: otherBearer });
    assert.equal(cross.status, 404);
    const desk = await api(`${base}/api/settings/calendar/${ada.id}/approve`, { method: 'POST' });
    assert.equal(desk.status, 401);
    const earlyAccept = await api(`${base}/api/booking/${ada.token}/accept`, { method: 'POST' });
    assert.equal(earlyAccept.status, 409);
    const earlyMove = await api(`${base}/api/dashboard/calendar/${ada.id}/reschedule`, {
      method: 'POST',
      token: bearer,
      body: JSON.stringify({ start: slots[2].start }),
    });
    assert.equal(earlyMove.status, 409);

    const calendar = await api(`${base}/api/dashboard/calendar`, { token: bearer });
    assert.equal(calendar.status, 200);
    const visits = calendar.body.visits as { estimateId: string; status: string; jobTitle: string; address: string; phone: string; quoteTotal: number; customerNote: string; requestedAt: string; approvedAt: string | null; proposal: unknown }[];
    const adaVisit = visits.find((visit) => visit.estimateId === ada.id);
    assert.ok(adaVisit);
    assert.equal(adaVisit.status, 'requested');
    assert.equal(adaVisit.jobTitle, 'Leaking pipe');
    assert.equal(adaVisit.address, '18 Maple Street');
    assert.equal(adaVisit.phone, '555-0148');
    assert.equal(adaVisit.quoteTotal, 240);
    assert.equal(adaVisit.customerNote, 'Gate code 1234');
    assert.ok(adaVisit.requestedAt);
    assert.equal(adaVisit.approvedAt, null);
    assert.equal(adaVisit.proposal, null);
    const counts = calendar.body.counts as { requested: number; proposed: number; today: number; thisWeek: number };
    assert.equal(counts.requested >= 1, true);
    assert.equal(calendar.body.alertHint, 'Connect Gmail to get these by email');
    assert.equal(calendar.body.gmailConnected, false);

    const approved = await api(`${base}/api/dashboard/calendar/${ada.id}/approve`, { method: 'POST', token: bearer });
    assert.equal(approved.status, 200);
    const approvedVisit = (approved.body.visits as { estimateId: string; status: string; approvedAt: string | null }[]).find((visit) => visit.estimateId === ada.id);
    assert.equal(approvedVisit?.status, 'booked');
    assert.ok(approvedVisit?.approvedAt);
    assert.equal(withInvite(ada.email).length, 1);
    assert.match(withInvite(ada.email)[0].subject, /Your visit is booked/);
    const again = await api(`${base}/api/dashboard/calendar/${ada.id}/approve`, { method: 'POST', token: bearer });
    assert.equal(again.status, 200);
    assert.equal(withInvite(ada.email).length, 1);
    const reminders = await db.all<{ kind: string; status: string }>(
      'SELECT kind, status FROM followup_jobs WHERE estimate_id = ? AND kind = ?',
      [ada.id, 'appointment_24h'],
    );
    assert.equal(reminders.some((job) => job.status === 'pending'), true);

    const bee = seed('Bee Customer', `bee.${stamp}@example.test`);
    const cam = seed('Cam Customer', `cam.${stamp}@example.test`);
    const raced = await Promise.all([
      api(`${base}/api/booking/${bee.token}`, { method: 'POST', body: JSON.stringify({ start: slots[1].start }) }),
      api(`${base}/api/booking/${cam.token}`, { method: 'POST', body: JSON.stringify({ start: slots[1].start }) }),
    ]);
    assert.equal(raced.filter((item) => item.status === 200).length, 1);
    assert.equal(raced.filter((item) => item.status === 409 || item.status === 400).length, 1);
    const loser = raced[0].status === 200 ? cam : bee;
    const loserView = await api(`${base}/api/booking/${loser.token}`);
    const loserSlots = loserView.body.slots as { start: number }[];
    assert.equal(loserSlots.some((slot) => slot.start === slots[1].start), false);

    const dee = seed('Dee Customer', `dee.${stamp}@example.test`);
    const deeAsk = await api(`${base}/api/booking/${dee.token}`, { method: 'POST', body: JSON.stringify({ start: slots[3].start }) });
    assert.equal(deeAsk.status, 200);
    const proposed = await api(`${base}/api/dashboard/calendar/${dee.id}/propose`, {
      method: 'POST',
      token: bearer,
      body: JSON.stringify({ start: slots[4].start, note: `Afternoon is clearer ${'x'.repeat(600)}` }),
    });
    assert.equal(proposed.status, 200);
    const deeVisit = (proposed.body.visits as { estimateId: string; status: string; proposal: { note: string } | null }[]).find((visit) => visit.estimateId === dee.id);
    assert.equal(deeVisit?.status, 'proposed');
    assert.equal(deeVisit?.proposal?.note?.startsWith('Afternoon is clearer'), true);
    assert.equal(deeVisit?.proposal?.note?.length, 500);
    const suggestion = customerMail(dee.email).find((mail) => mail.subject.includes('new time'));
    assert.ok(suggestion);
    assert.match(suggestion.text, /Accept /);
    assert.match(suggestion.text, /Pick a different time/);
    assert.match(suggestion.text, /Afternoon is clearer/);
    assert.equal(suggestion.attachments, 0);
    const freed = await scheduleMod.slotsForOwner(ownerId);
    assert.equal(freed.slots.some((slot) => slot.start === slots[3].start), true);
    assert.equal(freed.slots.some((slot) => slot.start === slots[4].start), false);
    const wrongApprove = await api(`${base}/api/dashboard/calendar/${dee.id}/approve`, { method: 'POST', token: bearer });
    assert.equal(wrongApprove.status, 409);
    const accepted = await api(`${base}/api/booking/${dee.token}/accept`, { method: 'POST' });
    assert.equal(accepted.status, 200);
    assert.equal((accepted.body.booking as { status: string }).status, 'booked');
    assert.equal(withInvite(dee.email).length, 1);
    const acceptedAgain = await api(`${base}/api/booking/${dee.token}/accept`, { method: 'POST' });
    assert.equal(acceptedAgain.status, 200);
    assert.equal(withInvite(dee.email).length, 1);

    const eve = seed('Eve Customer', `eve.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${eve.token}`, { method: 'POST', body: JSON.stringify({ start: slots[5].start }) })).status, 200);
    const eveProposed = await api(`${base}/api/dashboard/calendar/${eve.id}/propose`, {
      method: 'POST',
      token: bearer,
      body: JSON.stringify({ start: slots[6].start, note: 'Try the morning' }),
    });
    assert.equal(eveProposed.status, 200);
    const eveAlerts = mails.filter((mail) => mail.to === ownerEmail && mail.subject.startsWith('New booking request')).length;
    const eveOther = await api(`${base}/api/booking/${eve.token}`, { method: 'POST', body: JSON.stringify({ start: slots[7].start, notes: 'Morning instead' }) });
    assert.equal(eveOther.status, 200);
    assert.equal((eveOther.body.booking as { status: string }).status, 'requested');
    assert.equal(withInvite(eve.email).length, 0);
    assert.equal(mails.filter((mail) => mail.to === ownerEmail && mail.subject.startsWith('New booking request')).length, eveAlerts + 1);
    const evePage = await api(`${base}/api/booking/${eve.token}`);
    assert.equal((evePage.body.booking as { status: string }).status, 'requested');

    const fay = seed('Fay Customer', `fay.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${fay.token}`, { method: 'POST', body: JSON.stringify({ start: slots[8].start }) })).status, 200);
    const declined = await api(`${base}/api/dashboard/calendar/${fay.id}/decline`, { method: 'POST', token: bearer });
    assert.equal(declined.status, 200);
    assert.equal((declined.body.visits as { estimateId: string }[]).some((visit) => visit.estimateId === fay.id), false);
    const fayMail = customerMail(fay.email).find((mail) => mail.subject.includes('not available'));
    assert.ok(fayMail);
    assert.equal(fayMail.attachments, 0);
    assert.match(fayMail.text, new RegExp(`/book/${fay.token}`));
    const fayOpen = await scheduleMod.slotsForOwner(ownerId, { ignoreEstimateId: fay.id });
    assert.equal(fayOpen.slots.some((slot) => slot.start === slots[8].start), true);
    const declineBooked = await api(`${base}/api/dashboard/calendar/${dee.id}/decline`, { method: 'POST', token: bearer });
    assert.equal(declineBooked.status, 409);

    const gus = seed('Gus Customer', `gus.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${gus.token}`, { method: 'POST', body: JSON.stringify({ start: slots[9].start }) })).status, 200);
    const cancelledHold = await api(`${base}/api/dashboard/calendar/${gus.id}/cancel`, { method: 'POST', token: bearer });
    assert.equal(cancelledHold.status, 200);
    const gusVisit = (cancelledHold.body.visits as { estimateId: string; status: string }[]).find((visit) => visit.estimateId === gus.id);
    assert.equal(gusVisit?.status, 'cancelled');
    const gusMail = customerMail(gus.email).find((mail) => mail.subject.includes('cancelled'));
    assert.ok(gusMail);
    assert.equal(gusMail.attachments, 0);

    const hoa = seed('Hoa Customer', `hoa.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${hoa.token}`, { method: 'POST', body: JSON.stringify({ start: slots[11].start }) })).status, 200);
    await api(`${base}/api/dashboard/calendar/${hoa.id}/approve`, { method: 'POST', token: bearer });
    const rescheduled = await api(`${base}/api/dashboard/calendar/${hoa.id}/reschedule`, {
      method: 'POST',
      token: bearer,
      body: JSON.stringify({ start: slots[2].start }),
    });
    assert.equal(rescheduled.status, 200);
    assert.equal((rescheduled.body.visits as { estimateId: string; status: string }[]).find((visit) => visit.estimateId === hoa.id)?.status, 'booked');
    assert.equal(withInvite(hoa.email).length >= 2, true);
    const cancelledVisit = await api(`${base}/api/dashboard/calendar/${hoa.id}/cancel`, { method: 'POST', token: bearer });
    assert.equal(cancelledVisit.status, 200);
    const cancelMail = [...customerMail(hoa.email)].reverse().find((mail) => mail.attachments > 0 && mail.subject.includes('cancelled'));
    assert.ok(cancelMail);

    const kim = seed('Kim Customer', `kim.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${kim.token}`, { method: 'POST', body: JSON.stringify({ start: slots[11].start, notes: 'Side gate' }) })).status, 200);
    const kimApproved = await api(`${base}/api/dashboard/calendar/${kim.id}/approve`, { method: 'POST', token: bearer });
    assert.equal(kimApproved.status, 200);
    assert.equal((kimApproved.body.visits as { estimateId: string; status: string }[]).find((visit) => visit.estimateId === kim.id)?.status, 'booked');
    const kimInvites = withInvite(kim.email).length;
    assert.equal(kimInvites, 1);
    const beforeKim = await api(`${base}/api/dashboard/calendar`, { token: bearer });
    const requestedBefore = (beforeKim.body.counts as { requested: number }).requested;
    const kimMove = await api(`${base}/api/booking/${kim.token}`, {
      method: 'POST',
      body: JSON.stringify({ start: slots[9].start, notes: 'Move to the afternoon' }),
    });
    assert.equal(kimMove.status, 200);
    const kimMoved = kimMove.body.booking as { status: string; previousStartAt?: string; notes: string };
    assert.equal(kimMoved.status, 'requested');
    assert.equal(kimMoved.notes, 'Move to the afternoon');
    assert.equal(kimMoved.previousStartAt, new Date(slots[11].start).toISOString());
    assert.equal((kimMove.body as { status: string }).status, 'approved');
    assert.equal(withInvite(kim.email).length, kimInvites);
    const kimRequest = [...customerMail(kim.email)].reverse().find((mail) => mail.subject.includes('reschedule request'));
    assert.ok(kimRequest);
    assert.match(kimRequest.subject, /We received your reschedule request/);
    assert.match(kimRequest.text, /not confirmed yet/);
    assert.match(kimRequest.text, /move your visit/);
    assert.equal(kimRequest.attachments, 0);
    assert.doesNotMatch(`${kimRequest.subject}\n${kimRequest.text}`, /Your visit is booked|BEGIN:VCALENDAR/);
    const kimAlert = [...mails].reverse().find((mail) => mail.to === ownerEmail && mail.subject.startsWith('Reschedule request'));
    assert.ok(kimAlert);
    assert.match(kimAlert.text, /wants to move their visit to/);
    assert.match(kimAlert.text, new RegExp(`https://calljetai\\.com/dashboard#/bookings\\?request=${kim.id}`));
    assert.match(kimAlert.html, /Review and approve/);
    assert.equal(kimAlert.attachments, 0);
    assert.doesNotMatch(`${kimAlert.text}\n${kimAlert.html}`, /Noblezu|Ember/);
    const kimOpen = await scheduleMod.slotsForOwner(ownerId);
    assert.equal(kimOpen.slots.some((slot) => slot.start === slots[11].start), true);
    assert.equal(kimOpen.slots.some((slot) => slot.start === slots[9].start), false);
    const kimHeld = await db.all<{ status: string; start_ms: number }>(
      `SELECT status, start_ms FROM appointments WHERE estimate_id = ? AND status IN ('booked', 'requested', 'proposed')`,
      [kim.id],
    );
    assert.equal(kimHeld.length, 1);
    assert.equal(kimHeld[0].status, 'requested');
    assert.equal(Number(kimHeld[0].start_ms), slots[9].start);
    const kimCalendar = await api(`${base}/api/dashboard/calendar`, { token: bearer });
    const kimVisit = (kimCalendar.body.visits as { estimateId: string; status: string; approvedAt: string | null; decidedAt: string | null; previousStartAt: string | null; requestedAt: string }[]).find((visit) => visit.estimateId === kim.id);
    assert.ok(kimVisit);
    assert.equal(kimVisit.status, 'requested');
    assert.equal(kimVisit.approvedAt, null);
    assert.equal(kimVisit.decidedAt, null);
    assert.equal(kimVisit.previousStartAt, new Date(slots[11].start).toISOString());
    assert.ok(kimVisit.requestedAt);
    assert.equal((kimCalendar.body.counts as { requested: number }).requested, requestedBefore + 1);
    const kimAgain = await api(`${base}/api/booking/${kim.token}`, {
      method: 'POST',
      body: JSON.stringify({ start: slots[2].start }),
    });
    assert.equal(kimAgain.status, 200);
    assert.equal((kimAgain.body.booking as { status: string; previousStartAt?: string }).status, 'requested');
    assert.equal((kimAgain.body.booking as { previousStartAt?: string }).previousStartAt, new Date(slots[11].start).toISOString());
    assert.equal(withInvite(kim.email).length, kimInvites);
    assert.equal(mails.filter((mail) => mail.to === ownerEmail && mail.subject.startsWith('Reschedule request')).length >= 2, true);
    const kimBooked = await api(`${base}/api/dashboard/calendar/${kim.id}/approve`, { method: 'POST', token: bearer });
    assert.equal(kimBooked.status, 200);
    const kimFinal = (kimBooked.body.visits as { estimateId: string; status: string; approvedAt: string | null; previousStartAt: string | null }[]).find((visit) => visit.estimateId === kim.id);
    assert.equal(kimFinal?.status, 'booked');
    assert.ok(kimFinal?.approvedAt);
    assert.equal(kimFinal?.previousStartAt, null);
    assert.equal(withInvite(kim.email).length, kimInvites + 1);
    assert.match(withInvite(kim.email).at(-1)?.subject || '', /Your visit is booked/);

    const len = seed('Len Customer', `len.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${len.token}`, { method: 'POST', body: JSON.stringify({ start: slots[3].start }) })).status, 200);
    assert.equal((await api(`${base}/api/dashboard/calendar/${len.id}/approve`, { method: 'POST', token: bearer })).status, 200);
    const lenMove = await api(`${base}/api/booking/${len.token}`, { method: 'POST', body: JSON.stringify({ start: slots[5].start }) });
    assert.equal(lenMove.status, 200);
    assert.equal((lenMove.body.booking as { status: string }).status, 'requested');
    assert.equal(withInvite(len.email).length, 1);
    const lenProposed = await api(`${base}/api/dashboard/calendar/${len.id}/propose`, {
      method: 'POST',
      token: bearer,
      body: JSON.stringify({ start: slots[6].start, note: 'Try this hour' }),
    });
    assert.equal(lenProposed.status, 200);
    const lenVisit = (lenProposed.body.visits as { estimateId: string; status: string; previousStartAt: string | null }[]).find((visit) => visit.estimateId === len.id);
    assert.equal(lenVisit?.status, 'proposed');
    assert.equal(lenVisit?.previousStartAt, new Date(slots[3].start).toISOString());
    const lenSuggestion = customerMail(len.email).find((mail) => mail.subject.includes('new time'));
    assert.ok(lenSuggestion);
    assert.equal(lenSuggestion.attachments, 0);
    const lenDeclined = await api(`${base}/api/dashboard/calendar/${len.id}/decline`, { method: 'POST', token: bearer });
    assert.equal(lenDeclined.status, 200);
    assert.equal((lenDeclined.body.visits as { estimateId: string }[]).some((visit) => visit.estimateId === len.id), false);
    const lenMail = customerMail(len.email).find((mail) => mail.subject.includes('not available'));
    assert.ok(lenMail);
    assert.equal(lenMail.attachments, 0);
    const lenOpen = await scheduleMod.slotsForOwner(ownerId);
    assert.equal(lenOpen.slots.some((slot) => slot.start === slots[6].start), true);

    const nia = seed('Nia Customer', `nia.${stamp}@example.test`);
    assert.equal((await api(`${base}/api/booking/${nia.token}`, { method: 'POST', body: JSON.stringify({ start: slots[3].start }) })).status, 200);
    assert.equal((await api(`${base}/api/dashboard/calendar/${nia.id}/approve`, { method: 'POST', token: bearer })).status, 200);
    const niaMove = await api(`${base}/api/booking/${nia.token}`, { method: 'POST', body: JSON.stringify({ start: slots[5].start }) });
    assert.equal(niaMove.status, 200);
    assert.equal((niaMove.body.booking as { status: string }).status, 'requested');
    assert.equal(withInvite(nia.email).length, 1);
    const niaRow = dash.findEstimate(nia.id);
    assert.ok(niaRow?.booking?.previousStartAt);
    dash.updateEstimateRecord(nia.id, {
      booking: { ...niaRow.booking, requestedAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString() },
    });
    const waitingBefore = mails.filter((mail) => mail.subject.includes('still waiting')).length;
    await holds.processBookingHolds(Date.now());
    assert.equal(mails.filter((mail) => mail.subject.includes('still waiting')).length, waitingBefore + 1);
    assert.equal(dash.findEstimate(nia.id)?.booking?.status, 'requested');
    dash.updateEstimateRecord(nia.id, {
      booking: { ...dash.findEstimate(nia.id)!.booking!, requestedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
    });
    await holds.processBookingHolds(Date.now());
    assert.equal(dash.findEstimate(nia.id)?.booking?.status, 'pending');
    assert.equal(dash.findEstimate(nia.id)?.booking?.previousStartAt ?? null, null);
    assert.match(customerMail(nia.email).map((mail) => mail.text).join('\n'), /no longer held/);
    const niaOpen = await scheduleMod.slotsForOwner(ownerId);
    assert.equal(niaOpen.slots.some((slot) => slot.start === slots[5].start), true);

    const ivy = seed('Ivy Customer', `ivy.${stamp}@example.test`);
    const row = dash.findEstimate(ivy.id);
    assert.ok(row?.booking);
    const ivyStart = slots[8].start;
    dash.updateEstimateRecord(ivy.id, {
      booking: {
        ...row.booking,
        requestedAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
        status: 'requested',
        startAt: new Date(ivyStart).toISOString(),
        endAt: new Date(ivyStart + 60 * 60_000).toISOString(),
      },
    });
    await import('./appointments').then((mod) => mod.holdSlot({
      ownerId,
      estimateId: ivy.id,
      startMs: ivyStart,
      endMs: ivyStart + 60 * 60_000,
      blockedEndMs: ivyStart + 60 * 60_000,
      uid: `visit-${ivy.token}@jet`,
      sequence: 0,
      status: 'requested',
    }));
    const reminded = mails.filter((mail) => mail.subject.includes('still waiting')).length;
    await holds.processBookingHolds(Date.now());
    assert.equal(mails.filter((mail) => mail.subject.includes('still waiting')).length, reminded + 1);
    assert.equal(dash.findEstimate(ivy.id)?.booking?.status, 'requested');
    await holds.processBookingHolds(Date.now());
    assert.equal(mails.filter((mail) => mail.subject.includes('still waiting')).length, reminded + 1);
    dash.updateEstimateRecord(ivy.id, {
      booking: { ...dash.findEstimate(ivy.id)!.booking!, requestedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
    });
    await holds.processBookingHolds(Date.now());
    assert.equal(dash.findEstimate(ivy.id)?.booking?.status, 'pending');
    assert.match(customerMail(ivy.email).map((mail) => mail.text).join('\n'), /no longer held/);
    const released = await scheduleMod.slotsForOwner(ownerId);
    assert.equal(released.slots.some((slot) => slot.start === ivyStart), true);

    const off = await api(`${base}/api/dashboard/office`, {
      method: 'PUT',
      token: bearer,
      body: JSON.stringify({ requireBookingApproval: false }),
    });
    assert.equal(off.status, 200);
    assert.equal((off.body.schedule as { requireBookingApproval: boolean }).requireBookingApproval, false);
    const joy = seed('Joy Customer', `joy.${stamp}@example.test`);
    const instant = await api(`${base}/api/booking/${joy.token}`, { method: 'POST', body: JSON.stringify({ start: slots[10].start, notes: 'Come to the side door' }) });
    assert.equal(instant.status, 200);
    assert.equal((instant.body.booking as { status: string }).status, 'booked');
    assert.equal((instant.body as { status: string }).status, 'booked');
    assert.equal(withInvite(joy.email).length, 1);
    assert.match(withInvite(joy.email)[0].text, /Your visit with/);
    assert.doesNotMatch(withInvite(joy.email)[0].text, /not confirmed yet/);
    const joyMove = await api(`${base}/api/booking/${joy.token}`, { method: 'POST', body: JSON.stringify({ start: slots[6].start, notes: 'Earlier works' }) });
    assert.equal(joyMove.status, 200);
    assert.equal((joyMove.body.booking as { status: string }).status, 'booked');
    assert.equal((joyMove.body as { status: string }).status, 'booked');
    assert.equal((joyMove.body.booking as { previousStartAt?: string }).previousStartAt, undefined);
    assert.equal(withInvite(joy.email).length, 2);
    assert.match(withInvite(joy.email)[1].text, /Your visit with/);
    assert.doesNotMatch(withInvite(joy.email)[1].text, /not confirmed yet/);
    const listed = dash.findEstimate(joy.id);
    assert.equal(listed?.notifications?.some((item) => item.type === 'booking_confirmed'), true);
    assert.doesNotMatch(JSON.stringify(mails), /Noblezu|Ember/);
  } finally {
    follow.setFollowupSender(null);
    quotes.setQuoteNotificationFetcher(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    dash.resetDashboardEstimates();
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('DASHBOARD_AUTH_SECRET', previous.secret);
    restore('OWNER_LOGINS', previous.logins);
    restore('RESEND_API_KEY', previous.resend);
    restore('RESEND_FROM', previous.from);
    restore('OWNER_BOOKING_ALERTS', previous.alerts);
    restore('DAILY_SEND_LIMIT_PER_OWNER', previous.cap);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
