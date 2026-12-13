import net from 'node:net';
import tls from 'node:tls';
import { logInfo } from './log';

/**
 * Customer email and SMS sent when an owner approves a quote from the dashboard.
 * The owner AI agent does not import this module and never calls it.
 */

export type NoticeChannelStatus = 'sent' | 'skipped' | 'not_configured' | 'failed';

export type NoticeChannel = {
  to: string;
  status: NoticeChannelStatus;
  providerId?: string;
  error?: string;
};

export type QuoteNotification = {
  id: string;
  sentAt: string;
  event: 'quote_approved';
  businessName: string;
  subject: string;
  message: string;
  sms: NoticeChannel;
  email: NoticeChannel;
};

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
  if (typeof low === 'number' && typeof high === 'number' && low > 0 && high > low) return `${usd(low)}–${usd(high)}`;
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

function mailTransport(): MailTransport {
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    const from = mailFrom('RESEND_FROM', 'EMAIL_FROM', 'SMTP_FROM');
    return from ? { kind: 'resend', key: resendKey, from } : null;
  }
  const sendgridKey = (process.env.SENDGRID_API_KEY || '').trim();
  if (sendgridKey) {
    const from = mailFrom('SENDGRID_FROM', 'EMAIL_FROM', 'SMTP_FROM');
    return from ? { kind: 'sendgrid', key: sendgridKey, from } : null;
  }
  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailPass = process.env.GMAIL_APP_PASSWORD || '';
  if (gmailUser && gmailPass.trim()) {
    return { kind: 'smtp', host: 'smtp.gmail.com', port: 465, user: gmailUser, pass: gmailPass, from: mailFrom('SMTP_FROM', 'EMAIL_FROM') || gmailUser, secure: true };
  }
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  if (host && (user || pass)) {
    const port = Number(process.env.SMTP_PORT || 587);
    const from = mailFrom('SMTP_FROM', 'EMAIL_FROM') || user;
    if (!from) return null;
    return { kind: 'smtp', host, port: Number.isFinite(port) ? port : 587, user, pass, from, secure: port === 465 || process.env.SMTP_SECURE === '1' };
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

async function sendEmail(to: string, subject: string, message: string): Promise<NoticeChannel> {
  const transport = mailTransport();
  if (!transport) return { to, status: 'not_configured', error: emailConfigNote() };
  try {
    if (transport.kind === 'resend') {
      const response = await fetcher('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${transport.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: transport.from, to: [to], subject, text: message }),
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
          from: { email: transport.from },
          subject,
          content: [{ type: 'text/plain', value: message }],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return { to, status: 'failed', error: await readError(response) };
      const providerId = response.headers.get('x-message-id') || 'sendgrid';
      return { to, status: 'sent', providerId };
    }
    const providerId = await sendSmtp(transport, to, subject, message);
    return { to, status: 'sent', providerId };
  } catch (error) {
    return { to, status: 'failed', error: clip(error instanceof Error ? error.message : 'Email request failed.', 240) };
  }
}

function sendSmtp(
  transport: Extract<MailTransport, { kind: 'smtp' }>,
  to: string,
  subject: string,
  body: string,
): Promise<string> {
  const { host, port, user, pass, from, secure } = transport;
  return new Promise((resolve, reject) => {
    const socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let stage = 0;
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('SMTP timed out.'));
    }, 8000);
    const send = (line: string) => socket.write(`${line}\r\n`);
    const fail = (error: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const onReply = (line: string) => {
      const code = Number(line.slice(0, 3));
      if (code >= 400) {
        fail(new Error(clip(line, 240)));
        return;
      }
      if (stage === 0 && code === 220) {
        stage = 1;
        send('EHLO visual-intake');
      } else if (stage === 1 && code === 250) {
        if (user) {
          stage = 2;
          send('AUTH LOGIN');
        } else {
          stage = 5;
          send(`MAIL FROM:<${from}>`);
        }
      } else if (stage === 2 && code === 334) {
        stage = 3;
        send(Buffer.from(user).toString('base64'));
      } else if (stage === 3 && code === 334) {
        stage = 4;
        send(Buffer.from(pass).toString('base64'));
      } else if (stage === 4 && code === 235) {
        stage = 5;
        send(`MAIL FROM:<${from}>`);
      } else if (stage === 5 && code === 250) {
        stage = 6;
        send(`RCPT TO:<${to}>`);
      } else if (stage === 6 && code === 250) {
        stage = 7;
        send('DATA');
      } else if (stage === 7 && code === 354) {
        stage = 8;
        const safeSubject = subject.replace(/[\r\n]/g, ' ');
        const safeBody = body.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
        send(`From: ${from}\r\nTo: ${to}\r\nSubject: ${safeSubject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${safeBody}\r\n.`);
      } else if (stage === 8 && code === 250) {
        clearTimeout(timer);
        send('QUIT');
        socket.end();
        resolve(`smtp:${Date.now().toString(36)}`);
      }
    };
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let split = buffer.indexOf('\n');
      while (split >= 0) {
        const raw = buffer.slice(0, split).replace(/\r$/, '');
        buffer = buffer.slice(split + 1);
        if (/^\d{3} /.test(raw)) onReply(raw);
        split = buffer.indexOf('\n');
      }
    });
    socket.on('error', (error) => fail(error instanceof Error ? error : new Error('SMTP connection failed.')));
  });
}

async function smsChannel(phone: string, message: string): Promise<NoticeChannel> {
  if (!phone.trim()) return { to: '', status: 'skipped' };
  const to = normalizeUsE164(phone);
  if (!to) return { to: phone.trim().slice(0, 40), status: 'failed', error: 'The phone number could not be converted to E.164.' };
  return sendTwilio(to, message);
}

async function emailChannel(email: string, subject: string, message: string): Promise<NoticeChannel> {
  const to = email.trim().toLowerCase();
  if (!to) return { to: '', status: 'skipped' };
  if (!validEmail(to)) return { to: to.slice(0, 160), status: 'failed', error: 'The email address is not valid.' };
  return sendEmail(to, subject, message);
}

export async function sendQuoteApprovalNotice(input: ApprovalNoticeInput): Promise<QuoteNotification> {
  const copy = buildApprovalCopy(input);
  const [sms, email] = await Promise.all([
    smsChannel(input.customerPhone, copy.message),
    emailChannel(input.customerEmail, copy.subject, copy.message),
  ]);
  const entry: QuoteNotification = {
    id: newId(),
    sentAt: new Date().toISOString(),
    event: 'quote_approved',
    businessName: input.businessName.trim() || 'Your service company',
    subject: copy.subject,
    message: copy.message,
    sms,
    email,
  };
  logInfo(`quote approval notice sms=${sms.status} email=${email.status}`);
  return entry;
}
