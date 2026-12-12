const buckets = new Map<string, number[]>();

export function rateLimit(
  key: string,
  limit = 180,
  windowMs = 60_000,
  now = Date.now(),
): { ok: boolean; retryAfter: number } {
  const hits = (buckets.get(key) ?? []).filter((at) => now - at < windowMs);
  if (hits.length >= limit) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
    buckets.set(key, hits);
    return { ok: false, retryAfter };
  }
  hits.push(now);
  buckets.set(key, hits);
  return { ok: true, retryAfter: 0 };
}

/** Per IP and, when a tenant is known, per tenant. The fixes suite still calls rateLimit directly. */
export function rateLimitTenant(ip: string, tenantKey = '', now = Date.now()): { ok: boolean; retryAfter: number } {
  const ipHit = rateLimit(`ip:${ip || 'local'}`, 180, 60_000, now);
  if (!ipHit.ok || !tenantKey) return ipHit;
  return rateLimit(`tenant:${tenantKey}`, 240, 60_000, now);
}

export function resetRateLimits(): void {
  buckets.clear();
}
