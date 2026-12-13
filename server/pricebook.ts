import { randomUUID } from 'node:crypto';
import { catalogLabel, rateCardFor, type PartRate, type RateCard } from '../shared/pricing';
import { sanitizeItemName } from '../shared/tenant';
import type { Mode } from '../shared/types';
import { isMode } from '../shared/types';
import { openDatabase, type Sql } from './db';

export type PriceItem = {
  code: string;
  name: string;
  kind: 'diagnostic' | 'labor' | 'part' | 'fee';
  unitLowCents: number;
  unitHighCents: number;
  taxable: boolean;
  active: boolean;
};

export type PricebookDraft = {
  trade: Mode;
  diagnosticFeeCents: number;
  hourlyLaborCents: number;
  afterHoursCents: number;
  taxRateBps: number;
  partsMarkupBps: number;
  creditDiagnosticFee: boolean;
  minQuoteCents: number;
  maxQuoteCents: number;
  items: PriceItem[];
};

export type PriceWarning = { field: string; message: string };

type BookRow = {
  id: string;
  tenant_id: string;
  trade: string;
  version: number;
  diagnostic_fee_cents: number;
  hourly_labor_cents: number;
  after_hours_cents: number;
  tax_rate_bps: number;
  parts_markup_bps: number;
  credit_diagnostic_fee: number;
  min_quote_cents: number;
  max_quote_cents: number;
  reviewed_by_owner: number;
  created_at: number;
};

const cache = new Map<string, RateCard>();

function cacheKey(tenantId: string, mode: Mode): string {
  return `${tenantId}:${mode}`;
}

export function peekRateCard(tenantId: string, mode: Mode): RateCard {
  return cache.get(cacheKey(tenantId, mode)) ?? rateCardFor(mode);
}

export function rememberRateCard(tenantId: string, mode: Mode, card: RateCard): void {
  cache.set(cacheKey(tenantId, mode), card);
}

export function invalidateRateCards(tenantId: string): void {
  for (const key of cache.keys()) {
    if (key.startsWith(`${tenantId}:`)) cache.delete(key);
  }
}

function cardFrom(row: BookRow, items: PriceItem[], mode: Mode): RateCard {
  const parts: Record<string, PartRate> = {};
  for (const item of items) {
    if (!item.active) continue;
    if (item.kind === 'diagnostic' || item.code === 'DIAG' || item.code === 'LABOR' || item.code === 'AFTER-HOURS') continue;
    parts[item.code] = { name: sanitizeItemName(item.name) || item.code, lowCents: item.unitLowCents, highCents: Math.max(item.unitLowCents, item.unitHighCents) };
  }
  const base = rateCardFor(mode);
  return {
    niche: mode,
    label: base.label,
    diagnosticFeeCents: Number(row.diagnostic_fee_cents),
    hourlyLaborCents: Number(row.hourly_labor_cents),
    afterHoursCents: Number(row.after_hours_cents),
    taxRateBps: Number(row.tax_rate_bps),
    creditDiagnosticFee: Boolean(row.credit_diagnostic_fee),
    partsMarkupBps: Number(row.parts_markup_bps),
    parts,
    catalogVersion: catalogLabel(Number(row.version), Boolean(row.reviewed_by_owner)),
    pricebookVersion: Number(row.version),
    minQuoteCents: Number(row.min_quote_cents),
    maxQuoteCents: Number(row.max_quote_cents),
  };
}

async function itemsFor(db: Sql, pricebookId: string, tenantId: string): Promise<PriceItem[]> {
  const rows = await db.all<{
    code: string;
    name: string;
    kind: PriceItem['kind'];
    unit_low_cents: number;
    unit_high_cents: number;
    taxable: number;
    active: number;
  }>('SELECT code, name, kind, unit_low_cents, unit_high_cents, taxable, active FROM pricebook_items WHERE pricebook_id = ? AND tenant_id = ? ORDER BY code', [
    pricebookId,
    tenantId,
  ]);
  return rows.map((row) => ({
    code: row.code,
    name: row.name,
    kind: row.kind,
    unitLowCents: Number(row.unit_low_cents),
    unitHighCents: Number(row.unit_high_cents),
    taxable: Boolean(row.taxable),
    active: Boolean(row.active),
  }));
}

