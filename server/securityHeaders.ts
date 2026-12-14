import type { Request, Response, NextFunction } from 'express';

const HSTS = 'max-age=31536000; includeSubDomains';
const REFERRER = 'strict-origin-when-cross-origin';
const PERMISSIONS = 'camera=(self), microphone=(self), geolocation=(), payment=()';

/**
 * HTML pages on this host. Enforcing after a Chrome pass of the built HVAC
 * call page and /call/hvac reported no axe violations and no CSP events.
 * Font hosts are the Google Fonts links in index.html. connect-src includes
 * OpenAI Realtime, Gemini Live, and https/wss for an optional LiveKit URL.
 */
export const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://api.openai.com wss://api.openai.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https: wss:",
  "frame-ancestors 'none'",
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
    res.setHeader('Content-Security-Policy', HTML_CSP);
    res.setHeader('X-Frame-Options', 'DENY');
  }
  next();
}
