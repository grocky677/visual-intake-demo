import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadLocalEnv } from './loadEnv';

const PROBE = 'JET_LOADENV_PROBE';

function withEnv(patch: Record<string, string | undefined>, run: () => void): void {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) previous[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('local .env fills unset variables and does not replace existing ones', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jet-env-'));
  const file = path.join(dir, '.env');
  writeFileSync(file, `${PROBE}=from-file\n`);
  try {
    withEnv({ NODE_ENV: undefined, RENDER: undefined, [PROBE]: 'from-shell' }, () => {
      loadLocalEnv(file);
      assert.equal(process.env[PROBE], 'from-shell');
    });
    withEnv({ NODE_ENV: undefined, RENDER: undefined, [PROBE]: undefined }, () => {
      loadLocalEnv(file);
      assert.equal(process.env[PROBE], 'from-file');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    delete process.env[PROBE];
  }
});

test('production and Render do not read .env', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jet-env-'));
  const file = path.join(dir, '.env');
  writeFileSync(file, `${PROBE}=from-file\n`);
  try {
    for (const patch of [
      { NODE_ENV: 'production', RENDER: undefined },
      { NODE_ENV: undefined, RENDER: 'true' },
    ]) {
      withEnv({ ...patch, [PROBE]: undefined }, () => {
        loadLocalEnv(file);
        assert.equal(process.env[PROBE], undefined);
      });
    }
    withEnv({ NODE_ENV: undefined, RENDER: undefined }, () => {
      loadLocalEnv(path.join(dir, 'missing.env'));
      assert.equal(process.env[PROBE], undefined);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    delete process.env[PROBE];
  }
});

test('the server loads .env before it reads configuration', () => {
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  const loadAt = source.indexOf('loadLocalEnv()');
  const appAt = source.indexOf('createApp()');
  assert.ok(loadAt > 0 && appAt > loadAt);
});
