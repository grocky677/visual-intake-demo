import type { Request, Response } from 'express';
import { DEMO_TENANT_ID } from '../shared/tenant';
import type { AuthUser } from './auth';

/** Routes that stay reachable without a session. Everything else under /api requires an owner or super-admin. */
export function isPublicApi(req: Request): boolean {
  const path = req.path;
  const method = req.method.toUpperCase();
  if (method === 'OPTIONS') return true;
  if (path === '/health' || path === '/probe') return true;
  if (method === 'POST' && path === '/realtime/session') return true;
  if (method === 'POST' && path === '/briefs') return true;
  if (method === 'POST' && /^\/briefs\/[^/]+\/recording(\/part)?$/.test(path)) return true;
  if (method === 'POST' && /^\/join\/[^/]+\/redeem$/.test(path)) return true;
  if (method === 'GET' && /^\/public\/quotes\/[^/]+$/.test(path)) return true;
  if (method === 'POST' && /^\/public\/quotes\/[^/]+\/book$/.test(path)) return true;
  if (/^\/public\/tenants\/[^/]+\/(widget-config|widget-ping|widget-event|logo)$/.test(path) && (method === 'GET' || method === 'POST')) return true;
  if (path === '/auth/login' || path === '/auth/logout' || path === '/auth/me' || path === '/auth/magic-redeem' || path === '/auth/magic-link') return true;
  if (path === '/dashboard' || path.startsWith('/dashboard/')) return true;
  if (method === 'GET' && path === '/public/form-token') return true;
  if ((method === 'GET' || method === 'POST') && /^\/unsubscribe\/[^/]+$/.test(path)) return true;
  if ((method === 'GET' || method === 'POST') && /^\/followups\/unsubscribe\/[^/]+$/.test(path)) return true;
  if (method === 'POST' && path === '/webhooks/twilio/sms') return true;
  if ((method === 'GET' || method === 'POST') && /^\/booking\/[^/]+$/.test(path)) return true;
  if (method === 'POST' && /^\/booking\/[^/]+\/accept$/.test(path)) return true;
  return false;
}

export function authOf(res: Response): AuthUser | null {
  return (res.locals.auth as AuthUser | undefined) ?? null;
}

export function tenantOf(res: Response): string {
  return authOf(res)?.tenantId || DEMO_TENANT_ID;
}

export function requireAdmin(res: Response): AuthUser | null {
  const auth = authOf(res);
  if (!auth) {
    res.status(401).json({ error: 'Sign in required.' });
    return null;
  }
  if (auth.role !== 'super_admin') {
    res.status(403).json({ error: 'Super-admin only.' });
    return null;
  }
  return auth;
}
