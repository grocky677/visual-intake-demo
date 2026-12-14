import type { EstimateBooking } from '../shared/booking';
import { dayInZone, slotLabel } from '../shared/schedule';
import { holdSlot, lockEstimate, promoteHold, releaseEstimate, SlotTaken, type HoldStatus } from './appointments';
import { parseNotes } from './bookingLink';
import {
  buildSuggestionMail,
  buildUnavailableMail,
  clockOnly,
  customerBookingUrl,
  customerBusiness,
  sendCustomerBookingMail,
} from './bookingMail';
import { findEstimate, saveHeldBooking, updateEstimateRecord, type StoredEstimate } from './dashboardEstimates';
import { logError } from './log';
import { normalizeOwnerId } from '../shared/ownerId';
import { loadSchedule, slotsForOwner } from './ownerSchedule';
import { sendVisitNotice, withVisitClock } from './visitNotice';

export type FlowResult =
  | { ok: true; already: boolean; row: StoredEstimate }
  | { ok: false; status: number; error: string };

function sameOwner(row: StoredEstimate, ownerId: string): boolean {
  return normalizeOwnerId(row.ownerId) === normalizeOwnerId(ownerId);
}

function customerTo(row: StoredEstimate): string {
  return (row.customerEmail || row.email || '').trim();
}

async function changed(id: string): Promise<void> {
  try {
    const mod = await import('./followups');
    await mod.onBookingChanged(id);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'follow-up schedule failed');
  }
}

function confirmationSequence(booking: EstimateBooking): number {
  if (booking.approvedAt) return (booking.icsSequence || 0) + 1;
  return booking.icsSequence || 0;
}

async function confirmInside(row: StoredEstimate, allowed: Array<'requested' | 'proposed'>): Promise<FlowResult> {
  const booking = row.booking;
  if (!booking?.token) return { ok: false, status: 404, error: 'Visit not found.' };
  if (booking.status === 'booked') return { ok: true, already: true, row };
  if (!allowed.includes(booking.status as 'requested' | 'proposed')) {
    return { ok: false, status: 409, error: allowed.includes('proposed') && !allowed.includes('requested')
      ? 'There is no suggested time to accept.'
      : 'This visit is not waiting for approval.' };
  }
  const previous = booking;
  const previousStatus = row.status;
  const sequence = confirmationSequence(booking);
  const uid = booking.icsUid || `visit-${booking.token}@jet`;
  const now = new Date().toISOString();
  const stamped = await withVisitClock(row.ownerId || '', {
    ...booking,
    status: 'booked',
    bookedAt: now,
    cancelledAt: null,
    approvedAt: now,
    decidedAt: now,
    proposal: null,
    previousStartAt: null,
    icsUid: uid,
    icsSequence: sequence,
  });
  updateEstimateRecord(row.id, {
    booking: stamped,
    status: 'booked',
    approvedAt: row.approvedAt || now,
  });
  let held = await promoteHold(row.id, sequence);
  if (!held) {
    const schedule = await loadSchedule(row.ownerId || '');
    const start = stamped.startAt ? Date.parse(stamped.startAt) : NaN;
    const end = stamped.endAt ? Date.parse(stamped.endAt) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      updateEstimateRecord(row.id, { booking: previous, status: previousStatus });
      return { ok: false, status: 409, error: 'That time is no longer held.' };
    }
    try {
      await holdSlot({
        ownerId: row.ownerId || '',
        estimateId: row.id,
        startMs: start,
        endMs: end,
        blockedEndMs: end + schedule.bufferMinutes * 60_000,
        uid,
        sequence,
        status: 'booked',
      });
      held = true;
    } catch (error) {
      updateEstimateRecord(row.id, { booking: previous, status: previousStatus });
      if (error instanceof SlotTaken || /unique|duplicate key/i.test(error instanceof Error ? error.message : '')) {
        return { ok: false, status: 409, error: 'That time was just taken. Pick another.' };
      }
      throw error;
    }
  }
  const latest = findEstimate(row.id) || row;
  try {
    await sendVisitNotice({ ...latest, booking: stamped }, stamped, 'REQUEST');
  } catch (error) {
    logError(error instanceof Error ? error.message : 'booking mail failed');
  }
  await changed(row.id);
  return { ok: true, already: false, row: findEstimate(row.id) || latest };
}

export async function approveVisit(ownerId: string, estimateId: string): Promise<FlowResult> {
  return lockEstimate(estimateId, async () => {
    const row = findEstimate(estimateId);
    if (!row || !sameOwner(row, ownerId) || !row.booking) return { ok: false, status: 404, error: 'Visit not found.' };
    return confirmInside(row, ['requested']);
  });
}

