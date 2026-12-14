import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from './app';

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function get(base: string, path: string, host: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: 'GET', headers: { Host: host, ...headers } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the private API host is noindex, has a deny-all robots.txt, and 404s everything but the API', async () => {
  await withServer(async (base) => {
    const root = await get(base, '/', 'api.calljetai.com');
    assert.equal(root.status, 404);
    assert.equal(root.body, '');
    assert.equal(root.headers['x-robots-tag'], 'noindex, nofollow');

    const robots = await get(base, '/robots.txt', 'api.calljetai.com');
    assert.equal(robots.status, 200);
    assert.equal(robots.body, 'User-agent: *\nDisallow: /\n');
    assert.equal(robots.headers['x-robots-tag'], 'noindex, nofollow');

    for (const path of ['/index.html', '/assets/', '/widget.js', '/docs', '/.env']) {
      const other = await get(base, path, 'api.calljetai.com');
      assert.equal(other.status, 404, path);
      assert.equal(other.body, '', path);
    }

    const me = await get(base, '/api/dashboard/auth/me', 'api.calljetai.com', { Origin: 'https://calljetai.com' });
    assert.equal(me.status, 401);
    assert.equal(me.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(me.headers['access-control-allow-origin'], 'https://calljetai.com');

    const stranger = await get(base, '/api/dashboard/auth/me', 'api.calljetai.com', { Origin: 'https://evil.example' });
    assert.equal(stranger.headers['access-control-allow-origin'], undefined);

    const other = await get(base, '/', 'visual-intake-demo.onrender.com');
    assert.equal(other.headers['x-robots-tag'], undefined);
    assert.notEqual(other.status, 404);
  });
});
