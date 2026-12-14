import { CALLJET_LANDING_ORIGINS } from './cors';
import { openDatabase } from './db';
import { logError, logInfo, logWarn } from './log';
import { mailboxStatus } from './ownerGmail';
import { accountById, UNASSIGNED_OWNER_ID } from './ownerRegistry';
import { ownerReplyAddress, quoteMailConfigured, sendTransportMail } from './quoteNotifications';
import { dailySendLimit } from './sendBudget';

/**
 * One short email to the owner when a lead is first saved.
 * Failures are logged and never thrown. OWNER_LEAD_ALERTS=off turns it off.
 */

const CLAIM_TABLE = `CREATE TABLE IF NOT EXISTS owner_lead_alerts (
  lead_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  sent_at TEXT NOT NULL
)`;

const CAP_TABLE = `CREATE TABLE IF NOT EXISTS owner_lead_alert_daily (
  owner_id TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, day)
)`;

const claimed = new Set<string>();
let tail: Promise<void> = Promise.resolve();

export function ownerLeadAlertsEnabled(): boolean {
  const raw = (process.env.OWNER_LEAD_ALERTS || '').trim().toLowerCase();
  if (!raw) return true;
  return raw !== 'off' && raw !== '0' && raw !== 'false' && raw !== 'no' && raw !== 'disabled';
}

/** Public owner dashboard. The calljet host is the owner-facing origin. */
export function ownerDashboardLink(): string {
  return `${CALLJET_LANDING_ORIGINS[0]}/dashboard`;
}

type LeadRow = {
  id: string;
  ownerId?: string;
  customerName?: string;
  customerPhone?: string;
  phone?: string;
  customerEmail?: string;
  email?: string;
  trade?: string;
  issueSummary?: string;
  issueTitle?: string;
  frames?: { id: string }[];
  media?: { type?: string }[];
};

function oneLine(value: string, max: number): string {
  const clean = value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max).trim();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function photoCount(row: LeadRow): number {
  const frames = row.frames?.length || 0;
  if (frames > 0) return frames;
  return (row.media || []).filter((item) => item.type === 'image').length;
}

function alertSubject(name: string, trade: string, summary: string): string {
  const who = oneLine(name, 80) || 'New customer';
  const summaryShort = oneLine(summary, 48);
  const tradeShort = oneLine(trade, 40);
  const tailLabel = summaryShort || tradeShort || 'New lead';
  return oneLine(`New lead: ${who} — ${tailLabel}`, 180);
}

