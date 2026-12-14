import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { openDatabase } from './db';
import { logWarn } from './log';
import { sendOwnerMail } from './notify';

const TABLE = `CREATE TABLE IF NOT EXISTS email_suppressions (
  email_hash TEXT PRIMARY KEY,
  at TEXT NOT NULL
)`;

let ready: Promise<void> | null = null;

function secret(): string {
  return (process.env.DASHBOARD_AUTH_SECRET || process.env.SESSION_SECRET || '').trim();
}

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

export function unsubscribeToken(email: string): string {
  const key = secret();
  const address = email.trim().toLowerCase();
  const body = Buffer.from(address).toString('base64url');
  const sig = createHmac('sha256', key || 'dev-unsubscribe').update(address).digest('base64url');
  return `${body}.${sig}`;
}

export function emailFromUnsubscribeToken(token: string): string | null {
  const key = secret();
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let address = '';
  try {
    address = Buffer.from(parts[0], 'base64url').toString('utf8').trim().toLowerCase();
  } catch {
    return null;
  }
  if (!address.includes('@')) return null;
  const expected = createHmac('sha256', key || 'dev-unsubscribe').update(address).digest('base64url');
  const left = Buffer.from(parts[1]);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return address;
}

async function ensureTable(): Promise<void> {
  if (!ready) {
    ready = openDatabase().then((db) => db.exec(TABLE)).catch((error) => {
      ready = null;
      throw error;
    });
  }
  await ready;
}

export function jetMailingAddress(): string {
  return (process.env.JET_MAILING_ADDRESS || '').trim();
}

export async function isEmailSuppressed(email: string): Promise<boolean> {
  await ensureTable();
  const db = await openDatabase();
  const row = await db.get<{ email_hash: string }>('SELECT email_hash FROM email_suppressions WHERE email_hash = ?', [emailHash(email)]);
  return Boolean(row);
}

export async function suppressEmail(email: string): Promise<void> {
  await ensureTable();
  const db = await openDatabase();
  await db.run(
    `INSERT INTO email_suppressions (email_hash, at) VALUES (?, ?)
     ON CONFLICT(email_hash) DO NOTHING`,
    [emailHash(email), new Date().toISOString()],
  );
}

export function marketingFooter(unsubscribeUrl: string): { text: string; html: string } {
  const address = jetMailingAddress();
  const text = `\n\nJet\n${address}\nUnsubscribe: ${unsubscribeUrl}`;
  const html = `<p style="margin-top:24px;font-size:12px;color:#444">Jet<br>${address}<br><a href="${unsubscribeUrl}">Unsubscribe</a></p>`;
  return { text, html };
}

/**
 * Marketing and follow-up mail. Quote and booking mail must not use this.
 * When JET_MAILING_ADDRESS is unset, the send is skipped.
 */
export async function sendMarketingEmail(to: string, subject: string, body: string): Promise<'sent' | 'skipped'> {
  if (!jetMailingAddress()) {
    logWarn('JET_MAILING_ADDRESS is unset; marketing email was not sent');
    return 'skipped';
  }
  if (await isEmailSuppressed(to)) return 'skipped';
  const token = unsubscribeToken(to);
  const base = (process.env.PUBLIC_BASE_URL || 'https://visual-intake-demo.onrender.com').replace(/\/$/, '');
  const url = `${base}/api/unsubscribe/${token}`;
  const footer = marketingFooter(url);
  const mailed = await sendOwnerMail(to, subject, `${body}${footer.text}`);
  return mailed === 'sent' ? 'sent' : 'skipped';
}

function page(message: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Jet</title></head><body><p>${message}</p></body></html>`;
}

export function mountUnsubscribe(app: Express): void {
  app.get('/api/unsubscribe/:token', async (req: Request, res: Response) => {
    const email = emailFromUnsubscribeToken(req.params.token);
    if (!email) {
      res.status(400).type('html').send(page('This unsubscribe link is not valid.'));
      return;
    }
    await suppressEmail(email);
    res.type('html').send(page('You are unsubscribed from Jet marketing email. Estimate and booking messages are not affected.'));
  });
  app.post('/api/unsubscribe/:token', async (req: Request, res: Response) => {
    const email = emailFromUnsubscribeToken(req.params.token);
    if (!email) {
      res.status(400).json({ error: 'This unsubscribe link is not valid.' });
      return;
    }
    await suppressEmail(email);
    res.json({ ok: true });
  });
}