export async function acceptProposal(estimateId: string): Promise<FlowResult> {
  return lockEstimate(estimateId, async () => {
    const row = findEstimate(estimateId);
    if (!row?.booking) return { ok: false, status: 404, error: 'This booking link is not available.' };
    return confirmInside(row, ['proposed']);
  });
}

export async function proposeVisit(ownerId: string, estimateId: string, start: number, note: string): Promise<FlowResult> {
  return lockEstimate(estimateId, async () => {
    const row = findEstimate(estimateId);
    if (!row || !sameOwner(row, ownerId) || !row.booking?.token) return { ok: false, status: 404, error: 'Visit not found.' };
    if (row.booking.status !== 'requested' && row.booking.status !== 'proposed') {
      return { ok: false, status: 409, error: 'Suggest a time while the request is still open.' };
    }
    if (!Number.isFinite(start)) return { ok: false, status: 400, error: 'Choose an open time.' };
    const cappedNote = typeof note === 'string' ? note.replace(/\u0000/g, '').trim().slice(0, 500) : '';
    const notes = parseNotes(cappedNote);
    if (!notes.ok) return { ok: false, status: 400, error: notes.error };
    const { schedule, slots } = await slotsForOwner(ownerId, { ignoreEstimateId: row.id });
    const slot = slots.find((item) => item.start === start);
    if (!slot) return { ok: false, status: 400, error: 'That time is not open. Choose another.' };
    const uid = row.booking.icsUid || `visit-${row.booking.token}@jet`;
    const sequence = row.booking.icsSequence || 0;
    try {
      await holdSlot({
        ownerId,
        estimateId: row.id,
        startMs: slot.start,
        endMs: slot.end,
        blockedEndMs: slot.end + schedule.bufferMinutes * 60_000,
        uid,
        sequence,
        status: 'proposed' satisfies HoldStatus,
      });
    } catch (error) {
      if (error instanceof SlotTaken || /unique|duplicate key/i.test(error instanceof Error ? error.message : '')) {
        return { ok: false, status: 409, error: 'That time was just taken. Pick another.' };
      }
      throw error;
    }
    const now = new Date().toISOString();
    const stamped = await withVisitClock(ownerId, {
      ...row.booking,
      status: 'proposed',
      date: slot.day || dayInZone(slot.start, schedule.timezone),
      window: '',
      cancelledAt: null,
      icsUid: uid,
      icsSequence: sequence,
      proposal: {
        startAt: new Date(slot.start).toISOString(),
        endAt: new Date(slot.end).toISOString(),
        note: notes.notes,
        proposedAt: now,
      },
    }, { start: slot.start, end: slot.end });
    const saved = await saveHeldBooking(row.id, stamped, { email: '', phone: '' });
    if (!saved) {
      await releaseEstimate(row.id);
      return { ok: false, status: 404, error: 'Visit not found.' };
    }
    const business = customerBusiness(ownerId, row.trade);
    const url = customerBookingUrl(ownerId, row.trade, stamped.token);
    const when = slotLabel(slot.start, slot.end, schedule.timezone);
    await sendCustomerBookingMail({
      ownerId,
      to: customerTo(row),
      businessName: business,
      notice: buildSuggestionMail({
        customerName: row.customerName,
        businessName: business,
        when,
        acceptLabel: `Accept ${clockOnly(slot.start, schedule.timezone)}`,
        note: notes.notes,
        bookingUrl: url,
      }),
    });
    return { ok: true, already: false, row: findEstimate(row.id) || saved };
  });
}

export async function declineVisit(ownerId: string, estimateId: string): Promise<FlowResult> {
  return lockEstimate(estimateId, async () => {
    const row = findEstimate(estimateId);
    if (!row || !sameOwner(row, ownerId) || !row.booking?.token) return { ok: false, status: 404, error: 'Visit not found.' };
    if (row.booking.status !== 'requested' && row.booking.status !== 'proposed') {
      return { ok: false, status: 409, error: 'This visit is not waiting on a time.' };
    }
    const now = new Date().toISOString();
    const released: EstimateBooking = {
      ...row.booking,
      status: 'pending',
      date: '',
      window: '',
      startAt: null,
      endAt: null,
      proposal: null,
      decidedAt: now,
      cancelledAt: null,
      previousStartAt: null,
    };
    const saved = await saveHeldBooking(row.id, released, { email: '', phone: '' });
    await releaseEstimate(row.id);
    if (!saved) return { ok: false, status: 404, error: 'Visit not found.' };
    const business = customerBusiness(ownerId, row.trade);
    await sendCustomerBookingMail({
      ownerId,
      to: customerTo(row),
      businessName: business,
      notice: buildUnavailableMail({
        customerName: row.customerName,
        businessName: business,
        bookingUrl: customerBookingUrl(ownerId, row.trade, row.booking.token),
        cancelled: false,
      }),
    });
    return { ok: true, already: false, row: findEstimate(row.id) || saved };
  });
}
