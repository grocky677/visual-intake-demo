import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { seedMockCalls } from './seedMockCalls';

const ORIGIN = 'https://calljetai.com';

function sha(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function listen(app: http.RequestListener): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

test('platform owner sees every trade mock call, and a regular owner stays on one trade', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-mock-owner-'));
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.DASHBOARD_AUTH_SECRET = 'test-dashboard-secret';
  process.env.DATA_DIR = dir;
  process.env.OWNER_LEAD_ALERTS = 'off';
  const platformEmail = 'zutais03@gmail.com';
  const hvacEmail = 'hvac.owner@example.test';
  process.env.OWNER_LOGINS = JSON.stringify([
    { ownerId: 'zutai', ownerName: 'Jet Platform', email: platformEmail, passwordSha256: sha('platform-password-1'), trade: '' },
    { ownerId: 'hvacshop', ownerName: 'HVAC Shop', email: hvacEmail, passwordSha256: sha('hvac-password-1'), trade: 'hvac' },
  ]);
  const { resetDashboardEstimates, saveDashboardEstimate } = await import('./dashboardEstimates');
  resetDashboardEstimates();
  const seeded = await seedMockCalls(platformEmail);
  assert.equal(seeded.calls.length, 7);
  const again = await seedMockCalls(platformEmail);
  assert.equal(again.calls.length, 7);
  assert.deepEqual(again.calls.map((call) => call.id).sort(), seeded.calls.map((call) => call.id).sort());
  for (const call of seeded.calls) {
    assert.ok((call.quoteLow ?? 0) > 0, call.issueTitle + ' missing quoteLow');
    assert.ok((call.quoteHigh ?? 0) >= (call.quoteLow ?? 0), call.issueTitle + ' missing quoteHigh');
  }
  saveDashboardEstimate({
    sessionId: 'hvac-shop-1',
    intakeId: 'hvac-shop-1',
    ownerId: 'hvacshop',
    trade: 'HVAC',
    issueTitle: 'Shop furnace call',
    issueSummary: 'No heat in the basement.',
    transcript: 'Homeowner: no heat',
  }, { silent: true });
  saveDashboardEstimate({
    sessionId: 'hvac-shop-leak',
    intakeId: 'hvac-shop-leak',
    ownerId: 'hvacshop',
    trade: 'Plumbing',
    issueTitle: 'Should stay hidden',
    issueSummary: 'A plumbing lead on an HVAC owner slice.',
    transcript: 'Homeowner: sink leak',
  }, { silent: true });

  const { createApp } = await import('./app');
  const server = await listen(createApp());
  try {
    async function login(email: string, password: string): Promise<string> {
      const response = await fetch(server.base + '/api/dashboard/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ email, password }),
      });
      const body = await response.json() as { token?: string; platformOwner?: boolean };
      assert.equal(response.status, 200, JSON.stringify(body));
      return body.token || '';
    }
    const platformToken = await login(platformEmail, 'platform-password-1');
    const hvacToken = await login(hvacEmail, 'hvac-password-1');
    const platformList = await fetch(server.base + '/api/dashboard/estimates', {
      headers: { Authorization: 'Bearer ' + platformToken, Origin: ORIGIN },
    });
    const platformBody = await platformList.json() as { estimates: { trade: string; issueTitle: string; transcript: string; issueSummary: string; equipment: string }[] };
    assert.equal(platformList.status, 200);
    assert.equal(platformBody.estimates.length, 7);
    const trades = new Set(platformBody.estimates.map((row) => row.trade));
    for (const trade of ['HVAC', 'Roofing', 'Plumbing', 'Auto Body', 'Appliance Repair', 'Fence & Gate Pros']) {
      assert.equal(trades.has(trade), true, trade);
    }
    assert.equal(platformBody.estimates.some((row) => /attic/i.test(row.issueTitle)), true);
    assert.equal(platformBody.estimates.some((row) => /basement/i.test(row.issueTitle)), true);
    for (const row of platformBody.estimates) {
      assert.ok(row.transcript.includes('Assistant:'));
      assert.ok(row.issueSummary);
      assert.ok(row.equipment);
      assert.doesNotMatch(row.transcript, /5 to 9 minutes|this call will take/i);
    }

    const hvacList = await fetch(server.base + '/api/dashboard/estimates', {
      headers: { Authorization: 'Bearer ' + hvacToken, Origin: ORIGIN },
    });
    const hvacBody = await hvacList.json() as { estimates: { trade: string; issueTitle: string }[] };
    assert.equal(hvacList.status, 200);
    assert.equal(hvacBody.estimates.length, 1);
    assert.equal(hvacBody.estimates[0]?.trade, 'HVAC');
    assert.equal(hvacBody.estimates.some((row) => row.trade === 'Plumbing'), false);
  } finally {
    await server.close();
  }
});
