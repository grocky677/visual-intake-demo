import { randomBytes, randomUUID } from 'node:crypto';
import { MODES } from '../shared/modes';
import {
  DEFAULT_CHECKLIST,
  DEFAULT_WIDGET,
  DEMO_SLUG,
  ensureContrast,
  normalizeSlug,
  parseJson,
  slugError,
  withinHours,
  type ChecklistState,
  type TenantStatus,
  type WidgetConfig,
} from '../shared/tenant';
import { isMode, type Mode } from '../shared/types';
import { sha256 } from './auth';
import { tradeLockedByOrigin } from './cors';
import { openDatabase, type Sql } from './db';
import { cloneStarter } from './pricebook';
import { spendView } from './spend';

export type TenantRecord = {
  id: string;
  slug: string;
  name: string;
  tradeTemplate: Mode;
  status: TenantStatus;
  accentColor: string;
  logoUrl: string;
  phone: string;
  email: string;
  timezone: string;
  consentText: string;
  consentVersion: number;
  disclaimerText: string;
  allowedOrigins: string[];
  dailyCapCents: number;
  maxCallsPerDay: number;
  maxMinutesPerCall: number;
  retentionDays: number;
  widget: WidgetConfig;
  webhookUrl: string;
  hasWebhookSecret: boolean;
  lastWidgetPingAt: number | null;
  lastWidgetOrigin: string;
  checklist: ChecklistState;
  createdAt: number;
  updatedAt: number;
};

type TenantRow = {
  id: string;
  slug: string;
  name: string;
  trade_template: string;
  status: string;
  accent_color: string;
  logo_url: string;
  phone: string;
  email: string;
  timezone: string;
  consent_text: string;
  consent_version: number;
  disclaimer_text: string;
  allowed_origins: string;
  daily_cap_cents: number;
  max_calls_per_day: number;
  max_minutes_per_call: number;
  retention_days: number;
  widget_config: string;
  webhook_url: string;
  webhook_secret: string;
  api_key_hash: string;
  last_widget_ping_at: number | null;
  last_widget_origin: string;
  checklist_json: string;
  created_at: number;
  updated_at: number;
};

const byId = new Map<string, TenantRecord>();
const bySlug = new Map<string, TenantRecord>();
const webhookSecrets = new Map<string, string>();

function asStatus(value: string): TenantStatus {
  return value === 'draft' || value === 'paused' || value === 'active' ? value : 'draft';
}

function rowToTenant(row: TenantRow): TenantRecord {
  const trade = isMode(row.trade_template) ? row.trade_template : 'hvac';
  const widget = { ...DEFAULT_WIDGET, ...parseJson(row.widget_config, DEFAULT_WIDGET) };
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tradeTemplate: trade,
    status: asStatus(row.status),
    accentColor: row.accent_color || '#f8fafc',
    logoUrl: row.logo_url || '',
    phone: row.phone || '',
    email: row.email || '',
    timezone: row.timezone || 'America/New_York',
    consentText: row.consent_text || '',
    consentVersion: Number(row.consent_version) || 1,
    disclaimerText: row.disclaimer_text || MODES[trade].safety,
    allowedOrigins: parseJson<string[]>(row.allowed_origins, []),
    dailyCapCents: Number(row.daily_cap_cents),
    maxCallsPerDay: Number(row.max_calls_per_day),
    maxMinutesPerCall: Number(row.max_minutes_per_call),
    retentionDays: Number(row.retention_days),
    widget,
    webhookUrl: row.webhook_url || '',
    hasWebhookSecret: Boolean(row.webhook_secret),
    lastWidgetPingAt: row.last_widget_ping_at == null ? null : Number(row.last_widget_ping_at),
    lastWidgetOrigin: row.last_widget_origin || '',
    checklist: { ...DEFAULT_CHECKLIST, ...parseJson(row.checklist_json, DEFAULT_CHECKLIST) },
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function remember(row: TenantRow): TenantRecord {
  const tenant = rowToTenant(row);
  byId.set(tenant.id, tenant);
  bySlug.set(tenant.slug, tenant);
  if (row.webhook_secret) webhookSecrets.set(tenant.id, row.webhook_secret);
  return tenant;
}

export function peekTenant(id: string): TenantRecord | null {
  return byId.get(id) ?? null;
}

export function peekTenantBySlug(slug: string): TenantRecord | null {
  return bySlug.get(normalizeSlug(slug)) ?? null;
}

export function webhookSecret(tenantId: string): string {
  return webhookSecrets.get(tenantId) || '';
}

export async function warmTenants(db: Sql): Promise<void> {
  const rows = await db.all<TenantRow>('SELECT * FROM tenants');
  byId.clear();
  bySlug.clear();
  webhookSecrets.clear();
  for (const row of rows) remember(row);
}

export async function tenantBySlug(slug: string): Promise<TenantRecord | null> {
  const cached = peekTenantBySlug(slug);
  if (cached) return cached;
  const db = await openDatabase();
  const row = await db.get<TenantRow>('SELECT * FROM tenants WHERE slug = ?', [normalizeSlug(slug)]);
  return row ? remember(row) : null;
}

export async function tenantById(id: string): Promise<TenantRecord | null> {
  const cached = peekTenant(id);
  if (cached) return cached;
  const db = await openDatabase();
  const row = await db.get<TenantRow>('SELECT * FROM tenants WHERE id = ?', [id]);
  return row ? remember(row) : null;
}

export async function listTenants(): Promise<TenantRecord[]> {
  const db = await openDatabase();
  const rows = await db.all<TenantRow>('SELECT * FROM tenants ORDER BY name');
  return rows.map((row) => remember(row));
}

export function frameAncestors(tenant: TenantRecord | null): string {
  const origins = (tenant?.allowedOrigins ?? []).filter((origin) => /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin));
  if (!origins.length) return '*';
  return ['\'self\'', ...origins].join(' ');
}

