#!/usr/bin/env node
/**
 * Lightweight concurrency check for the single Starter web service.
 * Usage: node scripts/load-test.mjs [baseUrl] [count]
 * It does not open live voice sessions.
 */
const base = process.argv[2] || process.env.LOAD_BASE || 'http://127.0.0.1:3000';
const count = Math.max(1, Math.min(200, Number(process.argv[3] || process.env.LOAD_N || 40)));

const paths = ['/healthz', '/api/health', '/api/probe', '/api/config'];

const started = Date.now();
const results = await Promise.all(
  Array.from({ length: count }, async (_, index) => {
    const path = paths[index % paths.length];
    const t0 = Date.now();
    try {
      const response = await fetch(base + path);
      return { path, status: response.status, ms: Date.now() - t0, ok: response.ok };
    } catch (error) {
      return { path, status: 0, ms: Date.now() - t0, ok: false, error: error instanceof Error ? error.message : 'failed' };
    }
  }),
);

const failed = results.filter((item) => !item.ok);
const elapsed = Date.now() - started;
const summary = {
  base,
  count,
  elapsedMs: elapsed,
  failed: failed.length,
  slowestMs: Math.max(...results.map((item) => item.ms)),
};
console.log(JSON.stringify(summary, null, 2));
if (failed.length) {
  console.error(JSON.stringify(failed.slice(0, 5), null, 2));
  process.exitCode = 1;
}
