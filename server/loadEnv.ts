import { existsSync } from 'node:fs';

/**
 * Load a local .env file during development.
 * Production and Render keep the process environment and do not read the file.
 * A variable that is already set is left unchanged.
 */
export function loadLocalEnv(file = '.env'): void {
  if (process.env.NODE_ENV === 'production' || process.env.RENDER === 'true') return;
  if (!existsSync(file)) return;
  process.loadEnvFile(file);
}
