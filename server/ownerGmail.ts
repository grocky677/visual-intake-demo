import { logError, logWarn } from './log';
import { deliverSmtp, renderMail, type NoticeChannel } from './quoteNotifications';
import { encryptionEnabled, openSealed, seal } from './crypto';
import { ensureOwnerTables } from './ownerTables';

export type MailboxView = {
  status: 'not_connected' | 'connected' | 'needs_attention';
  address: string;
  attention: string;
};

type MailboxRow = {
  owner_id: string;
  gmail: string;
  secret: string;
  status: string;
  attention: string;
};

type GmailSender = (input: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
  data: string;
}) => Promise<void>;

let sender: GmailSender | null = null;

/** Tests replace the Gmail SMTP call. Production uses smtp.gmail.com. */
export function setGmailSmtpSender(next: GmailSender | null): void {
  sender = next;
}

export function normalizeAppPassword(raw: string): string | null {
  const stripped = raw.replace(/\s+/g, '');
  if (!/^[a-zA-Z0-9]{16}$/.test(stripped)) return null;
  return stripped;
}

export function normalizeGmailAddress(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length > 160 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return null;
  return email;
}

function sealPassword(password: string): string {
  if (!encryptionEnabled()) throw new Error('DATA_ENCRYPTION_KEY is required before a Gmail app password can be saved.');
  return seal(Buffer.from(password, 'utf8')).toString('base64');
}

function openPassword(stored: string): string {
  return openSealed(Buffer.from(stored, 'base64')).toString('utf8');
}

export function mailboxView(row: MailboxRow | undefined): MailboxView {
  if (!row) return { status: 'not_connected', address: '', attention: '' };
  if (row.status === 'needs_attention') {
    return { status: 'needs_attention', address: row.gmail, attention: row.attention || 'Gmail needs to be reconnected.' };
  }
  if (row.status === 'connected') return { status: 'connected', address: row.gmail, attention: '' };
  return { status: 'not_connected', address: '', attention: '' };
}

async function readRow(ownerId: string): Promise<MailboxRow | undefined> {
  const db = await ensureOwnerTables();
  return db.get<MailboxRow>('SELECT owner_id, gmail, secret, status, attention FROM owner_mailboxes WHERE owner_id = ?', [ownerId]);
}

export async function mailboxStatus(ownerId: string): Promise<MailboxView> {
  try {
    return mailboxView(await readRow(ownerId));
  } catch (error) {
    logError(error instanceof Error ? error.message : 'gmail status failed');
    return { status: 'not_connected', address: '', attention: '' };
  }
}

export async function disconnectMailbox(ownerId: string): Promise<void> {
  const db = await ensureOwnerTables();
  await db.run('DELETE FROM owner_mailboxes WHERE owner_id = ?', [ownerId]);
}

function ownerFromName(businessName: string): string {
  const clean = businessName.replace(/[\r\n"]/g, ' ').replace(/\s+via Jet$/i, '').replace(/\s+/g, ' ').trim();
  return (clean || 'Jet').slice(0, 120);
}

function isAuthFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return /smtp auth|535|534|authentication|invalid credentials|username and password not accepted|badcredentials/i.test(message);
}

async function markAttention(ownerId: string): Promise<void> {
  const db = await ensureOwnerTables();
  await db.run(
    `UPDATE owner_mailboxes SET status = 'needs_attention', attention = ?, updated_at = ? WHERE owner_id = ?`,
    ['Gmail rejected the app password. Reconnect Gmail in Settings.', new Date().toISOString(), ownerId],
  );
}

async function smtpGmail(input: { user: string; pass: string; from: string; to: string; data: string }): Promise<void> {
  const send = sender || deliverSmtp;
  try {
    await send({ host: 'smtp.gmail.com', port: 465, secure: true, ...input });
  } catch (error) {
    if (isAuthFailure(error)) throw error;
    await send({ host: 'smtp.gmail.com', port: 587, secure: false, ...input });
  }
}

export async function sendGmailTest(ownerId: string, gmail: string, appPassword: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const address = normalizeGmailAddress(gmail);
  const password = normalizeAppPassword(appPassword);
  if (!address) return { ok: false, error: 'Enter the Gmail address you want customers to see.' };
  if (!password) return { ok: false, error: 'Enter the 16-character Gmail app password. Spaces are removed automatically.' };
  if (!encryptionEnabled()) return { ok: false, error: 'DATA_ENCRYPTION_KEY is required before a Gmail app password can be saved.' };
  const raw = renderMail({
    fromName: 'Jet',
    fromAddress: address,
    to: address,
    subject: 'Jet Gmail test',
    text: 'This is a test from Jet. Your Gmail is connected, and customer email can send from this address.',
    html: '<p>This is a test from Jet. Your Gmail is connected, and customer email can send from this address.</p>',
  });
  try {
    await smtpGmail({ user: address, pass: password, from: address, to: address, data: raw });
  } catch (error) {
    logWarn(`owner gmail test failed for ${ownerId}`);
    if (isAuthFailure(error)) return { ok: false, error: 'Gmail refused that app password. Check the address and the 16-character password.' };
    return { ok: false, error: 'Could not reach Gmail. Try again in a moment.' };
  }
  const db = await ensureOwnerTables();
  const secret = sealPassword(password);
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO owner_mailboxes (owner_id, gmail, secret, status, attention, updated_at) VALUES (?, ?, ?, 'connected', '', ?)
     ON CONFLICT(owner_id) DO UPDATE SET gmail = excluded.gmail, secret = excluded.secret, status = 'connected', attention = '', updated_at = excluded.updated_at`,
    [ownerId, address, secret, now],
  );
  return { ok: true };
}

export type OwnerMailInput = {
  ownerId: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  fromName: string;
  calendar?: { method: 'REQUEST' | 'CANCEL'; body: string };
};

/**
 * Sends through the owner's Gmail when it is connected.
 * Returns null when the caller should use the Jet sender (not connected, or Gmail auth failed).
 */
export async function tryOwnerMailbox(input: OwnerMailInput): Promise<NoticeChannel | null> {
  const row = await readRow(input.ownerId);
  if (!row || (row.status !== 'connected' && row.status !== 'needs_attention')) return null;
  if (row.status === 'needs_attention') return null;
  let password = '';
  try {
    password = openPassword(row.secret);
  } catch (error) {
    logError(error instanceof Error ? 'owner gmail secret could not be opened' : 'owner gmail secret could not be opened');
    await markAttention(input.ownerId);
    return null;
  }
  const fromName = ownerFromName(input.fromName);
  const raw = renderMail({
    fromName,
    fromAddress: row.gmail,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
    // Replies and opt-out requests go to the owner's own Gmail, the same address customers see in From.
    replyTo: row.gmail,
    unsubscribe: row.gmail,
    calendar: input.calendar,
  });
  try {
    await smtpGmail({ user: row.gmail, pass: password, from: row.gmail, to: input.to, data: raw });
    return { to: input.to, status: 'sent', providerId: 'gmail' };
  } catch (error) {
    if (isAuthFailure(error)) {
      await markAttention(input.ownerId);
      logWarn(`owner gmail needs attention for ${input.ownerId}; fell back to Jet sender`);
      return null;
    }
    logWarn(`owner gmail send failed for ${input.ownerId}; fell back to Jet sender`);
    return null;
  }
}

/** Used by tests to prove the stored secret is not the password. */
export async function mailboxSecret(ownerId: string): Promise<string> {
  const row = await readRow(ownerId);
  return row?.secret || '';
}