export async function capReached(tenant: TenantRecord): Promise<boolean> {
  const spend = await spendView(new Date(), tenant.id);
  if (spend.remainingNanos <= 0) return true;
  const db = await openDatabase();
  const row = await db.get<{ call_count: number }>('SELECT call_count FROM openai_spend WHERE tenant_id = ? AND day = ?', [
    tenant.id,
    spend.day,
  ]);
  return Number(row?.call_count ?? 0) >= tenant.maxCallsPerDay;
}

const GO_LIVE_KEYS = ['pricebookReviewed', 'consentConfirmed', 'testCallCompleted'] as const;

export function incompleteGoLive(checklist: ChecklistState): string[] {
  return GO_LIVE_KEYS.filter((key) => !checklist[key]);
}

/**
 * Standalone trade sites all read the shared demo tenant, whose stored disclaimer is the HVAC line.
 * A request from one of those sites gets that trade's own safety line instead.
 */
export function disclaimerForCaller(slug: string, stored: string, origin: string | undefined): string {
  if (slug !== DEMO_SLUG) return stored;
  const locked = tradeLockedByOrigin(origin);
  return locked ? MODES[locked].safety : stored;
}

export async function publicTenantConfig(slug: string) {
  const tenant = await tenantBySlug(slug);
  if (!tenant) return null;
  const reached = tenant.status === 'active' ? await capReached(tenant) : false;
  const open = withinHours(tenant.widget.hours, new Date(), tenant.timezone);
  return {
    slug: tenant.slug,
    name: tenant.name,
    trade: tenant.tradeTemplate,
    status: tenant.status,
    phone: tenant.phone,
    accent: tenant.accentColor,
    accentColor: tenant.accentColor,
    logoUrl: tenant.logoUrl,
    consentText: tenant.consentText,
    disclaimer: tenant.disclaimerText,
    voice: 'cedar' as const,
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
    capReached: reached,
    withinHours: open,
    position: tenant.widget.position,
    label: tenant.widget.label,
    spanishLabel: tenant.widget.spanishLabel,
    spanishEnabled: tenant.widget.spanishEnabled,
    hours: tenant.widget.hours,
  };
}

export type NewTenantInput = {
  name: string;
  slug: string;
  trade: Mode;
  accentColor: string;
  phone: string;
  email: string;
  timezone: string;
  dailyCapCents: number;
  ownerEmail: string;
  ownerPassword: string;
};

