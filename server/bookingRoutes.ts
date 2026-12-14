import type { Express, Request, Response } from 'express';
import { publicWindows, type EstimateNotification, type PublicBookingView } from '../shared/booking';
import { dayInZone, slotLabel } from '../shared/schedule';
import { SlotTaken, holdSlot, lockEstimate, releaseEstimate } from './appointments';
import { buildRequestReceivedMail, sendCustomerBookingMail } from './bookingMail';
import { acceptProposal } from './bookingFlow';
import { deliverOwnerBookingAlert } from './ownerBookingAlert';
import {
  bookingPageUrl,
  businessNameFor,
  customerFirstName,
  nextCustomerBooking,
  parseNotes,
  parseOptionalEmail,
  parseOptionalPhone,
  parseVisitDate,
  parseWindow,
} from './bookingLink';
import { applyPublicCors } from './cors';
import {
  findEstimate,
  findEstimateByBookingToken,
  isInactiveEstimate,
  saveCustomerBooking,
  saveHeldBooking,
  type StoredEstimate,
} from './dashboardEstimates';
import { rateLimit } from './limit';
import { logError } from './log';
import { slotsForOwner } from './ownerSchedule';
import { bookingBody, parsePublic, publicError } from './publicSchema';
import { sendVisitNotice, withVisitClock } from './visitNotice';

type Stored = StoredEstimate;

function headlineOf(row: Stored): string {
  return (row.issueTitle || row.overview?.headline || row.issueSummary || 'Your visit').slice(0, 200);
}

