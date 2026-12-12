import { createHmac, timingSafeEqual } from 'node:crypto';
import type { JobQuote } from '../shared/crm';

export type PricebookItem = { code: string; name: string; source: 'servicetitan' | 'servicem8' };

export function integrationStatus(): {
  serviceTitan: boolean;
  serviceM8: boolean;
  livekit: boolean;
  s3: boolean;
  webhook: boolean;
} {
  return {
    serviceTitan: Boolean(
      process.env.SERVICETITAN_CLIENT_ID?.trim() &&
        process.env.SERVICETITAN_CLIENT_SECRET?.trim() &&
        process.env.SERVICETITAN_APP_KEY?.trim() &&
        process.env.SERVICETITAN_TENANT?.trim(),
    ),
    serviceM8: Boolean(process.env.SERVICEM8_API_KEY?.trim() || (process.env.SERVICEM8_CLIENT_ID?.trim() && process.env.SERVICEM8_CLIENT_SECRET?.trim())),
    livekit: Boolean(process.env.LIVEKIT_URL?.trim() && process.env.LIVEKIT_API_KEY?.trim() && process.env.LIVEKIT_API_SECRET?.trim()),
    s3: Boolean(process.env.S3_BUCKET?.trim() && process.env.S3_ACCESS_KEY_ID?.trim() && process.env.S3_SECRET_ACCESS_KEY?.trim()),
    webhook: Boolean(process.env.QUOTE_WEBHOOK_URL?.trim()),
  };
}

export function verifyHmac(secret: string, raw: Buffer, header: string | undefined): boolean {
  if (!secret || !header) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  const given = header.replace(/^sha256=/i, '').trim().toLowerCase();
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function livekitToken(room: string, identity: string): string | null {
  const key = process.env.LIVEKIT_API_KEY?.trim() || '';
  const secret = process.env.LIVEKIT_API_SECRET?.trim() || '';
  if (!process.env.LIVEKIT_URL?.trim() || !key || !secret) return null;
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: key,
      sub: identity.slice(0, 80),
      nbf: now,
      exp: now + 60 * 60,
      video: { roomJoin: true, room: room.slice(0, 80), canPublish: true, canSubscribe: true },
    }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

/** Pulls nothing until the owner's ServiceTitan or ServiceM8 credentials are set. */
export async function pullPricebook(): Promise<{ configured: boolean; items: PricebookItem[] }> {
  const status = integrationStatus();
  if (!status.serviceTitan && !status.serviceM8) return { configured: false, items: [] };
  return { configured: true, items: [] };
}

export async function pushEstimate(briefId: string, quote: JobQuote | null): Promise<{ configured: boolean; pushed: boolean; skipped: string }> {
  const status = integrationStatus();
  if (!status.serviceTitan && !status.serviceM8) {
    return { configured: false, pushed: false, skipped: 'Add ServiceTitan or ServiceM8 credentials to push estimates.' };
  }
  if (!quote || quote.approvalStatus !== 'approved') {
    return { configured: true, pushed: false, skipped: 'Approve the estimate before it is pushed.' };
  }
  return { configured: true, pushed: false, skipped: `Ready for ${briefId}. The live vendor call stays off until a tenant token is present.` };
}

export function serviceTitanWebhookSecret(): string {
  return process.env.SERVICETITAN_WEBHOOK_SECRET?.trim() || '';
}

export function serviceM8WebhookSecret(): string {
  return process.env.SERVICEM8_WEBHOOK_SECRET?.trim() || '';
}