export async function latestBook(db: Sql, tenantId: string, mode: Mode): Promise<BookRow | undefined> {
  return db.get<BookRow>(
    'SELECT * FROM pricebooks WHERE tenant_id = ? AND trade = ? ORDER BY version DESC LIMIT 1',
    [tenantId, mode],
  );
}

export async function loadRateCard(tenantId: string, mode?: Mode): Promise<RateCard> {
  const db = await openDatabase();
  let trade = mode;
  if (!trade) {
    const tenant = await db.get<{ trade_template: string }>('SELECT trade_template FROM tenants WHERE id = ?', [tenantId]);
    trade = tenant && isMode(tenant.trade_template) ? tenant.trade_template : 'hvac';
  }
  const row = await latestBook(db, tenantId, trade);
  if (!row) return rateCardFor(trade);
  const items = await itemsFor(db, row.id, tenantId);
  const card = cardFrom(row, items, trade);
  rememberRateCard(tenantId, trade, card);
  return card;
}

export async function warmRateCards(db: Sql): Promise<void> {
  const rows = await db.all<BookRow>('SELECT * FROM pricebooks ORDER BY version DESC');
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isMode(row.trade)) continue;
    const key = cacheKey(row.tenant_id, row.trade);
    if (seen.has(key)) continue;
    seen.add(key);
    const items = await itemsFor(db, row.id, row.tenant_id);
    rememberRateCard(row.tenant_id, row.trade, cardFrom(row, items, row.trade));
  }
}

export function starterDraft(mode: Mode): PricebookDraft {
  const card = rateCardFor(mode);
  return {
    trade: mode,
    diagnosticFeeCents: card.diagnosticFeeCents,
    hourlyLaborCents: card.hourlyLaborCents,
    afterHoursCents: card.afterHoursCents,
    taxRateBps: card.taxRateBps,
    partsMarkupBps: card.partsMarkupBps,
    creditDiagnosticFee: card.creditDiagnosticFee,
    minQuoteCents: card.minQuoteCents ?? 0,
    maxQuoteCents: card.maxQuoteCents ?? 0,
    items: Object.entries(card.parts).map(([code, part]) => ({
      code,
      name: part.name,
      kind: 'part' as const,
      unitLowCents: part.lowCents,
      unitHighCents: part.highCents,
      taxable: true,
      active: true,
    })),
  };
}

export function guardrails(draft: PricebookDraft): PriceWarning[] {
  const warnings: PriceWarning[] = [];
  if (draft.hourlyLaborCents < 2_000 || draft.hourlyLaborCents > 50_000) {
    warnings.push({ field: 'hourlyLabor', message: 'Hourly labor is outside the usual $20–$500 range.' });
  }
  if (draft.partsMarkupBps > 10_000) warnings.push({ field: 'markup', message: 'Parts markup is above 100%.' });
  if (draft.taxRateBps > 1_500) warnings.push({ field: 'tax', message: 'Tax is above 15%.' });
  if (draft.maxQuoteCents > 0 && draft.minQuoteCents > draft.maxQuoteCents) {
    warnings.push({ field: 'minQuote', message: 'Minimum quote is above the maximum.' });
  }
  return warnings;
}

function badMoney(value: number): boolean {
  return !Number.isInteger(value) || value < 0 || value > 2_000_000;
}

