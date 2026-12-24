import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { inputToCents } from '../shared/pricing';
import { qrSvg } from '../shared/qr';
import { DEMO_SLUG, demoSlugForMode, ensureContrast, normalizeSlug, slugError } from '../shared/tenant';
import { isMode } from '../shared/types';
import { authOf, requireAdmin, tenantOf } from './access';
import { applyPublicCors } from './cors';
import { hashPassword, loginBlocked, loginWithPassword, logout, magicToken, publicUser, redeemMagic, resolveAuth, setViewTenant } from './auth';
import { openDatabase } from './db';
import { recordAudit } from './store';
import { sendOwnerMail } from './notify';
import {
  centsToDollars,
  guardrails,
  parsePriceCsv,
  pricebookToCsv,
  readDraft,
  saveDraft,
  starterDraft,
  validateDraft,
  wizardDraft,
  type PriceItem,
  type PricebookDraft,
} from './pricebook';
import { getMedia, putMedia } from './store';
import { REALTIME_NANOS_PER_MINUTE, spendView } from './spend';
import {
  createTenant,
  disclaimerForCaller,
  frameAncestors,
  listTenants,
  markWidget,
  incompleteGoLive,
  noteOwnerLogin,
  notePricebookReviewed,
  publicTenantConfig,
  tenantById,
  tenantBySlug,
  updateTenant,
} from './tenants';

function widgetCors(req: Request, res: Response): void {
  applyPublicCors(req, res);
}

function originOf(req: Request): string {
  const header = req.get('origin') || '';
  return header.slice(0, 200);
}

function draftFromBody(body: unknown, tradeFallback: PricebookDraft['trade']): PricebookDraft | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const trade = isMode(record.trade) ? record.trade : tradeFallback;
  const itemsIn = Array.isArray(record.items) ? record.items : [];
  const items: PriceItem[] = [];
  for (const item of itemsIn) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const kind = row.kind === 'diagnostic' || row.kind === 'labor' || row.kind === 'fee' || row.kind === 'part' ? row.kind : 'part';
    items.push({
      code: typeof row.code === 'string' ? row.code : '',
      name: typeof row.name === 'string' ? row.name : '',
      kind,
      unitLowCents: Number(row.unitLowCents),
      unitHighCents: Number(row.unitHighCents),
      taxable: Boolean(row.taxable),
      active: row.active !== false,
    });
  }
  return {
    trade,
    diagnosticFeeCents: Number(record.diagnosticFeeCents),
    hourlyLaborCents: Number(record.hourlyLaborCents),
    afterHoursCents: Number(record.afterHoursCents),
    taxRateBps: Number(record.taxRateBps),
    partsMarkupBps: Number(record.partsMarkupBps),
    creditDiagnosticFee: Boolean(record.creditDiagnosticFee),
    minQuoteCents: Number(record.minQuoteCents || 0),
    maxQuoteCents: Number(record.maxQuoteCents || 0),
    items,
  };
}