export async function createTenant(input: NewTenantInput): Promise<{ tenant: TenantRecord; apiKey: string; webhookSecret: string }> {
  const slug = normalizeSlug(input.slug);
  const problem = slugError(slug);
  if (problem) throw new Error(problem);
  if (!input.name.trim()) throw new Error('Enter a business name.');
  if (!isMode(input.trade)) throw new Error('Choose a trade template.');
  const accent = ensureContrast(input.accentColor || '#f8fafc');
  const db = await openDatabase();
  const taken = await db.get<{ id: string }>('SELECT id FROM tenants WHERE slug = ?', [slug]);
  if (taken) throw new Error('That address is already in use.');
  const id = randomUUID();
  const now = Date.now();
  const apiKey = randomBytes(24).toString('base64url');
  const webhookSecret = randomBytes(24).toString('base64url');
  const consent = 'We use this recording only to prepare your estimate.';
  await db.run(
    `INSERT INTO tenants (
      id, slug, name, trade_template, status, accent_color, logo_url, phone, email, timezone,
      consent_text, consent_version, disclaimer_text, allowed_origins, daily_cap_cents, max_calls_per_day,
      max_minutes_per_call, retention_days, widget_config, webhook_url, webhook_secret, api_key_hash,
      last_widget_ping_at, last_widget_origin, checklist_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'draft', ?, '', ?, ?, ?, ?, 1, ?, '[]', ?, 50, 15, 60, ?, '', ?, ?, NULL, '', ?, ?, ?)`,
    [
      id,
      slug,
      input.name.trim().slice(0, 80),
      input.trade,
      accent.hex,
      input.phone.slice(0, 40),
      input.email.slice(0, 120),
      input.timezone.slice(0, 64) || 'America/New_York',
      consent,
      MODES[input.trade].safety,
      Number.isInteger(input.dailyCapCents) && input.dailyCapCents >= 0 ? input.dailyCapCents : 500,
      JSON.stringify(DEFAULT_WIDGET),
      webhookSecret,
      sha256(apiKey),
      JSON.stringify(DEFAULT_CHECKLIST),
      now,
      now,
    ],
  );
  await cloneStarter(id, input.trade);
  const row = await db.get<TenantRow>('SELECT * FROM tenants WHERE id = ?', [id]);
  if (!row) throw new Error('The business was not saved.');
  return { tenant: remember(row), apiKey, webhookSecret };
}

export async function updateTenant(id: string, patch: Record<string, unknown>): Promise<TenantRecord> {
  const db = await openDatabase();
  const current = await db.get<TenantRow>('SELECT * FROM tenants WHERE id = ?', [id]);
  if (!current) throw new Error('Business not found.');
  const tenant = rowToTenant(current);
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 80) : tenant.name;
  let accent = tenant.accentColor;
  if (typeof patch.accentColor === 'string' && patch.accentColor.trim()) accent = ensureContrast(patch.accentColor).hex;
  const phone = typeof patch.phone === 'string' ? patch.phone.slice(0, 40) : tenant.phone;
  const email = typeof patch.email === 'string' ? patch.email.slice(0, 120) : tenant.email;
  const timezone = typeof patch.timezone === 'string' && patch.timezone.trim() ? patch.timezone.slice(0, 64) : tenant.timezone;
  let consent = tenant.consentText;
  let consentVersion = tenant.consentVersion;
  if (typeof patch.consentText === 'string') {
    const next = patch.consentText.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);
    if (next && next !== tenant.consentText) {
      consent = next;
      consentVersion += 1;
    }
  }
  const disclaimer = typeof patch.disclaimerText === 'string' ? patch.disclaimerText.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 600) : tenant.disclaimerText;
  let origins = tenant.allowedOrigins;
  if (Array.isArray(patch.allowedOrigins)) {
    origins = patch.allowedOrigins.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter((item) => /^https?:\/\/[^\s]+$/.test(item)).slice(0, 20);
  }
  let widget = tenant.widget;
  if (patch.widget && typeof patch.widget === 'object') {
    const raw = patch.widget as Partial<WidgetConfig>;
    widget = {
      position: raw.position === 'left' ? 'left' : raw.position === 'right' ? 'right' : widget.position,
      label: typeof raw.label === 'string' ? raw.label.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 48) || widget.label : widget.label,
      spanishLabel: typeof raw.spanishLabel === 'string' ? raw.spanishLabel.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 48) || widget.spanishLabel : widget.spanishLabel,
      spanishEnabled: typeof raw.spanishEnabled === 'boolean' ? raw.spanishEnabled : widget.spanishEnabled,
      hours: raw.hours && Array.isArray(raw.hours.days) ? {
        days: raw.hours.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6).slice(0, 7),
        start: /^\d{2}:\d{2}$/.test(raw.hours.start || '') ? raw.hours.start || widget.hours.start : widget.hours.start,
        end: /^\d{2}:\d{2}$/.test(raw.hours.end || '') ? raw.hours.end || widget.hours.end : widget.hours.end,
      } : widget.hours,
    };
  }
  const daily = typeof patch.dailyCapCents === 'number' && Number.isInteger(patch.dailyCapCents) && patch.dailyCapCents >= 0 ? patch.dailyCapCents : tenant.dailyCapCents;
  const calls = typeof patch.maxCallsPerDay === 'number' && Number.isInteger(patch.maxCallsPerDay) && patch.maxCallsPerDay >= 0 ? patch.maxCallsPerDay : tenant.maxCallsPerDay;
  const minutes = typeof patch.maxMinutesPerCall === 'number' && Number.isInteger(patch.maxMinutesPerCall) && patch.maxMinutesPerCall >= 0 ? patch.maxMinutesPerCall : tenant.maxMinutesPerCall;
  const retention = typeof patch.retentionDays === 'number' && Number.isInteger(patch.retentionDays) && patch.retentionDays >= 0 ? patch.retentionDays : tenant.retentionDays;
  let status = tenant.status;
  if (patch.status === 'draft' || patch.status === 'active' || patch.status === 'paused') status = patch.status;
  const webhookUrl = typeof patch.webhookUrl === 'string' ? patch.webhookUrl.trim().slice(0, 300) : tenant.webhookUrl;
  let secret = current.webhook_secret;
  let revealed = '';
  if (patch.rotateWebhookSecret === true || (webhookUrl && !secret)) {
    secret = randomBytes(24).toString('base64url');
    revealed = secret;
  }
  let checklist = tenant.checklist;
  if (patch.checklist && typeof patch.checklist === 'object') {
    const raw = patch.checklist as Partial<ChecklistState>;
    checklist = {
      pricebookReviewed: Boolean(raw.pricebookReviewed ?? checklist.pricebookReviewed),
      consentConfirmed: Boolean(raw.consentConfirmed ?? checklist.consentConfirmed),
      ownerLoggedIn: Boolean(raw.ownerLoggedIn ?? checklist.ownerLoggedIn),
      testCallCompleted: Boolean(raw.testCallCompleted ?? checklist.testCallCompleted),
      widgetPingSeen: Boolean(raw.widgetPingSeen ?? checklist.widgetPingSeen),
    };
  }
  const logoUrl = typeof patch.logoUrl === 'string' ? patch.logoUrl.slice(0, 300) : tenant.logoUrl;
  const now = Date.now();
  await db.run(
    `UPDATE tenants SET name = ?, status = ?, accent_color = ?, logo_url = ?, phone = ?, email = ?, timezone = ?,
      consent_text = ?, consent_version = ?, disclaimer_text = ?, allowed_origins = ?, daily_cap_cents = ?,
      max_calls_per_day = ?, max_minutes_per_call = ?, retention_days = ?, widget_config = ?, webhook_url = ?,
      webhook_secret = ?, checklist_json = ?, updated_at = ? WHERE id = ?`,
    [name, status, accent, logoUrl, phone, email, timezone, consent, consentVersion, disclaimer, JSON.stringify(origins), daily, calls, minutes, retention, JSON.stringify(widget), webhookUrl, secret, JSON.stringify(checklist), now, id],
  );
  const row = await db.get<TenantRow>('SELECT * FROM tenants WHERE id = ?', [id]);
  if (!row) throw new Error('Business not found.');
  const saved = remember(row);
  return revealed ? { ...saved, webhookSecret: revealed } as TenantRecord & { webhookSecret?: string } : saved;
}