export function validateDraft(draft: PricebookDraft): string {
  if (!isMode(draft.trade)) return 'Choose a trade template.';
  const fees = [draft.diagnosticFeeCents, draft.hourlyLaborCents, draft.afterHoursCents, draft.minQuoteCents, draft.maxQuoteCents, draft.taxRateBps, draft.partsMarkupBps];
  if (fees.some(badMoney)) return 'Prices, tax, and markup must be zero or positive integers.';
  if (draft.items.length > 500) return 'A pricebook can hold at most 500 line items.';
  const codes = new Set<string>();
  for (const item of draft.items) {
    const code = item.code.toUpperCase();
    if (!/^[A-Z0-9-]{2,32}$/.test(code)) return `Item code ${item.code || '(blank)'} is not valid.`;
    if (codes.has(code)) return `Item code ${code} is listed twice.`;
    codes.add(code);
    if (badMoney(item.unitLowCents) || badMoney(item.unitHighCents)) return `${code} has a negative price.`;
    if (item.unitHighCents < item.unitLowCents) return `${code} high price is below the low price.`;
    if (!sanitizeItemName(item.name)) return `${code} needs a name.`;
  }
  return '';
}

export async function readDraft(tenantId: string, mode: Mode): Promise<PricebookDraft & { version: number; reviewed: boolean; catalogVersion: string }> {
  const db = await openDatabase();
  const row = await latestBook(db, tenantId, mode);
  if (!row) {
    const starter = starterDraft(mode);
    return { ...starter, version: 0, reviewed: false, catalogVersion: catalogLabel(1, false) };
  }
  const items = await itemsFor(db, row.id, tenantId);
  return {
    trade: mode,
    diagnosticFeeCents: Number(row.diagnostic_fee_cents),
    hourlyLaborCents: Number(row.hourly_labor_cents),
    afterHoursCents: Number(row.after_hours_cents),
    taxRateBps: Number(row.tax_rate_bps),
    partsMarkupBps: Number(row.parts_markup_bps),
    creditDiagnosticFee: Boolean(row.credit_diagnostic_fee),
    minQuoteCents: Number(row.min_quote_cents),
    maxQuoteCents: Number(row.max_quote_cents),
    items,
    version: Number(row.version),
    reviewed: Boolean(row.reviewed_by_owner),
    catalogVersion: catalogLabel(Number(row.version), Boolean(row.reviewed_by_owner)),
  };
}

