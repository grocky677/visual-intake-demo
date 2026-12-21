import { randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { bookingWindowLabel } from '../shared/booking';
import type { EstimateNotification, NoticeChannel, NoticeChannelStatus } from '../shared/booking';
import { formatVisitDate } from './bookingLink';
import { logError, logInfo, logWarn } from './log';
import { accountById, UNASSIGNED_OWNER_ID } from './ownerRegistry';
import { reserveOwnerSend } from './sendBudget';

/**
 * Customer email and SMS sent when an owner approves a quote from the dashboard.
 * The owner AI agent does not import this module and never calls it.
 */

export type { NoticeChannel, NoticeChannelStatus };

/** One entry in estimate.notifications: an email channel and an SMS channel, each with a status. */
export type QuoteNotification = EstimateNotification;

export type ApprovalNoticeInput = {
  businessName: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  total: number;
  quoteLow: number | null;
  quoteHigh: number | null;
  equipment: string;
  summary: string;
  /** When set, the email is the branded "Book your visit" message and the SMS carries the link. */
  bookingUrl?: string;
  headline?: string;
  /** SMS is sent only when the lead recorded text consent and the number is not opted out. */
  allowSms?: boolean;
  /** Dashboard owner id. Reply-To is that owner's email when one is configured. */
  ownerId?: string;
};

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

let fetcher: Fetcher = (url, init) => fetch(url, init);

/** Test hook. Pass null to restore global fetch. */
export function setQuoteNotificationFetcher(next: Fetcher | null): void {
  fetcher = next || ((url, init) => fetch(url, init));
}

export function normalizeUsE164(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\+[1-9]\d{7,14}$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

function usd(amount: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(amount);
}

export function approvalAmountLabel(input: Pick<ApprovalNoticeInput, 'total' | 'quoteLow' | 'quoteHigh'>): string {
  const low = input.quoteLow;
  const high = input.quoteHigh;
  if (typeof low === 'number' && typeof high === 'number' && low > 0 && high > low) return `${usd(low)} – ${usd(high)}`;
  if (typeof high === 'number' && typeof low === 'number' && low > 0 && high === low) return usd(low);
  if (input.total > 0) return usd(input.total);
  return '';
}

export function buildApprovalCopy(input: ApprovalNoticeInput): { subject: string; message: string } {
  const business = input.businessName.trim() || 'Your service company';
  const customer = input.customerName.trim();
  const amount = approvalAmountLabel(input);
  const equipment = input.equipment.trim();
  const summary = input.summary.replace(/\s+/g, ' ').trim();
  const lines = [
    'Your quote is approved.',
    '',
    customer ? `Hello ${customer},` : 'Hello,',
    '',
    `${business} has approved your quote.`,
    '',
    'Quote status: Your quote is approved.',
  ];
  if (amount) lines.push(`Approved amount: ${amount}.`);
  if (equipment) lines.push(`Equipment: ${equipment}.`);
  if (summary) lines.push(`Summary: ${summary}`);
  lines.push('', `Next step: contact ${business} to schedule the visit. A coordinator will confirm a time with you.`);
  return {
    subject: `Your quote from ${business} is approved`,
    message: lines.join('\n'),
  };
}

function newId(): string {
  return `ntf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max);
}

function twilioReady(): { sid: string; token: string; from: string; messagingServiceSid: string } | null {
  const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
  const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
  const from = (process.env.TWILIO_FROM_NUMBER || '').trim();
  const messagingServiceSid = (process.env.TWILIO_MESSAGING_SERVICE_SID || '').trim();
  if (!sid || !token || (!from && !messagingServiceSid)) return null;
  return { sid, token, from, messagingServiceSid };
}

type MailTransport =
  | { kind: 'resend'; key: string; from: string }
  | { kind: 'sendgrid'; key: string; from: string }
  | { kind: 'smtp'; host: string; port: number; user: string; pass: string; from: string; secure: boolean }
  | null;

function mailFrom(...keys: string[]): string {
  for (const key of keys) {
    const value = (process.env[key] || '').trim();
    if (value) return value;
  }
  return '';
}

/** The bare address from "Name <a@b.c>" or "a@b.c". SMTP MAIL FROM must never carry a display name. */
export function bareAddress(raw: string): string {
  const angled = /<([^<>\s]+)>/.exec(raw);
  const bare = angled?.[1] || raw;
  const match = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(bare);
  return match ? match[0] : '';
}

function mailTransport(): MailTransport {
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    const from = bareAddress(mailFrom('RESEND_FROM', 'EMAIL_FROM', 'SMTP_FROM'));
    return from ? { kind: 'resend', key: resendKey, from } : null;
  }
  const sendgridKey = (process.env.SENDGRID_API_KEY || '').trim();
  if (sendgridKey) {
    const from = bareAddress(mailFrom('SENDGRID_FROM', 'EMAIL_FROM', 'SMTP_FROM'));
    return from ? { kind: 'sendgrid', key: sendgridKey, from } : null;
  }
  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const host = (process.env.SMTP_HOST || '').trim();
  if (host) {
    const port = Number(process.env.SMTP_PORT || 587);
    const user = (process.env.SMTP_USER || (gmailPass ? gmailUser : '')).trim();
    const pass = process.env.SMTP_PASS || gmailPass;
    const from = bareAddress(mailFrom('SMTP_FROM', 'EMAIL_FROM', 'GMAIL_USER', 'SMTP_USER'));
    if (!from) return null;
    const safePort = Number.isFinite(port) ? port : 587;
    return { kind: 'smtp', host, port: safePort, user, pass, from, secure: safePort === 465 || process.env.SMTP_SECURE === '1' };
  }
  if (gmailUser && gmailPass) {
    const from = bareAddress(mailFrom('SMTP_FROM', 'EMAIL_FROM')) || bareAddress(gmailUser);
    return { kind: 'smtp', host: 'smtp.gmail.com', port: 465, user: gmailUser, pass: gmailPass, from, secure: true };
  }
  return null;
}

function emailConfigNote(): string {
  if ((process.env.RESEND_API_KEY || '').trim() && !mailFrom('RESEND_FROM', 'EMAIL_FROM', 'SMTP_FROM')) {
    return 'Email is not configured. RESEND_API_KEY is set, but RESEND_FROM or EMAIL_FROM is missing.';
  }
  if ((process.env.SENDGRID_API_KEY || '').trim() && !mailFrom('SENDGRID_FROM', 'EMAIL_FROM', 'SMTP_FROM')) {
    return 'Email is not configured. SENDGRID_API_KEY is set, but SENDGRID_FROM or EMAIL_FROM is missing.';
  }
  return 'Email is not configured. Set RESEND_API_KEY, SENDGRID_API_KEY, or Gmail/SMTP credentials (GMAIL_USER and GMAIL_APP_PASSWORD, or SMTP_HOST, SMTP_USER, and SMTP_PASS).';
}

const TWILIO_NOTE = 'Twilio is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID.';

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Owner login email from OWNER_LOGINS or a legacy owner slot. Empty when none is configured. */
export function ownerReplyAddress(ownerId: string | undefined | null): string {
  const id = (ownerId || '').trim().toLowerCase();
  if (!id || id === UNASSIGNED_OWNER_ID) return '';
  const account = accountById(id);
  if (!account) return '';
  const bare = bareAddress(account.email);
  return bare && validEmail(bare) ? bare : '';
}

function cleanReplyTo(value: string | undefined): string {
  const bare = bareAddress(value || '');
  return bare && validEmail(bare) ? bare : '';
}

async function readError(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const parsed = text ? JSON.parse(text) as { message?: string; error?: string | { message?: string } } : null;
    const nested = parsed && typeof parsed.error === 'object' ? parsed.error.message : parsed?.error;
    const message = parsed?.message || (typeof nested === 'string' ? nested : '');
    return message ? clip(message, 240) : `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

async function sendTwilio(to: string, body: string): Promise<NoticeChannel> {
  const config = twilioReady();
  if (!config) return { to, status: 'not_configured', error: TWILIO_NOTE };
  try {
    const auth = Buffer.from(`${config.sid}:${config.token}`).toString('base64');
    const form = new URLSearchParams({ To: to, Body: body.slice(0, 1400) });
    if (config.messagingServiceSid) form.set('MessagingServiceSid', config.messagingServiceSid);
    else form.set('From', config.from);
    const response = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.sid)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { to, status: 'failed', error: await readError(response) };
    const payload = await response.json() as { sid?: string };
    const providerId = typeof payload.sid === 'string' ? payload.sid : '';
    return providerId ? { to, status: 'sent', providerId } : { to, status: 'sent', providerId: 'twilio' };
  } catch (error) {
    return { to, status: 'failed', error: clip(error instanceof Error ? error.message : 'Twilio request failed.', 240) };
  }
}

type OutgoingMail = {
  subject: string;
  text: string;
  html?: string;
  fromName?: string;
  replyTo?: string;
  ownerId?: string;
  /** Used as the From name when the message goes out through the owner's Gmail. */
  businessName?: string;
  calendar?: { method: 'REQUEST' | 'CANCEL'; body: string };
};

async function sendEmail(to: string, mail: OutgoingMail): Promise<NoticeChannel> {
  const fromName = (mail.fromName || 'Jet').replace(/[\r\n"]/g, '').trim() || 'Jet';
  const replyTo = cleanReplyTo(mail.replyTo);
  if (mail.ownerId) {
    try {
      const { tryOwnerMailbox } = await import('./ownerGmail');
      const owned = await tryOwnerMailbox({
        ownerId: mail.ownerId,
        to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        fromName: mail.businessName || fromName,
        calendar: mail.calendar,
      });
      if (owned) return owned;
    } catch (error) {
      logError(error instanceof Error ? 'owner gmail send failed' : 'owner gmail send failed');
    }
  }
  const transport = mailTransport();
  if (!transport) return { to, status: 'not_configured', error: emailConfigNote() };
  try {
    if (transport.kind === 'resend') {
      const response = await fetcher('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${transport.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: formatFromHeader(fromName, transport.from),
          to: [to],
          subject: mail.subject,
          text: mail.text,
          ...(mail.html ? { html: mail.html } : {}),
          ...(replyTo ? { reply_to: replyTo } : {}),
          ...(mail.calendar ? { attachments: [{ filename: 'visit.ics', content: Buffer.from(mail.calendar.body, 'utf8').toString('base64') }] } : {}),
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return { to, status: 'failed', error: await readError(response) };
      const payload = await response.json() as { id?: string };
      return { to, status: 'sent', providerId: typeof payload.id === 'string' && payload.id ? payload.id : 'resend' };
    }
    if (transport.kind === 'sendgrid') {
      const response = await fetcher('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${transport.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: { email: transport.from, name: fromName },
          subject: mail.subject,
          content: [{ type: 'text/plain', value: mail.text }, ...(mail.html ? [{ type: 'text/html', value: mail.html }] : [])],
          ...(replyTo ? { reply_to: { email: replyTo } } : {}),
          ...(mail.calendar
            ? {
              attachments: [{
                content: Buffer.from(mail.calendar.body, 'utf8').toString('base64'),
                filename: 'visit.ics',
                type: 'text/calendar',
                disposition: 'attachment',
              }],
            }
            : {}),
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return { to, status: 'failed', error: await readError(response) };
      const providerId = response.headers.get('x-message-id') || 'sendgrid';
      return { to, status: 'sent', providerId };
    }
    const messageId = `<${Date.now().toString(36)}.${randomBytes(6).toString('hex')}@${transport.from.split('@')[1] || 'jet'}>`;
    const built = finalize({ fromName, fromAddress: transport.from, to, subject: mail.subject, text: mail.text, html: mail.html || '', messageId, replyTo, calendar: mail.calendar });
    await deliverSmtp({ host: transport.host, port: transport.port, secure: transport.secure, user: transport.user, pass: transport.pass, from: transport.from, to, data: built.raw });
    return { to, status: 'sent', providerId: messageId };
  } catch (error) {
    logError('quote email failed');
    return { to, status: 'failed', error: clip(error instanceof Error ? error.message : 'Email request failed.', 240) };
  }
}

/** Same Gmail, SMTP, Resend, or SendGrid transport used for customer quote mail. */
export async function sendTransportMail(to: string, mail: OutgoingMail): Promise<NoticeChannel> {
  return emailChannel(to, mail);
}

async function smsChannel(phone: string, message: string): Promise<NoticeChannel> {
  if (!phone.trim()) return { to: '', status: 'skipped' };
  const to = normalizeUsE164(phone);
  if (!to) return { to: phone.trim().slice(0, 40), status: 'failed', error: 'The phone number could not be converted to E.164.' };
  const { isDoNotText } = await import('./smsOptOut');
  if (await isDoNotText(to)) return { to: '', status: 'skipped' };
  return sendTwilio(to, message);
}

async function emailChannel(email: string, mail: OutgoingMail): Promise<NoticeChannel> {
  const to = email.trim().toLowerCase();
  if (!to) return { to: '', status: 'skipped' };
  if (!validEmail(to)) return { to: to.slice(0, 160), status: 'failed', error: 'The email address is not valid.' };
  return sendEmail(to, mail);
}

function legacyResult(status: NoticeChannelStatus): 'sent' | 'skipped' | 'error' {
  if (status === 'sent') return 'sent';
  if (status === 'failed') return 'error';
  return 'skipped';
}

function entryFor(
  event: 'quote_approved' | 'booking_confirmed' | 'inspection_invite',
  businessName: string,
  subject: string,
  message: string,
  email: NoticeChannel,
  sms: NoticeChannel,
  bookingUrl?: string,
): QuoteNotification {
  const at = new Date().toISOString();
  return {
    id: newId(),
    type: event,
    event,
    at,
    sentAt: at,
    businessName: businessName.trim() || 'Your service company',
    subject,
    message,
    sms,
    email,
    channel: 'email',
    to: email.to,
    result: legacyResult(email.status),
    ...(bookingUrl ? { bookingUrl } : {}),
  };
}

export async function sendQuoteApprovalNotice(input: ApprovalNoticeInput): Promise<QuoteNotification> {
  const business = input.businessName.trim() || 'Your service company';
  const amount = approvalAmountLabel(input);
  let mail: OutgoingMail;
  let smsText: string;
  if (input.bookingUrl) {
    const built = buildApprovalMail({
      to: input.customerEmail,
      businessName: business,
      customerName: input.customerName.trim().split(/\s+/)[0] || '',
      approvedAmount: input.total,
      amountLabel: amount,
      equipment: input.equipment.trim(),
      headline: (input.headline || '').trim(),
      summary: input.summary.replace(/\s+/g, ' ').trim(),
      bookingUrl: input.bookingUrl,
    });
    mail = { subject: built.subject, text: built.text, html: built.html, fromName: built.fromName };
    smsText = `${business}: your quote is approved${amount ? ` (${amount})` : ''}. Book your visit: ${input.bookingUrl}`;
  } else {
    const copy = buildApprovalCopy(input);
    mail = { subject: copy.subject, text: copy.message, fromName: emailFromName(business) };
    smsText = copy.message;
  }
  const replyTo = ownerReplyAddress(input.ownerId);
  const outgoing: OutgoingMail = replyTo ? { ...mail, replyTo, ownerId: input.ownerId } : { ...mail, ownerId: input.ownerId };
  const [sms, email] = await Promise.all([
    input.allowSms === true ? smsChannel(input.customerPhone, smsText) : Promise.resolve({ to: '', status: 'skipped' as const }),
    emailChannel(input.customerEmail, outgoing),
  ]);
  logInfo(`quote approval notice sms=${sms.status} email=${email.status}`);
  return entryFor('quote_approved', business, mail.subject, mail.text, email, sms, input.bookingUrl);
}

/** Booking confirmation: email only. SMS is recorded as skipped. The owner gets the same invite. */
export async function sendBookingConfirmationNotice(input: BookingMailInput): Promise<QuoteNotification> {
  const built = buildBookingMail(input);
  const replyTo = ownerReplyAddress(input.ownerId);
  const outgoing: OutgoingMail = {
    subject: built.subject,
    text: built.text,
    html: built.html,
    fromName: built.fromName,
    ownerId: input.ownerId,
    ...(replyTo ? { replyTo } : {}),
    ...(input.ics ? { calendar: { method: input.icsMethod === 'CANCEL' ? 'CANCEL' as const : 'REQUEST' as const, body: input.ics } } : {}),
  };
  let email: NoticeChannel;
  if (input.ownerId) {
    const allowed = await reserveOwnerSend(input.ownerId);
    email = allowed
      ? await emailChannel(input.to, outgoing)
      : { to: input.to, status: 'skipped', error: 'Daily send limit reached.' };
  } else {
    email = await emailChannel(input.to, outgoing);
  }
  const owner = ownerReplyAddress(input.ownerId);
  const customer = input.to.trim().toLowerCase();
  if (owner && owner !== customer && email.status !== 'skipped') {
    const allowed = input.ownerId ? await reserveOwnerSend(input.ownerId) : true;
    if (allowed) {
      const copy = await emailChannel(owner, outgoing);
      logInfo(`booking invite to owner email=${copy.status}`);
    } else {
      logWarn(`daily send limit reached before the owner invite for ${input.ownerId || 'owner'}`);
    }
  }
  const sms: NoticeChannel = { to: '', status: 'skipped' };
  logInfo(`booking confirmation notice email=${email.status}`);
  return entryFor('booking_confirmed', input.businessName, built.subject, built.text, email, sms, input.bookingUrl);
}

export type ApprovalMailInput = {
  to: string;
  businessName: string;
  customerName: string;
  approvedAmount: number;
  /** Optional preformatted amount, e.g. a range. */
  amountLabel?: string;
  equipment: string;
  headline: string;
  summary: string;
  bookingUrl: string;
};

export type BookingMailInput = ApprovalMailInput & {
  date: string;
  window: string;
  notes: string;
  /** Dashboard owner id. Reply-To is that owner's email when one is configured. */
  ownerId?: string;
  startMs?: number;
  endMs?: number;
  timeLabel?: string;
  googleUrl?: string;
  ics?: string;
  icsMethod?: 'REQUEST' | 'CANCEL';
};

export type BuiltMail = {
  fromName: string;
  fromAddress: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  raw: string;
};

export function envelopeAddress(): string {
  const transport = mailTransport();
  if (transport) return transport.from;
  return bareAddress((process.env.GMAIL_USER || process.env.SMTP_FROM || process.env.EMAIL_FROM || process.env.SMTP_USER || '').trim());
}

export function emailFromName(businessName: string): string {
  const override = (process.env.EMAIL_FROM_NAME || '').replace(/[\r\n]/g, ' ').trim();
  if (override) return override.slice(0, 120);
  const business = businessName.replace(/[\r\n]/g, ' ').trim();
  if (!business || /^jet$/i.test(business)) return 'Jet';
  return `${business} via Jet`.slice(0, 120);
}

export function formatFromHeader(name: string, email: string): string {
  const clean = name.replace(/[\r\n"]/g, '').trim() || 'Jet';
  return `"${clean}" <${email}>`;
}

export function formatDollars(amount: number): string {
  const rounded = Math.round(Number.isFinite(amount) ? amount : 0);
  return `$${rounded.toLocaleString('en-US')}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function encodeHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\t\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function greeting(name: string): string {
  return name ? `Hello ${name},` : 'Hello,';
}

function button(href: string, label: string): string {
  const safeHref = escapeHtml(href);
  return `<a href="${safeHref}" style="display:inline-block;background:#111110;color:#f4efe4;text-decoration:none;padding:14px 22px;border-radius:999px;font-weight:600;">${escapeHtml(label)}</a>`;
}

function shell(body: string): string {
  return `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f6f3ec;color:#1c1a16;font-family:Georgia,serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px 24px;">
    ${body}
    <p style="margin:28px 0 0;color:#6e675c;font-family:Arial,sans-serif;font-size:12px;">Sent with Jet</p>
  </div>
</body></html>`;
}

/** Drop banned shop names and the old public phone from customer-facing mail. */
export function customerFacingBusinessName(businessName: string, fallback = 'Your service company'): string {
  const cleaned = businessName
    .replace(/\bNoblezu\b/gi, '')
    .replace(/\bEmber\b/gi, '')
    .replace(/716-402-6088/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

export type InspectionMailInput = {
  to: string;
  businessName: string;
  customerName: string;
  bookingUrl: string;
};

export function buildInspectionMail(input: InspectionMailInput, fromAddress = envelopeAddress()): BuiltMail {
  const business = customerFacingBusinessName(input.businessName);
  const fromName = emailFromName(business);
  const subject = `Book an on-site inspection - ${business}`;
  const hello = greeting(input.customerName);
  const lines = [
    hello,
    '',
    `Thank you for the live video walkthrough with ${business}.`,
    '',
    `We reviewed the walkthrough and need a quick in-person look to gather a few more details before we can finalize an accurate quote.`,
    '',
    'Please book an on-site inspection appointment:',
    input.bookingUrl,
    '',
    'Sent with Jet',
  ];
  const html = shell(`
    <p style="margin:0 0 8px;letter-spacing:0.16em;text-transform:uppercase;font-family:Arial,sans-serif;font-size:11px;color:#8a7340;">Jet</p>
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(hello)}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">Thank you for the live video walkthrough with ${escapeHtml(business)}.</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">We reviewed the walkthrough and need a quick in-person look to gather a few more details before we can finalize an accurate quote.</p>
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Book inspection appointment')}</p>
  `);
  return finalize({ fromName, fromAddress, to: input.to, subject, text: lines.join('\n'), html });
}

export type InspectionNoticeInput = {
  businessName: string;
  customerName: string;
  customerEmail: string;
  bookingUrl: string;
  ownerId?: string;
};

/** Inspection booking invite sent when an owner marks a lead Needs More Info / Hold. Email only. */
export async function sendInspectionInviteNotice(input: InspectionNoticeInput): Promise<QuoteNotification> {
  const business = customerFacingBusinessName(input.businessName);
  const built = buildInspectionMail({
    to: input.customerEmail,
    businessName: business,
    customerName: input.customerName.trim().split(/\s+/)[0] || '',
    bookingUrl: input.bookingUrl,
  });
  const replyTo = ownerReplyAddress(input.ownerId);
  const outgoing: OutgoingMail = {
    subject: built.subject,
    text: built.text,
    html: built.html,
    fromName: built.fromName,
    businessName: business,
    ownerId: input.ownerId,
    ...(replyTo ? { replyTo } : {}),
  };
  const email = await emailChannel(input.customerEmail, outgoing);
  const sms: NoticeChannel = { to: '', status: 'skipped' };
  logInfo(`inspection invite notice email=${email.status}`);
  return entryFor('inspection_invite', business, built.subject, built.text, email, sms, input.bookingUrl);
}

export function buildApprovalMail(input: ApprovalMailInput, fromAddress = envelopeAddress()): BuiltMail {
  const fromName = emailFromName(input.businessName);
  const subject = `Book your visit - ${input.businessName}`;
  // Never tell a customer their approved amount is $0; leave the line out until a real amount exists.
  const amount = input.amountLabel || (input.approvedAmount > 0 ? formatDollars(input.approvedAmount) : '');
  const lines = [
    greeting(input.customerName),
    '',
    `${input.businessName} finished your estimate. You can book the visit now.`,
  ];
  if (amount) lines.push('', `Approved amount: ${amount}`);
  if (input.equipment) lines.push(`Equipment: ${input.equipment}`);
  if (input.headline) lines.push('', input.headline);
  if (input.summary && input.summary !== input.headline) lines.push(input.summary);
  lines.push('', 'Book your visit:', input.bookingUrl, '', 'Sent with Jet');
  const html = shell(`
    <p style="margin:0 0 8px;letter-spacing:0.16em;text-transform:uppercase;font-family:Arial,sans-serif;font-size:11px;color:#8a7340;">Jet</p>
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(greeting(input.customerName))}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(input.businessName)} finished your estimate. You can book the visit now.</p>
    ${amount ? `<p style="margin:0 0 4px;font-family:Arial,sans-serif;font-size:13px;color:#6e675c;">Approved amount</p>
    <p style="margin:0 0 16px;font-size:28px;">${escapeHtml(amount)}</p>` : ''}
    ${input.equipment ? `<p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:14px;">Equipment: ${escapeHtml(input.equipment)}</p>` : ''}
    ${input.headline ? `<p style="margin:0 0 8px;font-size:18px;">${escapeHtml(input.headline)}</p>` : ''}
    ${input.summary && input.summary !== input.headline ? `<p style="margin:0 0 20px;font-family:Arial,sans-serif;font-size:14px;line-height:1.5;">${escapeHtml(input.summary)}</p>` : ''}
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Book your visit')}</p>
  `);
  return finalize({ fromName, fromAddress, to: input.to, subject, text: lines.join('\n'), html });
}

export function buildBookingMail(input: BookingMailInput, fromAddress = envelopeAddress()): BuiltMail {
  const fromName = emailFromName(input.businessName);
  const cancelled = input.icsMethod === 'CANCEL';
  const subject = cancelled ? `Your visit was cancelled - ${input.businessName}` : `Your visit is booked - ${input.businessName}`;
  const lead = cancelled ? `Your visit with ${input.businessName} was cancelled.` : `Your visit with ${input.businessName} is booked.`;
  const when = input.timeLabel || formatVisitDate(input.date);
  const windowLabel = bookingWindowLabel(input.window) || input.window;
  const lines = [
    greeting(input.customerName),
    '',
    lead,
    '',
    when,
  ];
  if (windowLabel) lines.push(windowLabel);
  if (input.notes) lines.push('', `Notes: ${input.notes}`);
  if (input.googleUrl) lines.push('', 'Add to Google Calendar:', input.googleUrl);
  lines.push('', 'Need a different time? Open the same link:', input.bookingUrl, '', 'Sent with Jet');
  const html = shell(`
    <p style="margin:0 0 8px;letter-spacing:0.16em;text-transform:uppercase;font-family:Arial,sans-serif;font-size:11px;color:#8a7340;">Jet</p>
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(greeting(input.customerName))}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(lead)}</p>
    <p style="margin:0;font-size:22px;">${escapeHtml(when)}</p>
    ${windowLabel ? `<p style="margin:4px 0 16px;font-family:Arial,sans-serif;font-size:16px;">${escapeHtml(windowLabel)}</p>` : ''}
    ${input.notes ? `<p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;">Notes: ${escapeHtml(input.notes)}</p>` : ''}
    ${input.googleUrl ? `<p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;"><a href="${escapeHtml(input.googleUrl)}">Add to Google Calendar</a></p>` : ''}
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Change this visit')}</p>
  `);
  return finalize({
    fromName,
    fromAddress,
    to: input.to,
    subject,
    text: lines.join('\n'),
    html,
    ...(input.ics ? { calendar: { method: input.icsMethod === 'CANCEL' ? 'CANCEL' as const : 'REQUEST' as const, body: input.ics } } : {}),
  });
}

function dotStuff(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n').split('\r\n').map((line) => (line.startsWith('.') ? `.${line}` : line)).join('\r\n');
}

function finalize(input: Omit<BuiltMail, 'raw'> & { messageId?: string; replyTo?: string; unsubscribe?: string; calendar?: { method: 'REQUEST' | 'CANCEL'; body: string } }): BuiltMail {
  const { messageId, replyTo, unsubscribe, calendar, ...rest } = input;
  const reply = cleanReplyTo(replyTo);
  const optOut = cleanReplyTo(unsubscribe);
  const top = [
    `From: ${formatFromHeader(input.fromName, input.fromAddress)}`,
    `To: ${input.to.replace(/[\r\n]/g, '')}`,
    ...(reply ? [`Reply-To: ${reply}`] : []),
    ...(optOut ? [`List-Unsubscribe: <mailto:${optOut}?subject=Unsubscribe>`] : []),
    `Subject: ${encodeHeader(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    ...(messageId ? [`Message-ID: ${messageId}`] : []),
    'MIME-Version: 1.0',
  ];
  if (!input.html && !calendar) {
    const raw = dotStuff([...top, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', input.text, ''].join('\r\n'));
    return { ...rest, raw };
  }
  const boundary = `jet_${randomBytes(12).toString('hex')}`;
  const alternative = [
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    input.text,
    ...(input.html
      ? [
        `--${boundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        input.html,
      ]
      : []),
    `--${boundary}--`,
  ];
  if (!calendar) {
    return { ...rest, raw: dotStuff([...top, ...alternative, ''].join('\r\n')) };
  }
  const mixed = `jetmix_${randomBytes(12).toString('hex')}`;
  const lines = [
    ...top,
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    ...alternative,
    `--${mixed}`,
    `Content-Type: text/calendar; charset=utf-8; method=${calendar.method}`,
    'Content-Transfer-Encoding: 8bit',
    'Content-Disposition: attachment; filename="visit.ics"',
    '',
    calendar.body,
    `--${mixed}--`,
    '',
  ];
  return { ...rest, raw: dotStuff(lines.join('\r\n')) };
}

export function renderMail(input: {
  fromName: string;
  fromAddress: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** Address that receives an opt-out request (List-Unsubscribe mailto). */
  unsubscribe?: string;
  calendar?: { method: 'REQUEST' | 'CANCEL'; body: string };
}): string {
  const domain = input.fromAddress.split('@')[1] || 'jet';
  const messageId = `<${Date.now().toString(36)}.${randomBytes(6).toString('hex')}@${domain}>`;
  return finalize({
    fromName: input.fromName,
    fromAddress: input.fromAddress,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html || '',
    replyTo: input.replyTo,
    unsubscribe: input.unsubscribe,
    messageId,
    calendar: input.calendar,
  }).raw;
}

export function quoteMailConfigured(): boolean {
  return mailTransport() !== null;
}

type LineReader = {
  read: () => Promise<string>;
  reply: () => Promise<{ code: number; lines: string[] }>;
  detach: () => void;
};

function createReader(socket: net.Socket): LineReader {
  const lines: string[] = [];
  let buffer = '';
  const waiters: ((line: string) => void)[] = [];
  const onData = (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\r\n');
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else lines.push(line);
      index = buffer.indexOf('\r\n');
    }
  };
  socket.on('data', onData);
  const reader: LineReader = {
    read() {
      const queued = lines.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve) => waiters.push(resolve));
    },
    async reply() {
      const got: string[] = [];
      for (;;) {
        const line = await reader.read();
        got.push(line);
        if (/^\d{3} /.test(line) || !/^\d{3}-/.test(line)) return { code: Number(line.slice(0, 3)) || 0, lines: got };
      }
    },
    detach() {
      socket.off('data', onData);
    },
  };
  return reader;
}

function openSocket(host: string, port: number, secure: boolean): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once('error', fail);
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.off('error', fail);
      resolve(socket);
    });
  });
}

export async function deliverSmtp(input: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
  data: string;
}): Promise<void> {
  const started = await openSocket(input.host, input.port, input.secure);
  let socket: net.Socket = started;
  let reader = createReader(socket);
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('smtp timeout'));
    }, 8000);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    void (async () => {
      const greet = await reader.reply();
      if (greet.code !== 220) throw new Error('smtp greet');
      socket.write('EHLO jet\r\n');
      let hello = await reader.reply();
      if (hello.code !== 250) throw new Error('smtp ehlo');
      if (!input.secure && hello.lines.some((line) => /STARTTLS/i.test(line))) {
        socket.write('STARTTLS\r\n');
        const ready = await reader.reply();
        if (ready.code !== 220) throw new Error('smtp starttls');
        reader.detach();
        const upgraded = await new Promise<tls.TLSSocket>((resolveTls, rejectTls) => {
          const next = tls.connect({ socket, servername: input.host }, () => resolveTls(next));
          next.once('error', rejectTls);
        });
        socket = upgraded;
        reader = createReader(socket);
        socket.write('EHLO jet\r\n');
        hello = await reader.reply();
        if (hello.code !== 250) throw new Error('smtp ehlo');
      }
      if (input.user) {
        socket.write('AUTH LOGIN\r\n');
        const userPrompt = await reader.reply();
        if (userPrompt.code !== 334) throw new Error('smtp auth');
        socket.write(`${Buffer.from(input.user).toString('base64')}\r\n`);
        const passPrompt = await reader.reply();
        if (passPrompt.code !== 334) throw new Error('smtp auth');
        socket.write(`${Buffer.from(input.pass).toString('base64')}\r\n`);
        const authed = await reader.reply();
        if (authed.code !== 235) throw new Error('smtp auth');
      }
      socket.write(`MAIL FROM:<${input.from}>\r\n`);
      const mailed = await reader.reply();
      if (mailed.code !== 250) throw new Error('smtp from');
      socket.write(`RCPT TO:<${input.to}>\r\n`);
      const accepted = await reader.reply();
      if (accepted.code !== 250 && accepted.code !== 251) throw new Error('smtp to');
      socket.write('DATA\r\n');
      const dataReady = await reader.reply();
      if (dataReady.code !== 354) throw new Error('smtp data');
      socket.write(`${input.data}\r\n.\r\n`);
      const queued = await reader.reply();
      if (queued.code !== 250) throw new Error('smtp queued');
      socket.write('QUIT\r\n');
      socket.end();
      finish();
    })().catch((error: unknown) => {
      socket.destroy();
      finish(error instanceof Error ? error : new Error('smtp'));
    });
  });
  await done;
}
