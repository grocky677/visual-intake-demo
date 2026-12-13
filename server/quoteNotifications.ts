import { randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { bookingWindowLabel } from '../shared/booking';
import { formatVisitDate } from './bookingLink';
import { logError } from './log';

export type ApprovalMailInput = {
  to: string;
  businessName: string;
  customerName: string;
  approvedAmount: number;
  equipment: string;
  headline: string;
  summary: string;
  bookingUrl: string;
};

export type BookingMailInput = ApprovalMailInput & {
  date: string;
  window: string;
  notes: string;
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

type SmtpResult = { result: 'sent' | 'skipped' | 'error'; subject: string };

export function envelopeAddress(): string {
  const raw = (process.env.GMAIL_USER || process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
  const angled = /<([^<>\s]+)>/.exec(raw);
  const bare = angled?.[1] || raw;
  const match = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(bare);
  return match ? match[0] : '';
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

export function buildApprovalMail(input: ApprovalMailInput, fromAddress = envelopeAddress()): BuiltMail {
  const fromName = emailFromName(input.businessName);
  const subject = `Book your visit - ${input.businessName}`;
  const amount = formatDollars(input.approvedAmount);
  const lines = [
    greeting(input.customerName),
    '',
    `${input.businessName} finished your estimate. You can book the visit now.`,
    '',
    `Approved amount: ${amount}`,
  ];
  if (input.equipment) lines.push(`Equipment: ${input.equipment}`);
  if (input.headline) lines.push('', input.headline);
  if (input.summary && input.summary !== input.headline) lines.push(input.summary);
  lines.push('', 'Book your visit:', input.bookingUrl, '', 'Sent with Jet');
  const html = shell(`
    <p style="margin:0 0 8px;letter-spacing:0.16em;text-transform:uppercase;font-family:Arial,sans-serif;font-size:11px;color:#8a7340;">Jet</p>
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(greeting(input.customerName))}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">${escapeHtml(input.businessName)} finished your estimate. You can book the visit now.</p>
    <p style="margin:0 0 4px;font-family:Arial,sans-serif;font-size:13px;color:#6e675c;">Approved amount</p>
    <p style="margin:0 0 16px;font-size:28px;">${escapeHtml(amount)}</p>
    ${input.equipment ? `<p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:14px;">Equipment: ${escapeHtml(input.equipment)}</p>` : ''}
    ${input.headline ? `<p style="margin:0 0 8px;font-size:18px;">${escapeHtml(input.headline)}</p>` : ''}
    ${input.summary && input.summary !== input.headline ? `<p style="margin:0 0 20px;font-family:Arial,sans-serif;font-size:14px;line-height:1.5;">${escapeHtml(input.summary)}</p>` : ''}
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Book your visit')}</p>
    <p style="margin:0;font-family:Arial,sans-serif;font-size:13px;word-break:break-all;"><a href="${escapeHtml(input.bookingUrl)}">${escapeHtml(input.bookingUrl)}</a></p>
  `);
  return finalize({ fromName, fromAddress, to: input.to, subject, text: lines.join('\n'), html });
}

export function buildBookingMail(input: BookingMailInput, fromAddress = envelopeAddress()): BuiltMail {
  const fromName = emailFromName(input.businessName);
  const subject = `Your visit is booked - ${input.businessName}`;
  const when = formatVisitDate(input.date);
  const windowLabel = bookingWindowLabel(input.window) || input.window;
  const lines = [
    greeting(input.customerName),
    '',
    `Your visit with ${input.businessName} is booked.`,
    '',
    when,
    windowLabel,
  ];
  if (input.notes) lines.push('', `Notes: ${input.notes}`);
  lines.push('', 'Need a different time? Open the same link:', input.bookingUrl, '', 'Sent with Jet');
  const html = shell(`
    <p style="margin:0 0 8px;letter-spacing:0.16em;text-transform:uppercase;font-family:Arial,sans-serif;font-size:11px;color:#8a7340;">Jet</p>
    <p style="margin:0 0 12px;font-size:16px;">${escapeHtml(greeting(input.customerName))}</p>
    <p style="margin:0 0 16px;font-size:16px;line-height:1.45;">Your visit with ${escapeHtml(input.businessName)} is booked.</p>
    <p style="margin:0;font-size:22px;">${escapeHtml(when)}</p>
    <p style="margin:4px 0 16px;font-family:Arial,sans-serif;font-size:16px;">${escapeHtml(windowLabel)}</p>
    ${input.notes ? `<p style="margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px;">Notes: ${escapeHtml(input.notes)}</p>` : ''}
    <p style="margin:20px 0;">${button(input.bookingUrl, 'Change this visit')}</p>
    <p style="margin:0;font-family:Arial,sans-serif;font-size:13px;word-break:break-all;"><a href="${escapeHtml(input.bookingUrl)}">${escapeHtml(input.bookingUrl)}</a></p>
  `);
  return finalize({ fromName, fromAddress, to: input.to, subject, text: lines.join('\n'), html });
}

function finalize(input: Omit<BuiltMail, 'raw'>): BuiltMail {
  const boundary = `jet_${randomBytes(12).toString('hex')}`;
  const headers = [
    `From: ${formatFromHeader(input.fromName, input.fromAddress)}`,
    `To: ${input.to.replace(/[\r\n]/g, '')}`,
    `Subject: ${encodeHeader(input.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    input.text,
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    input.html,
    `--${boundary}--`,
    '',
  ];
  const raw = headers.join('\r\n').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n').split('\r\n').map((line) => (line.startsWith('.') ? `.${line}` : line)).join('\r\n');
  return { ...input, raw };
}

export function quoteMailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && envelopeAddress());
}

export async function sendApprovalEmail(input: ApprovalMailInput): Promise<SmtpResult> {
  const fromAddress = envelopeAddress();
  const built = buildApprovalMail(input, fromAddress);
  const result = await transmit(built);
  return { result, subject: built.subject };
}

export async function sendBookingEmail(input: BookingMailInput): Promise<SmtpResult> {
  const fromAddress = envelopeAddress();
  const built = buildBookingMail(input, fromAddress);
  const result = await transmit(built);
  return { result, subject: built.subject };
}

async function transmit(message: BuiltMail): Promise<'sent' | 'skipped' | 'error'> {
  if (!quoteMailConfigured() || !message.to || !message.fromAddress) return 'skipped';
  const host = process.env.SMTP_HOST?.trim() || '';
  const port = Number(process.env.SMTP_PORT || 587);
  const user = (process.env.SMTP_USER || (process.env.GMAIL_APP_PASSWORD ? process.env.GMAIL_USER : '') || '').trim();
  const pass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || '';
  const secure = port === 465 || process.env.SMTP_SECURE === '1';
  try {
    await smtpSend({
      host,
      port: Number.isFinite(port) ? port : 587,
      secure,
      user,
      pass,
      from: message.fromAddress,
      to: message.to,
      data: message.raw,
    });
    return 'sent';
  } catch {
    logError('quote email failed');
    return 'error';
  }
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

async function smtpSend(input: {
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
