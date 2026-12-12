import { extraRateCard } from './templates';
import type { Mode } from './types';

/** Bump when a rate, tax rule, or code changes. Stored on every quote audit row. */
export const CATALOG_VERSION = '2026.12.1';

/** Quantity and money stay in integers so totals tie out to the penny. */
export type LineKind = 'diagnostic' | 'labor' | 'part' | 'fee';
export type LineScenario = 'base' | 'contingent';
export type PriceSource = 'card' | 'override';

export type QuoteLineInput = {
  id: string;
  code: string;
  description: string;
  kind: LineKind;
  scenario: LineScenario;
  /** 170 = 1.70 hours or 1.70 each. */
  qtyHundredths: number;
  taxable: boolean;
  /** Diagnostic fee credited toward an approved repair. Never added on top of that repair. */
  creditsTowardRepair: boolean;
  notes: string;
  priceSource: PriceSource;
  /** Used only when priceSource is override (boss edit). Ignored for AI selections. */
  unitLowCents?: number;
  unitHighCents?: number;
};

export type PricedLine = QuoteLineInput & {
  unitLowCents: number;
  unitHighCents: number;
  lowCents: number;
  highCents: number;
};

export type QuoteMathAudit = {
  catalogVersion: string;
  computedAt: number;
  taxRateBps: number;
  creditDiagnosticFee: boolean;
  lines: {
    code: string;
    kind: string;
    scenario: string;
    qtyHundredths: number;
    priceSource: string;
    unitLowCents: number;
    unitHighCents: number;
    lowCents: number;
    highCents: number;
  }[];
  subtotalLowCents: number;
  subtotalHighCents: number;
  taxLowCents: number;
  taxHighCents: number;
  grandLowCents: number;
  grandHighCents: number;
};

export type PriceTotals = {
  lines: PricedLine[];
  taxRateBps: number;
  creditDiagnosticFee: boolean;
  diagnosticCents: number;
  creditLowCents: number;
  creditHighCents: number;
  subtotalLowCents: number;
  subtotalHighCents: number;
  taxLowCents: number;
  taxHighCents: number;
  grandLowCents: number;
  grandHighCents: number;
  declineCents: number;
};

export type PartRate = {
  name: string;
  /** Wholesale / truck cost before markup, in cents. */
  lowCents: number;
  highCents: number;
};

export type RateCard = {
  niche: Mode;
  label: string;
  diagnosticFeeCents: number;
  hourlyLaborCents: number;
  afterHoursCents: number;
  /** 800 = 8.00%. */
  taxRateBps: number;
  creditDiagnosticFee: boolean;
  /** 2500 = 25% parts markup. */
  partsMarkupBps: number;
  parts: Record<string, PartRate>;
  /** Present when the card was loaded from a tenant pricebook. */
  catalogVersion?: string;
  pricebookVersion?: number;
  minQuoteCents?: number;
  maxQuoteCents?: number;
};

export const HVAC_RATE_CARD: RateCard = {
  niche: 'hvac',
  label: 'Heating & Cooling',
  diagnosticFeeCents: 8900,
  hourlyLaborCents: 13500,
  afterHoursCents: 7500,
  taxRateBps: 800,
  creditDiagnosticFee: true,
  partsMarkupBps: 2500,
  parts: {
    'FUSE-3A': { name: '3A automotive blade fuse', lowCents: 300, highCents: 500 },
    'WIRE-NUTS': { name: 'Wire nuts and connectors', lowCents: 400, highCents: 800 },
    'TSTAT-WIRE': { name: '18/5 thermostat wire', lowCents: 600, highCents: 1200 },
    'XFMR-40VA': { name: '24V 40VA transformer', lowCents: 4500, highCents: 6500 },
    'CAP-45': { name: '45/5 µF dual run capacitor', lowCents: 1800, highCents: 4200 },
    CONTACTOR: { name: 'Contactor', lowCents: 2800, highCents: 6200 },
    IGNITER: { name: 'Hot surface igniter', lowCents: 4200, highCents: 8900 },
    'FLAME-SENSOR': { name: 'Flame sensor', lowCents: 2200, highCents: 4800 },
    FILTER: { name: 'Furnace filter', lowCents: 1200, highCents: 2800 },
    BOARD: { name: 'Furnace control board', lowCents: 18000, highCents: 34000 },
  },
};

