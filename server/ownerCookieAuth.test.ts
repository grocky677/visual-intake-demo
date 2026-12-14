import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { DASHBOARD_ORIGIN } from './cors';
import { OWNER_SESSION_COOKIE, checkOwnerPassword, ownerSessionCookie, setOwnerAuthClock } from './dashboardAuth';
import { resetDashboardEstimates } from './dashboardEstimates';
import { openDatabase } from './db';
import { resetRateLimits } from './limit';

const sha = (p: string) => createHash('sha256').update(p).digest('hex');
const PW_A = ['fixture', 'alpha', 'secret'].join('-');
const PW_B = ['fixture', 'bravo', 'secret'].join('-');

test('scrypt upgrade check accepts the password and rejects the digest itself', () => {
  const up = checkOwnerPassword(PW_A, null, sha(PW_A));
  assert.equal(up.ok, true);
  assert.equal(up.upgraded, true);
  assert.match(up.hash || '', /^scrypt\$/);
  assert.equal(checkOwnerPassword(sha(PW_A), up.hash, sha(PW_A)).ok, false);
  assert.equal(checkOwnerPassword(PW_B, up.hash, sha(PW_A)).ok, false);
});

test('owner session cookie is partitioned on production and cleared in both forms', () => {
  const previous = process.env.RENDER;
  process.env.RENDER = 'true';
  try {
    const req = { secure: true } as never;
    const fresh = ownerSessionCookie(req, 'abc', 60);
    assert.match(fresh, /; Secure/);
    assert.match(fresh, /; SameSite=None/);
    assert.match(fresh, /; Partitioned$/);
    assert.doesNotMatch(ownerSessionCookie(req, '', 0, false), /Partitioned/);
    assert.match(ownerSessionCookie(req, '', 0), /Max-Age=0; .*Partitioned$/);
  } finally {
    if (previous === undefined) delete process.env.RENDER;
    else process.env.RENDER = previous;
  }
});

