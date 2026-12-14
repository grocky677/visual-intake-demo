import { createHash, randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { bookingPageUrl, businessNameFor, customerFirstName } from './bookingLink';
import { findEstimate } from './dashboardEstimates';
import { logError, logInfo } from './log';
import { emailFromUnsubscribeToken, unsubscribeToken } from './marketingMail';
import { ensureOwnerTables } from './ownerTables';
import { loadSchedule } from './ownerSchedule';
import { slotLabel } from '../shared/schedule';
import { normalizeOwnerId } from '../shared/ownerId';
import { ownerReplyAddress, sendTransportMail } from './quoteNotifications';
import { reserveOwnerSend } from './sendBudget';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

type JobRow = {
  id: string;
  owner_id: string;
  estimate_id: string;
  kind: string;
  run_at: number;
  status: string;
  attempts: number;
};

type FollowupSender = (input: { to: string; subject: string; text: string; html: string; ownerId: string; fromName: string }) => Promise<'sent' | 'skipped' | 'failed'>;

let customSender: FollowupSender | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

export function setFollowupSender(next: FollowupSender | null): void {
  customSender = next;
}

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

function publicBase(): string {
  return (process.env.PUBLIC_BASE_URL || 'https://visual-intake-demo.onrender.com').replace(/\/$/, '');
}

export function followupUnsubscribeUrl(email: string): string {
  return `${publicBase()}/api/followups/unsubscribe/${unsubscribeToken(email)}`;
}

export async function isFollowupSuppressed(email: string): Promise<boolean> {
  const db = await ensureOwnerTables();
  const row = await db.get<{ email_hash: string }>('SELECT email_hash FROM followup_suppressions WHERE email_hash = ?', [emailHash(email)]);
  return Boolean(row);
}

export async function suppressFollowups(email: string): Promise<void> {
  const db = await ensureOwnerTables();
  await db.run(
    `INSERT INTO followup_suppressions (email_hash, at) VALUES (?, ?) ON CONFLICT(email_hash) DO NOTHING`,
    [emailHash(email), new Date().toISOString()],
  );
}

async function insertJob(ownerId: string, estimateId: string, kind: string, runAt: number, key: string): Promise<void> {
  const db = await ensureOwnerTables();
  await db.run(
    `INSERT INTO followup_jobs (
      id, owner_id, estimate_id, kind, run_at, status, idempotency_key, claim_token, locked_until, attempts, created_at
    ) VALUES (?, ?, ?, ?, ?, 'pending', ?, '', 0, 0, ?)
    ON CONFLICT(idempotency_key) DO NOTHING`,
    [randomUUID(), ownerId, estimateId, kind, runAt, key, new Date().toISOString()],
  );
}

async function cancelKinds(estimateId: string, kinds: string[]): Promise<void> {
  if (!kinds.length) return;
  const db = await ensureOwnerTables();
  const marks = kinds.map(() => '?').join(', ');
  await db.run(
    `UPDATE followup_jobs SET status = 'cancelled' WHERE estimate_id = ? AND kind IN (${marks}) AND status IN ('pending', 'claimed')`,
    [estimateId, ...kinds],
  );
}

export async function scheduleQuoteFollowups(estimateId: string): Promise<void> {
  try {
    const row = findEstimate(estimateId);
    if (!row?.notifiedAt) return;
    if (row.booking?.status === 'booked' || row.booking?.status === 'requested' || row.booking?.status === 'proposed') return;
    const ownerId = normalizeOwnerId(row.ownerId);
    const schedule = await loadSchedule(ownerId);
    if (!schedule.quoteFollowups) return;
    const anchor = Date.parse(row.notifiedAt);
    const from = Number.isFinite(anchor) ? anchor : Date.now();
    await insertJob(ownerId, row.id, 'quote_24h', from + DAY, `${row.id}:quote_24h:${row.notifiedAt}`);
    await insertJob(ownerId, row.id, 'quote_72h', from + 3 * DAY, `${row.id}:quote_72h:${row.notifiedAt}`);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'quote follow-up schedule failed');
  }
}

