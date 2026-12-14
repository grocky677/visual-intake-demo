import type { EstimateBooking } from '../shared/booking';
import { buildInvite, googleCalendarUrl } from '../shared/ics';
import { dayInZone, slotLabel, windowRange } from '../shared/schedule';
import { bookingPageUrl, businessNameFor, customerFirstName } from './bookingLink';
import type { StoredEstimate } from './dashboardEstimates';
import { mailboxStatus } from './ownerGmail';
import { loadSchedule } from './ownerSchedule';
import { envelopeAddress, ownerReplyAddress, sendBookingConfirmationNotice, type QuoteNotification } from './quoteNotifications';

export async function organizerEmail(ownerId: string): Promise<string> {
  const box = await mailboxStatus(ownerId);
  if (box.status === 'connected' && box.address) return box.address;
  return ownerReplyAddress(ownerId) || envelopeAddress() || 'notifications@jet';
}

export async function withVisitClock(ownerId: string, booking: EstimateBooking, exact?: { start: number; end: number }): Promise<EstimateBooking> {
  const schedule = await loadSchedule(ownerId);
  let start = exact?.start ?? NaN;
  let end = exact?.end ?? NaN;
  if (!Number.isFinite(start)) {
    const parsedStart = booking.startAt ? Date.parse(booking.startAt) : NaN;
    const parsedEnd = booking.endAt ? Date.parse(booking.endAt) : NaN;
    if (Number.isFinite(parsedStart) && Number.isFinite(parsedEnd)) {
      start = parsedStart;
      end = parsedEnd;
    }
  }
  if (!Number.isFinite(start) && booking.date && booking.window) {
    const range = windowRange(booking.date, booking.window, schedule.timezone);
    if (range) {
      start = range.start;
      end = range.end;
    }
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { ...booking, icsUid: booking.icsUid || `visit-${booking.token}@jet` };
  }
  return {
    ...booking,
    date: booking.date || dayInZone(start, schedule.timezone),
    startAt: new Date(start).toISOString(),
    endAt: new Date(end).toISOString(),
    icsUid: booking.icsUid || `visit-${booking.token}@jet`,
    icsSequence: booking.icsSequence || 0,
  };
}

export async function sendVisitNotice(row: StoredEstimate, booking: EstimateBooking, method: 'REQUEST' | 'CANCEL'): Promise<QuoteNotification> {
  const schedule = await loadSchedule(row.ownerId || '');
  const business = businessNameFor(row.ownerId || '', row.trade);
  const start = booking.startAt ? Date.parse(booking.startAt) : NaN;
  const end = booking.endAt ? Date.parse(booking.endAt) : NaN;
  const url = bookingPageUrl(row.ownerId || '', row.trade, booking.token);
  const timeLabel = Number.isFinite(start) && Number.isFinite(end) ? slotLabel(start, end, schedule.timezone) : '';
  let ics = '';
  let googleUrl = '';
  if (Number.isFinite(start) && Number.isFinite(end)) {
    const organizer = await organizerEmail(row.ownerId || '');
    const customer = (row.customerEmail || row.email || '').trim();
    const summary = method === 'CANCEL' ? `Cancelled visit with ${business}` : `Visit with ${business}`;
    const description = `${summary}\n${url}`;
    if (customer && organizer) {
      ics = buildInvite({
        uid: booking.icsUid || `visit-${booking.token}@jet`,
        sequence: booking.icsSequence || 0,
        method,
        start,
        end,
        summary,
        description,
        organizerEmail: organizer,
        organizerName: business,
        attendeeEmail: customer,
        attendeeName: customerFirstName(row.customerName) || 'Customer',
      });
    }
    googleUrl = googleCalendarUrl({ title: summary, start, end, details: description });
  }
  return sendBookingConfirmationNotice({
    to: row.customerEmail || row.email || '',
    businessName: business,
    customerName: customerFirstName(row.customerName),
    approvedAmount: row.total,
    equipment: row.equipment,
    headline: row.issueTitle,
    summary: row.issueSummary,
    bookingUrl: url,
    date: booking.date,
    window: booking.window,
    notes: booking.notes,
    ownerId: row.ownerId,
    ...(timeLabel ? { timeLabel } : {}),
    ...(googleUrl ? { googleUrl } : {}),
    ...(ics ? { ics, icsMethod: method } : {}),
  });
}
