import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dashboardEstimateBody } from './publicSchema';

// The live /quote page sends approvedAt: null and createdAt on every new lead.
const base = {
  id: 'est_test', createdAt: '2026-12-14T03:00:00.000Z', customerName: 'Test', phone: '716-555-0142',
  email: 'test@example.test', address: '1 Test St', trade: 'HVAC', issueTitle: 'T', issueSummary: 'T',
  status: 'new', approvedAt: null, total: 100, media: [], lineItems: [], scopeOfWork: [], urgency: 'normal',
  transcript: '', ownerNote: '', textConsent: false, textConsentText: '', recordingConsent: false,
  hp_company_site: '', formToken: 'x', source: 'visual-intake-demo',
};

test('public lead schema accepts the live /quote payload shape', () => {
  assert.equal(dashboardEstimateBody.safeParse(base).success, true);
});

test('public lead schema still rejects unknown keys', () => {
  assert.equal(dashboardEstimateBody.safeParse({ ...base, isAdmin: true }).success, false);
});
