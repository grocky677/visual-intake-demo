import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { isMode, type Mode } from '../shared/types';
import { isConfiguredOwner, UNASSIGNED_OWNER_ID } from './ownerRegistry';
import { isProduction } from './production';

/** Jet Owner Dashboard. */
export const DASHBOARD_ORIGIN = 'https://noblezu-landing.onrender.com';

/** The API host. Same-origin calls do not need CORS; this origin is still listed. */
export const DEMO_ORIGIN = 'https://visual-intake-demo.onrender.com';

/**
 * Active standalone trade sites. Electrical was taken down and is intentionally absent.
 * The personal jayver and johnpaul sites were removed.
 */
export const TRADE_SITE_ORIGINS: readonly string[] = [
  'https://jet-hvac.onrender.com',
  'https://jet-plumbing.onrender.com',
  'https://jet-appliance-repair.onrender.com',
  'https://jet-auto-body.onrender.com',
  'https://jet-roofing.onrender.com',
  'https://jet-fence.onrender.com',
] as const;

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/;

/** Exact origins only. A name that merely starts with jet- is not trusted. */
const ORIGIN_MODE: Record<string, Mode> = {
  'https://jet-hvac.onrender.com': 'hvac',
  'https://jet-plumbing.onrender.com': 'plumbing',
  'https://jet-appliance-repair.onrender.com': 'appliance-repair',
  'https://jet-auto-body.onrender.com': 'auto-body',
  'https://jet-roofing.onrender.com': 'roofing',
  'https://jet-fence.onrender.com': 'fence',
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
  const mode = ORIGIN_MODE[origin];
  if (!mode || !isMode(mode)) return null;
  return mode;
}

export function isAllowedPublicOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  if (origin === DASHBOARD_ORIGIN || origin === DEMO_ORIGIN) return true;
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
  if (raw === DASHBOARD_ORIGIN && allow === DASHBOARD_ORIGIN) {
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

function leadOwnerMap(): Record<string, string> {
  const raw = (process.env.LEAD_OWNER_MAP || '').trim();
  if (!raw) return {};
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
  const mapped = leadOwnerMap()[origin];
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
