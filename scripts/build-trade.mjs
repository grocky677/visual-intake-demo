import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Same rule as server/loadEnv.ts. Shell variables win. Production does not read .env.
if (process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true' && existsSync('.env')) {
  process.loadEnvFile();
}

/** Electrical was taken down and is not a build target. Roofing and fence are. */
const SLUGS = ['hvac', 'plumbing', 'appliance-repair', 'auto-body', 'roofing', 'fence'];
const HEADLINES = {
  hvac: 'Heating & Cooling',
  plumbing: 'Plumbing',
  'appliance-repair': 'Appliance Repair',
  'auto-body': 'Auto Body & Detailing',
  roofing: 'Roofing',
  fence: 'Jet Fence & Gate',
};

const slug = (process.env.TRADE_SLUG || process.env.VITE_TRADE || '').trim();
if (!SLUGS.includes(slug)) {
  console.error('TRADE_SLUG must be one of: ' + SLUGS.join(', '));
  process.exit(1);
}

const api = (process.env.API_BASE_URL || process.env.API_ORIGIN || 'https://visual-intake-demo.onrender.com').trim().replace(/\/+$/, '');
let parsed;
try {
  parsed = new URL(api);
} catch {
  console.error('API_BASE_URL must be an absolute http(s) URL.');
  process.exit(1);
}
if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
  console.error('API_BASE_URL must be an absolute http(s) URL.');
  process.exit(1);
}

const rawOwner = (process.env.OWNER_ID || '').trim().toLowerCase();
const ownerId = /^[a-z0-9-]{1,40}$/.test(rawOwner) ? rawOwner : 'demo';
const rawBusiness = (process.env.BUSINESS_NAME || '').trim();
const defaultBusiness = { fence: 'Jet Fence & Gate', roofing: 'Jet Roofing' };
const businessName = rawBusiness || defaultBusiness[slug] || '';

const env = {
  ...process.env,
  TRADE_SLUG: slug,
  VITE_TRADE_SLUG: slug,
  VITE_API_BASE_URL: api,
  VITE_OWNER_ID: ownerId,
  VITE_BUSINESS_NAME: businessName,
};

const result = spawnSync(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
  stdio: 'inherit',
  env,
});
if (result.status !== 0) process.exit(result.status ?? 1);

const outDir = path.resolve('dist-trade');
const widgetTest = path.join(outDir, 'widget-test.html');
if (existsSync(widgetTest)) rmSync(widgetTest);

const manifestPath = path.join(outDir, 'manifest.webmanifest');
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.name = HEADLINES[slug];
  manifest.short_name = HEADLINES[slug];
  manifest.description = HEADLINES[slug] + '. Live visual intake in the phone browser.';
  manifest.start_url = '/';
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

writeFileSync(
  path.join(outDir, 'trade-build.json'),
  JSON.stringify({ tradeSlug: slug, ownerId, businessName, apiOrigin: api }, null, 2) + '\n',
);

const indexPath = path.join(outDir, 'index.html');
const html = readFileSync(indexPath, 'utf8');
const banned = [/Noblezu/i, /Ember/i, /All modes/, /Heating & Cooling \/ Plumbing/];
for (const pattern of banned) {
  if (pattern.test(html)) {
    console.error('dist-trade/index.html contains ' + pattern);
    process.exit(1);
  }
}
const assets = html.match(/assets\/[^"]+\.js/g) || [];
let bundle = '';
for (const asset of assets) bundle += readFileSync(path.join(outDir, asset), 'utf8');
if (!bundle.includes(api)) {
  console.error('Built JavaScript does not call ' + api);
  process.exit(1);
}
if (businessName && !bundle.includes(businessName)) {
  console.error('Built JavaScript is missing the business name');
  process.exit(1);
}
if (!bundle.includes(ownerId)) {
  console.error('Built JavaScript is missing the owner id');
  process.exit(1);
}
const bookingRequired = [
  'Open times',
  'https://calljetai.com/privacy-policy.html',
  'https://calljetai.com/terms.html',
];
const bannedInBundle = [
  /Server OpenAI key/i,
  /Live calls use OpenAI/i,
  /OPENAI_API_KEY/,
  /vi\.liveKey/,
  /Save in this tab/,
];
for (const pattern of bannedInBundle) {
  if (pattern.test(bundle)) {
    console.error('Built JavaScript contains banned text: ' + pattern);
    process.exit(1);
  }
}
for (const text of bookingRequired) {
  if (!bundle.includes(text)) {
    console.error('Built JavaScript is missing the booking page text: ' + text);
    process.exit(1);
  }
}
if (bundle.includes('The server key stays off the page.')) {
  console.error('Built JavaScript still contains the server-key footer copy');
  process.exit(1);
}
if (slug === 'hvac' && !bundle.includes('Where is your furnace located?')) {
  console.error('Built HVAC JavaScript is missing the furnace location question');
  process.exit(1);
}
if (slug !== 'hvac' && bundle.includes('Where is your furnace located?')) {
  console.error('Built ' + slug + ' JavaScript still contains the HVAC furnace location question');
  process.exit(1);
}
const bookingBanned = [/Arrival window/, /noblezu-landing\.onrender\.com/i, /716-402-6088/];
for (const pattern of bookingBanned) {
  if (pattern.test(bundle)) {
    console.error('Built JavaScript still contains ' + pattern);
    process.exit(1);
  }
}

const COPY_FILE = {
  hvac: 'hvac.ts',
  plumbing: 'plumbing.ts',
  'appliance-repair': 'appliance.ts',
  'auto-body': 'autoBody.ts',
  roofing: 'roofing.ts',
  fence: 'fence.ts',
};

function safetyLine(name) {
  const source = readFileSync(path.join('shared', 'copy', COPY_FILE[name]), 'utf8');
  const match = source.match(/export const safety =\s*'([^']+)'/);
  if (!match) {
    console.error('Missing safety disclaimer export in ' + COPY_FILE[name]);
    process.exit(1);
  }
  return match[1];
}

const safety = safetyLine(slug);
if (!bundle.includes(safety)) {
  console.error('Built JavaScript is missing the ' + slug + ' safety disclaimer');
  process.exit(1);
}
if (slug !== 'hvac') {
  const hvacSafety = safetyLine('hvac');
  if (bundle.includes(hvacSafety) || /refrigerant|gas utility/i.test(bundle)) {
    console.error('Built ' + slug + ' JavaScript still contains the HVAC safety disclaimer');
    process.exit(1);
  }
}
console.log('Disclaimer: ' + safety);
console.log('Built ' + slug + ' owner ' + ownerId + ' into dist-trade/ with API ' + api);
