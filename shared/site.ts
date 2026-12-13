import type { Mode } from './types';

/**
 * This deployment is one niche website. Other trades stay in the codebase so a
 * later site can set its own mode here without mixing customer flows.
 */
export const PUBLIC_SITE_MODE: Mode = 'hvac';

/** Satin grey used for buttons and accents on this site. */
export const SITE_METAL = '#c8c8c4';

export function isPublicSiteMode(value: unknown): value is Mode {
  return value === PUBLIC_SITE_MODE;
}