function timeLabelOf(booking: Stored['booking'], zone: string): string {
  if (!booking?.startAt || !booking.endAt) return '';
  const start = Date.parse(booking.startAt);
  const end = Date.parse(booking.endAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  return slotLabel(start, end, zone);
}

async function publicView(row: Stored): Promise<PublicBookingView> {
  const booking = row.booking;
  const ownerId = row.ownerId || '';
  const { schedule, slots } = await slotsForOwner(ownerId, { ignoreEstimateId: row.id });
  const label = timeLabelOf(booking, schedule.timezone);
  return {
    ok: true,
    businessName: businessNameFor(ownerId, row.trade),
    customerName: customerFirstName(row.customerName),
    headline: headlineOf(row),
    approvedAmount: row.total,
    status: row.status,
    booking: {
      status: booking?.status || 'pending',
      date: booking?.date || '',
      window: booking?.window || '',
      notes: booking?.notes || '',
      ...(booking?.startAt ? { startAt: booking.startAt } : {}),
      ...(booking?.endAt ? { endAt: booking.endAt } : {}),
      ...(label ? { timeLabel: label } : {}),
      ...(booking?.previousStartAt ? { previousStartAt: booking.previousStartAt } : {}),
      ...(proposalOf(booking, schedule.timezone) ? { proposal: proposalOf(booking, schedule.timezone) } : {}),
    },
    requiresApproval: schedule.requireBookingApproval,
    availableWindows: publicWindows(),
    slots,
    horizonDays: schedule.horizonDays,
  };
}

function limited(req: Request, res: Response): boolean {
  const hit = rateLimit(`booking:${req.ip || 'local'}`, 30, 60_000);
  if (hit.ok) return false;
  applyPublicCors(req, res);
  res.setHeader('Retry-After', String(hit.retryAfter));
  res.status(429).json({ ok: false, error: 'Too many booking attempts. Try again shortly.' });
  return true;
}

function proposalOf(booking: Stored['booking'], zone: string): PublicBookingView['booking']['proposal'] | undefined {
  if (booking?.status !== 'proposed' || !booking.proposal) return undefined;
  const start = Date.parse(booking.proposal.startAt);
  const end = Date.parse(booking.proposal.endAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return {
    startAt: booking.proposal.startAt,
    endAt: booking.proposal.endAt,
    note: booking.proposal.note,
    timeLabel: slotLabel(start, end, zone),
  };
}

function readStart(value: unknown): number | null {
  const start = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(start)) return null;
  return start;
}

export function mountBookingRoutes(app: Express): void {
  app.get('/api/booking/:token', async (req, res) => {
    if (limited(req, res)) return;
    const row = findEstimateByBookingToken(req.params.token);
    if (!row?.booking || isInactiveEstimate(row)) {
      res.status(404).json({ ok: false, error: 'This booking link is not available.' });
      return;
    }
    res.json(await publicView(row));
  });

  app.post('/api/booking/:token/accept', async (req, res) => {
    if (limited(req, res)) return;
    const row = findEstimateByBookingToken(req.params.token);
    if (!row?.booking || isInactiveEstimate(row)) {
      res.status(404).json({ ok: false, error: 'This booking link is not available.' });
      return;
    }
    const result = await acceptProposal(row.id);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json(await publicView(result.row));
  });

  app.post('/api/booking/:token', async (req, res) => {
    if (limited(req, res)) return;
    const row = findEstimateByBookingToken(req.params.token);
    if (!row?.booking || isInactiveEstimate(row)) {
      res.status(404).json({ ok: false, error: 'This booking link is not available.' });
      return;
    }
    if (!parsePublic(bookingBody, req.body).ok) {
      res.status(400).json(publicError());
      return;
    }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const notes = parseNotes(body.notes);
    if (!notes.ok) {
      res.status(400).json({ ok: false, error: notes.error });
      return;
    }
    const email = parseOptionalEmail(body.email);
    if (!email.ok) {
      res.status(400).json({ ok: false, error: email.error });
      return;
    }
    const phone = parseOptionalPhone(body.phone);
    if (!phone.ok) {
      res.status(400).json({ ok: false, error: phone.error });
      return;
    }
    const contact = {
      email: row.email || row.customerEmail || email.email || '',
      phone: phone.phone || row.phone || row.customerPhone || '',
    };
    if (body.start !== undefined && body.start !== '') {
      const saved = await bookExactSlot(row, readStart(body.start), notes.notes, contact);
      if (!saved.ok) {
        res.status(saved.status).json({ ok: false, error: saved.error });
        return;
      }
      res.json(await publicView(saved.row));
      return;
    }
    const date = parseVisitDate(body.date);
    if (!date.ok) {
      res.status(400).json({ ok: false, error: date.error });
      return;
    }
    const arrival = parseWindow(body.window);
    if (!arrival.ok) {
      res.status(400).json({ ok: false, error: arrival.error });
      return;
    }
    const moved = row.booking.status === 'booked';
    const next = nextCustomerBooking(row.booking, { date: date.date, window: arrival.window, notes: notes.notes });
    const stamped = await withVisitClock(row.ownerId || '', {
      ...next,
      icsSequence: (row.booking.icsSequence || 0) + (moved ? 1 : 0),
    });
    const to = contact.email;
    let notification: EstimateNotification;
    try {
      notification = await sendVisitNotice({ ...row, email: to, customerEmail: to }, stamped, 'REQUEST');
    } catch (error) {
      logError(error instanceof Error ? error.message : 'booking mail failed');
      const businessName = businessNameFor(row.ownerId, row.trade);
      notification = {
        id: `ntf_${Date.now().toString(36)}`,
        type: 'booking_confirmed',
        event: 'booking_confirmed',
        at: new Date().toISOString(),
        sentAt: new Date().toISOString(),
        businessName,
        subject: `Your visit is booked - ${businessName}`,
        message: `Your visit with ${businessName} is booked.`,
        email: { to, status: 'failed', error: 'Email could not be sent.' },
        sms: { to: '', status: 'skipped' },
        channel: 'email',
        to,
        result: 'error',
        bookingUrl: bookingPageUrl(row.ownerId, row.trade, stamped.token),
      };
    }
    const saved = saveCustomerBooking(row.id, stamped, { email: email.email, phone: phone.phone }, notification);
    if (!saved) {
      res.status(404).json({ ok: false, error: 'This booking link is not valid.' });
      return;
    }
    res.json(await publicView(saved));
  });
}

async function bookExactSlot(
  row: Stored,
  start: number | null,
  notes: string,
  contact: { email: string; phone: string },
): Promise<{ ok: true; row: Stored } | { ok: false; status: number; error: string }> {
  if (!row.id) return { ok: false, status: 404, error: 'This booking link is not valid.' };
  return lockEstimate(row.id, () => bookExactSlotLocked(row.id, start, notes, contact));
}

async function bookExactSlotLocked(
  estimateId: string,
  start: number | null,
  notes: string,
  contact: { email: string; phone: string },
): Promise<{ ok: true; row: Stored } | { ok: false; status: number; error: string }> {
  const row = findEstimate(estimateId);
  if (!row) return { ok: false, status: 404, error: 'This booking link is not valid.' };
  if (start === null) return { ok: false, status: 400, error: 'Choose an open time.' };
  const ownerId = row.ownerId || '';
  const { schedule, slots } = await slotsForOwner(ownerId, { ignoreEstimateId: row.id });
  const slot = slots.find((item) => item.start === start);
  if (!slot) return { ok: false, status: 400, error: 'That time is not open. Choose another.' };
  const wasBooked = row.booking?.status === 'booked';
  const holdForApproval = schedule.requireBookingApproval;
  const moved = !holdForApproval && wasBooked;
  const reschedulingBooked = holdForApproval && wasBooked;
  const sequence = (row.booking?.icsSequence || 0) + ((moved || reschedulingBooked) ? 1 : 0);
  const uid = row.booking?.icsUid || `visit-${row.booking?.token || row.id}@jet`;
  const bufferMs = schedule.bufferMinutes * 60_000;
  try {
    await holdSlot({
      ownerId,
      estimateId: row.id,
      startMs: slot.start,
      endMs: slot.end,
      blockedEndMs: slot.end + bufferMs,
      uid,
      sequence,
      status: holdForApproval ? 'requested' : 'booked',
    });
  } catch (error) {
    if (error instanceof SlotTaken || /unique|duplicate key/i.test(error instanceof Error ? error.message : '')) {
      return { ok: false, status: 409, error: 'That time was just taken. Pick another.' };
    }
    throw error;
  }
  const current = row.booking;
  if (!current) {
    await releaseEstimate(row.id);
    return { ok: false, status: 404, error: 'This booking link is not valid.' };
  }
  const now = new Date().toISOString();
  const continuingMove = (current.status === 'requested' || current.status === 'proposed') && Boolean(current.previousStartAt);
  const previousStartAt = reschedulingBooked
    ? (current.startAt || current.bookedAt || now)
    : continuingMove
      ? (current.previousStartAt || null)
      : null;
  const replacing = current.status === 'requested' || current.status === 'proposed';
  const history = current.status === 'booked' && current.bookedAt
    ? [...current.history, {
      date: current.date,
      window: current.window,
      notes: current.notes,
      bookedAt: current.bookedAt,
      ...(current.startAt ? { startAt: current.startAt } : {}),
      ...(current.endAt ? { endAt: current.endAt } : {}),
    }].slice(-12)
    : replacing && current.startAt
      ? [...current.history, {
        date: current.date,
        window: current.window,
        notes: current.notes,
        bookedAt: current.requestedAt || current.bookedAt || now,
        startAt: current.startAt,
        ...(current.endAt ? { endAt: current.endAt } : {}),
      }].slice(-12)
      : current.history;
  const nextBooking: NonNullable<Stored['booking']> = {
    ...current,
    status: holdForApproval ? 'requested' : 'booked',
    date: slot.day || dayInZone(slot.start, schedule.timezone),
    window: '',
    notes,
    bookedAt: holdForApproval ? null : now,
    cancelledAt: null,
    history,
    icsUid: uid,
    icsSequence: sequence,
    ...(holdForApproval ? { requestedAt: now, decidedAt: null, approvedAt: null, proposal: null } : {}),
  };
  if (previousStartAt) nextBooking.previousStartAt = previousStartAt;
  else delete nextBooking.previousStartAt;
  const stamped = await withVisitClock(ownerId, nextBooking, { start: slot.start, end: slot.end });
  const contactPatch = { email: contact.email === row.email ? '' : contact.email, phone: contact.phone === row.phone ? '' : contact.phone };
  if (holdForApproval) {
    const saved = await saveHeldBooking(row.id, stamped, contactPatch);
    if (!saved) {
      await releaseEstimate(row.id);
      return { ok: false, status: 404, error: 'This booking link is not valid.' };
    }
    const business = businessNameFor(ownerId, row.trade);
    const when = slotLabel(slot.start, slot.end, schedule.timezone);
    await sendCustomerBookingMail({
      ownerId,
      to: contact.email,
      businessName: business,
      notice: buildRequestReceivedMail({
        customerName: row.customerName,
        businessName: business,
        when,
        bookingUrl: bookingPageUrl(ownerId, row.trade, stamped.token),
        reschedule: Boolean(previousStartAt),
      }),
    });
    await deliverOwnerBookingAlert(row.id);
    return { ok: true, row: findEstimate(row.id) || saved };
  }
  const to = contact.email;
  let notification: EstimateNotification;
  try {
    notification = await sendVisitNotice({ ...row, email: to, customerEmail: to }, stamped, 'REQUEST');
  } catch (error) {
    logError(error instanceof Error ? error.message : 'booking mail failed');
    const businessName = businessNameFor(ownerId, row.trade);
    notification = {
      id: `ntf_${Date.now().toString(36)}`,
      type: 'booking_confirmed',
      event: 'booking_confirmed',
      at: now,
      sentAt: now,
      businessName,
      subject: `Your visit is booked - ${businessName}`,
      message: 'Your visit is booked.',
      email: { to, status: 'failed', error: 'Email could not be sent.' },
      sms: { to: '', status: 'skipped' },
      channel: 'email',
      to,
      result: 'error',
      bookingUrl: bookingPageUrl(ownerId, row.trade, stamped.token),
    };
  }
  const saved = saveCustomerBooking(row.id, stamped, contactPatch, notification);
  if (!saved) {
    await releaseEstimate(row.id);
    return { ok: false, status: 404, error: 'This booking link is not valid.' };
  }
  return { ok: true, row: saved };
}