export const AUTO_RATE_CARD: RateCard = {
  niche: 'auto-body',
  label: 'Auto Body & Detailing',
  diagnosticFeeCents: 7500,
  hourlyLaborCents: 9500,
  afterHoursCents: 0,
  taxRateBps: 800,
  creditDiagnosticFee: true,
  partsMarkupBps: 2000,
  parts: {
    'BUMPER-REPAIR': { name: 'Bumper repair materials', lowCents: 8000, highCents: 16000 },
    'FENDER-REPAIR': { name: 'Fender repair materials', lowCents: 6000, highCents: 14000 },
    'PAINT-BLEND': { name: 'Paint, primer, and clear', lowCents: 9000, highCents: 18000 },
    SANDPAPER: { name: 'Sandpaper and masking', lowCents: 1800, highCents: 3500 },
    'CLAY-COMPOUND': { name: 'Compound, polish, and clay', lowCents: 2500, highCents: 6000 },
  },
};

export function rateCardFor(mode: Mode): RateCard {
  if (mode === 'hvac') return HVAC_RATE_CARD;
  if (mode === 'auto-body') return AUTO_RATE_CARD;
  return extraRateCard(mode);
}

/** Version 1 starter books keep the historical catalog label so existing audits still match. */
export function catalogLabel(version: number, reviewed: boolean): string {
  if (version <= 1 && !reviewed) return CATALOG_VERSION;
  return String(version);
}

