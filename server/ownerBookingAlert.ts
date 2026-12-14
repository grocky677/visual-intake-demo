import { ownerDashboardLink } from './ownerLeadAlert';
import { openDatabase } from './db';
import { logError, logInfo, logWarn } from './log';
import { mailboxStatus } from './ownerGmail';
import { accountById, UNASSIGNED_OWNER_ID } from './ownerRegistry';
import { emailFromName, ownerReplyAddress, sendTransportMail } from './quoteNotifications';
import { reserveOwnerSend } from './sendBudget';
import { buildOwnerHoldReminder, buildOwnerRequestAlert, compactWhen, quoteLabel } from './bookingMail';
import { loadSchedule } from './ownerSchedule';

/**
 * One email to the owner when a customer asks for a time.
 * Failures are logged and never thrown. OWNER_BOOKING_ALERTS=off turns it off.
 * Connected Gmail sends it. Otherwise the Jet sender is used.
 */

const CLAIM_TABLE = `CREATE TABLE IF NOT EXISTS owner_booking_alerts (
  request_key TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  sent_at TEXT NOT NULL
)`;

export function ownerBookingAlertsEnabled(): boolean {
  const raw = (process.env.OWNER_BOOKING_ALERTS || '').trim().toLowerCase();
  if (!raw) return true;
  return raw !== 'off' && raw !== '0' && raw !== 'false' && raw !== 'no' && raw !== 'disabled';
}

/** Signed-in dashboard deep link. There is no one-tap approve link. */
export function bookingReviewLink(estimateId: string): string {
  return `${ownerDashboardLink()}#/bookings?request=${encodeURIComponent(estimateId)}`;
}

export const GMAIL_ALERT_HINT = 'Connect Gmail to get these by email';

async function claimRequest(key: string, ownerId: string): Promise<boolean> {
  const db = await openDatabase();
  await db.exec(CLAIM_TABLE);
  const result = await db.run(
    'INSERT INTO owner_booking_alerts (request_key, owner_id, sent_at) VALUES (?, ?, ?) ON CONFLICT(request_key) DO NOTHING',
    [key, ownerId, new Date().toISOString()],
  );
  return result.changes > 0;
}

async function loadLead(estimateId: string) {
  const mod = await import('./dashboardEstimates');
  return mod.findEstimate(estimateId);
}

/** Sends at most one alert for this requestedAt. Resolves even when mail fails. */
export async function deliverOwnerBookingAlert(estimateId: string): Promise<'sent' | 'skipped' | 'failed'> {
  try {
    if (!ownerBookingAlertsEnabled()) return 'skipped';
    const row = await loadLead(estimateId);
    if (!row?.booking || row.booking.status !== 'requested') return 'skipped';
    const ownerId = (row.ownerId || '').trim().toLowerCase();
    if (!ownerId || ownerId === UNASSIGNED_OWNER_ID) return 'skipped';
    const ownerEmail = ownerReplyAddress(ownerId);
    if (!ownerEmail) return 'skipped';
    const requestedAt = row.booking.requestedAt || '';
    if (!requestedAt) return 'skipped';
    const owned = await claimRequest(`${row.id}:${requestedAt}`, ownerId);
    if (!owned) return 'skipped';
    const allowed = await reserveOwnerSend(ownerId);
    if (!allowed) {
      logWarn(`owner booking alert cap reached for ${ownerId}`);
      return 'skipped';
    }
    const schedule = await loadSchedule(ownerId);
    const start = row.booking.startAt ? Date.parse(row.booking.startAt) : NaN;
    const when = Number.isFinite(start) ? compactWhen(start, schedule.timezone) : '';
    const built = buildOwnerRequestAlert({
      name: row.customerName || 'Customer',
      job: row.issueTitle || row.issueSummary || '',
      address: row.address || '',
      phone: row.customerPhone || row.phone || '',
      when,
      quote: quoteLabel(Number(row.total) || 0),
      reviewUrl: bookingReviewLink(row.id),
      reschedule: Boolean(row.booking.previousStartAt),
    });
    const business = accountById(ownerId)?.ownerName || 'Jet';
    const replyTo = ownerEmail;
    const channel = await sendTransportMail(ownerEmail, {
      subject: built.subject,
      text: built.text,
      html: built.html,
      fromName: emailFromName(business),
      businessName: business,
      ownerId,
      replyTo,
    });
    if (channel.status === 'failed') {
      logError(`owner booking alert failed ${row.id}`);
      return 'failed';
    }
    const box = await mailboxStatus(ownerId);
    logInfo(`owner booking alert ${row.id} ${channel.status} via ${box.status === 'connected' ? 'gmail' : 'jet sender'}`);
    return channel.status === 'sent' ? 'sent' : 'skipped';
  } catch (error) {
    logError(error instanceof Error ? `owner booking alert failed ${estimateId}` : 'owner booking alert failed');
    return 'failed';
  }
}

/** Reminder that a hold is still open. Separate from the one-per-request claim. */
export async function deliverOwnerHoldReminder(estimateId: string, when: string): Promise<'sent' | 'skipped' | 'failed'> {
  try {
    if (!ownerBookingAlertsEnabled()) return 'skipped';
    const row = await loadLead(estimateId);
    if (!row) return 'skipped';
    const ownerId = (row.ownerId || '').trim().toLowerCase();
    if (!ownerId || ownerId === UNASSIGNED_OWNER_ID) return 'skipped';
    const ownerEmail = ownerReplyAddress(ownerId);
    if (!ownerEmail) return 'skipped';
    const allowed = await reserveOwnerSend(ownerId);
    if (!allowed) {
      logWarn(`owner booking reminder cap reached for ${ownerId}`);
      return 'skipped';
    }
    const built = buildOwnerHoldReminder({
      name: row.customerName || 'Customer',
      when,
      reviewUrl: bookingReviewLink(row.id),
    });
    const business = accountById(ownerId)?.ownerName || 'Jet';
    const channel = await sendTransportMail(ownerEmail, {
      subject: built.subject,
      text: built.text,
      html: built.html,
      fromName: emailFromName(business),
      businessName: business,
      ownerId,
      replyTo: ownerEmail,
    });
    if (channel.status === 'failed') {
      logError(`owner booking reminder failed ${row.id}`);
      return 'failed';
    }
    return channel.status === 'sent' ? 'sent' : 'skipped';
  } catch (error) {
    logError(error instanceof Error ? `owner booking reminder failed ${estimateId}` : 'owner booking reminder failed');
    return 'failed';
  }
}
