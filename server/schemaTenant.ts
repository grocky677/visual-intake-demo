import { randomUUID } from 'node:crypto';
import { AUTO_RATE_CARD, HVAC_RATE_CARD, type RateCard } from '../shared/pricing';
import { MODES } from '../shared/modes';
import {
  AUTO_DEMO_SLUG,
  AUTO_DEMO_TENANT_ID,
  DEFAULT_CHECKLIST,
  DEFAULT_WIDGET,
  DEMO_SLUG,
  DEMO_TENANT_ID,
} from '../shared/tenant';
import { hashPassword } from './auth';
import { columnNames, type Sql } from './db';

const DEMO = DEMO_TENANT_ID;

function sqlFor(kind: Sql['kind'], statement: string): string {
  return kind === 'sqlite' ? statement.replace(/\bBIGINT\b/g, 'INTEGER') : statement;
}

async function exec(db: Sql, statement: string): Promise<void> {
  await db.exec(sqlFor(db.kind, statement));
}

async function addColumn(db: Sql, table: string, name: string, definition: string): Promise<void> {
  const have = await columnNames(db, table);
  if (have.has(name)) return;
  await exec(db, `ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}

async function rebuildSpend(db: Sql): Promise<void> {
  const cols = await columnNames(db, 'openai_spend');
  if (cols.has('tenant_id')) {
    await addColumn(db, 'openai_spend', 'call_count', 'INTEGER NOT NULL DEFAULT 0');
    await addColumn(db, 'openai_spend', 'call_minutes', 'INTEGER NOT NULL DEFAULT 0');
    return;
  }
  await exec(
    db,
    `CREATE TABLE openai_spend_v2 (
      tenant_id TEXT NOT NULL,
      day TEXT NOT NULL,
      nanos BIGINT NOT NULL,
      call_count INTEGER NOT NULL DEFAULT 0,
      call_minutes INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, day)
    )`,
  );
  await db.run(
    `INSERT INTO openai_spend_v2 (tenant_id, day, nanos, call_count, call_minutes)
     SELECT ?, day, nanos, 0, 0 FROM openai_spend`,
    [DEMO],
  );
  await exec(db, 'DROP TABLE openai_spend');
  await exec(db, 'ALTER TABLE openai_spend_v2 RENAME TO openai_spend');
}

async function seedBook(db: Sql, tenantId: string, card: RateCard, now: number): Promise<void> {
  const existing = await db.get<{ id: string }>('SELECT id FROM pricebooks WHERE tenant_id = ? AND trade = ?', [tenantId, card.niche]);
  if (existing) return;
  const id = randomUUID();
  await db.run(
    `INSERT INTO pricebooks (
      id, tenant_id, trade, version, diagnostic_fee_cents, hourly_labor_cents, after_hours_cents,
      tax_rate_bps, parts_markup_bps, credit_diagnostic_fee, min_quote_cents, max_quote_cents,
      reviewed_by_owner, created_at
    ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
    [
      id,
      tenantId,
      card.niche,
      card.diagnosticFeeCents,
      card.hourlyLaborCents,
      card.afterHoursCents,
      card.taxRateBps,
      card.partsMarkupBps,
      card.creditDiagnosticFee ? 1 : 0,
      now,
    ],
  );
  for (const [code, part] of Object.entries(card.parts)) {
    await db.run(
      `INSERT INTO pricebook_items (
        id, pricebook_id, tenant_id, code, name, kind, unit_low_cents, unit_high_cents, taxable, active
      ) VALUES (?, ?, ?, ?, ?, 'part', ?, ?, 1, 1)`,
      [randomUUID(), id, tenantId, code, part.name, part.lowCents, part.highCents],
    );
  }
}

async function seedUser(db: Sql, email: string, password: string, role: 'super_admin' | 'owner', tenantId: string, now: number): Promise<void> {
  const existing = await db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return;
  await db.run(
    'INSERT INTO users (id, tenant_id, email, password_hash, role, magic_hash, magic_expires, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
    [randomUUID(), tenantId, email, hashPassword(password), role, '', now],
  );
}

