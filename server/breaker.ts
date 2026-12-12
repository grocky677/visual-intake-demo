type BreakerState = { failures: number; openUntil: number };

const circuits = new Map<string, BreakerState>();
/** Quoting failures stay inside the business that hit them. */
const quoteBreakers = new Map<string, BreakerState>();

function isOpen(map: Map<string, BreakerState>, key: string, now: number): boolean {
  const state = map.get(key);
  if (!state) return false;
  if (state.openUntil > now) return true;
  if (state.openUntil && state.openUntil <= now) map.set(key, { failures: 0, openUntil: 0 });
  return false;
}

function succeed(map: Map<string, BreakerState>, key: string): void {
  map.set(key, { failures: 0, openUntil: 0 });
}

function fail(map: Map<string, BreakerState>, key: string, now: number, limit: number, cooldownMs: number): void {
  const state = map.get(key) ?? { failures: 0, openUntil: 0 };
  const failures = state.failures + 1;
  map.set(key, {
    failures,
    openUntil: failures >= limit ? now + cooldownMs : 0,
  });
}

export function breakerOpen(name: string, now = Date.now()): boolean {
  return isOpen(circuits, name, now);
}

export function breakerSuccess(name: string): void {
  succeed(circuits, name);
}

export function breakerFailure(name: string, now = Date.now(), limit = 3, cooldownMs = 30_000): void {
  fail(circuits, name, now, limit, cooldownMs);
}

export function quoteBreakerOpen(tenantId: string, now = Date.now()): boolean {
  return isOpen(quoteBreakers, tenantId || 'shared', now);
}

export function quoteBreakerSuccess(tenantId: string): void {
  succeed(quoteBreakers, tenantId || 'shared');
}

export function quoteBreakerFailure(tenantId: string, now = Date.now(), limit = 3, cooldownMs = 30_000): void {
  fail(quoteBreakers, tenantId || 'shared', now, limit, cooldownMs);
}

export function resetBreakers(): void {
  circuits.clear();
  quoteBreakers.clear();
}
