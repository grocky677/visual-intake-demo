import { cleanBusinessName } from '../shared/clean';
import { normalizeOwnerId } from '../shared/ownerId';
import { isMode, type Mode } from '../shared/types';

const tradeEnv = (import.meta.env.VITE_TRADE_SLUG || '').trim();

/** Empty on the main app. A standalone build sets one active trade. */
export const TRADE_SITE_SLUG: Mode | '' = isMode(tradeEnv) ? tradeEnv : '';

/** Baked at build time. The main app sends the demo slice. */
export const TRADE_SITE_OWNER_ID = normalizeOwnerId(import.meta.env.VITE_OWNER_ID);

export const TRADE_SITE_BUSINESS_NAME = (import.meta.env.VITE_BUSINESS_NAME || '').trim();

/** Display name override for a standalone build. Null keeps the server name. */
export function lockedBusinessName(): string | null {
  if (!TRADE_SITE_BUSINESS_NAME) return null;
  return cleanBusinessName(TRADE_SITE_BUSINESS_NAME);
}

function apiOrigin(): string {
  return (import.meta.env.VITE_API_ORIGIN || '').trim().replace(/\/$/, '');
}

/** Prefix API calls when a standalone site talks to the shared backend. */
export function apiUrl(path: string): string {
  const origin = apiOrigin();
  if (!origin || !path.startsWith('/')) return path;
  return origin + path;
}

export function apiWebSocketUrl(path: string): string {
  const origin = apiOrigin();
  if (!origin) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${path}`;
  }
  const url = new URL(origin);
  const proto = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${url.host}${path}`;
}