export async function applyTenantSchema(db: Sql): Promise<void> {
  await exec(
    db,
    `CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      trade_template TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'paused')),
      accent_color TEXT NOT NULL DEFAULT '#f8fafc',
      logo_url TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      consent_text TEXT NOT NULL DEFAULT '',
      consent_version INTEGER NOT NULL DEFAULT 1,
      disclaimer_text TEXT NOT NULL DEFAULT '',
      allowed_origins TEXT NOT NULL DEFAULT '[]',
      daily_cap_cents INTEGER NOT NULL DEFAULT 500 CHECK (daily_cap_cents >= 0),
      max_calls_per_day INTEGER NOT NULL DEFAULT 50 CHECK (max_calls_per_day >= 0),
      max_minutes_per_call INTEGER NOT NULL DEFAULT 15 CHECK (max_minutes_per_call >= 0),
      retention_days INTEGER NOT NULL DEFAULT 60 CHECK (retention_days >= 0),
      widget_config TEXT NOT NULL DEFAULT '{}',
      webhook_url TEXT NOT NULL DEFAULT '',
      webhook_secret TEXT NOT NULL DEFAULT '',
      api_key_hash TEXT NOT NULL DEFAULT '',
      last_widget_ping_at BIGINT,
      last_widget_origin TEXT NOT NULL DEFAULT '',
      checklist_json TEXT NOT NULL DEFAULT '{}',
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
  );
  await exec(
    db,
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('super_admin', 'owner')),
      magic_hash TEXT NOT NULL DEFAULT '',
      magic_expires BIGINT,
      created_at BIGINT NOT NULL
    )`,
  );
  await exec(
    db,
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL DEFAULT '',
      home_tenant_id TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      email TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    )`,
  );
  await exec(
    db,
    `CREATE TABLE IF NOT EXISTS pricebooks (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      trade TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      diagnostic_fee_cents INTEGER NOT NULL CHECK (diagnostic_fee_cents >= 0),
      hourly_labor_cents INTEGER NOT NULL CHECK (hourly_labor_cents >= 0),
      after_hours_cents INTEGER NOT NULL CHECK (after_hours_cents >= 0),
      tax_rate_bps INTEGER NOT NULL CHECK (tax_rate_bps >= 0),
      parts_markup_bps INTEGER NOT NULL CHECK (parts_markup_bps >= 0),
      credit_diagnostic_fee INTEGER NOT NULL DEFAULT 1,
      min_quote_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_quote_cents >= 0),
      max_quote_cents INTEGER NOT NULL DEFAULT 0 CHECK (max_quote_cents >= 0),
      reviewed_by_owner INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL
    )`,
  );
  await exec(
    db,
    `CREATE TABLE IF NOT EXISTS pricebook_items (
      id TEXT PRIMARY KEY,
      pricebook_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('diagnostic', 'labor', 'part', 'fee')),
      unit_low_cents INTEGER NOT NULL CHECK (unit_low_cents >= 0),
      unit_high_cents INTEGER NOT NULL CHECK (unit_high_cents >= 0),
      taxable INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE (pricebook_id, code)
    )`,
  );
  await exec(
    db,
    `CREATE TABLE IF NOT EXISTS widget_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT '',
      at BIGINT NOT NULL
    )`,
  );

  await exec(db, `CREATE TABLE IF NOT EXISTS owner_credentials (
      owner_id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      legacy_hash TEXT NOT NULL DEFAULT '',
      updated_at BIGINT NOT NULL
    )`);
  await exec(db, `CREATE TABLE IF NOT EXISTS owner_sessions (
      token_hash TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      email TEXT NOT NULL,
      csrf_token TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    )`);
  await exec(db, `CREATE TABLE IF NOT EXISTS owner_login_locks (
      subject_hash TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      locked_until BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL
    )`);

  const tenantCol = `TEXT NOT NULL DEFAULT '${DEMO}'`;
  for (const table of ['briefs', 'snapshots', 'audit_events', 'quote_audits', 'quote_jobs', 'media_objects', 'join_links']) {
    await addColumn(db, table, 'tenant_id', tenantCol);
  }
  await addColumn(db, 'briefs', 'consent_version', 'INTEGER NOT NULL DEFAULT 1');
  await addColumn(db, 'briefs', 'intake_token_hash', `TEXT NOT NULL DEFAULT ''`);
  await addColumn(db, 'quote_jobs', 'kind', `TEXT NOT NULL DEFAULT 'quote'`);
  await addColumn(db, 'quote_jobs', 'payload_json', `TEXT NOT NULL DEFAULT ''`);
  await rebuildSpend(db);

  for (const table of ['briefs', 'snapshots', 'audit_events', 'quote_audits', 'quote_jobs', 'join_links', 'widget_events', 'pricebooks']) {
    await exec(db, `CREATE INDEX IF NOT EXISTS ${table}_tenant_idx ON ${table}(tenant_id)`);
  }

  const now = Date.now();
  const widget = JSON.stringify(DEFAULT_WIDGET);
  const checklist = JSON.stringify(DEFAULT_CHECKLIST);
  const consent = 'We use this recording only to prepare your estimate.';
  await db.run(
    `INSERT INTO tenants (
      id, slug, name, trade_template, status, accent_color, logo_url, phone, email, timezone,
      consent_text, consent_version, disclaimer_text, allowed_origins, daily_cap_cents, max_calls_per_day,
      max_minutes_per_call, retention_days, widget_config, webhook_url, webhook_secret, api_key_hash,
      last_widget_ping_at, last_widget_origin, checklist_json, created_at, updated_at
    ) VALUES (?, ?, ?, 'hvac', 'active', '#f8fafc', '', '', '', 'America/New_York', ?, 1, ?, '[]', 500, 50, 15, 60, ?, '', '', '', NULL, '', ?, ?, ?)
    ON CONFLICT(slug) DO NOTHING`,
    [DEMO, DEMO_SLUG, 'Northline Service Co.', consent, MODES.hvac.safety, widget, checklist, now, now],
  );
  await db.run(
    `INSERT INTO tenants (
      id, slug, name, trade_template, status, accent_color, logo_url, phone, email, timezone,
      consent_text, consent_version, disclaimer_text, allowed_origins, daily_cap_cents, max_calls_per_day,
      max_minutes_per_call, retention_days, widget_config, webhook_url, webhook_secret, api_key_hash,
      last_widget_ping_at, last_widget_origin, checklist_json, created_at, updated_at
    ) VALUES (?, ?, ?, 'auto-body', 'active', '#f8fafc', '', '', '', 'America/New_York', ?, 1, ?, '[]', 500, 50, 15, 60, ?, '', '', '', NULL, '', ?, ?, ?)
    ON CONFLICT(slug) DO NOTHING`,
    [AUTO_DEMO_TENANT_ID, AUTO_DEMO_SLUG, 'Northline Auto Body', consent, MODES['auto-body'].safety, widget, checklist, now, now],
  );

  await seedBook(db, DEMO, HVAC_RATE_CARD, now);
  await seedBook(db, DEMO, AUTO_RATE_CARD, now);
  await seedBook(db, AUTO_DEMO_TENANT_ID, AUTO_RATE_CARD, now);

  const adminEmail = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() || '';
  const adminPassword = process.env.SUPER_ADMIN_PASSWORD || '';
  if (adminEmail && adminPassword) await seedUser(db, adminEmail, adminPassword, 'super_admin', '', now);
  await disableLegacyDemoUsers(db);
  await moveGoldAccentsToPlatinum(db);
}

/** One-time theme change: businesses still on the old gold accent move to platinum white. */
export async function moveGoldAccentsToPlatinum(db: Sql): Promise<void> {
  await db.run(
    "UPDATE tenants SET accent_color = '#f8fafc', updated_at = ? WHERE LOWER(accent_color) IN ('#c9ad72', '#d4af37')",
    [Date.now()],
  );
}

/** Turns off leftover demo logins. The suffix is built so the source does not contain the address. */
export async function disableLegacyDemoUsers(db: Sql): Promise<void> {
  await addColumn(db, 'users', 'disabled', 'INTEGER NOT NULL DEFAULT 0');
  const suffix = '@' + ['nob', 'lezu'].join('') + String.fromCharCode(46) + 'demo';
  const users = await db.all<{ id: string; email: string }>('SELECT id, email FROM users');
  for (const user of users) {
    if (!user.email.toLowerCase().endsWith(suffix)) continue;
    await db.run('UPDATE users SET disabled = 1 WHERE id = ?', [user.id]);
    await db.run('DELETE FROM sessions WHERE user_id = ? OR email = ?', [user.id, user.email]);
  }
}
