import type { Request, Response } from 'express';
import { DEFAULT_OWNER_ID, JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID, normalizeOwnerId } from '../shared/ownerId';
import { isMode, type Mode } from '../shared/types';

/** Jet owner dashboard. */
export const DASHBOARD_ORIGIN = 'https://noblezu-landing.onrender.com';

/** Personal Heating & Cooling site. Posts land in the jayver estimate slice. */
export const JAYVER_HVAC_ORIGIN = 'https://jet-jayver-hvac.onrender.com';

/** Personal Auto Body site. Posts land in the johnpaul estimate slice. */
export const JOHNPAUL_AUTO_ORIGIN = 'https://jet-johnpaul-auto-body.onrender.com';

const MAIN_APP_ORIGIN = 'https://visual-intake-demo.onrender.com';

/**
 * Active standalone trade sites. Roofing and electrical were taken down and
 * are intentionally absent.
 */
const TRADE_ORIGIN_MODES = [
  ['https://jet-hvac.onrender.com', 'hvac'],
  ['https://jet-plumbing.onrender.com', 'plumbing'],
  ['https://jet-appliance-repair.onrender.com', 'appliance-repair'],
  ['https://jet-auto-body.onrender.com', 'auto-body'],
  [JAYVER_HVAC_ORIGIN, 'hvac'],
  [JOHNPAUL_AUTO_ORIGIN, 'auto-body'],
] as const;

export const TRADE_SITE_ORIGINS: readonly string[] = TRADE_ORIGIN_MODES.map(([origin]) => origin);

const ORIGIN_MODE: Record<string, Mode> = Object.fromEntries(TRADE_ORIGIN_MODES);

const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

/** Browser origins that may call the public API. */
export function isAllowedPublicOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  if (ORIGIN_MODE[origin]) return true;
  if (origin === DASHBOARD_ORIGIN || origin === MAIN_APP_ORIGIN) return true;
  return LOCAL_ORIGIN.test(origin);
}

/**
 * Trade sites are locked to one mode. Other origins (the dashboard, localhost,
 * the main app) are not locked. An empty origin is not locked.
 */
export function modeFitsOrigin(origin: string, mode: string): boolean {
  const locked = ORIGIN_MODE[origin];
  if (!locked) return true;
  return locked === mode;
}

/** Human-readable 400 when a locked site is asked for a different trade. */
export function tradeModeError(origin: string, mode: string | null | undefined): string | null {
  if (!origin || !mode) return null;
  if (modeFitsOrigin(origin, mode)) return null;
  const expected = ORIGIN_MODE[origin];
  if (!expected) return null;
  return `This site only accepts ${expected} calls.`;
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
};

export function modeFromTradeLabel(value: string): Mode | null {
  const key = value.trim().toLowerCase();
  if (isMode(key)) return key;
  return TRADE_LABELS[key] || null;
}

const ORIGIN_OWNER: Record<string, string> = {
  [JAYVER_HVAC_ORIGIN]: JAYVER_OWNER_ID,
  [JOHNPAUL_AUTO_ORIGIN]: JOHNPAUL_OWNER_ID,
};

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

export function dashboardCorsOrigin(origin: string | undefined): string {
  if (!origin) return '*';
  if (isAllowedPublicOrigin(origin)) return origin;
  return '*';
}

/** Allow-Headers for public and dashboard CORS. Authorization is required for the owner token. */
export const PUBLIC_CORS_HEADERS = 'Content-Type, Authorization';

export function applyPublicCors(req: Request, res: Response): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  res.setHeader('Access-Control-Allow-Origin', dashboardCorsOrigin(origin || undefined));
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', PUBLIC_CORS_HEADERS);
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
}
