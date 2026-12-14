import type { EstimateBooking } from '../shared/booking';
import { releaseEstimate, lockEstimate } from './appointments';
import {
  buildHoldReleasedMail,
  compactWhen,
  customerBookingUrl,
  customerBusiness,
  sendCustomerBookingMail,
} from './bookingMail';
import { logError } from './log';
import { ensureOwnerTables } from './ownerTables';
import { deliverOwnerHoldReminder } from './ownerBookingAlert';
import { loadSchedule } from './ownerSchedule';

/** Owner reminder, then the slot is released. */
export const HOLD_REMINDER_HOURS = 4;
export const HOLD_EXPIRY_HOURS = 24;

const HOUR = 60 * 60 * 1000;

const NOTICE_TABLE = `CREATE TABLE IF NOT EXISTS booking_hold_notices (
  notice_key TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
)`;

type HoldRow = { estimate_id: string; status: string };

function holdStarted(booking: EstimateBooking): number {
  const raw = booking.status === 'proposed' ? booking.proposal?.proposedAt : booking.requestedAt;
  const parsed = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(parsed) ? parsed : NaN;
}

async function claimNotice(key: string): Promise<boolean> {
  const db = await ensureOwnerTables();
  await db.exec(NOTICE_TABLE);
  const result = await db.run(
    'INSERT INTO booking_hold_notices (notice_key, sent_at) VALUES (?, ?) ON CONFLICT(notice_key) DO NOTHING',
    [key, new Date().toISOString()],
  );
  return result.changes > 0;
}

async function releaseHold(estimateId: string, booking: EstimateBooking): Promise<void> {
  const mod = await import('./dashboardEstimates');
  const existing = mod.findEstimate(estimateId);
  if (!existing) return;
  const now = new Date().toISOString();
  await mod.saveHeldBooking(estimateId, {
    ...booking,
    status: 'pending',
    date: '',
    window: '',
    startAt: null,
    endAt: null,
    proposal: null,
    decidedAt: now,
    cancelledAt: null,
    previousStartAt: null,
  }, { email: '', phone: '' });
  await releaseEstimate(estimateId);
}

/** Reminds the owner at 4 hours and releases the hold at 24 hours. */
export async function processBookingHolds(now = Date.now()): Promise<{ reminded: number; released: number }> {
  const result = { reminded: 0, released: 0 };
  try {
    const db = await ensureOwnerTables();
    const rows = await db.all<HoldRow>(
      `SELECT estimate_id, status FROM appointments WHERE status IN ('requested', 'proposed')`,
    );
    const mod = await import('./dashboardEstimates');
    for (const item of rows) {
      try {
        await lockEstimate(item.estimate_id, async () => {
          const row = mod.findEstimate(item.estimate_id);
          const booking = row?.booking;
          // The scan is a snapshot. Approve, accept, or reschedule can finish
          // while an earlier row is awaiting mail. Releasing here would cancel
          // that booked appointment and open the time for someone else.
          if (row && !mod.isInactiveEstimate(row) && booking?.status === 'booked') return;
          if (!row || mod.isInactiveEstimate(row) || !booking || (booking.status !== 'requested' && booking.status !== 'proposed')) {
            await releaseEstimate(item.estimate_id);
            return;
          }
          const started = holdStarted(booking);
          if (!Number.isFinite(started)) return;
          const age = now - started;
          if (age >= HOLD_EXPIRY_HOURS * HOUR) {
            const key = `${row.id}:expire:${started}`;
            const won = await claimNotice(key);
            await releaseHold(row.id, booking);
            result.released += 1;
            if (!won) return;
            const ownerId = row.ownerId || '';
            const business = customerBusiness(ownerId, row.trade);
            const url = booking.token ? customerBookingUrl(ownerId, row.trade, booking.token) : '';
            await sendCustomerBookingMail({
              ownerId,
              to: row.customerEmail || row.email || '',
              businessName: business,
              notice: buildHoldReleasedMail({ customerName: row.customerName, businessName: business, bookingUrl: url }),
            });
            return;
          }
          if (age >= HOLD_REMINDER_HOURS * HOUR) {
            const won = await claimNotice(`${row.id}:remind:${started}`);
            if (!won) return;
            const schedule = await loadSchedule(row.ownerId || '');
            const start = booking.startAt ? Date.parse(booking.startAt) : NaN;
            const when = Number.isFinite(start) ? compactWhen(start, schedule.timezone) : '';
            const sent = await deliverOwnerHoldReminder(row.id, when);
            if (sent === 'sent') result.reminded += 1;
          }
        });
      } catch (error) {
        logError(error instanceof Error ? error.message : 'booking hold check failed');
      }
    }
  } catch (error) {
    logError(error instanceof Error ? error.message : 'booking hold worker failed');
  }
  return result;
}