export async function markWidget(slug: string, origin: string, kind: 'ping' | 'open' | 'start'): Promise<void> {
  const tenant = await tenantBySlug(slug);
  if (!tenant) return;
  const db = await openDatabase();
  const now = Date.now();
  const cleanOrigin = origin.replace(/[\u0000-\u001f]/g, '').slice(0, 200);
  if (kind === 'ping') {
    const checklist = { ...tenant.checklist, widgetPingSeen: true };
    await db.run('UPDATE tenants SET last_widget_ping_at = ?, last_widget_origin = ?, checklist_json = ?, updated_at = ? WHERE id = ?', [
      now,
      cleanOrigin,
      JSON.stringify(checklist),
      now,
      tenant.id,
    ]);
  }
  await db.run('INSERT INTO widget_events (id, tenant_id, kind, origin, at) VALUES (?, ?, ?, ?, ?)', [
    randomUUID(),
    tenant.id,
    kind,
    cleanOrigin,
    now,
  ]);
  const row = await db.get<TenantRow>('SELECT * FROM tenants WHERE id = ?', [tenant.id]);
  if (row) remember(row);
}

export async function noteOwnerLogin(tenantId: string): Promise<void> {
  const tenant = await tenantById(tenantId);
  if (!tenant || tenant.checklist.ownerLoggedIn) return;
  await updateTenant(tenantId, { checklist: { ...tenant.checklist, ownerLoggedIn: true } });
}

export async function noteTestCall(tenantId: string): Promise<void> {
  const tenant = peekTenant(tenantId);
  if (!tenant || tenant.checklist.testCallCompleted) return;
  await updateTenant(tenantId, { checklist: { ...tenant.checklist, testCallCompleted: true } });
}

export async function notePricebookReviewed(tenantId: string): Promise<void> {
  const tenant = peekTenant(tenantId) ?? (await tenantById(tenantId));
  if (!tenant) return;
  await updateTenant(tenantId, { checklist: { ...tenant.checklist, pricebookReviewed: true } });
}
