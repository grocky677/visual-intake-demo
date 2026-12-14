#!/usr/bin/env node
/**
 * Check one configured owner against a preview API.
 *
 *   BASE_URL=<preview api url> OWNER_EMAIL=... OWNER_PASSWORD=... node scripts/verify-owner-login.mjs
 *
 * Values come from the environment only. This script rejects command-line
 * arguments and never prints the email, the password, the cookie, or the CSRF token.
 * Optional: DASHBOARD_ORIGIN (defaults to the production dashboard origin).
 *
 * Run it once for each owner. Then sign in once in a real browser, including iPhone Safari.
 * Rollback before merge: close the pull request. After merge: git revert <merge-commit>.
 * Schema changes are additive, so the previous release still runs against the same database.
 */

if (process.argv.length > 2) {
  console.error('FAIL arguments are not accepted. Set BASE_URL, OWNER_EMAIL, and OWNER_PASSWORD in the environment.');
  process.exit(1);
}

const base = (process.env.BASE_URL || '').trim().replace(/\/$/, '');
const email = process.env.OWNER_EMAIL || '';
const password = process.env.OWNER_PASSWORD || '';
const origin = (process.env.DASHBOARD_ORIGIN || 'https://noblezu-landing.onrender.com').trim();

if (!base || !email || !password) {
  console.error('FAIL missing BASE_URL, OWNER_EMAIL, or OWNER_PASSWORD');
  process.exit(1);
}

function sessionCookie(response) {
  const listed = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  const raw = listed.find((item) => item.startsWith('jet_owner_session=')) || '';
  return raw.split(';')[0] || '';
}

async function request(path, { method = 'GET', cookie = '', csrf = '', body } = {}) {
  const headers = new Headers();
  headers.set('Origin', origin);
  headers.set('X-Jet-Session', 'cookie');
  if (cookie) headers.set('Cookie', cookie);
  if (csrf) headers.set('X-Jet-CSRF', csrf);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await response.text();
  let parsed = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = {};
    }
  }
  return { status: response.status, body: parsed, cookie: sessionCookie(response) };
}

function fail(step, status) {
  console.error(`FAIL ${step} status=${status}`);
  process.exit(1);
}

const first = await request('/api/dashboard/auth/login', {
  method: 'POST',
  body: { email, password },
});
if (first.status !== 200 || !first.cookie || first.body.token) fail('login', first.status);
const csrf = typeof first.body.csrfToken === 'string' ? first.body.csrfToken : '';
const ownerId = typeof first.body.ownerId === 'string' ? first.body.ownerId : '';
if (!csrf || !ownerId) fail('login-shape', first.status);
console.log('PASS login');

const me = await request('/api/dashboard/auth/me', { cookie: first.cookie });
if (me.status !== 200 || me.body.ownerId !== ownerId) fail('me', me.status);
console.log('PASS me');

const list = await request(`/api/dashboard/estimates?ownerId=${encodeURIComponent(ownerId)}`, { cookie: first.cookie });
if (list.status !== 200 || !Array.isArray(list.body.estimates)) fail('list', list.status);
console.log('PASS list');

const out = await request('/api/dashboard/auth/logout', { method: 'POST', cookie: first.cookie, csrf });
if (out.status !== 200) fail('logout', out.status);
console.log('PASS logout');

const gone = await request('/api/dashboard/auth/me', { cookie: first.cookie });
if (gone.status !== 401) fail('me-after-logout', gone.status);
console.log('PASS me-after-logout');

const second = await request('/api/dashboard/auth/login', {
  method: 'POST',
  body: { email, password },
});
if (second.status !== 200 || !second.cookie || second.body.token) fail('login-again', second.status);
const csrfAgain = typeof second.body.csrfToken === 'string' ? second.body.csrfToken : '';
if (!csrfAgain) fail('login-again-shape', second.status);
console.log('PASS login-again');

const outAgain = await request('/api/dashboard/auth/logout', { method: 'POST', cookie: second.cookie, csrf: csrfAgain });
if (outAgain.status !== 200) fail('logout-again', outAgain.status);
console.log('PASS logout-again');
console.log('PASS');