function alertBody(input: {
  name: string;
  phone: string;
  email: string;
  trade: string;
  summary: string;
  photos: number;
  dashboard: string;
}): { text: string; html: string } {
  const rows: { label: string; value: string }[] = [
    { label: 'Customer', value: oneLine(input.name, 120) || 'New customer' },
  ];
  if (input.phone) rows.push({ label: 'Phone', value: oneLine(input.phone, 40) });
  if (input.email) rows.push({ label: 'Email', value: oneLine(input.email, 160) });
  if (input.trade) rows.push({ label: 'Trade', value: oneLine(input.trade, 40) });
  if (input.summary) rows.push({ label: 'Summary', value: oneLine(input.summary, 500) });
  rows.push({ label: 'Photos', value: String(input.photos) });
  const text = [
    'New lead',
    '',
    ...rows.map((row) => `${row.label}: ${row.value}`),
    '',
    `Dashboard: ${input.dashboard}`,
  ].join('\n');
  const htmlRows = rows.map((row) => `<p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:14px;"><strong>${escapeHtml(row.label)}:</strong> ${escapeHtml(row.value)}</p>`).join('');
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f6f3ec;color:#1c1a16;font-family:Georgia,serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px 24px;">
    <p style="margin:0 0 12px;font-size:18px;">New lead</p>
    ${htmlRows}
    <p style="margin:20px 0 0;"><a href="${escapeHtml(input.dashboard)}">Open the dashboard</a></p>
    <p style="margin:28px 0 0;color:#6e675c;font-family:Arial,sans-serif;font-size:12px;">Sent with Jet</p>
  </div>
</body></html>`;
  return { text, html };
}

async function reserveAlertSend(ownerId: string, now = new Date()): Promise<boolean> {
  const cap = dailySendLimit();
  const day = now.toISOString().slice(0, 10);
  const db = await openDatabase();
  await db.exec(CAP_TABLE);
  const row = await db.get<{ count: number }>('SELECT count FROM owner_lead_alert_daily WHERE owner_id = ? AND day = ?', [ownerId, day]);
  const count = Number(row?.count || 0);
  if (count >= cap) return false;
  if (!row) {
    await db.run('INSERT INTO owner_lead_alert_daily (owner_id, day, count) VALUES (?, ?, 1)', [ownerId, day]);
    return true;
  }
  const updated = await db.run(
    'UPDATE owner_lead_alert_daily SET count = count + 1 WHERE owner_id = ? AND day = ? AND count < ?',
    [ownerId, day, cap],
  );
  return updated.changes > 0;
}

async function claimLeadAlert(leadId: string, ownerId: string): Promise<boolean> {
  if (claimed.has(leadId)) return false;
  claimed.add(leadId);
  try {
    const db = await openDatabase();
    await db.exec(CLAIM_TABLE);
    const result = await db.run(
      'INSERT INTO owner_lead_alerts (lead_id, owner_id, sent_at) VALUES (?, ?, ?) ON CONFLICT(lead_id) DO NOTHING',
      [leadId, ownerId, new Date().toISOString()],
    );
    return result.changes > 0;
  } catch (error) {
    claimed.delete(leadId);
    throw error;
  } finally {
    claimed.delete(leadId);
  }
}

async function loadLead(leadId: string): Promise<LeadRow | undefined> {
  const mod = await import('./dashboardEstimates');
  return mod.findEstimate(leadId);
}

/** Sends at most one alert for this lead. Resolves even when mail fails. */
export async function deliverOwnerLeadAlert(leadId: string): Promise<'sent' | 'skipped' | 'failed'> {
  try {
    if (!ownerLeadAlertsEnabled()) return 'skipped';
    const row = await loadLead(leadId);
    if (!row) return 'skipped';
    const ownerId = (row.ownerId || '').trim().toLowerCase();
    if (!ownerId || ownerId === UNASSIGNED_OWNER_ID) return 'skipped';
    const ownerEmail = ownerReplyAddress(ownerId);
    if (!ownerEmail) return 'skipped';
    const mailbox = await mailboxStatus(ownerId);
    if (!quoteMailConfigured() && mailbox.status !== 'connected') return 'skipped';
    const allowed = await reserveAlertSend(ownerId);
    if (!allowed) {
      logWarn(`owner lead alert cap reached for ${ownerId}`);
      return 'skipped';
    }
    const owned = await claimLeadAlert(row.id, ownerId);
    if (!owned) return 'skipped';
    const name = row.customerName || '';
    const phone = row.customerPhone || row.phone || '';
    const email = row.customerEmail || row.email || '';
    const trade = row.trade || '';
    const summary = row.issueSummary || row.issueTitle || '';
    const dashboard = ownerDashboardLink();
    const built = alertBody({ name, phone, email, trade, summary, photos: photoCount(row), dashboard });
    const channel = await sendTransportMail(ownerEmail, {
      subject: alertSubject(name, trade, summary),
      text: built.text,
      html: built.html,
      fromName: 'Jet',
      businessName: accountById(ownerId)?.ownerName || 'Jet',
      ownerId,
    });
    if (channel.status === 'failed') {
      logError(`owner lead alert failed ${row.id}`);
      return 'failed';
    }
    logInfo(`owner lead alert ${row.id} ${channel.status}`);
    return channel.status === 'sent' ? 'sent' : 'skipped';
  } catch (error) {
    logError(error instanceof Error ? `owner lead alert failed ${leadId}` : 'owner lead alert failed');
    return 'failed';
  }
}

/** Fire-and-forget. Lead creation must not wait on this. */
export function queueOwnerLeadAlert(leadId: string): void {
  if (!ownerLeadAlertsEnabled()) return;
  const safe = leadId.trim();
  if (!safe) return;
  tail = tail.then(() => Promise.resolve().then(() => deliverOwnerLeadAlert(safe))).then(() => undefined, () => {
    logError(`owner lead alert failed ${safe}`);
  });
}

/** Tests wait until queued alerts have settled. */
export function flushOwnerLeadAlerts(): Promise<void> {
  return tail;
}
