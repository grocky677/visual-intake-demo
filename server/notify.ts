import net from 'node:net';
import tls from 'node:tls';

export type DeliveryResult = { webhook: string; sms: string; email: string };

export function twilioBasicAuth(): { user: string; pass: string } | null {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim() || '';
  const apiKey = process.env.TWILIO_API_KEY_SID?.trim() || '';
  const apiSecret = process.env.TWILIO_API_KEY_SECRET?.trim() || '';
  const token = process.env.TWILIO_AUTH_TOKEN?.trim() || '';
  if (!sid || !process.env.TWILIO_FROM_NUMBER?.trim()) return null;
  if (apiKey && apiSecret) return { user: apiKey, pass: apiSecret };
  if (token) return { user: sid, pass: token };
  return null;
}

export function deliveryConfig(): { webhook: boolean; twilio: boolean; smtp: boolean } {
  return {
    webhook: Boolean(process.env.QUOTE_WEBHOOK_URL?.trim()),
    twilio: Boolean(twilioBasicAuth()),
    smtp: Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_FROM?.trim()),
  };
}

export async function sendOwnerMail(to: string, subject: string, body: string): Promise<string> {
  if (!deliveryConfig().smtp || !to) return 'skipped';
  return postSmtp(to, subject, body);
}

export async function deliverQuote(input: {
  toPhone: string;
  toEmail: string;
  smsBody: string;
  emailSubject: string;
  emailBody: string;
  payload: unknown;
}): Promise<DeliveryResult> {
  const config = deliveryConfig();
  const webhook = config.webhook ? await postWebhook(input.payload) : 'skipped';
  const sms = config.twilio && input.toPhone ? await postTwilio(input.toPhone, input.smsBody) : 'skipped';
  const email = config.smtp && input.toEmail ? await postSmtp(input.toEmail, input.emailSubject, input.emailBody) : 'skipped';
  return { webhook, sms, email };
}

async function postWebhook(payload: unknown): Promise<string> {
  const url = process.env.QUOTE_WEBHOOK_URL?.trim() || '';
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const secret = process.env.QUOTE_WEBHOOK_SECRET?.trim();
    if (secret) headers.Authorization = `Bearer ${secret}`;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? 'sent' : `error ${response.status}`;
  } catch {
    return 'error';
  }
}

async function postTwilio(to: string, body: string): Promise<string> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim() || '';
  const from = process.env.TWILIO_FROM_NUMBER?.trim() || '';
  const creds = twilioBasicAuth();
  if (!creds) return 'skipped';
  try {
    const auth = Buffer.from(`${creds.user}:${creds.pass}`).toString('base64');
    const form = new URLSearchParams({ To: to, From: from, Body: body });
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? 'sent' : `error ${response.status}`;
  } catch {
    return 'error';
  }
}

async function postSmtp(to: string, subject: string, body: string): Promise<string> {
  const host = process.env.SMTP_HOST?.trim() || '';
  const port = Number(process.env.SMTP_PORT || 587);
  const from = process.env.SMTP_FROM?.trim() || '';
  const user = process.env.SMTP_USER?.trim() || '';
  const pass = process.env.SMTP_PASS || '';
  const secure = port === 465 || process.env.SMTP_SECURE === '1';
  return new Promise((resolve) => {
    const socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let stage = 0;
    const lines: string[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      resolve('error');
    }, 8000);
    const send = (line: string) => socket.write(line + '\r\n');
    socket.on('data', (chunk) => {
      lines.push(chunk.toString());
      const text = lines.join('');
      if (stage === 0 && text.includes('220')) {
        stage = 1;
        send(`EHLO visual-intake`);
      } else if (stage === 1 && text.includes('250')) {
        stage = 2;
        if (user) send('AUTH LOGIN');
        else {
          stage = 4;
          send(`MAIL FROM:<${from}>`);
        }
      } else if (stage === 2 && text.includes('334')) {
        stage = 3;
        send(Buffer.from(user).toString('base64'));
      } else if (stage === 3 && text.includes('334')) {
        stage = 4;
        send(Buffer.from(pass).toString('base64'));
      } else if (stage === 4 && (text.includes('235') || text.includes('250'))) {
        stage = 5;
        send(`MAIL FROM:<${from}>`);
      } else if (stage === 5 && text.includes('250')) {
        stage = 6;
        send(`RCPT TO:<${to}>`);
      } else if (stage === 6 && text.includes('250')) {
        stage = 7;
        send('DATA');
      } else if (stage === 7 && text.includes('354')) {
        stage = 8;
        send(`From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\n\r\n${body}\r\n.`);
      } else if (stage === 8 && text.includes('250')) {
        clearTimeout(timer);
        send('QUIT');
        socket.end();
        resolve('sent');
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve('error');
    });
  });
}
