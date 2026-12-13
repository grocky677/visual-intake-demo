import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { isMode, type Mode } from '../shared/types';

/** Jet Owner Dashboard. */
export const DASHBOARD_ORIGIN = 'https://noblezu-landing.onrender.com';

/** The API host. Same-origin calls do not need CORS; this origin is still listed. */
export const DEMO_ORIGIN = 'https://visual-intake-demo.onrender.com';

export const TRADE_SITE_ORIGINS = [
  'https://jet-hvac.onrender.com',
  'https://jet-plumbing.onrender.com',
  'https://jet-roofing.onrender.com',
  'https://jet-electrical.onrender.com',
  'https://jet-appliance-repair.onrender.com',
  'https://jet-auto-body.onrender.com',
] as const;

const JET_SITE = /^https:\/\/jet-[a-z0-9-]+\.onrender\.com$/;
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/;
const LOCKED_SITE = /^https:\/\/jet-(appliance-repair|auto-body|electrical|hvac|plumbing|roofing)(?:-[a-z0-9-]+)?\.onrender\.com$/;

export const PUBLIC_CORS_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
export const PUBLIC_CORS_HEADERS = 'Content-Type, X-Intake-Token';

export function isAllowedPublicOrigin(origin: string): boolean {
  if (origin === DASHBOARD_ORIGIN || origin === DEMO_ORIGIN) return true;
  if ((TRADE_SITE_ORIGINS as readonly string[]).includes(origin)) return true;
  if (JET_SITE.test(origin)) return true;
  if (LOCAL.test(origin)) return true;
  return false;
}

/** Access-Control-Allow-Origin value. Null means this browser origin is not allowed. */
export function publicCorsOrigin(origin: string | undefined): string | null {
  if (!origin) return '*';
  if (isAllowedPublicOrigin(origin)) return origin;
  return null;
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

/**
 * A known trade static site may only open a session for its own trade.
 * The combined API host, the owner dashboard, and local dev are not locked.
 */
export function tradeLockedByOrigin(origin: string | undefined): Mode | null {
  if (!origin) return null;
  const match = LOCKED_SITE.exec(origin);
  if (!match) return null;
  return isMode(match[1]) ? match[1] : null;
}

export function modeFitsOrigin(origin: string | undefined, mode: Mode): boolean {
  const locked = tradeLockedByOrigin(origin);
  return !locked || locked === mode;
}
