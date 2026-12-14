import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { isMode, type Mode } from '../shared/types';
import { isConfiguredOwner, UNASSIGNED_OWNER_ID } from './ownerRegistry';
import { isProduction } from './production';

/** Jet Owner Dashboard on Render. calljetai.com is the same dashboard host. */
export const DASHBOARD_ORIGIN = 'https://noblezu-landing.onrender.com';

/** Apex and www. www redirects to the apex; both are still sent as Origin. */
export const CALLJET_LANDING_ORIGINS = ['https://calljetai.com', 'https://www.calljetai.com'] as const;

/** Landing hosts that behave like the owner dashboard. Exact strings only. */
const LANDING_ORIGINS: readonly string[] = [DASHBOARD_ORIGIN, ...CALLJET_LANDING_ORIGINS];

/** The API host. Same-origin calls do not need CORS; this origin is still listed. */
export const DEMO_ORIGIN = 'https://visual-intake-demo.onrender.com';

/**
 * Active standalone trade sites. Electrical was taken down and is intentionally absent.
 * The personal jayver and johnpaul sites were removed.
 * Each onrender host and its calljetai.com subdomain are one allowlist entry.
 */
const TRADE_HOSTS: readonly { onrender: string; calljet: string; mode: Mode }[] = [
  { onrender: 'https://jet-hvac.onrender.com', calljet: 'https://hvac.calljetai.com', mode: 'hvac' },
  { onrender: 'https://jet-plumbing.onrender.com', calljet: 'https://plumbing.calljetai.com', mode: 'plumbing' },
  { onrender: 'https://jet-appliance-repair.onrender.com', calljet: 'https://appliance.calljetai.com', mode: 'appliance-repair' },
  { onrender: 'https://jet-auto-body.onrender.com', calljet: 'https://autobody.calljetai.com', mode: 'auto-body' },
  { onrender: 'https://jet-roofing.onrender.com', calljet: 'https://roofing.calljetai.com', mode: 'roofing' },
  { onrender: 'https://jet-fence.onrender.com', calljet: 'https://fence.calljetai.com', mode: 'fence' },
];

export const TRADE_SITE_ORIGINS: readonly string[] = TRADE_HOSTS.map((host) => host.onrender);
export const CALLJET_TRADE_ORIGINS: readonly string[] = TRADE_HOSTS.map((host) => host.calljet);

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/;

/** Exact origins only. A name that merely starts with jet- or ends with calljetai.com is not trusted. */
const ORIGIN_MODE: Record<string, Mode> = {};
/** calljetai hosts inherit the lead owner of the matching onrender origin. They are not separate map keys. */
const LEAD_ORIGIN_ALIAS: Record<string, string> = {};
for (const host of TRADE_HOSTS) {
  ORIGIN_MODE[host.onrender] = host.mode;
  ORIGIN_MODE[host.calljet] = host.mode;
  LEAD_ORIGIN_ALIAS[host.calljet] = host.onrender;
}
for (const origin of CALLJET_LANDING_ORIGINS) LEAD_ORIGIN_ALIAS[origin] = DASHBOARD_ORIGIN;

function isLandingOrigin(origin: string): boolean {
  return LANDING_ORIGINS.includes(origin);
}

export const PUBLIC_CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
export const PUBLIC_CORS_HEADERS = 'Content-Type, Authorization, X-Intake-Token, X-Jet-Session, X-Jet-CSRF';

/** Dashboard origins that may send credentialed owner cookies. The production dashboard and calljetai.com are always included. */
export function isOwnerCredentialOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  if (isLandingOrigin(origin)) return true;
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
  const mode = ORIGIN_MODE[origin];
  if (!mode || !isMode(mode)) return null;
  return mode;
}

export function isAllowedPublicOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  if (isLandingOrigin(origin) || origin === DEMO_ORIGIN) return true;
  if (!isProduction() && LOCAL.test(origin)) return true;
  return Boolean(tradeLockedByOrigin(origin));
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
  const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  let allow = publicCorsOrigin(raw || undefined);
  if (!raw && authorization) allow = null;
  if (allow) res.setHeader('Access-Control-Allow-Origin', allow);
  if (allow && allow === raw && isOwnerCredentialOrigin(raw)) {
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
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
 * Used only when LEAD_OWNER_MAP is unset. Landing hosts route to owner "jet"
 * when that login exists. Trade hosts are omitted on purpose so they stay
 * unassigned, the same as the onrender trade sites.
 * On Render, set LEAD_OWNER_MAP to this object plus any other existing keys.
 * Do not add the trade subdomains.
 */
const DEFAULT_LEAD_OWNER_BY_ORIGIN: Record<string, string> = {
  [DASHBOARD_ORIGIN]: 'jet',
  'https://calljetai.com': 'jet',
  'https://www.calljetai.com': 'jet',
};

function leadOwnerMap(): Record<string, string> {
  const raw = (process.env.LEAD_OWNER_MAP || '').trim();
  if (!raw) return { ...DEFAULT_LEAD_OWNER_BY_ORIGIN };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [origin, ownerId] of Object.entries(parsed)) {
      if (typeof ownerId === 'string' && ownerId.trim()) out[origin] = ownerId.trim().toLowerCase();
    }
    return out;
  } catch {
    return {};
  }
}

function mappedOwnerId(origin: string): string | undefined {
  const map = leadOwnerMap();
  if (map[origin]) return map[origin];
  const alias = LEAD_ORIGIN_ALIAS[origin];
  if (alias && map[alias]) return map[alias];
  return undefined;
}

export type LeadAssignment = { ownerId: string; held: boolean };

/**
 * The server picks the owner. The visitor's ownerId is ignored.
 * A mapped or default owner is used only when that id has a configured login.
 * Anything else is stored under the locked holding owner so the lead is not lost.
 * Unknown origins and missing Origin headers never land in a real owner's list.
 */
export function assignLeadOwner(origin: string): LeadAssignment {
  const allowed = Boolean(origin) && isAllowedPublicOrigin(origin);
  if (!allowed) return { ownerId: UNASSIGNED_OWNER_ID, held: true };
  const mapped = mappedOwnerId(origin);
  if (mapped) {
    if (isConfiguredOwner(mapped)) return { ownerId: mapped, held: false };
    return { ownerId: UNASSIGNED_OWNER_ID, held: true };
  }
  const fallback = (process.env.DEFAULT_LEAD_OWNER || '').trim().toLowerCase();
  if (fallback && isConfiguredOwner(fallback)) return { ownerId: fallback, held: false };
  return { ownerId: UNASSIGNED_OWNER_ID, held: true };
}

/** Kept for existing callers. The second argument is ignored on purpose. */
export function ownerIdForPost(origin: string, _requested?: string): string {
  return assignLeadOwner(origin).ownerId;
}
