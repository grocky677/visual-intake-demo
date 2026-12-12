import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEMO_TENANT_ID } from '../shared/tenant';
import { seal } from './crypto';
import { dataDir } from './db';
import { getMedia, putMedia } from './store';

function tenantFromMediaKey(key: string): string {
  const match = /^t\/([0-9a-f-]{36})\//i.exec(key);
  return match?.[1] || DEMO_TENANT_ID;
}

export type MediaDriver = 'local' | 'postgres' | 's3';

export function mediaDriver(): MediaDriver {
  if (process.env.S3_BUCKET?.trim() && process.env.S3_ACCESS_KEY_ID?.trim() && process.env.S3_SECRET_ACCESS_KEY?.trim()) return 's3';
  if (process.env.DATABASE_URL?.trim() && process.env.MEDIA_STORE === 'postgres') return 'postgres';
  return 'local';
}

export function s3Endpoint(): string {
  const custom = process.env.S3_ENDPOINT?.trim();
  if (custom) return custom.replace(/\/$/, '');
  const region = process.env.S3_REGION?.trim() || 'us-west-2';
  return `https://s3.${region}.amazonaws.com`;
}

export async function storeObject(key: string, mime: string, bytes: Buffer): Promise<{ driver: MediaDriver; stored: boolean }> {
  const driver = mediaDriver();
  if (driver === 's3') return { driver, stored: await putS3(key, mime, bytes) };
  if (driver === 'postgres') {
    await putMedia(key, mime, bytes, tenantFromMediaKey(key));
    return { driver, stored: true };
  }
  const safe = key.replace(/[^a-zA-Z0-9._/-]/g, '_');
  const file = path.join(dataDir(), 'media', safe);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, seal(bytes));
  return { driver: 'local', stored: true };
}

export async function readObject(key: string): Promise<Buffer | null> {
  const driver = mediaDriver();
  if (driver === 'postgres') {
    const found = await getMedia(key, tenantFromMediaKey(key));
    return found?.bytes ?? null;
  }
  if (driver === 's3') return null;
  const safe = key.replace(/[^a-zA-Z0-9._/-]/g, '_');
  const file = path.join(dataDir(), 'media', safe);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file);
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

/** AWS SigV4 signature for a PUT. Used when S3 or Cloudflare R2 credentials are present. */
export function signS3Put(input: { method?: string; key: string; payload: Buffer; now?: Date; secret: string; region: string }): string {
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = createHash('sha256').update(input.payload).digest('hex');
  const canonical = [`${input.method || 'PUT'}\n/${input.key}\n\n\nhost:example\n\nhost\n${payloadHash}`].join('');
  const requestHash = createHash('sha256').update(canonical).digest('hex');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${requestHash}`;
  return createHmac('sha256', awsSigningKey(input.secret, day, input.region)).update(toSign).digest('hex');
}

async function putS3(key: string, mime: string, bytes: Buffer): Promise<boolean> {
  const bucket = process.env.S3_BUCKET?.trim() || '';
  const access = process.env.S3_ACCESS_KEY_ID?.trim() || '';
  const secret = process.env.S3_SECRET_ACCESS_KEY || '';
  if (!bucket || !access || !secret) return false;
  const region = process.env.S3_REGION?.trim() || 'auto';
  const endpoint = s3Endpoint();
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const payloadHash = createHash('sha256').update(bytes).digest('hex');
  const host = new URL(endpoint).host;
  const canonicalUri = `/${bucket}/${key}`;
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signed = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = `PUT\n${canonicalUri}\n\n${canonicalHeaders}\n${signed}\n${payloadHash}`;
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const requestHash = createHash('sha256').update(canonical).digest('hex');
  const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${requestHash}`;
  const signature = createHmac('sha256', awsSigningKey(secret, day, region)).update(toSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  try {
    const response = await fetch(`${endpoint}${canonicalUri}`, {
      method: 'PUT',
      headers: {
        'Content-Type': mime,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        Authorization: authorization,
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function awsSigningKey(secret: string, day: string, region: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
}
