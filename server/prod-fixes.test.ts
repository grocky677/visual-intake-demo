import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { CATALOG_VERSION, mathAudit, priceQuote, rateCardFor } from '../shared/pricing';
import { AUTO_BODY_DENT_LABOR, systemInstruction } from '../shared/prompts';
import type { VisualBrief } from '../shared/types';
import { QUOTE_COMPLETION_TOKENS, QUOTE_TIMEOUT_MS, quoteSystemPrompt, quoteTokenFields } from './analyze';
import { quoteBreakerFailure, quoteBreakerOpen, resetBreakers } from './breaker';
import { parsePriceCsv, pricebookToCsv, starterDraft, type PriceItem } from './pricebook';
import { issueFormToken } from './formToken';

test('quoting circuit breaker is per tenant', () => {
  resetBreakers();
  const now = 1_700_000_000_000;
  quoteBreakerFailure('tenant-a', now);
  quoteBreakerFailure('tenant-a', now);
  quoteBreakerFailure('tenant-a', now);
  assert.equal(quoteBreakerOpen('tenant-a', now), true);
  assert.equal(quoteBreakerOpen('tenant-b', now), false);
  quoteBreakerFailure('tenant-b', now);
  assert.equal(quoteBreakerOpen('tenant-a', now), true);
  assert.equal(quoteBreakerOpen('tenant-b', now), false);
  resetBreakers();
});

test('math audit catalog version follows the pricebook, and auto-body quoting asks for body labor', () => {
  const card = rateCardFor('hvac');
  const priced = priceQuote(
    [{ id: 'd', code: 'DIAG', description: 'Diagnostic', kind: 'diagnostic', scenario: 'base', qtyHundredths: 100, taxable: false, creditsTowardRepair: true, notes: '', priceSource: 'card' }],
    card,
  );
  const versioned = mathAudit(priced, 10, '3');
  assert.equal(versioned.catalogVersion, '3');
  assert.notEqual(versioned.catalogVersion, CATALOG_VERSION);
  assert.equal(mathAudit(priced, 10).catalogVersion, CATALOG_VERSION);
  assert.match(AUTO_BODY_DENT_LABOR, /body labor hours/i);
  assert.match(AUTO_BODY_DENT_LABOR, /dent pull/i);
  assert.match(AUTO_BODY_DENT_LABOR, /R&I/);
  assert.match(AUTO_BODY_DENT_LABOR, /panel repair/i);
  assert.match(AUTO_BODY_DENT_LABOR, /refinish/i);
  assert.match(systemInstruction('auto-body', 'Northline'), /body labor hours/i);
  assert.match(quoteSystemPrompt('auto-body', 'LABOR'), /dent pull/);
  assert.equal(quoteSystemPrompt('hvac', 'LABOR').includes('dent pull'), false);
  assert.equal(QUOTE_TIMEOUT_MS, 45_000);
  assert.ok(QUOTE_COMPLETION_TOKENS >= 2_400);
  assert.match(quoteSystemPrompt('hvac', 'LABOR'), /within 2600 tokens/);
  assert.deepEqual(quoteTokenFields('gpt-4.1-mini'), { max_tokens: QUOTE_COMPLETION_TOKENS });
  assert.deepEqual(quoteTokenFields('gpt-5.1'), { max_completion_tokens: QUOTE_COMPLETION_TOKENS });
  assert.deepEqual(quoteTokenFields('o3'), { max_completion_tokens: QUOTE_COMPLETION_TOKENS });
});

test('an exported pricebook csv imports back with the repeated header skipped', () => {
  const current = starterDraft('hvac');
  const edited = { ...current, hourlyLaborCents: current.hourlyLaborCents + 2_500, items: current.items.map((item) => ({ ...item })) };
  const csv = pricebookToCsv(edited);
  assert.match(csv, /^record,field,value/m);
  assert.match(csv, /^record,code,name,kind/m);
  const diff = parsePriceCsv(csv, 'hvac', current);
  assert.equal(diff.errors.length, 0, JSON.stringify(diff.errors));
  assert.equal(diff.draft?.hourlyLaborCents, edited.hourlyLaborCents);
  assert.equal(diff.draft?.diagnosticFeeCents, edited.diagnosticFeeCents);
  assert.equal(diff.draft?.taxRateBps, edited.taxRateBps);
  assert.equal(diff.draft?.partsMarkupBps, edited.partsMarkupBps);
  for (const item of edited.items) {
    const back: PriceItem | undefined = diff.draft?.items.find((row) => row.code === item.code);
    assert.equal(back?.unitLowCents, item.unitLowCents);
    assert.equal(back?.unitHighCents, item.unitHighCents);
    assert.equal(back?.active, item.active);
  }
});

