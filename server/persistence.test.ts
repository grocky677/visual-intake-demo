import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { VisualBrief } from '../shared/types';

test('sqlite keeps jobs, consent, spend, photos, and audits across a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-persist-'));
  process.env.DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  delete process.env.DATA_ENCRYPTION_KEY;
  const store = await import('./store');
  const spend = await import('./spend');
  await store.openDb();
  const seeded = await store.listBriefs({});
  const cap = seeded.find((job) => job.id === 'demo-hvac-capacitor');
  assert.ok(cap?.quote?.lines.some((line) => line.code === 'CAP-45'));
  assert.match(cap?.quote?.customer.whatWeSaw || '', /capacitor/i);
  assert.equal(cap?.quote?.catalogVersion, '2026.12.1');
  const created = await store.createBrief({
    id: 'job-consent-1',
    mode: 'hvac',
    createdAt: 1_700_000_000_000,
    customerName: 'Ada Lovelace',
    customerPhone: '(716) 555-0101',
    urgency: 'standard',
    status: 'new',
    headline: 'Capacitor',
    summary: 'Outdoor unit hums.',
    fields: {},
    prepNotes: '',
    transcript: [],
    source: 'practice',
    structuredBy: 'local',
    stage: 'new_call',
    address: '1 Test St',
    assignedTech: '',
    scheduledAt: null,
    internalNotes: '',
    activity: [],
    quote: null,
    safetyAlerts: [],
    consentAt: 1_700_000_000_100,
    recordingOptOut: true,
    qualityScore: 50,
    latencyMs: 640,
    snapshots: [{ label: 'Data plate', base64: Buffer.from('frame-bytes').toString('base64'), capturedAt: 1_700_000_000_200, quality: 'ok' }],
  });
  assert.equal(created.consentAt, 1_700_000_000_100);
  assert.equal(created.recordingOptOut, true);
  assert.equal(created.snapshots[0]?.label, 'Data plate');
  await store.recordAudit({ briefId: created.id, kind: 'quote_retry', message: 'queued' });
  await store.recordQuoteAudit({
    briefId: created.id,
    event: 'draft',
    catalogVersion: '2026.12.1',
    inputs: [{ code: 'CAP-45', qtyHundredths: 100 }],
    outputs: { grandLowCents: 100, grandHighCents: 200 },
  });
  await spend.recordSpendNanos(2_500);
  await store.closeDb();

  const reopened = await store.getBrief(created.id);
  assert.equal(reopened?.consentAt, 1_700_000_000_100);
  assert.equal(reopened?.recordingOptOut, true);
  assert.equal(reopened?.qualityScore, 50);
  assert.equal(reopened?.latencyMs, 640);
  assert.equal(reopened?.customerName, 'Ada Lovelace');
  const bytes = await store.readSnapshot(created.id, 0);
  assert.equal(bytes?.toString(), 'frame-bytes');
  const audits = await store.listQuoteAudits(created.id);
  assert.equal(audits[0]?.catalogVersion, '2026.12.1');
  assert.equal(audits[0]?.event, 'draft');
  const view = await spend.spendView();
  assert.ok(view.spentNanos >= 2_500);
  const events = await store.listAudits(created.id);
  assert.equal(events.some((event) => event.kind === 'quote_retry'), true);
  await store.closeDb();
});

test('a public quote link books a window and the health route reports sqlite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-public-'));
  process.env.DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  delete process.env.OPENAI_API_KEY;
  process.env.SUPER_ADMIN_EMAIL = 'admin@example.test';
  process.env.SUPER_ADMIN_PASSWORD = 'Test-Admin-Password-not-real';
  const { createApp } = await import('./app');
  const { closeDb } = await import('./store');
  const http = await import('node:http');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/healthz`);
    const healthBody = (await health.json()) as { ok: boolean; db: string };
    assert.equal(health.status, 200);
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.db, 'sqlite');
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'Test-Admin-Password-not-real' }),
    });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const listed = (await (await fetch(`${base}/api/briefs/demo-hvac-capacitor`, { headers: { Cookie: cookie } })).json()) as VisualBrief;
    const quote = (await (await fetch(`${base}/api/public/quotes/${listed.shareToken}`)).json()) as { approved: boolean; lowCents: number };
    assert.equal(quote.approved, true);
    assert.ok(quote.lowCents > 0);
    const probe = await fetch(`${base}/api/probe`);
    assert.equal(probe.status, 200);
    const integrations = (await (await fetch(`${base}/api/integrations/status`, { headers: { Cookie: cookie } })).json()) as { serviceTitan: boolean; livekit: boolean };
    assert.equal(integrations.serviceTitan, false);
    assert.equal(integrations.livekit, false);
    const pulled = (await (await fetch(`${base}/api/integrations/pricebook/pull`, { method: 'POST', headers: { Cookie: cookie } })).json()) as { configured: boolean };
    assert.equal(pulled.configured, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
  }
});
