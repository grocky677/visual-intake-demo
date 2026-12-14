import type { Request, Response, NextFunction } from 'express';

const HSTS = 'max-age=31536000; includeSubDomains';
const REFERRER = 'strict-origin-when-cross-origin';
const PERMISSIONS = 'camera=(self), microphone=(self), geolocation=(), payment=()';

/**
 * HTML pages on this host. Report-Only until a browser pass proves the
 * connect list. API JSON uses an enforcing policy below.
 * connect-src is taken from the clients this server actually calls:
 * OpenAI Realtime, Gemini Live, and same-origin plus https/wss for an
 * optional LiveKit URL that is only known at deploy time.
 */
export const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.openai.com wss://api.openai.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https: wss:",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

function widgetRoute(path: string): boolean {
  return path === '/widget.js' || path.startsWith('/embed') || path.startsWith('/b/');
}

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Strict-Transport-Security', HSTS);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', REFERRER);
  res.setHeader('Permissions-Policy', PERMISSIONS);
  const path = req.path || '';
  if (path.startsWith('/api')) {
    res.setHeader('Content-Security-Policy', API_CSP);
    res.setHeader('X-Frame-Options', 'DENY');
  } else if (!widgetRoute(path)) {
    res.setHeader('Content-Security-Policy-Report-Only', HTML_CSP);
    res.setHeader('X-Frame-Options', 'DENY');
  }
  next();
}
