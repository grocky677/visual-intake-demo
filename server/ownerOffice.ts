import type { Express, Request, Response } from 'express';
import { authOf } from './access';
import { releaseEstimate, holdSlot, SlotTaken } from './appointments';
import { ownerFromRequest } from './dashboardAuth';
import {
  findEstimate,
  listOwnerEstimates,
  patchDashboardEstimate,
  updateEstimateRecord,
} from './dashboardEstimates';
import { onBookingChanged } from './followups';
import { rateLimit } from './limit';
import { logError } from './log';
import { disconnectMailbox, mailboxStatus, sendGmailTest } from './ownerGmail';
import { accountByEmail } from './ownerRegistry';
import { loadSchedule, saveSchedule, slotsForOwner } from './ownerSchedule';
import { dayInZone, slotLabel } from '../shared/schedule';
import { sendVisitNotice, withVisitClock } from './visitNotice';

function deskOwnerId(res: Response): string {
  const auth = authOf(res);
  if (!auth) return '';
  return accountByEmail(auth.email)?.ownerId || auth.tenantId;
}

async function officePayload(ownerId: string) {
  const [gmail, schedule] = await Promise.all([mailboxStatus(ownerId), loadSchedule(ownerId)]);
  return { gmail, schedule };
}

function requireOwner(req: Request, res: Response): string | null {
  const session = ownerFromRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Sign in required.' });
    return null;
  }
  return session.ownerId;
}

function requireDesk(res: Response): string | null {
  const ownerId = deskOwnerId(res);
  if (!ownerId) {
    res.status(401).json({ error: 'Sign in required.' });
    return null;
  }
  return ownerId;
}

