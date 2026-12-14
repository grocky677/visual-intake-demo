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
    restore('SMTP_FROM', previous.from);
    restore('SMTP_USER', previous.smtpUser);
    restore('EMAIL_FROM_NAME', previous.name);
    restore('BOOKING_BASE_URL', previous.base);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
