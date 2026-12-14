import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { priceQuote, rateCardFor } from '../shared/pricing';
import { issueFormToken } from './formToken';
import type { VisualBrief } from '../shared/types';

test('crm endpoints filter, approve, edit, and enforce the daily OpenAI cap', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-crm-'));
  process.env.DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  delete process.env.DATA_ENCRYPTION_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  process.env.DAILY_OPENAI_CAP_USD = '5.00';
  process.env.SUPER_ADMIN_EMAIL = 'admin@example.test';
  process.env.SUPER_ADMIN_PASSWORD = 'Test-Admin-Password-not-real';
  process.env.DASHBOARD_AUTH_SECRET = 'test-crm-secret';

  const { createApp } = await import('./app');
  const { closeDb } = await import('./store');
  const spend = await import('./spend');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const openaiCalls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('api.openai.com')) {
      openaiCalls.push(url);
      return new Response(
        JSON.stringify({
          usage: { prompt_tokens: 2_000_000, completion_tokens: 500 },
          choices: [
            {
              message: {
                content: JSON.stringify({
                  primaryCause: 'Blown 3A fuse on the control board',
                  primaryConfidence: 82,
                  primaryEvidence: 'Scorch described on the call.',
                  alternates: [{ cause: 'Transformer', confidence: 10, evidence: 'Not measured.' }],
                  jobSummary: ['No heat and a burnt smell.'],
                  remarks: 'Confirm on site.',
                  safetyNotes: ['Lockout/tagout the furnace breaker.'],
                  truckLoad: ['3A fuses'],
                  procedure: ['Lock out power before the door comes off.'],
                  exclusions: ['Filter was not shown.'],
                  whatWeSaw: 'The fuse looks blown and someone might guess $10.',
                  smsSummary: 'Hi Maria, this is the shop. Reply YES to approve.',
                  lines: [
                    { code: 'LABOR', description: 'Replace the fuse', qty: 1, scenario: 'base', unitLowCents: 1 },
                    { code: 'FUSE-3A', description: 'Fuse', qty: 1, scenario: 'base', unitLowCents: 1 },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return realFetch(input, init);
  };

  let cookie = '';
  async function json<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    let body = init?.body;
    if (typeof body === 'string' && init?.method === 'POST' && url.endsWith('/api/briefs')) {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (!parsed.formToken) parsed.formToken = issueFormToken('', Date.now() - 4_000);
      body = JSON.stringify(parsed);
    }
    const response = await fetch(url, {
      ...init,
      body,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(init?.headers || {}) },
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as T) : (undefined as T) };
  }

  try {
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'Test-Admin-Password-not-real' }),
    });
    cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.equal(login.status, 200);
    const listed = await json<VisualBrief[]>(`${base}/api/briefs`);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 3);

    const pending = await json<VisualBrief[]>(`${base}/api/briefs?stage=pending_approval`);
    assert.equal(pending.body.length, 1);
    assert.equal(pending.body[0].customerName, 'Maria Tran');
    assert.equal(pending.body[0].quote?.approvalStatus, 'pending');
    assert.match(pending.body[0].quote?.scope.onSiteVerification || '', /on-site verification/i);
    assert.ok(pending.body[0].quote?.scope.exclusions.some((item) => /missing photo|data plate/i.test(item)));
    assert.ok(pending.body[0].safetyAlerts.some((item) => /lockout/i.test(item)));

    const search = await json<VisualBrief[]>(`${base}/api/briefs?q=bumper&mode=auto-body&urgency=standard`);
    assert.equal(search.body.length, 1);
    assert.equal(search.body[0].id, 'demo-auto-scrape');
    assert.equal(search.body[0].stage, 'estimate_approved');

    const hvac = await json<VisualBrief[]>(`${base}/api/briefs?mode=hvac&urgency=urgent`);
    assert.equal(hvac.body.length, 1);
    assert.equal(hvac.body[0].id, 'demo-hvac-fuse');

    const summary = await json<{ pendingApprovals: number; total: number; wonCount: number; spend: { capCents: number; warn: boolean } }>(
      `${base}/api/crm/summary`,
    );
    assert.equal(summary.body.total, 3);
    assert.equal(summary.body.pendingApprovals, 1);
    assert.equal(summary.body.wonCount, 1);
    assert.equal(summary.body.spend.capCents, 500);
    assert.equal(summary.body.spend.warn, false);

    const noted = await json<VisualBrief>(`${base}/api/briefs/demo-hvac-fuse/notes`, {
      method: 'POST',
      body: JSON.stringify({ text: 'Call the husband before arrival.', actor: 'Jordan Hale' }),
    });
    assert.equal(noted.status, 200);
    assert.ok(noted.body.activity.some((item) => item.message.includes('husband')));

    const blocked = await json<{ error: string }>(`${base}/api/briefs/demo-hvac-fuse/crm`, {
      method: 'PATCH',
      body: JSON.stringify({ stage: 'sent' }),
    });
    assert.equal(blocked.status, 409);

    const created = await json<VisualBrief>(`${base}/api/briefs`, {
      method: 'POST',
      body: JSON.stringify({
        mode: 'hvac',
        practice: true,
        customerName: 'Sam Ortiz',
        customerPhone: '716-555-0100',
        consentChoice: 'yes',
        transcript: [{ role: 'user', text: 'No heat. Burnt smell. Blown 3 amp fuse and scorch on the board. Thermostat was replaced.', at: 1 }],
        snapshots: [],
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.stage, 'pending_approval');
    assert.equal(created.body.quote?.approvalStatus, 'pending');
    assert.equal(created.body.quote?.source, 'deterministic');
    const card = rateCardFor('hvac');
    const recomputed = priceQuote(created.body.quote?.lines ?? [], card, {
      taxRateBps: created.body.quote?.taxRateBps,
      creditDiagnosticFee: created.body.quote?.creditDiagnosticFee,
    });
    assert.equal(created.body.quote?.priced.grandLowCents, recomputed.grandLowCents);
    assert.equal(created.body.quote?.priced.grandHighCents, recomputed.grandHighCents);
    assert.equal(created.body.quote?.priced.declineCents, recomputed.declineCents);
    assert.ok((created.body.quote?.priced.creditLowCents ?? 0) > 0);

    const labor = created.body.quote?.lines.find((line) => line.kind === 'labor');
    assert.ok(labor);
    const editedLines = (created.body.quote?.lines ?? []).map((line) =>
      line.id === labor?.id ? { ...line, qtyHundredths: 200, priceSource: 'card' as const } : line,
    );
    const edited = await json<VisualBrief>(`${base}/api/briefs/${created.body.id}/estimate`, {
      method: 'PATCH',
      body: JSON.stringify({ lineItems: editedLines, taxRateBps: 800, creditDiagnosticFee: true }),
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.quote?.approvalStatus, 'pending');
    assert.equal(edited.body.stage, 'pending_approval');
    const editedPrice = priceQuote(editedLines, card, { taxRateBps: 800, creditDiagnosticFee: true });
    assert.equal(edited.body.quote?.priced.grandLowCents, editedPrice.grandLowCents);
    assert.notEqual(edited.body.quote?.priced.grandLowCents, created.body.quote?.priced.grandLowCents);

    const rejected = await json<VisualBrief>(`${base}/api/briefs/${created.body.id}/approval`, {
      method: 'POST',
      body: JSON.stringify({ action: 'reject', approverName: 'Jordan Hale', reason: 'Confirm the transformer before we send this.' }),
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.quote?.approvalStatus, 'rejected');
    assert.equal(rejected.body.stage, 'estimating');
    assert.match(rejected.body.quote?.rejectionReason || '', /transformer/);

    const missingReason = await json<{ error: string }>(`${base}/api/briefs/${created.body.id}/approval`, {
      method: 'POST',
      body: JSON.stringify({ action: 'reject', approverName: 'Jordan Hale', reason: ' ' }),
    });
    assert.equal(missingReason.status, 400);

    const approved = await json<VisualBrief>(`${base}/api/briefs/demo-hvac-fuse/approval`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', approverName: 'Jordan Hale' }),
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.quote?.approvalStatus, 'approved');
    assert.equal(approved.body.quote?.approverName, 'Jordan Hale');
    assert.equal(typeof approved.body.quote?.approvedAt, 'number');
    assert.equal(approved.body.stage, 'estimate_approved');
    assert.ok(approved.body.activity.some((item) => item.kind === 'approved'));

    const sent = await json<VisualBrief>(`${base}/api/briefs/demo-hvac-fuse/crm`, {
      method: 'PATCH',
      body: JSON.stringify({ stage: 'sent', assignedTech: 'Alex Romero' }),
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.stage, 'sent');
    assert.equal(sent.body.assignedTech, 'Alex Romero');

    const capSeed = await json<VisualBrief>(`${base}/api/briefs/demo-hvac-capacitor`);
    assert.equal(capSeed.status, 200);
    assert.match((capSeed.body.quote?.scope.jobSummary || []).join(' '), /capacitor/i);
    assert.match(capSeed.body.quote?.customer.whatWeSaw || '', /capacitor/i);
    assert.match(capSeed.body.quote?.scope.procedure.join(' ') || '', /capacitor/i);
    assert.doesNotMatch(capSeed.body.quote?.customer.smsSummary || '', /fuse/i);
    assert.doesNotMatch((capSeed.body.quote?.scope.jobSummary || []).join(' '), /blown furnace fuse|3A fuse/i);
    assert.ok(capSeed.body.quote?.lines.some((line) => line.code === 'CAP-45'));
    assert.equal(capSeed.body.quote?.catalogVersion, '2026.12.1');
    assert.ok(capSeed.body.quote?.mathAudit);

    process.env.OPENAI_API_KEY = 'sk-test-cap';
    const drafted = await json<VisualBrief>(`${base}/api/briefs/demo-hvac-capacitor/quote`, { method: 'POST' });
    assert.equal(drafted.status, 200);
    assert.equal(openaiCalls.length, 1);
    assert.equal(drafted.body.quote?.source, 'openai');
    assert.equal(drafted.body.quote?.approvalStatus, 'pending');
    assert.equal(drafted.body.stage, 'pending_approval');
    const fuseLine = drafted.body.quote?.lines.find((line) => line.code === 'FUSE-3A');
    assert.equal(fuseLine?.priceSource, 'card');
    assert.ok((fuseLine?.unitLowCents ?? 0) > 1);
    assert.doesNotMatch(drafted.body.quote?.customer.whatWeSaw || '', /\$10/);
    assert.equal(drafted.body.quote?.catalogVersion, '2026.12.1');

    const after = await spend.spendView();
    assert.ok(after.spentNanos > 0);
    assert.equal(after.spentCents, 80);

    const auto = await json<VisualBrief>(`${base}/api/briefs/demo-auto-scrape`);
    const token = auto.body.shareToken || '';
    assert.ok(token.length > 8);
    const pub = await json<{ approved: boolean; lowCents: number | null; customer: { greeting: string } | null }>(`${base}/api/public/quotes/${token}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.body.approved, true);
    assert.ok((pub.body.lowCents ?? 0) > 0);
    const booked = await json<{ stage: string }>(`${base}/api/public/quotes/${token}/book`, {
      method: 'POST',
      body: JSON.stringify({ slotStart: Date.now() + 3 * 24 * 60 * 60 * 1000 }),
    });
    assert.equal(booked.status, 200);
    assert.equal(booked.body.stage, 'scheduled');

    await spend.recordSpendNanos(spend.quoteCapNanos());
    const blockedQuote = await json<VisualBrief>(`${base}/api/briefs/demo-auto-scrape/quote`, { method: 'POST' });
    assert.equal(blockedQuote.status, 200);
    assert.equal(blockedQuote.body.quote?.source, 'deterministic');
    assert.equal(openaiCalls.length, 1);
    const warned = await json<{ spend: { warn: boolean; remainingNanos: number } }>(`${base}/api/crm/summary`);
    assert.equal(warned.body.spend.warn, true);
    assert.equal(warned.body.spend.remainingNanos, 0);

    const health = await json<{ ok: boolean; db: string; dbOk: boolean }>(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.db, 'sqlite');
    assert.equal(health.body.dbOk, true);

  } finally {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
  }
});
