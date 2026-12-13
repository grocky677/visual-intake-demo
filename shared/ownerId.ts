/** Default slice for the shared demo dashboard. */
export const DEFAULT_OWNER_ID = 'demo';

/** Personal dashboard slices. Not secrets — routing ids only. */
export const JAYVER_OWNER_ID = 'jayver';
export const JOHNPAUL_OWNER_ID = 'johnpaul';

const OWNER_ID_PATTERN = /^[a-z0-9-]{1,40}$/;

/**
 * Lowercase slug of letters, digits, and hyphens, at most 40 characters.
 * Missing, empty, or invalid values become the demo slice.
 */
export function normalizeOwnerId(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_OWNER_ID;
  const slug = value.trim().toLowerCase();
  if (!OWNER_ID_PATTERN.test(slug)) return DEFAULT_OWNER_ID;
  return slug;
}
