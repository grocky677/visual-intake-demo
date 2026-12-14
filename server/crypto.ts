import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const PREFIX = Buffer.from('VI1');
const VERSIONED = Buffer.from('VI2');

function keyFrom(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (trimmed.length < 16) return null;
  return createHash('sha256').update(trimmed).digest();
}

export function encryptionKey(): Buffer | null {
  return keyFrom(process.env.DATA_ENCRYPTION_KEY || '');
}

export function currentKeyId(): string {
  return (process.env.DATA_ENCRYPTION_KEY_ID || '1').trim() || '1';
}

function previousKey(): Buffer | null {
  return keyFrom(process.env.DATA_ENCRYPTION_KEY_PREVIOUS || '');
}

export function encryptionEnabled(): boolean {
  return encryptionKey() !== null;
}

function sealWith(key: Buffer, plain: Buffer): { iv: Buffer; tag: Buffer; body: Buffer } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), body };
}

function openWith(key: Buffer, iv: Buffer, tag: Buffer, body: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/** AES-256-GCM when DATA_ENCRYPTION_KEY is set. New ciphertext records the key id. The current key stays version 1. */
export function seal(plain: Buffer): Buffer {
  const key = encryptionKey();
  if (!key) return plain;
  const id = Buffer.from(currentKeyId().slice(0, 32), 'utf8');
  const sealed = sealWith(key, plain);
  return Buffer.concat([VERSIONED, Buffer.from([id.length]), id, sealed.iv, sealed.tag, sealed.body]);
}

function openLegacy(blob: Buffer): Buffer {
  if (blob.length < PREFIX.length + 12 + 16 || !blob.subarray(0, PREFIX.length).equals(PREFIX)) return blob;
  const key = encryptionKey();
  if (!key) return blob;
  const iv = blob.subarray(PREFIX.length, PREFIX.length + 12);
  const tag = blob.subarray(PREFIX.length + 12, PREFIX.length + 28);
  const body = blob.subarray(PREFIX.length + 28);
  return openWith(key, iv, tag, body);
}

export function openSealed(blob: Buffer): Buffer {
  if (blob.length >= PREFIX.length && blob.subarray(0, PREFIX.length).equals(PREFIX) && !blob.subarray(0, VERSIONED.length).equals(VERSIONED)) {
    return openLegacy(blob);
  }
  if (blob.length < VERSIONED.length + 1 + 12 + 16 || !blob.subarray(0, VERSIONED.length).equals(VERSIONED)) return blob;
  const idLength = blob[VERSIONED.length];
  const idStart = VERSIONED.length + 1;
  const idEnd = idStart + idLength;
  if (!idLength || idEnd + 12 + 16 > blob.length) throw new Error('Sealed data could not be opened.');
  const id = blob.subarray(idStart, idEnd).toString('utf8');
  const iv = blob.subarray(idEnd, idEnd + 12);
  const tag = blob.subarray(idEnd + 12, idEnd + 28);
  const body = blob.subarray(idEnd + 28);
  const keys: Buffer[] = [];
  if (id === currentKeyId()) {
    const current = encryptionKey();
    if (current) keys.push(current);
  }
  const previous = previousKey();
  if (previous) keys.push(previous);
  const current = encryptionKey();
  if (current && !keys.includes(current)) keys.push(current);
  for (const key of keys) {
    try {
      return openWith(key, iv, tag, body);
    } catch {
      /* try the next configured key; never log key material */
    }
  }
  throw new Error('Sealed data could not be opened.');
}

export function isSealed(blob: Buffer): boolean {
  const legacy = blob.length >= PREFIX.length && blob.subarray(0, PREFIX.length).equals(PREFIX);
  const versioned = blob.length >= VERSIONED.length && blob.subarray(0, VERSIONED.length).equals(VERSIONED);
  return legacy || versioned;
}
