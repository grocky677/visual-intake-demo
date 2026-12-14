import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(new URL('..', import.meta.url).pathname);

test('electrical is not a standalone build target', () => {
  for (const slug of ['electrical', '']) {
    const result = spawnSync('npm', ['run', 'build:trade'], {
      cwd: root,
      env: { ...process.env, TRADE_SLUG: slug, OWNER_ID: 'demo' },
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0, slug || '(empty)');
  }
});

test('TRADE_SLUG=hvac OWNER_ID=jayver BUSINESS_NAME bakes the standalone site', { timeout: 180_000 }, () => {
  const businessName = ['Jayver', 's Jet AI'].join("'");
  const result = spawnSync('npm', ['run', 'build:trade'], {
    cwd: root,
    env: {
      ...process.env,
      TRADE_SLUG: 'hvac',
      OWNER_ID: 'jayver',
      BUSINESS_NAME: businessName,
    },
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const manifestPath = path.join(root, 'dist-trade', 'trade-build.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { tradeSlug: string; ownerId: string; businessName: string };
  assert.equal(manifest.tradeSlug, 'hvac');
  assert.equal(manifest.ownerId, 'jayver');
  assert.equal(manifest.businessName, businessName);

  const assets = path.join(root, 'dist-trade', 'assets');
  const bundles = fs.readdirSync(assets).filter((name) => name.endsWith('.js'));
  const source = bundles.map((name) => fs.readFileSync(path.join(assets, name), 'utf8')).join('\n');
  assert.match(source, /Jayver/);
  const escapedApostrophe = businessName.replace(/'/g, "\\'");
  const unicodeApostrophe = businessName.replace(/'/g, '\\u0027');
  assert.ok(source.includes(businessName) || source.includes(escapedApostrophe) || source.includes(unicodeApostrophe));
  assert.match(source, /jayver/);
  assert.match(source, /Open times/);
  assert.match(source, /https:\/\/calljetai\.com\/privacy-policy\.html/);
  assert.match(source, /https:\/\/calljetai\.com\/terms\.html/);
  assert.doesNotMatch(source, /Arrival window/);
  assert.doesNotMatch(source, /noblezu-landing\.onrender\.com/i);
  assert.doesNotMatch(source, /716-402-6088/);

  const callPage = fs.readFileSync(path.join(root, 'src', 'pages', 'CallPage.tsx'), 'utf8');
  assert.match(callPage, /lockedBusinessName/);
  assert.match(callPage, /className="ft capture"/);
  assert.match(callPage, /className="ft end"/);
  const session = fs.readFileSync(path.join(root, 'src', 'session', 'useCallSession.ts'), 'utf8');
  assert.match(session, /ownerId:\s*configuredOwnerId\(\)/);
});

test('auto-body trade build bakes JohnPaul and the shared API base', { timeout: 180_000 }, () => {
  const businessName = ['JohnPaul', 's Auto Body & Detailing'].join("'");
  const apiBase = 'https://visual-intake-demo.onrender.com';
  const result = spawnSync('npm', ['run', 'build:trade'], {
    cwd: root,
    env: {
      ...process.env,
      TRADE_SLUG: 'auto-body',
      OWNER_ID: 'johnpaul',
      BUSINESS_NAME: businessName,
      API_BASE_URL: apiBase,
    },
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'dist-trade', 'trade-build.json'), 'utf8')) as {
    tradeSlug: string;
    ownerId: string;
    businessName: string;
    apiOrigin: string;
  };
  assert.equal(manifest.tradeSlug, 'auto-body');
  assert.equal(manifest.ownerId, 'johnpaul');
  assert.equal(manifest.businessName, businessName);
  assert.equal(manifest.apiOrigin, apiBase);
  const assets = path.join(root, 'dist-trade', 'assets');
  const source = fs.readdirSync(assets).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(assets, name), 'utf8')).join('\n');
  assert.ok(source.includes(businessName) || source.includes(businessName.replace(/'/g, "\\'")));
  assert.match(source, /johnpaul/);
  assert.match(source, /visual-intake-demo\.onrender\.com/);
  assert.match(source, /Open times/);
  assert.match(source, /https:\/\/calljetai\.com\/privacy-policy\.html/);
  assert.doesNotMatch(source, /Arrival window/);
  assert.doesNotMatch(source, /noblezu-landing\.onrender\.com/i);
  assert.doesNotMatch(source, /716-402-6088/);
});
