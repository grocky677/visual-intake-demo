import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { holdSlot, promoteHold } from './appointments';
import { closeDatabase, openDatabase } from './db';
import { resetOwnerTables } from './ownerTables';
import { deleteOneEstimate, findEstimate, resetDashboardEstimates, saveDashboardEstimate, updateEstimateRecord } from './dashboardEstimates';
import { ensurePendingBooking } from './bookingLink';
import { processBookingHolds } from './bookingHolds';
import { setQuoteNotificationFetcher } from './quoteNotifications';

const HOUR = 60 * 60 * 1000;

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test('hold scan does not free a visit approved while another hold is checked', async () => {
  const stamp = Date.now().toString(36);
  const ownerId = `hold${stamp}`.slice(0, 40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-holds-'));
  const previous = {
    data: process.env.DATA_DIR,
    database: process.env.DATABASE_URL,
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    resend: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM,
    cap: process.env.DAILY_SEND_LIMIT_PER_OWNER,
    alerts: process.env.OWNER_BOOKING_ALERTS,
  };
  await closeDatabase();
  resetOwnerTables();
  process.env.DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.RESEND_API_KEY = 're_hold_test';
  process.env.RESEND_FROM = 'quotes@example.test';
  process.env.DAILY_SEND_LIMIT_PER_OWNER = '50';
  delete process.env.OWNER_BOOKING_ALERTS;
  resetDashboardEstimates();

  const aged = new Date(Date.now() - 25 * HOUR).toISOString();
  const base = Date.now() + 10 * 24 * HOUR;

  function seed(name: string, email: string, startMs: number) {
    const saved = saveDashboardEstimate({
      ownerId,
      sessionId: `visit-${email}`,
      customerName: name,
      customerEmail: email,
      email,
      phone: '555-0100',
      customerPhone: '555-0100',
      address: '18 Maple Street',
      trade: 'Plumbing',
      issueTitle: 'Leaking pipe',
      issueSummary: 'Pipe under the sink',
      total: 240,
      status: 'approved',
    });
    const booking = ensurePendingBooking(null);
    updateEstimateRecord(saved.estimate.id, {
      status: 'approved',
      email,
      customerEmail: email,
      booking: {
        ...booking,
        status: 'requested',
        requestedAt: aged,
        startAt: new Date(startMs).toISOString(),
        endAt: new Date(startMs + HOUR).toISOString(),
        date: '2026-12-20',
      },
    });
    return { id: saved.estimate.id, email, token: booking.token, startMs };
  }

  const ken = seed('Ken Customer', `ken.${stamp}@example.test`, base);
  const nia = seed('Nia Customer', `nia.${stamp}@example.test`, base + 3 * HOUR);
  for (const visit of [ken, nia]) {
    await holdSlot({
      ownerId,
      estimateId: visit.id,
      startMs: visit.startMs,
      endMs: visit.startMs + HOUR,
      blockedEndMs: visit.startMs + HOUR,
      uid: `visit-${visit.token}@jet`,
      sequence: 0,
      status: 'requested',
    });
  }

  let parked: string | null = null;
  setQuoteNotificationFetcher(async (_url, init) => {
    const json = JSON.parse(String(init?.body || '{}')) as { to?: string[] };
    const to = String(json.to?.[0] || '');
    if (!parked && (to === ken.email || to === nia.email)) {
      const other = to === ken.email ? nia : ken;
      const row = findEstimate(other.id);
      const booking = row?.booking;
      if (booking) {
        updateEstimateRecord(other.id, {
          status: 'booked',
          booking: {
            ...booking,
            status: 'booked',
            bookedAt: new Date().toISOString(),
            approvedAt: new Date().toISOString(),
          },
        });
        await promoteHold(other.id, booking.icsSequence || 0);
        parked = other.id;
      }
    }
    return new Response(JSON.stringify({ id: 're_hold' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  try {
    await processBookingHolds(Date.now());
    assert.ok(parked, 'expected the expiry mail to run while the other hold was still queued');
    const kept = findEstimate(parked);
    assert.equal(kept?.booking?.status, 'booked');
    const db = await openDatabase();
    const active = await db.get<{ status: string }>(
      `SELECT status FROM appointments WHERE estimate_id = ? AND status IN ('booked', 'requested', 'proposed')`,
      [parked],
    );
    assert.equal(active?.status, 'booked');
    const expiredId = parked === ken.id ? nia.id : ken.id;
    assert.equal(findEstimate(expiredId)?.booking?.status, 'pending');
  } finally {
    setQuoteNotificationFetcher(null);
    restore('DATA_DIR', previous.data);
    restore('DATABASE_URL', previous.database);
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('RESEND_API_KEY', previous.resend);
    restore('RESEND_FROM', previous.from);
    restore('DAILY_SEND_LIMIT_PER_OWNER', previous.cap);
    restore('OWNER_BOOKING_ALERTS', previous.alerts);
    resetDashboardEstimates();
    await closeDatabase();
    resetOwnerTables();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hold scan releases a deleted lead without emailing the customer', async () => {
  const stamp = Date.now().toString(36);
  const ownerId = `gone${stamp}`.slice(0, 40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-holds-gone-'));
  const previous = {
    data: process.env.DATA_DIR,
    database: process.env.DATABASE_URL,
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    resend: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM,
    cap: process.env.DAILY_SEND_LIMIT_PER_OWNER,
  };
  await closeDatabase();
  resetOwnerTables();
  process.env.DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.RESEND_API_KEY = 're_hold_test';
  process.env.RESEND_FROM = 'quotes@example.test';
  process.env.DAILY_SEND_LIMIT_PER_OWNER = '50';
  resetDashboardEstimates();

  const email = `gone.${stamp}@example.test`;
  const saved = saveDashboardEstimate({
    ownerId,
    sessionId: `visit-${email}`,
    customerName: 'Gone Customer',
    customerEmail: email,
    email,
    phone: '555-0101',
    trade: 'Plumbing',
    issueTitle: 'Leak',
    issueSummary: 'Leak',
    total: 80,
    status: 'approved',
  });
  const booking = ensurePendingBooking(null);
  const startMs = Date.now() + 5 * 24 * HOUR;
  updateEstimateRecord(saved.estimate.id, {
    status: 'approved',
    email,
    customerEmail: email,
    booking: {
      ...booking,
      status: 'requested',
      requestedAt: new Date(Date.now() - 25 * HOUR).toISOString(),
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(startMs + HOUR).toISOString(),
    },
  });
  await holdSlot({
    ownerId,
    estimateId: saved.estimate.id,
    startMs,
    endMs: startMs + HOUR,
    blockedEndMs: startMs + HOUR,
    uid: `visit-${booking.token}@jet`,
    sequence: 0,
    status: 'requested',
  });
  deleteOneEstimate(saved.estimate.id);

  const sent: string[] = [];
  setQuoteNotificationFetcher(async (_url, init) => {
    const json = JSON.parse(String(init?.body || '{}')) as { to?: string[] };
    sent.push(String(json.to?.[0] || ''));
    return new Response(JSON.stringify({ id: 're_gone' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  try {
    await processBookingHolds(Date.now());
    assert.equal(sent.includes(email), false);
    const db = await openDatabase();
    const active = await db.get<{ status: string }>(
      `SELECT status FROM appointments WHERE estimate_id = ? AND status IN ('booked', 'requested', 'proposed')`,
      [saved.estimate.id],
    );
    assert.equal(active, undefined);
  } finally {
    setQuoteNotificationFetcher(null);
    restore('DATA_DIR', previous.data);
    restore('DATABASE_URL', previous.database);
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('RESEND_API_KEY', previous.resend);
    restore('RESEND_FROM', previous.from);
    restore('DAILY_SEND_LIMIT_PER_OWNER', previous.cap);
    resetDashboardEstimates();
    await closeDatabase();
    resetOwnerTables();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
