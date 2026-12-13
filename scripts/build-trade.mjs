import fs from 'node:fs';
import path from 'node:path';

/**
 * Standalone trade site. Roofing and electrical are not active builds.
 * OWNER_ID and BUSINESS_NAME are baked into the client. Login secrets are not.
 */
const ACTIVE = new Set(['hvac', 'plumbing', 'appliance-repair', 'auto-body']);

const slug = (process.env.TRADE_SLUG || '').trim().toLowerCase();
if (!ACTIVE.has(slug)) {
  console.error('TRADE_SLUG must be one of: hvac, plumbing, appliance-repair, auto-body');
  process.exit(1);
}

const rawOwner = (process.env.OWNER_ID || '').trim().toLowerCase();
const ownerId = /^[a-z0-9-]{1,40}$/.test(rawOwner) ? rawOwner : 'demo';
const businessName = (process.env.BUSINESS_NAME || '').trim();
const apiOrigin = (process.env.API_BASE_URL || process.env.API_ORIGIN || '').trim().replace(/\/$/, '');

process.env.VITE_TRADE_SLUG = slug;
process.env.VITE_OWNER_ID = ownerId;
process.env.VITE_BUSINESS_NAME = businessName;
if (apiOrigin) process.env.VITE_API_ORIGIN = apiOrigin;

const { build } = await import('vite');
await build();

const clientDir = path.join(process.cwd(), 'dist', 'client');
fs.mkdirSync(clientDir, { recursive: true });
const manifest = { tradeSlug: slug, ownerId, businessName, apiOrigin };
fs.writeFileSync(path.join(clientDir, 'trade-build.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`trade build ${slug} owner ${ownerId}`);