export async function onBookingChanged(estimateId: string): Promise<void> {
  try {
    const row = findEstimate(estimateId);
    if (!row) return;
    if (row.deletedAt || row.archivedAt) {
      await cancelKinds(row.id, ['quote_24h', 'quote_72h', 'appointment_24h']);
      return;
    }
    const ownerId = normalizeOwnerId(row.ownerId);
    const status = row.booking?.status;
    if (status === 'requested' || status === 'proposed') {
      await cancelKinds(row.id, ['quote_24h', 'quote_72h', 'appointment_24h']);
      return;
    }
    if (status !== 'booked') {
      await cancelKinds(row.id, ['appointment_24h']);
      return;
    }
    await cancelKinds(row.id, ['quote_24h', 'quote_72h', 'appointment_24h']);
    const start = row.booking?.startAt ? Date.parse(row.booking.startAt) : NaN;
    if (!Number.isFinite(start)) return;
    const schedule = await loadSchedule(ownerId);
    if (!schedule.appointmentReminders) return;
    const lead = start - Date.now();
    if (lead < 2 * HOUR) return;
    const runAt = lead >= DAY ? start - DAY : Date.now() + 60_000;
    await insertJob(ownerId, row.id, 'appointment_24h', runAt, `${row.id}:appointment_24h:${start}`);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'appointment reminder schedule failed');
  }
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function messageFor(kind: string, input: { name: string; business: string; url: string; when: string; unsubscribe: string }): { subject: string; text: string; html: string } {
  const hello = input.name ? `Hello ${input.name},` : 'Hello,';
  const quote = kind === 'quote_24h' || kind === 'quote_72h';
  const subject = quote ? `Still want to book with ${input.business}?` : `Reminder: your visit with ${input.business}`;
  const line = quote
    ? `Your quote from ${input.business} is still open. You can book a time here:`
    : `Your visit with ${input.business} is coming up${input.when ? `: ${input.when}` : ''}.`;
  const text = [hello, '', line, input.url, '', `Unsubscribe: ${input.unsubscribe}`, '', 'Jet'].join('\n');
  const html = `<p>${escapeHtml(hello)}</p><p>${escapeHtml(line)}</p><p><a href="${escapeHtml(input.url)}">${escapeHtml(input.url)}</a></p><p><a href="${escapeHtml(input.unsubscribe)}">Unsubscribe</a></p><p>Jet</p>`;
  return { subject, text, html };
}

async function defaultSend(input: { to: string; subject: string; text: string; html: string; ownerId: string; fromName: string }): Promise<'sent' | 'skipped' | 'failed'> {
  const allowed = await reserveOwnerSend(input.ownerId);
  if (!allowed) return 'skipped';
  const replyTo = ownerReplyAddress(input.ownerId);
  const channel = await sendTransportMail(input.to, {
    subject: input.subject,
    text: input.text,
    html: input.html,
    fromName: input.fromName,
    ownerId: input.ownerId,
    ...(replyTo ? { replyTo } : {}),
  });
  if (channel.status === 'sent') return 'sent';
  if (channel.status === 'failed') return 'failed';
  return 'skipped';
}

async function finish(id: string, status: string, attempts: number, runAt?: number): Promise<void> {
  const db = await ensureOwnerTables();
  if (runAt !== undefined) {
    await db.run(`UPDATE followup_jobs SET status = ?, attempts = ?, run_at = ?, claim_token = '', locked_until = 0 WHERE id = ?`, [status, attempts, runAt, id]);
    return;
  }
  await db.run(`UPDATE followup_jobs SET status = ?, attempts = ?, claim_token = '', locked_until = 0 WHERE id = ?`, [status, attempts, id]);
}

async function runJob(job: JobRow): Promise<void> {
  const row = findEstimate(job.estimate_id);
  const attempts = Number(job.attempts) + 1;
  if (!row || row.deletedAt || row.archivedAt) {
    await finish(job.id, 'skipped', attempts);
    return;
  }
  const schedule = await loadSchedule(job.owner_id);
  const quoteJob = job.kind === 'quote_24h' || job.kind === 'quote_72h';
  if (quoteJob && !schedule.quoteFollowups) {
    await finish(job.id, 'cancelled', attempts);
    return;
  }
  if (job.kind === 'appointment_24h' && !schedule.appointmentReminders) {
    await finish(job.id, 'cancelled', attempts);
    return;
  }
  if (quoteJob && (row.booking?.status === 'booked' || row.booking?.status === 'requested' || row.booking?.status === 'proposed')) {
    await finish(job.id, 'skipped', attempts);
    return;
  }
  if (job.kind === 'appointment_24h' && row.booking?.status !== 'booked') {
    await finish(job.id, 'skipped', attempts);
    return;
  }
  const to = (row.customerEmail || row.email || '').trim().toLowerCase();
  if (!to) {
    await finish(job.id, 'skipped', attempts);
    return;
  }
  if (await isFollowupSuppressed(to)) {
    await finish(job.id, 'skipped', attempts);
    return;
  }
  const start = row.booking?.startAt ? Date.parse(row.booking.startAt) : NaN;
  const end = row.booking?.endAt ? Date.parse(row.booking.endAt) : NaN;
  const when = Number.isFinite(start) && Number.isFinite(end) ? slotLabel(start, end, schedule.timezone) : '';
  const business = businessNameFor(job.owner_id, row.trade);
  const built = messageFor(job.kind, {
    name: customerFirstName(row.customerName),
    business,
    url: row.booking?.token ? bookingPageUrl(job.owner_id, row.trade, row.booking.token) : '',
    when,
    unsubscribe: followupUnsubscribeUrl(to),
  });
  try {
    const result = await (customSender || defaultSend)({
      to,
      subject: built.subject,
      text: built.text,
      html: built.html,
      ownerId: job.owner_id,
      fromName: business,
    });
    if (result === 'sent') {
      await finish(job.id, 'done', attempts);
      logInfo(`follow-up ${job.kind} sent for ${job.estimate_id}`);
      return;
    }
    if (result === 'skipped' && attempts < 4) {
      await finish(job.id, 'pending', attempts, Date.now() + 6 * HOUR);
      return;
    }
    await finish(job.id, result === 'failed' && attempts < 3 ? 'pending' : 'skipped', attempts, result === 'failed' && attempts < 3 ? Date.now() + 15 * 60_000 : undefined);
  } catch (error) {
    logError(error instanceof Error ? error.message : 'follow-up send failed');
    await finish(job.id, attempts < 3 ? 'pending' : 'skipped', attempts, attempts < 3 ? Date.now() + 15 * 60_000 : undefined);
  }
}

