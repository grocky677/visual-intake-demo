import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';

test('boot clean-up soft-deletes only unconfigured owners and keeps the data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-maint-'));
  process.env.DASHBOARD_ESTIMATES_PATH = path.join(dir, 'estimates.json');
  process.env.OWNER_LOGINS = JSON.stringify([
    { ownerId: 'jet', ownerName: 'Jet', email: 'owner@example.test', passwordSha256: createHash('sha256').update('x-not-real').digest('hex') },
  ]);
  const dash = await import('./dashboardEstimates');
  dash.resetDashboardEstimates();
  for (const ownerId of ['demo', 'unassigned', 'jet']) {
    dash.saveDashboardEstimate({ ownerId, customerName: 'Test ' + ownerId, trade: 'HVAC', issueTitle: 'Test lead', total: 100 });
  }
  const { runBootLeadCleanup } = await import('./maintenance');
  const result = runBootLeadCleanup('demo, unassigned ,jet,BAD ID!');
  assert.deepEqual(result, { demo: 1, unassigned: 1 });
  assert.equal(dash.listOwnerCrm('jet').length, 1);
  assert.equal(dash.listOwnerCrm('demo').length, 0);
  assert.equal(dash.listOwnerCrm('unassigned').length, 0);
  assert.deepEqual(runBootLeadCleanup(''), {});
  assert.deepEqual(runBootLeadCleanup('demo'), { demo: 0 });
  delete process.env.OWNER_LOGINS;
});