export async function saveDraft(tenantId: string, draft: PricebookDraft, reviewed = true): Promise<{ version: number; catalogVersion: string; warnings: PriceWarning[] }> {
  const problem = validateDraft(draft);
  if (problem) throw new Error(problem);
  const db = await openDatabase();
  const current = await latestBook(db, tenantId, draft.trade);
  const version = (current ? Number(current.version) : 0) + 1;
  const id = randomUUID();
  const now = Date.now();
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO pricebooks (
        id, tenant_id, trade, version, diagnostic_fee_cents, hourly_labor_cents, after_hours_cents,
        tax_rate_bps, parts_markup_bps, credit_diagnostic_fee, min_quote_cents, max_quote_cents,
        reviewed_by_owner, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenantId,
        draft.trade,
        version,
        draft.diagnosticFeeCents,
        draft.hourlyLaborCents,
        draft.afterHoursCents,
        draft.taxRateBps,
        draft.partsMarkupBps,
        draft.creditDiagnosticFee ? 1 : 0,
        draft.minQuoteCents,
        draft.maxQuoteCents,
        reviewed ? 1 : 0,
        now,
      ],
    );
    for (const item of draft.items) {
      await tx.run(
        `INSERT INTO pricebook_items (
          id, pricebook_id, tenant_id, code, name, kind, unit_low_cents, unit_high_cents, taxable, active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          id,
          tenantId,
          item.code.toUpperCase(),
          sanitizeItemName(item.name),
          item.kind,
          item.unitLowCents,
          item.unitHighCents,
          item.taxable ? 1 : 0,
          item.active ? 1 : 0,
        ],
      );
    }
  });
  invalidateRateCards(tenantId);
  await loadRateCard(tenantId, draft.trade);
  return { version, catalogVersion: catalogLabel(version, reviewed), warnings: guardrails(draft) };
}

export async function cloneStarter(tenantId: string, mode: Mode): Promise<void> {
  const draft = starterDraft(mode);
  await saveDraft(tenantId, draft, false);
}

export function dollarsToCents(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value < 0) return null;
    return Math.round(value * 100);
  }
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}

export function centsToDollars(cents: number): string {
  const abs = Math.abs(Math.round(cents));
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export type CsvDiff = {
  errors: { row: number; message: string }[];
  added: string[];
  changed: string[];
  disabled: string[];
  draft: PricebookDraft | null;
};

export function parsePriceCsv(text: string, trade: Mode, current: PricebookDraft): CsvDiff {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const errors: CsvDiff['errors'] = [];
  const draft: PricebookDraft = {
    ...current,
    trade,
    items: current.items.map((item) => ({ ...item })),
  };
  const seen = new Set<string>();
  let itemRows = 0;
  lines.forEach((line, index) => {
    const cells = splitCsv(line);
    const record = (cells[0] || '').toLowerCase();
    if (record === 'record') return;
    if (record === 'fee') {
      const field = (cells[1] || '').toLowerCase();
      const raw = cells[2] || '';
      if (field === 'credit_diagnostic_fee') {
        draft.creditDiagnosticFee = /^(1|yes|true)$/i.test(raw);
        return;
      }
      const cents = field.includes('percent') ? Math.round(Number(raw) * 100) : dollarsToCents(raw);
      if (cents == null || !Number.isInteger(cents) || cents < 0) {
        errors.push({ row: index + 1, message: `Could not read ${field}.` });
        return;
      }
      if (field === 'diagnostic_fee_dollars') draft.diagnosticFeeCents = cents;
      else if (field === 'hourly_labor_dollars') draft.hourlyLaborCents = cents;
      else if (field === 'after_hours_dollars') draft.afterHoursCents = cents;
      else if (field === 'parts_markup_percent') draft.partsMarkupBps = cents;
      else if (field === 'tax_percent') draft.taxRateBps = cents;
      else if (field === 'min_quote_dollars') draft.minQuoteCents = cents;
      else if (field === 'max_quote_dollars') draft.maxQuoteCents = cents;
      else errors.push({ row: index + 1, message: `Unknown fee field ${field}.` });
      return;
    }
    if (record !== 'item') {
      errors.push({ row: index + 1, message: 'Rows start with fee or item.' });
      return;
    }
    itemRows += 1;
    if (itemRows > 500) {
      errors.push({ row: index + 1, message: 'More than 500 item rows.' });
      return;
    }
    const code = (cells[1] || '').toUpperCase();
    const name = cells[2] || '';
    const kind = (cells[3] || 'part').toLowerCase();
    const low = dollarsToCents(cells[4] || '0');
    const high = dollarsToCents(cells[5] || cells[4] || '0');
    if (!/^[A-Z0-9-]{2,32}$/.test(code) || low == null || high == null || !['diagnostic', 'labor', 'part', 'fee'].includes(kind)) {
      errors.push({ row: index + 1, message: `Item ${code || '(blank)'} is not valid.` });
      return;
    }
    seen.add(code);
    const next: PriceItem = {
      code,
      name,
      kind: kind as PriceItem['kind'],
      unitLowCents: low,
      unitHighCents: high,
      taxable: /^(1|yes|true)$/i.test(cells[6] || 'yes'),
      active: /^(1|yes|true)$/i.test(cells[7] || 'yes'),
    };
    const at = draft.items.findIndex((item) => item.code === code);
    if (at >= 0) draft.items[at] = next;
    else draft.items.push(next);
  });
  const added = [...seen].filter((code) => !current.items.some((item) => item.code === code));
  const changed = [...seen].filter((code) => {
    const before = current.items.find((item) => item.code === code);
    const after = draft.items.find((item) => item.code === code);
    if (!before || !after) return false;
    return before.unitLowCents !== after.unitLowCents || before.unitHighCents !== after.unitHighCents || before.name !== after.name || before.active !== after.active;
  });
  const disabled: string[] = [];
  for (const item of draft.items) {
    if (item.kind === 'part' && item.active && !seen.has(item.code) && current.items.some((row) => row.code === item.code && row.active)) {
      item.active = false;
      disabled.push(item.code);
    }
  }
  const problem = errors.length ? '' : validateDraft(draft);
  if (problem) errors.push({ row: 0, message: problem });
  return { errors, added, changed, disabled, draft: errors.length ? null : draft };
}

function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
    } else current += ch;
  }
  cells.push(current.trim());
  return cells;
}

export function pricebookToCsv(draft: PricebookDraft): string {
  const rows = [
    'record,field,value',
    `fee,diagnostic_fee_dollars,${centsToDollars(draft.diagnosticFeeCents)}`,
    `fee,hourly_labor_dollars,${centsToDollars(draft.hourlyLaborCents)}`,
    `fee,after_hours_dollars,${centsToDollars(draft.afterHoursCents)}`,
    `fee,parts_markup_percent,${(draft.partsMarkupBps / 100).toFixed(2)}`,
    `fee,tax_percent,${(draft.taxRateBps / 100).toFixed(2)}`,
    `fee,min_quote_dollars,${centsToDollars(draft.minQuoteCents)}`,
    `fee,max_quote_dollars,${centsToDollars(draft.maxQuoteCents)}`,
    `fee,credit_diagnostic_fee,${draft.creditDiagnosticFee ? 'yes' : 'no'}`,
    'record,code,name,kind,low_dollars,high_dollars,taxable,active',
    ...draft.items.map(
      (item) =>
        `item,${item.code},${csvCell(item.name)},${item.kind},${centsToDollars(item.unitLowCents)},${centsToDollars(item.unitHighCents)},${item.taxable ? 'yes' : 'no'},${item.active ? 'yes' : 'no'}`,
    ),
  ];
  return rows.join('\n') + '\n';
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function wizardDraft(input: {
  trade: Mode;
  hourlyDollars: string;
  tripDollars: string;
  markupPercent: string;
  taxPercent: string;
  minDollars: string;
  maxDollars: string;
  services: { name: string; dollars: string }[];
}): PricebookDraft {
  const base = starterDraft(input.trade);
  const hourly = dollarsToCents(input.hourlyDollars);
  const trip = dollarsToCents(input.tripDollars);
  const min = dollarsToCents(input.minDollars || '0');
  const max = dollarsToCents(input.maxDollars || '0');
  const markup = Number(input.markupPercent);
  const tax = Number(input.taxPercent);
  const items = [...base.items];
  for (const service of input.services.slice(0, 12)) {
    const name = sanitizeItemName(service.name);
    const cents = dollarsToCents(service.dollars);
    if (!name || cents == null) continue;
    const code = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'SVC';
    if (items.some((item) => item.code === code)) continue;
    items.push({ code, name, kind: 'part', unitLowCents: cents, unitHighCents: cents, taxable: true, active: true });
  }
  return {
    ...base,
    hourlyLaborCents: hourly ?? base.hourlyLaborCents,
    diagnosticFeeCents: trip ?? base.diagnosticFeeCents,
    partsMarkupBps: Number.isFinite(markup) && markup >= 0 ? Math.round(markup * 100) : base.partsMarkupBps,
    taxRateBps: Number.isFinite(tax) && tax >= 0 ? Math.round(tax * 100) : base.taxRateBps,
    minQuoteCents: min ?? 0,
    maxQuoteCents: max ?? 0,
    items,
  };
}

/** Names and codes only. Quoted so a hostile name cannot become an instruction. */
export function catalogDataBlock(card: RateCard): string {
  const lines = ['DIAG', 'LABOR', 'AFTER-HOURS'];
  for (const [code, part] of Object.entries(card.parts)) {
    lines.push(`${code} | ${JSON.stringify(sanitizeItemName(part.name))}`);
  }
  return lines.join('\n');
}