/** Claims due jobs one at a time so two processes cannot send the same follow-up. */
export async function processFollowups(now = Date.now()): Promise<number> {
  const db = await ensureOwnerTables();
  await db.run(
    `UPDATE followup_jobs SET status = 'pending', claim_token = '', locked_until = 0 WHERE status = 'claimed' AND locked_until > 0 AND locked_until < ?`,
    [now],
  );
  let done = 0;
  for (let i = 0; i < 20; i += 1) {
    const due = await db.all<{ id: string }>(
      `SELECT id FROM followup_jobs WHERE status = 'pending' AND run_at <= ? ORDER BY run_at ASC LIMIT 5`,
      [now],
    );
    if (!due.length) break;
    let claimed: JobRow | undefined;
    const token = randomUUID();
    for (const candidate of due) {
      const updated = await db.run(
        `UPDATE followup_jobs SET status = 'claimed', claim_token = ?, locked_until = ? WHERE id = ? AND status = 'pending'`,
        [token, now + 5 * 60_000, candidate.id],
      );
      if (updated.changes < 1) continue;
      claimed = await db.get<JobRow>(
        `SELECT id, owner_id, estimate_id, kind, run_at, status, attempts FROM followup_jobs WHERE id = ? AND claim_token = ?`,
        [candidate.id, token],
      );
      if (claimed) break;
    }
    if (!claimed) break;
    await runJob(claimed);
    done += 1;
  }
  return done;
}

export function startFollowupWorker(): () => void {
  if (timer) return () => stopFollowupWorker();
  const tick = () => {
    void processFollowups().catch((error) => logError(error instanceof Error ? error.message : 'follow-up worker failed'));
    void import('./bookingHolds').then((mod) => mod.processBookingHolds()).catch((error) => {
      logError(error instanceof Error ? error.message : 'booking hold worker failed');
    });
  };
  timer = setInterval(tick, 30_000);
  timer.unref();
  tick();
  return () => stopFollowupWorker();
}

export function stopFollowupWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

function page(message: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Jet</title></head><body><p>${message}</p></body></html>`;
}

export function mountFollowups(app: Express): void {
  app.get('/api/followups/unsubscribe/:token', async (req: Request, res: Response) => {
    const email = emailFromUnsubscribeToken(req.params.token);
    if (!email) {
      res.status(400).type('html').send(page('This unsubscribe link is not valid.'));
      return;
    }
    await suppressFollowups(email);
    logInfo('follow-up unsubscribe');
    res.type('html').send(page('You will not get more follow-up email from Jet. A booking confirmation you already asked for is not affected.'));
  });
  app.post('/api/followups/unsubscribe/:token', async (req: Request, res: Response) => {
    const email = emailFromUnsubscribeToken(req.params.token);
    if (!email) {
      res.status(400).json({ error: 'This unsubscribe link is not valid.' });
      return;
    }
    await suppressFollowups(email);
    res.json({ ok: true });
  });
}

export async function followupJobCount(estimateId: string): Promise<number> {
  const db = await ensureOwnerTables();
  const row = await db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM followup_jobs WHERE estimate_id = ?`,
    [estimateId],
  );
  return Number(row?.count || 0);
}