function jpeg() {
  return 'data:image/jpeg;base64,' + Buffer.from('frame-bytes-frame-bytes-frame').toString('base64');
}

test('saved quotes stay frozen, go-live is enforced, csv round-trips, and other tenants get 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-prod-'));
  process.env.DATA_DIR = dir;
  process.env.SUPER_ADMIN_EMAIL = 'admin@example.test';
  process.env.SUPER_ADMIN_PASSWORD = 'Test-Admin-Password-not-real';
  process.env.DASHBOARD_AUTH_SECRET = 'test-prod-secret';
  delete process.env.DATABASE_URL;
  delete process.env.OPENAI_API_KEY;
  delete process.env.DATA_ENCRYPTION_KEY;
  const { createApp } = await import('./app');
  const { closeDb, listAudits } = await import('./store');
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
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
      headers: {
        ...(init?.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(init?.headers || {}),
      },
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as T) : (undefined as T) };
  }

  async function login(email: string, password: string) {
    cookie = '';
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200);
    cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  }

  type Book = {
    version: number;
    catalogVersion: string;
    hourlyLaborCents: number;
    diagnosticFeeCents: number;
    taxRateBps: number;
    partsMarkupBps: number;
    items: { code: string; name: string; unitLowCents: number; unitHighCents: number; active: boolean }[];
  };

  try {
    await login('admin@example.test', 'Test-Admin-Password-not-real');
    async function makeTenant(slug: string, email: string, password: string) {
      const created = await json<{ page: string }>(`${base}/api/admin/tenants`, {
        method: 'POST',
        body: JSON.stringify({
          name: slug,
          slug,
          trade: 'hvac',
          accentColor: '#112233',
          phone: '(716) 555-0199',
          email,
          ownerEmail: email,
          ownerPassword: password,
          dailyCapCents: 500,
        }),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
    }
    await makeTenant('freeze-shop', 'freeze-owner@example.com', 'Freeze-owner-2026');
    await makeTenant('other-shop', 'other-owner@example.com', 'Other-owner-2026');
    await makeTenant('gate-shop', 'gate-owner@example.com', 'Gate-owner-2026');

    await login('gate-owner@example.com', 'Gate-owner-2026');
    const blocked = await json<{ error: string; incomplete: string[] }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(blocked.status, 400);
    assert.ok(blocked.body.incomplete.includes('pricebookReviewed'));
    assert.ok(blocked.body.incomplete.includes('consentConfirmed'));
    assert.ok(blocked.body.incomplete.includes('testCallCompleted'));
    const ownerForce = await json<{ error: string }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active', force: true }),
    });
    assert.equal(ownerForce.status, 403);
    const stillDraft = await json<{ status: string }>(`${base}/api/settings/profile`);
    assert.equal(stillDraft.body.status, 'draft');

    await login('admin@example.test', 'Test-Admin-Password-not-real');
    const viewed = await json<{ tenant: { id: string; status: string } }>(`${base}/api/admin/view-as`, {
      method: 'POST',
      body: JSON.stringify({ slug: 'gate-shop' }),
    });
    assert.equal(viewed.status, 200);
    const forced = await json<{ status: string }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active', force: true }),
    });
    assert.equal(forced.status, 200, JSON.stringify(forced.body));
    assert.equal(forced.body.status, 'active');
    const audits = await listAudits('', viewed.body.tenant.id);
    assert.ok(audits.some((row) => (row.data as { force?: boolean }).force === true));

    await login('freeze-owner@example.com', 'Freeze-owner-2026');
    const early = await json<{ incomplete: string[] }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(early.status, 400);
    assert.equal(early.body.incomplete.length, 3);

    const current = await json<Book>(`${base}/api/pricebook?trade=hvac`);
    const v2 = await json<{ version: number; catalogVersion: string }>(`${base}/api/pricebook`, {
      method: 'PUT',
      body: JSON.stringify({
        ...current.body,
        diagnosticFeeCents: 12_000,
        hourlyLaborCents: 15_000,
        afterHoursCents: 0,
        partsMarkupBps: 3_000,
        taxRateBps: 875,
        maxQuoteCents: 0,
        creditDiagnosticFee: true,
      }),
    });
    assert.equal(v2.status, 200, JSON.stringify(v2.body));
    assert.equal(v2.body.version, 2);
    assert.equal(v2.body.catalogVersion, '2');
    const afterBook = await json<{ incomplete: string[] }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(afterBook.status, 400);
    assert.deepEqual(afterBook.body.incomplete, ['consentConfirmed', 'testCallCompleted']);
    const consent = await json(`${base}/api/settings/profile`, {
      method: 'PUT',
      body: JSON.stringify({ consentText: 'We use this recording only to prepare your estimate.' }),
    });
    assert.equal(consent.status, 200);
    const afterConsent = await json<{ incomplete: string[] }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(afterConsent.status, 400);
    assert.deepEqual(afterConsent.body.incomplete, ['testCallCompleted']);
    const called = await json(`${base}/api/settings/profile`, {
      method: 'PUT',
      body: JSON.stringify({ checklist: { testCallCompleted: true } }),
    });
    assert.equal(called.status, 200);
    const opened = await json<{ status: string }>(`${base}/api/settings/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(opened.status, 200);
    assert.equal(opened.body.status, 'active');

    const widget = await fetch(`${base}/api/public/tenants/freeze-shop/widget-config`);
    const widgetBody = (await widget.json()) as Record<string, unknown>;
    assert.equal(widget.status, 200);
    assert.equal(widgetBody.voice, 'cedar');
    assert.equal(widgetBody.slug, 'freeze-shop');
    assert.equal(typeof widgetBody.name, 'string');
    assert.equal(widgetBody.accent, widgetBody.accentColor);
    assert.equal(typeof widgetBody.label, 'string');
    assert.ok(widgetBody.position === 'left' || widgetBody.position === 'right');
    assert.equal(typeof widgetBody.phone, 'string');
    assert.equal(typeof widgetBody.hours, 'object');
    assert.equal(widgetBody.status, 'active');
    assert.equal('email' in widgetBody, false);
    assert.equal('checklist' in widgetBody, false);
    assert.equal('lastWidgetOrigin' in widgetBody, false);
    assert.equal(JSON.stringify(widgetBody).includes('freeze-owner@example.com'), false);

    cookie = '';
    const created = await json<VisualBrief>(`${base}/api/briefs`, {
      method: 'POST',
      body: JSON.stringify({
        mode: 'hvac',
        tenantSlug: 'freeze-shop',
        practice: true,
        consentChoice: 'yes',
        customerName: 'Helen Freeze',
        customerPhone: '716-555-0142',
        transcript: [{ role: 'user', text: 'The furnace is dead and we need a furnace replacement. This is a major replacement. No gas smell.', at: 1 }],
        snapshots: [{ label: 'Furnace', dataUrl: jpeg() }],
      }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.quote?.catalogVersion, '2');
    assert.equal(created.body.quote?.mathAudit?.catalogVersion, created.body.quote?.catalogVersion);
    const frozenLow = created.body.quote?.priced.grandLowCents;
    const frozenHigh = created.body.quote?.priced.grandHighCents;
    assert.equal(typeof frozenLow, 'number');
    assert.equal(created.body.quote?.lines.find((line) => line.code === 'LABOR')?.unitLowCents, 15_000);

    await login('freeze-owner@example.com', 'Freeze-owner-2026');
    const earlySend = await json<{ error: string }>(`${base}/api/briefs/${created.body.id}/send`, { method: 'POST' });
    assert.equal(earlySend.status, 409);
    const approved = await json<VisualBrief>(`${base}/api/briefs/${created.body.id}/approval`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', approverName: 'Owner Helen' }),
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.quote?.priced.grandLowCents, frozenLow);
    assert.equal(approved.body.quote?.priced.grandHighCents, frozenHigh);

    const bumped = await json<{ version: number; catalogVersion: string }>(`${base}/api/pricebook`, {
      method: 'PUT',
      body: JSON.stringify({
        ...(await json<Book>(`${base}/api/pricebook?trade=hvac`)).body,
        hourlyLaborCents: 17_500,
      }),
    });
    assert.equal(bumped.status, 200, JSON.stringify(bumped.body));
    assert.equal(bumped.body.version, 3);
    assert.equal(bumped.body.catalogVersion, '3');

    const again = await json<VisualBrief>(`${base}/api/briefs/${created.body.id}`);
    assert.equal(again.status, 200);
    assert.equal(again.body.quote?.priced.grandLowCents, frozenLow);
    assert.equal(again.body.quote?.priced.grandHighCents, frozenHigh);
    assert.equal(again.body.quote?.catalogVersion, '2');
    assert.equal(again.body.quote?.mathAudit?.catalogVersion, again.body.quote?.catalogVersion);
    assert.equal(again.body.quote?.lines.find((line) => line.code === 'LABOR')?.unitLowCents, 15_000);

    cookie = '';
    const pub = await json<{ lowCents: number; highCents: number; approved: boolean }>(`${base}/api/public/quotes/${created.body.shareToken}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.body.approved, true);
    assert.equal(pub.body.lowCents, frozenLow);
    assert.equal(pub.body.highCents, frozenHigh);

    const fresh = await json<VisualBrief>(`${base}/api/briefs`, {
      method: 'POST',
      body: JSON.stringify({
        mode: 'hvac',
        tenantSlug: 'freeze-shop',
        practice: true,
        consentChoice: 'yes',
        customerName: 'Sam Next',
        transcript: [{ role: 'user', text: 'The furnace is dead and we need a furnace replacement. This is a major replacement. No gas smell.', at: 2 }],
        snapshots: [{ label: 'Furnace', dataUrl: jpeg() }],
      }),
    });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.equal(fresh.body.quote?.catalogVersion, '3');
    assert.equal(fresh.body.quote?.mathAudit?.catalogVersion, fresh.body.quote?.catalogVersion);
    assert.equal(fresh.body.quote?.lines.find((line) => line.code === 'LABOR')?.unitLowCents, 17_500);
    assert.notEqual(fresh.body.quote?.priced.grandLowCents, frozenLow);

    await login('freeze-owner@example.com', 'Freeze-owner-2026');
    const exported = await fetch(`${base}/api/pricebook/csv?trade=hvac`, { headers: { Cookie: cookie } });
    const csv = await exported.text();
    assert.equal(exported.status, 200);
    assert.match(csv, /record,code,name/);
    const dry = await json<{ errors: { message: string }[]; draft: Book | null }>(`${base}/api/pricebook/csv`, {
      method: 'POST',
      body: JSON.stringify({ csv, trade: 'hvac', commit: false }),
    });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.errors.length, 0);
    assert.equal(dry.body.draft?.hourlyLaborCents, 17_500);
    const committed = await json<{ errors: { message: string }[]; saved: { version: number } }>(`${base}/api/pricebook/csv`, {
      method: 'POST',
      body: JSON.stringify({ csv, trade: 'hvac', commit: true }),
    });
    assert.equal(committed.status, 200, JSON.stringify(committed.body));
    assert.equal(committed.body.errors.length, 0);
    const roundTrip = await json<Book>(`${base}/api/pricebook?trade=hvac`);
    assert.equal(roundTrip.body.hourlyLaborCents, 17_500);
    assert.equal(roundTrip.body.diagnosticFeeCents, 12_000);
    assert.equal(roundTrip.body.taxRateBps, 875);
    assert.equal(roundTrip.body.partsMarkupBps, 3_000);
    for (const item of current.body.items) {
      const back = roundTrip.body.items.find((row) => row.code === item.code);
      assert.ok(back);
      assert.equal(back?.unitLowCents, item.unitLowCents);
      assert.equal(back?.unitHighCents, item.unitHighCents);
      assert.equal(back?.active, true);
    }

    await login('other-owner@example.com', 'Other-owner-2026');
    const lineItems = [{ code: 'LABOR', description: 'Labor', kind: 'labor', qtyHundredths: 100, scenario: 'base', taxable: true }];
    const crossEdit = await json<{ error: string }>(`${base}/api/briefs/${created.body.id}/estimate`, {
      method: 'PATCH',
      body: JSON.stringify({ lineItems }),
    });
    const crossApprove = await json<{ error: string }>(`${base}/api/briefs/${created.body.id}/approval`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', approverName: 'Other Owner' }),
    });
    const crossReject = await json<{ error: string }>(`${base}/api/briefs/${created.body.id}/approval`, {
      method: 'POST',
      body: JSON.stringify({ action: 'reject', approverName: 'Other Owner', reason: 'Not our job' }),
    });
    const crossSend = await json<{ error: string }>(`${base}/api/briefs/${created.body.id}/send`, { method: 'POST' });
    for (const cross of [crossEdit, crossApprove, crossReject, crossSend]) {
      assert.equal(cross.status, 404, JSON.stringify(cross.body));
      assert.equal(cross.body.error, 'Brief not found.');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
  }
});
