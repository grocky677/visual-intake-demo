/** Platform owner who may inspect mock calls across every trade. */
export const DEFAULT_PLATFORM_OWNER_EMAIL = 'zutais03@gmail.com';

export function platformOwnerEmail(): string {
  const fromEnv = (process.env.PLATFORM_OWNER_EMAIL || '').trim().toLowerCase();
  return fromEnv || DEFAULT_PLATFORM_OWNER_EMAIL;
}

export function isPlatformOwnerEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.trim().toLowerCase() === platformOwnerEmail());
}
