export type TradeSlug = 'hvac' | 'plumbing' | 'roofing' | 'electrical' | 'appliance-repair' | 'auto-body';

/** Absolute API origin baked in at build time. Empty means same-origin `/api`. */
export function configuredApiBase(): string {
  const raw = import.meta.env.VITE_API_BASE_URL;
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\/+$/, '');
}

/** Set only for a one-trade static build. The combined app leaves this empty. */
export function configuredTrade(): TradeSlug | null {
  const slug = import.meta.env.VITE_TRADE_SLUG;
  if (slug === 'hvac' || slug === 'plumbing' || slug === 'roofing' || slug === 'electrical' || slug === 'appliance-repair' || slug === 'auto-body') return slug;
  return null;
}

export function apiUrl(path: string): string {
  const base = configuredApiBase();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalized}` : normalized;
}

export function apiWsUrl(path: string): string {
  const base = configuredApiBase();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!base) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${normalized}`;
  }
  const url = new URL(base);
  const proto = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${url.host}${normalized}`;
}
