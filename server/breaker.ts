type BreakerState = { failures: number; openUntil: number };

const circuits = new Map<string, BreakerState>();

export function breakerOpen(name: string, now = Date.now()): boolean {
  const state = circuits.get(name);
  if (!state) return false;
  if (state.openUntil > now) return true;
  if (state.openUntil && state.openUntil <= now) {
    circuits.set(name, { failures: 0, openUntil: 0 });
  }
  return false;
}

export function breakerSuccess(name: string): void {
  circuits.set(name, { failures: 0, openUntil: 0 });
}

export function breakerFailure(name: string, now = Date.now(), limit = 3, cooldownMs = 30_000): void {
  const state = circuits.get(name) ?? { failures: 0, openUntil: 0 };
  const failures = state.failures + 1;
  circuits.set(name, {
    failures,
    openUntil: failures >= limit ? now + cooldownMs : 0,
  });
}

export function resetBreakers(): void {
  circuits.clear();
}
