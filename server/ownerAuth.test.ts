import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { JAYVER_OWNER_ID, JOHNPAUL_OWNER_ID } from '../shared/ownerId';
import { hashPassword, sha256, verifyPassword } from './auth';
import { DASHBOARD_ORIGIN, JAYVER_HVAC_ORIGIN } from './cors';
import { OWNER_SESSION_COOKIE, checkOwnerPassword, issueOwnerToken, ownerSecretsEqual, setOwnerAuthClock } from './dashboardAuth';
import { closeDatabase, openDatabase } from './db';
import { resetRateLimits } from './limit';

function labelAddress(label: string): string {
  return [label, 'example.test'].join('@');
}

function digestOf(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

test('owner password upgrade, timing-safe compare, and dummy verify', () => {
  assert.equal(ownerSecretsEqual('same-value', 'same-value'), true);
  assert.equal(ownerSecretsEqual('same-value', 'other-value'), false);
  assert.equal(ownerSecretsEqual('short', 'much-longer-value'), false);

  const password = ['fixture', 'owner', 'secret'].join('-');
  const legacy = digestOf(password);
  const unknown = checkOwnerPassword(password, null, null);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.usedDummy, true);
  assert.equal(unknown.upgraded, false);

  const wrong = checkOwnerPassword(['nope'].join('-'), null, legacy);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.usedDummy, true);

  const digestAsPassword = checkOwnerPassword(legacy, null, legacy);
  assert.equal(digestAsPassword.ok, false);
  assert.equal(digestAsPassword.usedDummy, true);

  const upgraded = checkOwnerPassword(password, null, legacy);
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.upgraded, true);
  assert.equal(upgraded.usedDummy, true);
  assert.equal(typeof upgraded.hash, 'string');
  assert.match(upgraded.hash || '', /^scrypt\$[a-f0-9]+\$[a-f0-9]+$/);
  assert.notEqual(upgraded.hash, legacy);
  assert.equal((upgraded.hash || '').includes(password), false);
  assert.equal(verifyPassword(password, upgraded.hash || ''), true);
  assert.equal(verifyPassword(legacy, upgraded.hash || ''), false);

  const again = checkOwnerPassword(password, upgraded.hash, null);
  assert.equal(again.ok, true);
  assert.equal(again.usedDummy, false);
  assert.equal(again.upgraded, false);

  const other = ['rotated', 'fixture'].join('-');
  const ignored = checkOwnerPassword(other, upgraded.hash, digestOf(other));
  assert.equal(ignored.ok, false);
  assert.equal(ignored.usedDummy, false);

  const stored = hashPassword(password);
  assert.equal(checkOwnerPassword(password, stored, null).ok, true);
});

