import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const PREFIX = Buffer.from('VI1');

export function encryptionKey(): Buffer | null {
  const raw = process.env.DATA_ENCRYPTION_KEY?.trim() || '';
  if (raw.length < 16) return null;
  return createHash('sha256').update(raw).digest();
}

export function encryptionEnabled(): boolean {
  return encryptionKey() !== null;
}

/** AES-256-GCM when DATA_ENCRYPTION_KEY is set. Otherwise the bytes are unchanged. */
export function seal(plain: Buffer): Buffer {
  const key = encryptionKey();
  if (!key) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([PREFIX, iv, tag, body]);
}

export function openSealed(blob: Buffer): Buffer {
  if (blob.length < PREFIX.length + 12 + 16 || !blob.subarray(0, PREFIX.length).equals(PREFIX)) return blob;
  const key = encryptionKey();
  if (!key) return blob;
  const iv = blob.subarray(PREFIX.length, PREFIX.length + 12);
  const tag = blob.subarray(PREFIX.length + 12, PREFIX.length + 28);
  const body = blob.subarray(PREFIX.length + 28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export function isSealed(blob: Buffer): boolean {
  return blob.length >= PREFIX.length && blob.subarray(0, PREFIX.length).equals(PREFIX);
}
