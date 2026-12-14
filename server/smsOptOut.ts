import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import express from 'express';
import { openDatabase } from './db';
import { normalizeUsE164 } from './quoteNotifications';

const TABLE = `CREATE TABLE IF NOT EXISTS sms_opt_outs (
  phone TEXT PRIMARY KEY,
  opted_out_at TEXT,
  source TEXT NOT NULL DEFAULT ''
)`;

const STOP = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit']);
const START = new Set(['start', 'yes', 'unstop']);

let ready: Promise<void> | null = null;

async function ensureTable(): Promise<void> {
  if (!ready) {
    ready = openDatabase().then((db) => db.exec(TABLE)).catch((error) => {
      ready = null;
      throw error;
    });
  }
  await ready;
}

export function twilioSignature(url: string, params: Record<string, string>, token: string): string {
  const base = url + Object.keys(params).sort().reduce((data, key) => data + key + params[key], '');
  return createHmac('sha1', token).update(base).digest('base64');
}

export function twilioSignatureOk(url: string, params: Record<string, string>, presented: string, token: string): boolean {
  if (!token || !presented) return false;
  const expected = twilioSignature(url, params, token);
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export async function isDoNotText(phone: string): Promise<boolean> {
  const normalized = normalizeUsE164(phone);
  if (!normalized) return false;
  await ensureTable();
  const db = await openDatabase();
  const row = await db.get<{ opted_out_at: string | null }>('SELECT opted_out_at FROM sms_opt_outs WHERE phone = ?', [normalized]);
  return Boolean(row?.opted_out_at);
}

export async function setDoNotText(phone: string, optedOut: boolean, source: string): Promise<void> {
  const normalized = normalizeUsE164(phone);
  if (!normalized) return;
  await ensureTable();
  const db = await openDatabase();
  if (optedOut) {
    await db.run(
      `INSERT INTO sms_opt_outs (phone, opted_out_at, source) VALUES (?, ?, ?)
       ON CONFLICT(phone) DO UPDATE SET opted_out_at = excluded.opted_out_at, source = excluded.source`,
      [normalized, new Date().toISOString(), source.slice(0, 40)],
    );
    return;
  }
  await db.run(
    `INSERT INTO sms_opt_outs (phone, opted_out_at, source) VALUES (?, NULL, ?)
     ON CONFLICT(phone) DO UPDATE SET opted_out_at = NULL, source = excluded.source`,
    [normalized, source.slice(0, 40)],
  );
}

function twiml(message: string): string {
  const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${safe}</Message></Response>`;
}

function webhookUrl(req: Request): string {
  const configured = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  const path = req.originalUrl || req.url || '/api/webhooks/twilio/sms';
  if (configured) return `${configured}${path.startsWith('/') ? path : `/${path}`}`;
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  return `${proto}://${host}${path}`;
}

export function mountTwilioSms(app: Express): void {
  app.post('/api/webhooks/twilio/sms', express.urlencoded({ extended: false }), async (req: Request, res: Response) => {
    const params: Record<string, string> = {};
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    for (const [key, value] of Object.entries(body)) {
      if (typeof value === 'string') params[key] = value;
    }
    const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
    const signature = req.get('x-twilio-signature') || '';
    if (!twilioSignatureOk(webhookUrl(req), params, signature, token)) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }
    const from = params.From || '';
    const word = (params.Body || '').trim().toLowerCase();
    res.type('text/xml');
    if (STOP.has(word)) {
      await setDoNotText(from, true, 'stop');
      res.send(twiml('You are opted out of Jet texts. Reply START to opt back in.'));
      return;
    }
    if (START.has(word)) {
      await setDoNotText(from, false, 'start');
      res.send(twiml('You are opted back in to Jet texts. Reply STOP to opt out.'));
      return;
    }
    if (word === 'help') {
      res.send(twiml('Jet estimate texts. Reply STOP to opt out. Msg & data rates may apply.'));
      return;
    }
    res.send(twiml('Jet received your message. Reply STOP to opt out or HELP for help.'));
  });
}
