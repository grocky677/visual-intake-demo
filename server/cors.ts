import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { DEFAULT_OWNER_ID, JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID, normalizeOwnerId } from '../shared/ownerId';
import { isMode, type Mode } from '../shared/types';

/** Jet Owner Dashboard. */
export const DASHBOARD_ORIGIN = 'https://noblezu-landing.onrender.com';

/** The API host. Same-origin calls do not need CORS; this origin is still listed. */
export const DEMO_ORIGIN = 'https://visual-intake-demo.onrender.com';

/** Personal Heating & Cooling site. Posts land in the jayver estimate slice. */
export const JAYVER_HVAC_ORIGIN = 'https://jet-jayver-hvac.onrender.com';

/** Personal Auto Body site. Posts land in the johnpaul estimate slice. */
export const JOHNPAUL_AUTO_ORIGIN = 'https://jet-johnpaul-auto-body.onrender.com';

/**
 * Active standalone trade sites. Electrical was taken down and is intentionally absent.
 * Roofing and fence are live again.
 */
export const TRADE_SITE_ORIGINS: readonly string[] = [
  'https://jet-hvac.onrender.com',
  'https://jet-plumbing.onrender.com',
  'https://jet-appliance-repair.onrender.com',
  'https://jet-auto-body.onrender.com',
  'https://jet-roofing.onrender.com',
  'https://jet-fence.onrender.com',
  JAYVER_HVAC_ORIGIN,
  JOHNPAUL_AUTO_ORIGIN,
] as const;

const RETIRED_TRADES = new Set<Mode>(['electrical']);
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/;
const LOCKED_SITE = /^https:\/\/jet-(appliance-repair|auto-body|electrical|fence|hvac|plumbing|roofing)(?:-[a-z0-9-]+)?\.onrender\.com$/;

const PERSONAL_ORIGIN_MODE: Record<string, Mode> = {
  [JAYVER_HVAC_ORIGIN]: 'hvac',
  [JOHNPAUL_AUTO_ORIGIN]: 'auto-body',
};

const ORIGIN_OWNER: Record<string, string> = {
  [JAYVER_HVAC_ORIGIN]: JAYVER_OWNER_ID,
  [JOHNPAUL_AUTO_ORIGIN]: JOHNPAUL_OWNER_ID,
};

export const PUBLIC_CORS_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
export const PUBLIC_CORS_HEADERS = 'Content-Type, Authorization, X-Intake-Token, X-Jet-Session, X-Jet-CSRF';

/** Dashboard origins that may send credentialed owner cookies. The production dashboard is always included. */
export function isOwnerCredentialOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  if (origin === DASHBOARD_ORIGIN) return true;
  const extra = (process.env.OWNER_DASHBOARD_ORIGINS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return extra.includes(origin);
}

/**
 * A known trade host may only open a session for its own trade.
 * Personal sites are locked by their full origin. Retired trades still resolve
 * so an old hostname gets that trade's disclaimer, but they are not allowed.
 */
export function tradeLockedByOrigin(origin: string | undefined): Mode | null {
  if (!origin) return null;
  const personal = PERSONAL_ORIGIN_MODE[origin];
  if (personal) return personal;
  const match = LOCKED_SITE.exec(origin);
  if (!match || !isMode(match[1])) return null;
  return match[1];
}

export function isAllowedPublicOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  if (origin === DASHBOARD_ORIGIN || origin === DEMO_ORIGIN) return true;
  if (LOCAL.test(origin)) return true;
  const locked = tradeLockedByOrigin(origin);
  if (!locked || RETIRED_TRADES.has(locked)) return false;
  return true;
}

/** Access-Control-Allow-Origin value. Null means this browser origin is not allowed. */
export function publicCorsOrigin(origin: string | undefined): string | null {
  if (!origin) return '*';
  if (isAllowedPublicOrigin(origin)) return origin;
  return null;
}

export function dashboardCorsOrigin(origin: string | undefined): string {
  return publicCorsOrigin(origin) ?? '';
}

export function applyPublicCors(req: Request | IncomingMessage, res: Response): void {
  const raw = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const allow = publicCorsOrigin(raw || undefined);
  if (allow) res.setHeader('Access-Control-Allow-Origin', allow);
  res.setHeader('Access-Control-Allow-Methods', PUBLIC_CORS_METHODS);
  res.setHeader('Access-Control-Allow-Headers', PUBLIC_CORS_HEADERS);
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
}

export function publicCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  applyPublicCors(req, res);
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
}

/** The combined API host, the owner dashboard, and local dev are not locked. */
export function modeFitsOrigin(origin: string | undefined, mode: string): boolean {
  const locked = tradeLockedByOrigin(origin);
  return !locked || locked === mode;
}

/** 400 when a locked site is asked for a different trade. */
export function tradeModeError(origin: string, mode: string | null | undefined): string | null {
  if (!origin || !mode) return null;
  if (modeFitsOrigin(origin, mode)) return null;
  if (!tradeLockedByOrigin(origin)) return null;
  return 'This site only handles its own trade.';
}

const TRADE_LABELS: Record<string, Mode> = {
  hvac: 'hvac',
  'heating & cooling': 'hvac',
  plumbing: 'plumbing',
  'auto body': 'auto-body',
  'auto-body': 'auto-body',
  'auto body & detailing': 'auto-body',
  'auto body & collision': 'auto-body',
  'appliance repair': 'appliance-repair',
  'appliance-repair': 'appliance-repair',
  roofing: 'roofing',
  electrical: 'electrical',
  fence: 'fence',
  'fence & gate pros': 'fence',
  'jet fence & gate': 'fence',
};

export function modeFromTradeLabel(value: string): Mode | null {
  const key = value.trim().toLowerCase();
  if (isMode(key)) return key;
  return TRADE_LABELS[key] || null;
}

/**
 * Owner slice for a customer estimate post.
 * Each personal site always writes its own slice. A different browser origin
 * cannot claim a personal slice. A missing origin keeps the requested id so
 * same-process publishing and non-browser clients still work.
 */
export function ownerIdForPost(origin: string, requested: string): string {
  const normalized = normalizeOwnerId(requested);
  const pinned = ORIGIN_OWNER[origin];
  if (pinned) return pinned;
  if (normalized !== DEFAULT_OWNER_ID && origin) return DEFAULT_OWNER_ID;
  if (normalized !== DEFAULT_OWNER_ID) return normalized;
  const fromEnv = (process.env.OWNER_ID || '').trim();
  if (!origin && fromEnv) return normalizeOwnerId(fromEnv);
  return normalized;
}
