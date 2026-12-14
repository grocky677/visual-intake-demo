/** Render sets RENDER=true on its services even when NODE_ENV was never set in the dashboard. */
export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
}

const SUPER_ADMIN_KEYS = ['SUPER_ADMIN_EMAIL', 'SUPER_ADMIN_PASSWORD'] as const;

/** Names only. Never include the values. */
export function missingSuperAdminKeys(): string[] {
  return SUPER_ADMIN_KEYS.filter((key) => !(process.env[key] || '').trim());
}

/**
 * In production, refuse to boot when the real super-admin login is unset.
 * ALLOW_START_WITHOUT_SUPER_ADMIN=1 is a temporary escape hatch so the first
 * deploy cannot take the site down. It logs a warning and continues.
 */
export function productionBootError(): string | null {
  if (!isProduction()) return null;
  const missing = missingSuperAdminKeys();
  if (missing.length === 0) return null;
  const names = missing.join(', ');
  if ((process.env.ALLOW_START_WITHOUT_SUPER_ADMIN || '').trim() === '1') {
    return `warning: ALLOW_START_WITHOUT_SUPER_ADMIN=1, starting without ${names}. Set them in Render. This escape hatch is temporary.`;
  }
  return `Refusing to start. Missing ${names}.`;
}