export function mountTenantApi(app: Express): void {
  app.options('/api/public/tenants/:slug/widget-config', (req, res) => {
    widgetCors(req, res);
    res.status(204).end();
  });
  app.options('/api/public/tenants/:slug/widget-ping', (req, res) => {
    widgetCors(req, res);
    res.status(204).end();
  });
  app.options('/api/public/tenants/:slug/widget-event', (req, res) => {
    widgetCors(req, res);
    res.status(204).end();
  });

  app.get('/api/public/tenants/:slug/widget-config', async (req, res) => {
    widgetCors(req, res);
    const config = await publicTenantConfig(req.params.slug);
    if (!config) {
      res.status(404).json({ error: 'Unknown business.' });
      return;
    }
    config.disclaimer = disclaimerForCaller(config.slug, config.disclaimer, originOf(req) || undefined);
    res.json(config);
  });

  app.post('/api/public/tenants/:slug/widget-ping', async (req, res) => {
    widgetCors(req, res);
    const { parsePublic, publicError, widgetPingBody } = await import('./publicSchema');
    if (!parsePublic(widgetPingBody, req.body ?? {}).ok) {
      res.status(400).json(publicError());
      return;
    }
    await markWidget(req.params.slug, originOf(req), 'ping');
    res.json({ ok: true });
  });

  app.post('/api/public/tenants/:slug/widget-event', async (req, res) => {
    widgetCors(req, res);
    const { parsePublic, publicError, widgetEventBody } = await import('./publicSchema');
    if (!parsePublic(widgetEventBody, req.body ?? {}).ok) {
      res.status(400).json(publicError());
      return;
    }
    const kind = req.body?.type === 'start' ? 'start' : 'open';
    await markWidget(req.params.slug, originOf(req), kind);
    res.json({ ok: true });
  });

  app.get('/api/public/tenants/:slug/logo', async (req, res) => {
    const tenant = await tenantBySlug(req.params.slug);
    if (!tenant) {
      res.status(404).end();
      return;
    }
    const media = await getMedia(`t/${tenant.id}/brand/logo`, tenant.id);
    if (!media) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type(media.mime).send(media.bytes);
  });

  app.get('/api/public/tenants/:slug/qr.svg', async (req, res) => {
    const tenant = await tenantBySlug(req.params.slug);
    if (!tenant) {
      res.status(404).end();
      return;
    }
    const origin = `${req.protocol}://${req.get('host')}`;
    res.type('image/svg+xml').send(qrSvg(`${origin}/b/${tenant.slug}`));
  });

  app.post('/api/auth/login', async (req, res) => {
    const { loginBody, parsePublic, publicError } = await import('./publicSchema');
    const { recordSecurityAudit } = await import('./auditLog');
    if (!parsePublic(loginBody, req.body).ok) {
      res.status(400).json(publicError());
      return;
    }
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const auth = await loginWithPassword(email, password, req, res);
    if (loginBlocked(res) || res.headersSent) return;
    if (!auth) {
      void recordSecurityAudit({ actor: 'public', action: 'sign_in', ip: req.ip, result: 'denied' });
      res.status(401).json({ error: 'That email or password is not right.' });
      return;
    }
    if (auth.role === 'owner') await noteOwnerLogin(auth.tenantId);
    await recordAudit({ kind: 'login', message: 'Signed in.', tenantId: auth.tenantId || undefined, data: { role: auth.role } });
    void recordSecurityAudit({ actor: auth.userId, action: 'sign_in', ip: req.ip, result: 'ok', details: { role: auth.role } });
    const tenant = auth.tenantId ? await tenantById(auth.tenantId) : null;
    res.json({ user: publicUser(auth), tenant });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const { recordSecurityAudit } = await import('./auditLog');
    const actor = authOf(res)?.userId || 'public';
    await logout(req, res);
    void recordSecurityAudit({ actor, action: 'sign_out', ip: req.ip, result: 'ok' });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', async (req, res) => {
    const auth = await resolveAuth(req);
    if (!auth) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const tenant = auth.tenantId ? await tenantById(auth.tenantId) : null;
    res.json({ user: publicUser(auth), tenant });
  });

  app.post('/api/auth/magic-link', async (req, res) => {
    const admin = requireAdmin(res);
    if (!admin) return;
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) {
      res.status(400).json({ error: 'Enter an email.' });
      return;
    }
    const db = await openDatabase();
    const user = await db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
    if (!user) {
      res.json({ ok: true });
      return;
    }
    const magic = magicToken();
    await db.run('UPDATE users SET magic_hash = ?, magic_expires = ? WHERE id = ?', [magic.hash, magic.expires, user.id]);
    const origin = `${req.protocol}://${req.get('host')}`;
    const url = `${origin}/login?magic=${encodeURIComponent(magic.raw)}`;
    const mailed = await sendOwnerMail(email, 'Your Visual Intake sign-in link', `Open this link to sign in. It expires in 30 minutes.\n\n${url}`);
    await recordAudit({ kind: 'magic_link', message: 'Magic link created.', tenantId: admin.tenantId, data: { email, mailed } });
    res.json({ ok: true, url, mailed });
  });

  app.post('/api/auth/magic-redeem', async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const auth = await redeemMagic(token, req, res);
    if (!auth) {
      res.status(401).json({ error: 'That sign-in link has expired.' });
      return;
    }
    if (auth.role === 'owner') await noteOwnerLogin(auth.tenantId);
    const tenant = auth.tenantId ? await tenantById(auth.tenantId) : null;
    res.json({ user: publicUser(auth), tenant });
  });

  app.get('/api/admin/tenants', async (_req, res) => {
    if (!requireAdmin(res)) return;
    res.json(await listTenants());
  });

  app.get('/api/admin/slugs/:slug', async (req, res) => {
    if (!requireAdmin(res)) return;
    const error = slugError(req.params.slug);
    if (error) {
      res.json({ available: false, error });
      return;
    }
    const existing = await tenantBySlug(req.params.slug);
    res.json({ available: !existing, error: existing ? 'That address is already in use.' : '' });
  });

  app.post('/api/admin/tenants', async (req, res) => {
    const admin = requireAdmin(res);
    if (!admin) return;
    const body = req.body ?? {};
    const trade = isMode(body.trade) ? body.trade : null;
    if (!trade) {
      res.status(400).json({ error: 'Choose a trade template.' });
      return;
    }
    const ownerEmail = typeof body.ownerEmail === 'string' ? body.ownerEmail.trim().toLowerCase() : '';
    const ownerPassword = typeof body.ownerPassword === 'string' ? body.ownerPassword : '';
    if (!ownerEmail || ownerPassword.length < 10) {
      res.status(400).json({ error: 'Owner email and a password of at least 10 characters are required.' });
      return;
    }
    const dbEarly = await openDatabase();
    const emailTaken = await dbEarly.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [ownerEmail]);
    if (emailTaken) {
      res.status(409).json({ error: 'That owner email already has a login.' });
      return;
    }
    try {
      const created = await createTenant({
        name: typeof body.name === 'string' ? body.name : '',
        slug: typeof body.slug === 'string' ? body.slug : '',
        trade,
        accentColor: typeof body.accentColor === 'string' ? body.accentColor : '#f8fafc',
        phone: typeof body.phone === 'string' ? body.phone : '',
        email: typeof body.email === 'string' ? body.email : ownerEmail,
        timezone: typeof body.timezone === 'string' ? body.timezone : 'America/New_York',
        dailyCapCents: typeof body.dailyCapCents === 'number' ? body.dailyCapCents : inputToCents(String(body.dailyCapDollars || '5.00')),
        ownerEmail,
        ownerPassword,
      });
      const db = await openDatabase();
      const magic = magicToken();
      await db.run(
        'INSERT INTO users (id, tenant_id, email, password_hash, role, magic_hash, magic_expires, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [randomUUID(), created.tenant.id, ownerEmail, hashPassword(ownerPassword), 'owner', magic.hash, magic.expires, Date.now()],
      );
      const origin = `${req.protocol}://${req.get('host')}`;
      const page = `${origin}/b/${created.tenant.slug}`;
      const script = `<script src="${origin}/widget.js" data-business="${created.tenant.slug}" async></script>`;
      const url = `${origin}/login?magic=${encodeURIComponent(magic.raw)}`;
      const mailed = await sendOwnerMail(ownerEmail, 'Your Visual Intake desk', `Sign in: ${url}`);
      await recordAudit({
        kind: 'tenant_created',
        message: `Created ${created.tenant.slug}.`,
        tenantId: created.tenant.id,
        data: { slug: created.tenant.slug, trade },
      });
      res.status(201).json({
        tenant: created.tenant,
        apiKey: created.apiKey,
        webhookSecret: created.webhookSecret,
        page,
        script,
        qrSvg: qrSvg(page),
        magicLink: url,
        mailed,
        ownerEmail,
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Could not create the business.' });
    }
  });

  app.post('/api/admin/view-as', async (req, res) => {
    const admin = requireAdmin(res);
    if (!admin) return;
    const slug = normalizeSlug(req.body?.slug);
    const tenant = slug ? await tenantBySlug(slug) : null;
    if (!tenant) {
      res.status(404).json({ error: 'Unknown business.' });
      return;
    }
    const ok = await setViewTenant(req, tenant.id);
    if (!ok && admin.userId !== 'token') {
      res.status(400).json({ error: 'Open the desk in a browser session before using view-as.' });
      return;
    }
    await recordAudit({ kind: 'view_as', message: `Viewing as ${tenant.slug}.`, tenantId: tenant.id, data: { slug: tenant.slug, actor: admin.email } });
    res.json({ ok: true, tenant });
  });

  app.get('/api/admin/usage', async (_req, res) => {
    if (!requireAdmin(res)) return;
    const tenants = await listTenants();
    const rows = [];
    for (const tenant of tenants) {
      const spend = await spendView(new Date(), tenant.id);
      rows.push({
        slug: tenant.slug,
        name: tenant.name,
        status: tenant.status,
        spentCents: spend.spentCents,
        capCents: tenant.dailyCapCents,
        calls: 0,
      });
    }
    const db = await openDatabase();
    const counts = await db.all<{ tenant_id: string; n: number }>('SELECT tenant_id, COUNT(*) AS n FROM briefs GROUP BY tenant_id');
    const byTenant = new Map(counts.map((row) => [row.tenant_id, Number(row.n)]));
    res.json(rows.map((row) => ({ ...row, calls: byTenant.get(tenants.find((tenant) => tenant.slug === row.slug)?.id || '') || 0 })));
  });

  app.get('/api/pricebook', async (req, res) => {
    const tenantId = tenantOf(res);
    const tenant = await tenantById(tenantId);
    const trade = isMode(req.query.trade) ? req.query.trade : tenant?.tradeTemplate || 'hvac';
    const draft = await readDraft(tenantId, trade);
    res.json({ ...draft, warnings: guardrails(draft), trades: tenant?.id === (await tenantBySlug(DEMO_SLUG))?.id ? ['hvac', 'auto-body'] : [trade] });
  });

  app.put('/api/pricebook', async (req, res) => {
    const tenantId = tenantOf(res);
    const tenant = await tenantById(tenantId);
    const draft = draftFromBody(req.body, tenant?.tradeTemplate || 'hvac');
    if (!draft) {
      res.status(400).json({ error: 'Missing pricebook.' });
      return;
    }
    const problem = validateDraft(draft);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    const saved = await saveDraft(tenantId, draft, true);
    await notePricebookReviewed(tenantId);
    await recordAudit({ kind: 'pricebook', message: `Pricebook v${saved.version} saved.`, tenantId, data: { version: saved.version, trade: draft.trade } });
    res.json(saved);
  });

  app.post('/api/pricebook/preview', async (req, res) => {
    const tenantId = tenantOf(res);
    const tenant = await tenantById(tenantId);
    const draft = draftFromBody(req.body, tenant?.tradeTemplate || 'hvac');
    if (!draft) {
      res.status(400).json({ error: 'Missing pricebook.' });
      return;
    }
    res.json({ warnings: guardrails(draft), dollars: {
      diagnostic: centsToDollars(draft.diagnosticFeeCents || 0),
      labor: centsToDollars(draft.hourlyLaborCents || 0),
    } });
  });

  app.get('/api/pricebook/csv', async (req, res) => {
    const tenantId = tenantOf(res);
    const tenant = await tenantById(tenantId);
    const trade = isMode(req.query.trade) ? req.query.trade : tenant?.tradeTemplate || 'hvac';
    const draft = req.query.template === '1' ? starterDraft(trade) : await readDraft(tenantId, trade);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${trade}-pricebook.csv"`);
    res.send(pricebookToCsv(draft));
  });

  app.post('/api/pricebook/csv', async (req, res) => {
    const tenantId = tenantOf(res);
    const tenant = await tenantById(tenantId);
    const trade = isMode(req.body?.trade) ? req.body.trade : tenant?.tradeTemplate || 'hvac';
    const csv = typeof req.body?.csv === 'string' ? req.body.csv : '';
    if (csv.length > 500_000) {
      res.status(400).json({ error: 'That file is too large.' });
      return;
    }
    const current = await readDraft(tenantId, trade);
    const diff = parsePriceCsv(csv, trade, current);
    if (diff.errors.length || !diff.draft) {
      res.status(400).json(diff);
      return;
    }
    if (req.body?.commit === true) {
      const saved = await saveDraft(tenantId, diff.draft, true);
      await notePricebookReviewed(tenantId);
      await recordAudit({ kind: 'pricebook_csv', message: `Imported pricebook v${saved.version}.`, tenantId, data: { added: diff.added.length, changed: diff.changed.length } });
      res.json({ ...diff, saved });
      return;
    }
    res.json(diff);
  });

  app.post('/api/pricebook/wizard', async (req, res) => {
    const tenant = await tenantById(tenantOf(res));
    const trade = isMode(req.body?.trade) ? req.body.trade : tenant?.tradeTemplate || 'hvac';
    const services = Array.isArray(req.body?.services) ? req.body.services : [];
    const draft = wizardDraft({
      trade,
      hourlyDollars: String(req.body?.hourlyDollars ?? ''),
      tripDollars: String(req.body?.tripDollars ?? ''),
      markupPercent: String(req.body?.markupPercent ?? ''),
      taxPercent: String(req.body?.taxPercent ?? ''),
      minDollars: String(req.body?.minDollars ?? '0'),
      maxDollars: String(req.body?.maxDollars ?? '0'),
      services: services.map((item: { name?: string; dollars?: string }) => ({ name: String(item?.name || ''), dollars: String(item?.dollars || '') })),
    });
    res.json({ draft, warnings: guardrails(draft) });
  });

  app.get('/api/settings/profile', async (_req, res) => {
    const tenant = await tenantById(tenantOf(res));
    if (!tenant) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }
    res.json(tenant);
  });

  app.put('/api/settings/profile', async (req, res) => {
    const tenantId = tenantOf(res);
    try {
      const body = { ...(req.body ?? {}) };
      if (typeof body.businessName === 'string' && !body.name) body.name = body.businessName;
      await updateTenant(tenantId, body);
      if (typeof body.consentText === 'string') {
        const current = await tenantById(tenantId);
        if (current) await updateTenant(tenantId, { checklist: { ...current.checklist, consentConfirmed: true } });
      }
      await recordAudit({ kind: 'settings', message: 'Business settings saved.', tenantId });
      res.json(await tenantById(tenantId));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Could not save settings.' });
    }
  });

  app.post('/api/settings/logo', async (req, res) => {
    const tenantId = tenantOf(res);
    const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
    const match = /^data:(image\/png|image\/svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
    if (!match) {
      res.status(400).json({ error: 'Upload a PNG or SVG logo.' });
      return;
    }
    const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (bytes.length < 16 || bytes.length > 300 * 1024) {
      res.status(400).json({ error: 'Logo must be 300 KB or smaller.' });
      return;
    }
    const png = bytes[0] === 0x89 && bytes[1] === 0x50;
    const svg = bytes.subarray(0, 200).toString('utf8').includes('<svg');
    if (match[1] === 'image/png' && !png) {
      res.status(400).json({ error: 'That file is not a PNG.' });
      return;
    }
    if (match[1] === 'image/svg+xml' && !svg) {
      res.status(400).json({ error: 'That file is not an SVG.' });
      return;
    }
    await putMedia(`t/${tenantId}/brand/logo`, match[1], bytes, tenantId);
    const tenant = await tenantById(tenantId);
    const logoUrl = tenant ? `/api/public/tenants/${tenant.slug}/logo` : '';
    await updateTenant(tenantId, { logoUrl });
    res.json({ logoUrl });
  });

  app.post('/api/settings/status', async (req, res) => {
    const tenantId = tenantOf(res);
    const status = req.body?.status;
    if (status !== 'draft' && status !== 'active' && status !== 'paused') {
      res.status(400).json({ error: 'Choose draft, active, or paused.' });
      return;
    }
    const force = req.body?.force === true;
    let missing: string[] = [];
    if (status === 'active') {
      const tenant = await tenantById(tenantId);
      if (!tenant) {
        res.status(404).json({ error: 'Business not found.' });
        return;
      }
      missing = incompleteGoLive(tenant.checklist);
      if (missing.length && !force) {
        res.status(400).json({ error: 'Finish the go-live checklist before going live.', incomplete: missing });
        return;
      }
      if (missing.length && authOf(res)?.role !== 'super_admin') {
        res.status(403).json({ error: 'Only a super-admin can force a business live.', incomplete: missing });
        return;
      }
    }
    const saved = await updateTenant(tenantId, { status });
    if (status === 'active' && force && missing.length) {
      await recordAudit({
        kind: 'status',
        message: `Super-admin forced status to active with go-live items still open: ${missing.join(', ')}.`,
        tenantId,
        data: { force: true, incomplete: missing, status },
      });
    } else {
      await recordAudit({ kind: 'status', message: `Status set to ${status}.`, tenantId, data: { status } });
    }
    res.json(saved);
  });

  app.get('/api/usage', async (_req, res) => {
    const tenantId = tenantOf(res);
    const spend = await spendView(new Date(), tenantId);
    const db = await openDatabase();
    const calls = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM briefs WHERE tenant_id = ?', [tenantId]);
    const minutes = await db.get<{ call_minutes: number }>('SELECT call_minutes FROM openai_spend WHERE tenant_id = ? AND day = ?', [tenantId, spend.day]);
    const storage = await db.get<{ n: number }>('SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS n FROM media_objects WHERE tenant_id = ?', [tenantId]);
    res.json({
      calls: Number(calls?.n ?? 0),
      minutes: Number(minutes?.call_minutes ?? 0),
      spentCents: spend.spentCents,
      capCents: spend.capCents,
      remainingNanos: spend.remainingNanos,
      storageBytes: Number(storage?.n ?? 0),
      realtimeNanosPerMinute: REALTIME_NANOS_PER_MINUTE,
    });
  });

  app.get('/widget.js', (_req, res) => {
    const file = fs.existsSync(path.join(process.cwd(), 'public', 'widget.js'))
      ? path.join(process.cwd(), 'public', 'widget.js')
      : path.join(process.cwd(), 'dist', 'client', 'widget.js');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('application/javascript');
    res.sendFile(file);
  });
}

export async function applyFramePolicy(req: Request, res: Response): Promise<void> {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
  if (req.method !== 'GET' || req.path.startsWith('/api')) return;
  let slug = '';
  const business = /^\/b\/([a-z0-9-]+)/.exec(req.path);
  if (business) slug = business[1];
  else if (req.path.startsWith('/call/') || req.path.startsWith('/embed/')) slug = demoSlugForMode('hvac');
  const tenant = slug ? await tenantBySlug(slug).catch(() => null) : null;
  res.setHeader('Content-Security-Policy', `frame-ancestors ${frameAncestors(tenant)}`);
}

export function contrastPreview(hex: string) {
  return ensureContrast(hex);
}