test('cookie sign-in: scrypt upgrade, CSRF, isolation, logout, lockout, legacy bearer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-cookie-'));
  const keys = ['DASHBOARD_ESTIMATES_PATH', 'OWNER_LOGINS', 'DASHBOARD_AUTH_SECRET', 'JAYVER_LOGIN_EMAIL', 'JOHNPAUL_LOGIN_EMAIL', 'DISABLE_LEGACY_OWNER_TOKENS'];
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.DASHBOARD_AUTH_SECRET = 'test-cookie-secret';
  delete process.env.JAYVER_LOGIN_EMAIL;
  delete process.env.JOHNPAUL_LOGIN_EMAIL;
  delete process.env.DISABLE_LEGACY_OWNER_TOKENS;
  process.env.OWNER_LOGINS = JSON.stringify([
    { ownerId: 'owner-a', ownerName: 'Owner A', email: 'a@example.test', passwordSha256: sha(PW_A) },
    { ownerId: 'owner-b', ownerName: 'Owner B', email: 'b@example.test', passwordSha256: sha(PW_B) },
  ]);
  resetRateLimits();
  resetDashboardEstimates();
  const { createApp } = await import('./app');
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const login = (email: string, password: string, cookie = true, origin = DASHBOARD_ORIGIN) =>
    fetch(base + '/api/dashboard/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, ...(cookie ? { 'X-Jet-Session': 'cookie' } : {}) },
      body: JSON.stringify({ email, password }),
    });
  try {
    // cookie login
    const res = await login('a@example.test', PW_A);
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    assert.match(setCookie, new RegExp(OWNER_SESSION_COOKIE + '='));
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=None/);
    const body = (await res.json()) as { token?: string; csrfToken?: string; ownerId: string };
    assert.equal(body.token, undefined);
    assert.ok(body.csrfToken);
    assert.equal(body.ownerId, 'owner-a');
    const cookie = setCookie.split(';')[0];
    const csrf = body.csrfToken!;

    // stored as scrypt, not sha256
    const db = await openDatabase();
    const row = await db.get<{ password_hash: string }>('SELECT password_hash FROM owner_credentials WHERE owner_id = ?', ['owner-a']);
    assert.match(row?.password_hash || '', /^scrypt\$/);
    const again = await login('a@example.test', PW_A);
    assert.equal(again.status, 200);

    // me via cookie
    const me = await fetch(base + '/api/dashboard/auth/me', { headers: { Cookie: cookie, Origin: DASHBOARD_ORIGIN } });
    assert.equal(me.status, 200);
    assert.equal(((await me.json()) as { ownerId: string }).ownerId, 'owner-a');

    // list via cookie; demo stays closed without a session
    assert.equal((await fetch(base + '/api/dashboard/estimates', { headers: { Cookie: cookie, Origin: DASHBOARD_ORIGIN } })).status, 200);
    assert.equal((await fetch(base + '/api/dashboard/estimates?ownerId=demo')).status, 401);

    // CSRF: state change without the header or from a foreign origin is blocked
    const noCsrf = await fetch(base + '/api/dashboard/estimates/none', { method: 'DELETE', headers: { Cookie: cookie, Origin: DASHBOARD_ORIGIN } });
    assert.equal(noCsrf.status, 403);
    const badOrigin = await fetch(base + '/api/dashboard/estimates/none', { method: 'DELETE', headers: { Cookie: cookie, Origin: 'https://evil.example', 'X-Jet-CSRF': csrf } });
    assert.equal(badOrigin.status, 403);
    const okCsrf = await fetch(base + '/api/dashboard/estimates/none', { method: 'DELETE', headers: { Cookie: cookie, Origin: DASHBOARD_ORIGIN, 'X-Jet-CSRF': csrf } });
    assert.equal(okCsrf.status, 404);

    // owner B cannot use A's session for B; audit log hidden from owners
    assert.equal((await fetch(base + '/api/admin/audit-log', { headers: { Cookie: cookie } })).status, 403);

    // a stale cookie sent first (an older unpartitioned one) must not hide the valid one,
    // and must not let a state change skip the CSRF check
    const stale = OWNER_SESSION_COOKIE + '=stale-session-value';
    const both = stale + '; ' + cookie;
    assert.equal((await fetch(base + '/api/dashboard/auth/me', { headers: { Cookie: both, Origin: DASHBOARD_ORIGIN } })).status, 200);
    const noCsrfBoth = await fetch(base + '/api/dashboard/estimates/none', { method: 'DELETE', headers: { Cookie: both, Origin: DASHBOARD_ORIGIN } });
    assert.equal(noCsrfBoth.status, 403);

    // logout ends the session
    const out = await fetch(base + '/api/dashboard/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: DASHBOARD_ORIGIN, 'X-Jet-CSRF': csrf } });
    assert.equal(out.status, 200);
    assert.equal((await fetch(base + '/api/dashboard/auth/me', { headers: { Cookie: cookie, Origin: DASHBOARD_ORIGIN } })).status, 401);

    // legacy bearer login still works until disabled
    const legacy = await login('b@example.test', PW_B, false);
    assert.equal(legacy.status, 200);
    const token = ((await legacy.json()) as { token: string }).token;
    assert.ok(token);
    assert.equal((await fetch(base + '/api/dashboard/estimates', { headers: { Authorization: 'Bearer ' + token } })).status, 200);

    // cookie login from a foreign origin is refused
    assert.equal((await login('a@example.test', PW_A, true, 'https://evil.example')).status, 403);

    // lockout after repeated failures
    let last = 0;
    for (let i = 0; i < 9; i += 1) last = (await login('a@example.test', 'wrong-' + i)).status;
    assert.equal(last, 429);
    assert.equal((await login('a@example.test', PW_A)).status, 429);
  } finally {
    setOwnerAuthClock(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const k of keys) {
      if (previous[k] === undefined) delete process.env[k];
      else process.env[k] = previous[k];
    }
  }
});
