import type { Mode } from './types';

/** Stable id for the auto-seeded demo tenant that backs /call/hvac and /call/auto-body. */
export const DEMO_TENANT_ID = '11111111-1111-4111-8111-111111111111';
export const AUTO_DEMO_TENANT_ID = '22222222-2222-4222-8222-222222222222';
export const DEMO_SLUG = 'noblezu-demo';
export const AUTO_DEMO_SLUG = 'noblezu-auto-demo';

export const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'b',
  'embed',
  'widget',
  'login',
  'dashboard',
  'call',
  'q',
  'healthz',
]);

export const SLUG_RE = /^[a-z0-9-]{3,40}$/;

export type TenantStatus = 'draft' | 'active' | 'paused';
export type TradeTemplate = Mode;

export type WidgetConfig = {
  position: 'left' | 'right';
  label: string;
  spanishLabel: string;
  spanishEnabled: boolean;
  hours: { days: number[]; start: string; end: string };
};

export type ChecklistState = {
  pricebookReviewed: boolean;
  consentConfirmed: boolean;
  ownerLoggedIn: boolean;
  testCallCompleted: boolean;
  widgetPingSeen: boolean;
};

export const DEFAULT_WIDGET: WidgetConfig = {
  position: 'right',
  label: 'Start Live Video Quote',
  spanishLabel: 'Iniciar cotización en video',
  spanishEnabled: false,
  hours: { days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' },
};

export const DEFAULT_CHECKLIST: ChecklistState = {
  pricebookReviewed: false,
  consentConfirmed: false,
  ownerLoggedIn: false,
  testCallCompleted: false,
  widgetPingSeen: false,
};

export function normalizeSlug(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function slugError(value: unknown): string {
  const slug = normalizeSlug(value);
  if (!SLUG_RE.test(slug)) return 'Use 3–40 lowercase letters, numbers, or hyphens.';
  if (RESERVED_SLUGS.has(slug)) return 'That address is reserved.';
  if (slug.startsWith('-') || slug.endsWith('-')) return 'The address cannot start or end with a hyphen.';
  return '';
}

export function demoSlugForMode(_mode: Mode): string {
  return DEMO_SLUG;
}

/** Item names are quoted to the model as data. Control characters and newlines never survive. */
export function sanitizeItemName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

type RGB = [number, number, number];

function channel(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: RGB): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function contrastRatio(a: RGB, b: RGB): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function parseHex(value: string): RGB | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return null;
  const hex = match[1];
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

export function toHex(rgb: RGB): string {
  return '#' + rgb.map((part) => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, '0')).join('');
}

/** Lighten or darken until the accent is readable on the Catalyst black ground (WCAG 4.5:1). */
export function ensureContrast(hex: string, against: RGB = [0, 0, 0], minimum = 4.5): { hex: string; adjusted: boolean } {
  const parsed = parseHex(hex);
  if (!parsed) return { hex: '#c9ad72', adjusted: true };
  if (contrastRatio(parsed, against) >= minimum) return { hex: toHex(parsed), adjusted: false };
  let current = parsed;
  const lighten: RGB = [255, 255, 255];
  for (let step = 1; step <= 40; step += 1) {
    const t = step / 40;
    current = [
      parsed[0] + (lighten[0] - parsed[0]) * t,
      parsed[1] + (lighten[1] - parsed[1]) * t,
      parsed[2] + (lighten[2] - parsed[2]) * t,
    ];
    if (contrastRatio(current, against) >= minimum) return { hex: toHex(current), adjusted: true };
  }
  return { hex: toHex(current), adjusted: true };
}

export function withinHours(hours: WidgetConfig['hours'], now = new Date(), timeZone = 'America/New_York'): boolean {
  if (!hours.days.length || !hours.start || !hours.end) return true;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  } catch {
    return true;
  }
  const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const day = map[weekday];
  if (day == null || !hours.days.includes(day)) return false;
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  const nowMins = hour * 60 + minute;
  const [sh, sm] = hours.start.split(':').map((part) => Number(part));
  const [eh, em] = hours.end.split(':').map((part) => Number(part));
  if (!Number.isFinite(sh) || !Number.isFinite(eh)) return true;
  return nowMins >= sh * 60 + (sm || 0) && nowMins < eh * 60 + (em || 0);
}
