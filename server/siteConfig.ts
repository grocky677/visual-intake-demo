import { cleanBusinessName } from '../shared/clean';

/** Standalone trade builds set BUSINESS_NAME. The main app leaves it unset. */
export function runtimeBusinessName(fallback: string): string {
  const raw = (process.env.BUSINESS_NAME || '').trim();
  if (!raw) return fallback;
  return cleanBusinessName(raw);
}