export function knownCodes(card: RateCard): Set<string> {
  return new Set(['DIAG', 'LABOR', 'AFTER-HOURS', ...Object.keys(card.parts)]);
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function withMarkup(cents: number, markupBps: number): number {
  return Math.round((clampInt(cents, 0, 2_000_000) * (10_000 + clampInt(markupBps, 0, 10_000))) / 10_000);
}

/** qtyHundredths × unitCents / 100, rounded half up, with no binary float. */
export function lineAmountCents(qtyHundredths: number, unitCents: number): number {
  const qty = clampInt(qtyHundredths, 0, 4_000);
  const unit = clampInt(unitCents, 0, 500_000);
  return Math.round((qty * unit) / 100);
}

export function formatUsd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${grouped}.${String(rem).padStart(2, '0')}`;
}

export function formatRange(lowCents: number, highCents: number): string {
  if (lowCents === highCents) return formatUsd(lowCents);
  return `${formatUsd(lowCents)} – ${formatUsd(highCents)}`;
}

export function centsToInput(cents: number): string {
  const abs = Math.abs(Math.round(cents));
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function hundredthsToInput(hundredths: number): string {
  const abs = Math.abs(Math.round(hundredths));
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function inputToCents(value: string): number {
  const match = /^(\d{0,6})(?:\.(\d{0,2}))?$/.exec(value.trim());
  if (!match) return 0;
  return Number(match[1] || '0') * 100 + Number((match[2] || '').padEnd(2, '0'));
}

export function inputToHundredths(value: string): number {
  const match = /^(\d{0,3})(?:\.(\d{0,2}))?$/.exec(value.trim());
  if (!match) return 0;
  return clampInt(Number(match[1] || '0') * 100 + Number((match[2] || '').padEnd(2, '0')), 0, 4_000);
}

export function hundredthsFromQuantity(value: unknown): number {
  if (typeof value === 'string') return inputToHundredths(value);
  if (typeof value === 'number' && Number.isFinite(value)) return clampInt(Math.round(value * 100), 0, 4_000);
  return 0;
}

function resolveUnit(line: QuoteLineInput, card: RateCard): { low: number; high: number } {
  if (line.priceSource === 'override') {
    const low = clampInt(line.unitLowCents ?? 0, 0, 500_000);
    const high = Math.max(low, clampInt(line.unitHighCents ?? low, 0, 500_000));
    return { low, high };
  }
  const code = line.code.toUpperCase();
  if (line.kind === 'diagnostic' || code === 'DIAG') {
    return { low: card.diagnosticFeeCents, high: card.diagnosticFeeCents };
  }
  if (line.kind === 'labor' || code === 'LABOR') {
    return { low: card.hourlyLaborCents, high: card.hourlyLaborCents };
  }
  if (code === 'AFTER-HOURS') {
    return { low: card.afterHoursCents, high: card.afterHoursCents };
  }
  const part = card.parts[code];
  if (!part) return { low: 0, high: 0 };
  return {
    low: withMarkup(part.lowCents, card.partsMarkupBps),
    high: withMarkup(Math.max(part.lowCents, part.highCents), card.partsMarkupBps),
  };
}

function kindForCode(code: string, fallback: LineKind): LineKind {
  if (code === 'DIAG') return 'diagnostic';
  if (code === 'LABOR') return 'labor';
  if (code === 'AFTER-HOURS') return 'fee';
  if (fallback === 'diagnostic' || fallback === 'labor' || fallback === 'part' || fallback === 'fee') return fallback;
  return 'part';
}

export function normalizeLine(line: QuoteLineInput, index: number): QuoteLineInput {
  const code = (line.code || 'LABOR').toUpperCase().slice(0, 32);
  const kind = kindForCode(code, line.kind);
  return {
    id: (line.id || `line-${index + 1}`).slice(0, 40),
    code,
    description: (line.description || code).replace(/\s+/g, ' ').trim().slice(0, 240),
    kind,
    scenario: line.scenario === 'contingent' ? 'contingent' : 'base',
    qtyHundredths: clampInt(line.qtyHundredths, 0, 4_000),
    taxable: Boolean(line.taxable),
    creditsTowardRepair: kind === 'diagnostic' ? true : Boolean(line.creditsTowardRepair),
    notes: (line.notes || '').replace(/\s+/g, ' ').trim().slice(0, 500),
    priceSource: line.priceSource === 'override' ? 'override' : 'card',
    unitLowCents: line.unitLowCents,
    unitHighCents: line.unitHighCents,
  };
}

export function priceQuote(
  inputs: QuoteLineInput[],
  card: RateCard,
  options?: { taxRateBps?: number; creditDiagnosticFee?: boolean },
): PriceTotals {
  const taxRateBps = clampInt(options?.taxRateBps ?? card.taxRateBps, 0, 2_500);
  const creditDiagnosticFee = options?.creditDiagnosticFee ?? card.creditDiagnosticFee;
  const lines = inputs.map((line, index) => {
    const normalized = normalizeLine(line, index);
    const unit = resolveUnit(normalized, card);
    return {
      ...normalized,
      unitLowCents: unit.low,
      unitHighCents: unit.high,
      lowCents: lineAmountCents(normalized.qtyHundredths, unit.low),
      highCents: lineAmountCents(normalized.qtyHundredths, unit.high),
    };
  });

  const hasRepair = lines.some((line) => (line.kind === 'labor' || line.kind === 'part') && (line.lowCents > 0 || line.highCents > 0));
  const creditedAway = (line: PricedLine) => creditDiagnosticFee && hasRepair && line.creditsTowardRepair;

  let diagnosticCents = 0;
  let creditLowCents = 0;
  let creditHighCents = 0;
  let subtotalLowCents = 0;
  let subtotalHighCents = 0;
  let taxableLow = 0;
  let taxableHigh = 0;
  let declineCents = 0;
  let declineTaxable = 0;

  for (const line of lines) {
    if (line.creditsTowardRepair) diagnosticCents += line.lowCents;
    const away = creditedAway(line);
    if (away) {
      creditLowCents += line.lowCents;
      creditHighCents += line.highCents;
    }
    const include = !away;
    if (include && line.scenario === 'base') {
      subtotalLowCents += line.lowCents;
      if (line.taxable) taxableLow += line.lowCents;
    }
    if (include) {
      subtotalHighCents += line.highCents;
      if (line.taxable) taxableHigh += line.highCents;
    }
    const declineLine = line.scenario === 'base' && (line.kind === 'diagnostic' || line.kind === 'fee' || line.creditsTowardRepair);
    if (declineLine) {
      declineCents += line.lowCents;
      if (line.taxable) declineTaxable += line.lowCents;
    }
  }

  const taxLowCents = Math.round((taxableLow * taxRateBps) / 10_000);
  const taxHighCents = Math.round((taxableHigh * taxRateBps) / 10_000);
  const declineTax = Math.round((declineTaxable * taxRateBps) / 10_000);

  return {
    lines,
    taxRateBps,
    creditDiagnosticFee,
    diagnosticCents,
    creditLowCents,
    creditHighCents,
    subtotalLowCents,
    subtotalHighCents,
    taxLowCents,
    taxHighCents,
    grandLowCents: subtotalLowCents + taxLowCents,
    grandHighCents: subtotalHighCents + taxHighCents,
    declineCents: declineCents + declineTax,
  };
}

export type CatalogChoice = { code: string; label: string; kind: LineKind };

export function catalogChoices(card: RateCard): CatalogChoice[] {
  const parts = Object.entries(card.parts).map(([code, part]) => ({ code, label: part.name, kind: 'part' as const }));
  return [
    { code: 'DIAG', label: 'Diagnostic fee', kind: 'diagnostic' },
    { code: 'LABOR', label: 'Labor', kind: 'labor' },
    { code: 'AFTER-HOURS', label: 'After-hours dispatch', kind: 'fee' },
    ...parts,
  ];
}

export function blankLine(card: RateCard, code = 'LABOR'): QuoteLineInput {
  const choice = catalogChoices(card).find((item) => item.code === code) ?? catalogChoices(card)[1];
  return {
    id: `line-${code.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`,
    code: choice.code,
    description: choice.label,
    kind: choice.kind,
    scenario: 'base',
    qtyHundredths: choice.kind === 'labor' ? 100 : 100,
    taxable: choice.kind === 'labor' || choice.kind === 'part',
    creditsTowardRepair: choice.kind === 'diagnostic',
    notes: '',
    priceSource: 'card',
  };
}

export function mathAudit(priced: PriceTotals, computedAt = Date.now(), catalogVersion = CATALOG_VERSION): QuoteMathAudit {
  return {
    catalogVersion,
    computedAt,
    taxRateBps: priced.taxRateBps,
    creditDiagnosticFee: priced.creditDiagnosticFee,
    lines: priced.lines.map((line) => ({
      code: line.code,
      kind: line.kind,
      scenario: line.scenario,
      qtyHundredths: line.qtyHundredths,
      priceSource: line.priceSource,
      unitLowCents: line.unitLowCents,
      unitHighCents: line.unitHighCents,
      lowCents: line.lowCents,
      highCents: line.highCents,
    })),
    subtotalLowCents: priced.subtotalLowCents,
    subtotalHighCents: priced.subtotalHighCents,
    taxLowCents: priced.taxLowCents,
    taxHighCents: priced.taxHighCents,
    grandLowCents: priced.grandLowCents,
    grandHighCents: priced.grandHighCents,
  };
}

/** Inserts the code-calculated range into an SMS that must not invent its own dollars. */
export function customerSms(summary: string, lowCents: number, highCents: number): string {
  const base = summary.replace(/\s+/g, ' ').trim();
  const range = `Estimate range ${formatUsd(lowCents)} to ${formatUsd(highCents)}.`;
  if (/reply yes/i.test(base)) return base.replace(/reply yes/i, `${range} Reply YES`);
  return `${base} ${range} Reply YES to approve.`.trim();
}