test('configured owners keep the legacy digest until a scrypt hash exists', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-owner-auth-'));
  const previous = {
    path: process.env.DASHBOARD_ESTIMATES_PATH,
    email: process.env.JAYVER_LOGIN_EMAIL,
    hash: process.env.JAYVER_LOGIN_PASSWORD_SHA256,
    johnEmail: process.env.JOHNPAUL_LOGIN_EMAIL,
    johnHash: process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256,
    secret: process.env.DASHBOARD_AUTH_SECRET,
    session: process.env.SESSION_SECRET,
    owner: process.env.OWNER_ID,
    dataDir: process.env.DATA_DIR,
    databaseUrl: process.env.DATABASE_URL,
    legacy: process.env.DISABLE_LEGACY_OWNER_TOKENS,
    sameSite: process.env.OWNER_COOKIE_SAMESITE,
    origins: process.env.OWNER_DASHBOARD_ORIGINS,
    nodeEnv: process.env.NODE_ENV,
  };
  const email = labelAddress('fixture.owner.a');
  const otherEmail = labelAddress('fixture.owner.b');
  const stranger = labelAddress('fixture.unknown');
  const password = ['correct', 'fixture', 'a'].join('-');
  const otherPassword = ['correct', 'fixture', 'b'].join('-');
  const wrongPassword = ['wrong', 'fixture'].join('-');
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.DATA_DIR = path.join(dir, 'db');
  delete process.env.DATABASE_URL;
  process.env.JAYVER_LOGIN_EMAIL = email;
  process.env.JAYVER_LOGIN_PASSWORD_SHA256 = digestOf(password);
  process.env.JOHNPAUL_LOGIN_EMAIL = otherEmail;
  process.env.JOHNPAUL_LOGIN_PASSWORD_SHA256 = digestOf(otherPassword);
  process.env.DASHBOARD_AUTH_SECRET = ['test', 'owner', 'auth'].join('-');
  delete process.env.OWNER_ID;
  delete process.env.DISABLE_LEGACY_OWNER_TOKENS;
  delete process.env.OWNER_COOKIE_SAMESITE;
  delete process.env.OWNER_DASHBOARD_ORIGINS;
  setOwnerAuthClock(null);
  await closeDatabase();
  resetRateLimits();

  const { createApp } = await import('./app');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  type CallInit = RequestInit & { origin?: string; token?: string; cookie?: string; csrf?: string; forwarded?: string; session?: string };
  async function call(url: string, init?: CallInit) {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    if (init?.origin) headers.set('Origin', init.origin);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.cookie) headers.set('Cookie', init.cookie);
    if (init?.csrf) headers.set('X-Jet-CSRF', init.csrf);
    if (init?.forwarded) headers.set('X-Forwarded-For', init.forwarded);
    if (init?.session) headers.set('X-Jet-Session', init.session);
    const response = await fetch(url, { ...init, headers });
    const text = await response.text();
    const setCookie = (typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []).find((item) => item.startsWith(`${OWNER_SESSION_COOKIE}=`)) || '';
    return {
      status: response.status,
      origin: response.headers.get('access-control-allow-origin'),
      credentials: response.headers.get('access-control-allow-credentials'),
      allowHeaders: response.headers.get('access-control-allow-headers'),
      retryAfter: response.headers.get('retry-after'),
      setCookie,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  function cookiePair(header: string): string {
    return header.split(';')[0];
  }

  const quote = {
    trade: 'HVAC',
    customerName: 'Ada Lovelace',
    issueTitle: 'No heat',
    lineItems: [{ id: 'li_1', label: 'Diagnostic', description: 'Safety check', price: 89 }],
    total: 89,
  };

  try {
    const badPassword = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.5',
      body: JSON.stringify({ email, password: wrongPassword }),
    });
    const unknown = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.5',
      body: JSON.stringify({ email: stranger, password }),
    });
    const digestLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.5',
      body: JSON.stringify({ email, password: digestOf(password) }),
    });
    assert.equal(badPassword.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(digestLogin.status, 401);
    assert.deepEqual(badPassword.body, unknown.body);
    assert.deepEqual(digestLogin.body, unknown.body);
    assert.equal(badPassword.body.error, 'Invalid email or password.');

    const first = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.5',
      body: JSON.stringify({ email: email.toUpperCase(), password }),
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.ownerId, JAYVER_OWNER_ID);
    assert.equal(first.body.email, email);
    assert.match(String(first.body.token), /^[^.]+\.[^.]+$/);
    const claims = JSON.parse(Buffer.from(String(first.body.token).split('.')[0], 'base64url').toString('utf8')) as { iat: number; exp: number };
    assert.equal(claims.exp - claims.iat, 7 * 24 * 60 * 60 * 1000);

    const secondOwner = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.6',
      body: JSON.stringify({ email: otherEmail, password: otherPassword }),
    });
    assert.equal(secondOwner.status, 200);
    assert.equal(secondOwner.body.ownerId, JOHNPAUL_OWNER_ID);
    const legacyToken = String(first.body.token);

    const db = await openDatabase();
    const creds = await db.all<{ owner_id: string; email: string; password_hash: string; updated_at: number }>(
      'SELECT owner_id, email, password_hash, updated_at FROM owner_credentials ORDER BY owner_id',
    );
    assert.equal(creds.length, 2);
    const ownerA = creds.find((row) => row.owner_id === JAYVER_OWNER_ID);
    const ownerB = creds.find((row) => row.owner_id === JOHNPAUL_OWNER_ID);
    assert.ok(ownerA && ownerB);
    assert.match(ownerA.password_hash, /^scrypt\$/);
    assert.match(ownerB.password_hash, /^scrypt\$/);
    assert.notEqual(ownerA.password_hash, digestOf(password));
    assert.equal(ownerA.password_hash.includes(password), false);
    assert.equal(verifyPassword(password, ownerA.password_hash), true);
    assert.equal(verifyPassword(otherPassword, ownerA.password_hash), false);
    const beforeB = ownerB.password_hash;
    const beforeBAt = Number(ownerB.updated_at);

    delete process.env.JAYVER_LOGIN_PASSWORD_SHA256;
    const scryptLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.5',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(scryptLogin.status, 200);
    assert.equal(scryptLogin.body.ownerId, JAYVER_OWNER_ID);
    const after = await db.all<{ owner_id: string; password_hash: string; updated_at: number }>(
      'SELECT owner_id, password_hash, updated_at FROM owner_credentials',
    );
    const afterB = after.find((row) => row.owner_id === JOHNPAUL_OWNER_ID);
    assert.equal(afterB?.password_hash, beforeB);
    assert.equal(Number(afterB?.updated_at), beforeBAt);

    await db.run('DELETE FROM owner_credentials');
    process.env.JAYVER_LOGIN_PASSWORD_SHA256 = digestOf(password);
    const wiped = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.5',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(wiped.status, 200);
    const remigrated = await db.get<{ password_hash: string }>('SELECT password_hash FROM owner_credentials WHERE owner_id = ?', [JAYVER_OWNER_ID]);
    assert.match(remigrated?.password_hash || '', /^scrypt\$/);
    assert.equal(verifyPassword(password, remigrated?.password_hash || ''), true);

    const cookieLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.7',
      session: 'cookie',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(cookieLogin.status, 200);
    assert.equal('token' in cookieLogin.body, false);
    assert.equal(typeof cookieLogin.body.csrfToken, 'string');
    assert.match(cookieLogin.setCookie, /HttpOnly/);
    assert.match(cookieLogin.setCookie, /SameSite=None/);
    assert.match(cookieLogin.setCookie, /Max-Age=604800/);
    assert.match(cookieLogin.setCookie, /Expires=/);
    assert.doesNotMatch(cookieLogin.setCookie, /Secure/);
    const rawCookie = decodeURIComponent(cookiePair(cookieLogin.setCookie).split('=').slice(1).join('='));
    assert.notEqual(rawCookie, cookieLogin.body.csrfToken);
    const sessions = await db.all<{ token_hash: string; csrf_token: string }>('SELECT token_hash, csrf_token FROM owner_sessions');
    assert.equal(sessions.some((row) => row.token_hash === sha256(rawCookie)), true);
    assert.equal(sessions.some((row) => row.token_hash === rawCookie), false);
    const cookie = cookiePair(cookieLogin.setCookie);
    const csrf = String(cookieLogin.body.csrfToken);

    const me = await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.ownerId, JAYVER_OWNER_ID);
    assert.equal(me.body.email, email);
    assert.equal(me.body.csrfToken, csrf);

    const otherCookie = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.8',
      session: 'cookie',
      body: JSON.stringify({ email: otherEmail, password: otherPassword }),
    });
    assert.equal(otherCookie.status, 200);
    const otherPair = cookiePair(otherCookie.setCookie);
    const cross = await call(`${base}/api/dashboard/estimates?ownerId=${JOHNPAUL_OWNER_ID}`, { origin: DASHBOARD_ORIGIN, cookie });
    assert.equal(cross.status, 401);
    const ownList = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD_ORIGIN, cookie: otherPair });
    assert.equal(ownList.status, 401);

    process.env.NODE_ENV = 'production';
    const secureLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.7',
      session: 'cookie',
      body: JSON.stringify({ email, password }),
    });
    assert.match(secureLogin.setCookie, /Secure/);
    if (previous.nodeEnv) process.env.NODE_ENV = previous.nodeEnv;
    else delete process.env.NODE_ENV;

    process.env.OWNER_COOKIE_SAMESITE = 'lax';
    const laxLogin = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.7',
      session: 'cookie',
      body: JSON.stringify({ email, password }),
    });
    assert.match(laxLogin.setCookie, /SameSite=Lax/);
    delete process.env.OWNER_COOKIE_SAMESITE;

    const created = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, {
      method: 'POST',
      origin: JAYVER_HVAC_ORIGIN,
      body: JSON.stringify({ ...quote, sessionId: 'public-lead' }),
    });
    assert.equal(created.status, 201);
    const estimateId = (created.body.estimate as { id: string }).id;
    const hidden = await call(`${base}/api/dashboard/estimates?ownerId=${JAYVER_OWNER_ID}`, { origin: DASHBOARD_ORIGIN });
    assert.equal(hidden.status, 401);
    const unauthPatch = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      origin: DASHBOARD_ORIGIN,
      body: JSON.stringify({ status: 'hold' }),
    });
    assert.equal(unauthPatch.status, 401);
    const unauthDelete = await call(`${base}/api/dashboard/estimates/${estimateId}`, { method: 'DELETE', origin: DASHBOARD_ORIGIN });
    assert.equal(unauthDelete.status, 401);

    const bearerPatch = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      origin: DASHBOARD_ORIGIN,
      token: legacyToken,
      body: JSON.stringify({ status: 'hold' }),
    });
    assert.equal(bearerPatch.status, 200);

    const noCsrf = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      origin: DASHBOARD_ORIGIN,
      cookie,
      body: JSON.stringify({ status: 'pending' }),
    });
    assert.equal(noCsrf.status, 403);
    const badOrigin = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      origin: 'https://evil.example',
      cookie,
      csrf,
      body: JSON.stringify({ status: 'pending' }),
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.origin, null);
    assert.notEqual(badOrigin.credentials, 'true');
    const patched = await call(`${base}/api/dashboard/estimates/${estimateId}`, {
      method: 'PATCH',
      origin: DASHBOARD_ORIGIN,
      cookie,
      csrf,
      body: JSON.stringify({ status: 'pending' }),
    });
    assert.equal(patched.status, 200);

    const preflight = await call(`${base}/api/dashboard/auth/login`, { method: 'OPTIONS', origin: DASHBOARD_ORIGIN });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.origin, DASHBOARD_ORIGIN);
    assert.equal(preflight.credentials, 'true');
    assert.match(preflight.allowHeaders || '', /X-Jet-Session/);
    assert.match(preflight.allowHeaders || '', /X-Jet-CSRF/);
    const tradePreflight = await call(`${base}/api/dashboard/estimates`, { method: 'OPTIONS', origin: JAYVER_HVAC_ORIGIN });
    assert.equal(tradePreflight.origin, JAYVER_HVAC_ORIGIN);
    assert.notEqual(tradePreflight.credentials, 'true');
    const hostile = await call(`${base}/api/dashboard/auth/me`, { origin: 'https://evil.example' });
    assert.equal(hostile.origin, null);
    assert.notEqual(hostile.credentials, 'true');

    const capped = issueOwnerToken(JAYVER_OWNER_ID, email, Date.now() - 8 * 24 * 60 * 60 * 1000, 30 * 24 * 60 * 60 * 1000);
    assert.equal((await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, token: capped })).status, 401);
    const freshLegacy = issueOwnerToken(JAYVER_OWNER_ID, email, Date.now() - 2 * 24 * 60 * 60 * 1000, 30 * 24 * 60 * 60 * 1000);
    assert.equal((await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, token: freshLegacy })).status, 200);
    process.env.DISABLE_LEGACY_OWNER_TOKENS = '1';
    assert.equal((await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, token: freshLegacy })).status, 401);
    assert.equal((await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, cookie })).status, 200);
    delete process.env.DISABLE_LEGACY_OWNER_TOKENS;

    const issuedAt = Date.now();
    setOwnerAuthClock(() => issuedAt);
    const expiring = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.9',
      session: 'cookie',
      body: JSON.stringify({ email, password }),
    });
    setOwnerAuthClock(() => issuedAt + 7 * 24 * 60 * 60 * 1000 + 1000);
    assert.equal((await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, cookie: cookiePair(expiring.setCookie) })).status, 401);
    setOwnerAuthClock(null);

    resetRateLimits();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const failed = await call(`${base}/api/dashboard/auth/login`, {
        method: 'POST',
        origin: DASHBOARD_ORIGIN,
        forwarded: '203.0.113.50',
        body: JSON.stringify({ email, password: wrongPassword }),
      });
      assert.equal(failed.status, 401);
    }
    const locked = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.51',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.retryAfter) > 0);
    const otherStill = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.52',
      body: JSON.stringify({ email: otherEmail, password: otherPassword }),
    });
    assert.equal(otherStill.status, 200);
    const lockStart = Date.now();
    setOwnerAuthClock(() => lockStart + 15 * 60 * 1000 + 1000);
    const unlocked = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.51',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(unlocked.status, 200);
    setOwnerAuthClock(null);

    resetRateLimits();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const failed = await call(`${base}/api/dashboard/auth/login`, {
        method: 'POST',
        origin: DASHBOARD_ORIGIN,
        forwarded: '203.0.113.60',
        body: JSON.stringify({ email: labelAddress(`stranger.${attempt}`), password: wrongPassword }),
      });
      assert.equal(failed.status, 401);
    }
    const ipLocked = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.60',
      body: JSON.stringify({ email: otherEmail, password: otherPassword }),
    });
    assert.equal(ipLocked.status, 429);
    const otherIp = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.61',
      body: JSON.stringify({ email: otherEmail, password: otherPassword }),
    });
    assert.equal(otherIp.status, 200);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      assert.equal(
        (await call(`${base}/api/dashboard/auth/login`, {
          method: 'POST',
          origin: DASHBOARD_ORIGIN,
          forwarded: '203.0.113.70',
          body: JSON.stringify({ email: labelAddress('restart.stranger'), password: wrongPassword }),
        })).status,
        401,
      );
    }
    const locks = await db.all<{ failures: number; locked_until: number }>('SELECT failures, locked_until FROM owner_login_locks');
    assert.ok(locks.some((row) => Number(row.failures) >= 8 && Number(row.locked_until) > Date.now()));
    await closeDatabase();
    const reopened = await openDatabase();
    const still = await reopened.all<{ failures: number; locked_until: number }>('SELECT failures, locked_until FROM owner_login_locks');
    assert.ok(still.some((row) => Number(row.failures) >= 8 && Number(row.locked_until) > Date.now()));
    const afterRestart = await call(`${base}/api/dashboard/auth/login`, {
      method: 'POST',
      origin: DASHBOARD_ORIGIN,
      forwarded: '203.0.113.70',
      body: JSON.stringify({ email: otherEmail, password: otherPassword }),
    });
    assert.equal(afterRestart.status, 429);

    const noHeader = await call(`${base}/api/dashboard/auth/logout`, { method: 'POST', origin: DASHBOARD_ORIGIN, cookie });
    assert.equal(noHeader.status, 403);
    const loggedOut = await call(`${base}/api/dashboard/auth/logout`, { method: 'POST', origin: DASHBOARD_ORIGIN, cookie, csrf });
    assert.equal(loggedOut.status, 200);
    assert.match(loggedOut.setCookie, /Max-Age=0/);
    assert.equal((await call(`${base}/api/dashboard/auth/me`, { origin: DASHBOARD_ORIGIN, cookie })).status, 401);
  } finally {
    setOwnerAuthClock(null);
    await new Promise((resolve) => server.close(resolve));
    await closeDatabase();
    const restore = (key: string, value: string | undefined) => {
      if (value) process.env[key] = value;
      else delete process.env[key];
    };
    restore('DASHBOARD_ESTIMATES_PATH', previous.path);
    restore('JAYVER_LOGIN_EMAIL', previous.email);
    restore('JAYVER_LOGIN_PASSWORD_SHA256', previous.hash);
    restore('JOHNPAUL_LOGIN_EMAIL', previous.johnEmail);
    restore('JOHNPAUL_LOGIN_PASSWORD_SHA256', previous.johnHash);
    restore('DASHBOARD_AUTH_SECRET', previous.secret);
    restore('SESSION_SECRET', previous.session);
    restore('OWNER_ID', previous.owner);
    restore('DATA_DIR', previous.dataDir);
    restore('DATABASE_URL', previous.databaseUrl);
    restore('DISABLE_LEGACY_OWNER_TOKENS', previous.legacy);
    restore('OWNER_COOKIE_SAMESITE', previous.sameSite);
    restore('OWNER_DASHBOARD_ORIGINS', previous.origins);
    restore('NODE_ENV', previous.nodeEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