async function connectGmail(ownerId: string, req: Request, res: Response): Promise<void> {
  const hit = rateLimit(`gmail-connect:${ownerId}`, 5, 15 * 60_000);
  if (!hit.ok) {
    res.setHeader('Retry-After', String(hit.retryAfter));
    res.status(429).json({ error: 'Too many Gmail attempts. Try again shortly.' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
  const gmail = typeof body.gmail === 'string' ? body.gmail : '';
  const appPassword = typeof body.appPassword === 'string' ? body.appPassword : '';
  const result = await sendGmailTest(ownerId, gmail, appPassword);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(await officePayload(ownerId));
}

async function disconnect(ownerId: string, res: Response): Promise<void> {
  await disconnectMailbox(ownerId);
  res.json(await officePayload(ownerId));
}

async function saveOffice(ownerId: string, req: Request, res: Response): Promise<void> {
  const saved = await saveSchedule(ownerId, req.body);
  if (!saved.ok) {
    res.status(400).json({ error: saved.error });
    return;
  }
  res.json(await officePayload(ownerId));
}

function visitLabel(startAt: string | null | undefined, endAt: string | null | undefined, zone: string): string {
  const start = startAt ? Date.parse(startAt) : NaN;
  const end = endAt ? Date.parse(endAt) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  return slotLabel(start, end, zone);
}

async function calendarList(ownerId: string) {
  const schedule = await loadSchedule(ownerId);
  const visits = listOwnerEstimates(ownerId)
    .filter((row) => row.booking && (row.booking.status === 'booked' || row.booking.status === 'cancelled'))
    .map((row) => ({
      estimateId: row.id,
      customerName: row.customerName,
      email: row.customerEmail || row.email,
      status: row.booking?.status || 'pending',
      date: row.booking?.date || '',
      window: row.booking?.window || '',
      startAt: row.booking?.startAt || '',
      endAt: row.booking?.endAt || '',
      timeLabel: visitLabel(row.booking?.startAt, row.booking?.endAt, schedule.timezone) || row.booking?.window || '',
      notes: row.booking?.notes || '',
    }));
  return { visits, timezone: schedule.timezone };
}

async function cancelVisit(ownerId: string, estimateId: string, res: Response): Promise<void> {
  const row = findEstimate(estimateId);
  if (!row || (row.ownerId || '') !== ownerId || !row.booking) {
    res.status(404).json({ error: 'Visit not found.' });
    return;
  }
  if (row.booking.status !== 'booked') {
    res.status(409).json({ error: 'This visit is not booked.' });
    return;
  }
  const patched = patchDashboardEstimate(row.id, { booking: { status: 'cancelled' } });
  if (!patched.ok) {
    res.status(patched.status).json({ error: patched.error });
    return;
  }
  await releaseEstimate(row.id);
  const latest = findEstimate(row.id);
  const booking = latest?.booking
    ? { ...latest.booking, icsSequence: (row.booking.icsSequence || 0) + 1, icsUid: row.booking.icsUid || latest.booking.icsUid }
    : null;
  if (latest && booking) {
    updateEstimateRecord(latest.id, { booking });
    try {
      await sendVisitNotice(latest, booking, 'CANCEL');
    } catch (error) {
      logError(error instanceof Error ? error.message : 'cancel mail failed');
    }
  }
  await onBookingChanged(row.id);
  res.json(await calendarList(ownerId));
}

async function rescheduleVisit(ownerId: string, estimateId: string, req: Request, res: Response): Promise<void> {
  const row = findEstimate(estimateId);
  if (!row || (row.ownerId || '') !== ownerId || !row.booking?.token) {
    res.status(404).json({ error: 'Visit not found.' });
    return;
  }
  const start = typeof req.body?.start === 'number' ? req.body.start : Number(req.body?.start);
  if (!Number.isFinite(start)) {
    res.status(400).json({ error: 'Choose an open time.' });
    return;
  }
  const { schedule, slots } = await slotsForOwner(ownerId, { ignoreEstimateId: row.id });
  const slot = slots.find((item) => item.start === start);
  if (!slot) {
    res.status(400).json({ error: 'That time is not open. Choose another.' });
    return;
  }
  const sequence = (row.booking.icsSequence || 0) + (row.booking.status === 'booked' ? 1 : 0);
  const uid = row.booking.icsUid || `visit-${row.booking.token}@jet`;
  try {
    await holdSlot({
      ownerId,
      estimateId: row.id,
      startMs: slot.start,
      endMs: slot.end,
      blockedEndMs: slot.end + schedule.bufferMinutes * 60_000,
      uid,
      sequence,
    });
  } catch (error) {
    if (error instanceof SlotTaken || /unique|duplicate key/i.test(error instanceof Error ? error.message : '')) {
      res.status(409).json({ error: 'That time was just taken. Pick another.' });
      return;
    }
    throw error;
  }
  const history = row.booking.status === 'booked' && row.booking.bookedAt
    ? [...row.booking.history, {
      date: row.booking.date,
      window: row.booking.window,
      notes: row.booking.notes,
      bookedAt: row.booking.bookedAt,
      ...(row.booking.startAt ? { startAt: row.booking.startAt } : {}),
      ...(row.booking.endAt ? { endAt: row.booking.endAt } : {}),
    }].slice(-12)
    : row.booking.history;
  const stamped = await withVisitClock(ownerId, {
    ...row.booking,
    status: 'booked',
    date: slot.day || dayInZone(slot.start, schedule.timezone),
    window: '',
    bookedAt: new Date().toISOString(),
    cancelledAt: null,
    history,
    icsUid: uid,
    icsSequence: sequence,
  }, { start: slot.start, end: slot.end });
  updateEstimateRecord(row.id, { booking: stamped, status: 'booked', approvedAt: row.approvedAt || new Date().toISOString() });
  const latest = findEstimate(row.id) || row;
  try {
    await sendVisitNotice(latest, stamped, 'REQUEST');
  } catch (error) {
    logError(error instanceof Error ? error.message : 'reschedule mail failed');
  }
  await onBookingChanged(row.id);
  res.json(await calendarList(ownerId));
}

export function mountOwnerOffice(app: Express): void {
  app.get('/api/dashboard/office', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    res.json(await officePayload(ownerId));
  });
  app.put('/api/dashboard/office', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    await saveOffice(ownerId, req, res);
  });
  app.post('/api/dashboard/gmail', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    await connectGmail(ownerId, req, res);
  });
  app.post('/api/dashboard/gmail/disconnect', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    await disconnect(ownerId, res);
  });
  app.get('/api/dashboard/calendar', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    res.json(await calendarList(ownerId));
  });
  app.get('/api/dashboard/calendar/slots', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    const { slots } = await slotsForOwner(ownerId);
    res.json({ slots });
  });
  app.post('/api/dashboard/calendar/:id/cancel', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    await cancelVisit(ownerId, req.params.id, res);
  });
  app.post('/api/dashboard/calendar/:id/reschedule', async (req, res) => {
    const ownerId = requireOwner(req, res);
    if (!ownerId) return;
    await rescheduleVisit(ownerId, req.params.id, req, res);
  });

  app.get('/api/settings/office', async (_req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    res.json(await officePayload(ownerId));
  });
  app.put('/api/settings/office', async (req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    await saveOffice(ownerId, req, res);
  });
  app.post('/api/settings/gmail', async (req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    await connectGmail(ownerId, req, res);
  });
  app.post('/api/settings/gmail/disconnect', async (_req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    await disconnect(ownerId, res);
  });
  app.get('/api/settings/calendar', async (_req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    res.json(await calendarList(ownerId));
  });
  app.get('/api/settings/calendar/slots', async (_req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    const { slots } = await slotsForOwner(ownerId);
    res.json({ slots });
  });
  app.post('/api/settings/calendar/:id/cancel', async (req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    await cancelVisit(ownerId, req.params.id, res);
  });
  app.post('/api/settings/calendar/:id/reschedule', async (req, res) => {
    const ownerId = requireDesk(res);
    if (!ownerId) return;
    await rescheduleVisit(ownerId, req.params.id, req, res);
  });
}
