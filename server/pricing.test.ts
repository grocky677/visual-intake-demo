import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linesFromModel } from './analyze';
import {
  HVAC_RATE_CARD,
  customerSms,
  formatUsd,
  lineAmountCents,
  priceQuote,
  withMarkup,
  type QuoteLineInput,
} from '../shared/pricing';

function labor(id: string, description: string, qtyHundredths: number, scenario: 'base' | 'contingent' = 'base'): QuoteLineInput {
  return {
    id,
    code: 'LABOR',
    description,
    kind: 'labor',
    scenario,
    qtyHundredths,
    taxable: true,
    creditsTowardRepair: false,
    notes: '',
    priceSource: 'card',
  };
}

function part(id: string, code: string, description: string, scenario: 'base' | 'contingent' = 'base'): QuoteLineInput {
  return {
    id,
    code,
    description,
    kind: 'part',
    scenario,
    qtyHundredths: 100,
    taxable: true,
    creditsTowardRepair: false,
    notes: '',
    priceSource: 'card',
  };
}

const fuseLines: QuoteLineInput[] = [
  {
    id: 'diag',
    code: 'DIAG',
    description: 'Diagnostic visit',
    kind: 'diagnostic',
    scenario: 'base',
    qtyHundredths: 100,
    taxable: false,
    creditsTowardRepair: true,
    notes: '',
    priceSource: 'card',
  },
  labor('labor-wire', 'Replace blown 3A fuse and correct thermostat wiring', 45),
  part('fuse', 'FUSE-3A', '3A fuse'),
  part('nuts', 'WIRE-NUTS', 'Wire nuts'),
  labor('labor-safe', 'Safety checks', 25),
  {
    id: 'after',
    code: 'AFTER-HOURS',
    description: 'After-hours dispatch',
    kind: 'fee',
    scenario: 'base',
    qtyHundredths: 100,
    taxable: false,
    creditsTowardRepair: false,
    notes: '',
    priceSource: 'card',
  },
  labor('labor-xfmr', 'Replace transformer if it fails', 75, 'contingent'),
  part('xfmr', 'XFMR-40VA', 'Transformer', 'contingent'),
];

test('labor and parts are exact integer cents, including the hours that drift in binary floats', () => {
  assert.equal(lineAmountCents(170, 13500), 22_950);
  assert.equal(lineAmountCents(15, 13500), 2_025);
  assert.equal(lineAmountCents(245, 13500), 33_075);
  assert.equal(lineAmountCents(45, 13500), 6_075);
  assert.equal(withMarkup(300, 2500), 375);
  assert.equal(withMarkup(4500, 2500), 5_625);
  assert.equal(withMarkup(6500, 2500), 8_125);
  assert.equal(formatUsd(22_950), '$229.50');
  assert.equal(formatUsd(18_651), '$186.51');
});

test('a fuse repair credits the diagnostic fee once and ties out to the penny', () => {
  const priced = priceQuote(fuseLines, HVAC_RATE_CARD);
  assert.equal(priced.diagnosticCents, 8_900);
  assert.equal(priced.creditLowCents, 8_900);
  assert.equal(priced.creditHighCents, 8_900);
  assert.equal(priced.lines.find((line) => line.code === 'FUSE-3A')?.lowCents, 375);
  assert.equal(priced.lines.find((line) => line.code === 'FUSE-3A')?.highCents, 625);
  assert.equal(priced.lines.find((line) => line.code === 'WIRE-NUTS')?.lowCents, 500);
  assert.equal(priced.lines.find((line) => line.code === 'WIRE-NUTS')?.highCents, 1_000);
  assert.equal(priced.lines.find((line) => line.id === 'labor-wire')?.lowCents, 6_075);
  assert.equal(priced.lines.find((line) => line.id === 'labor-safe')?.lowCents, 3_375);
  assert.equal(priced.lines.find((line) => line.code === 'AFTER-HOURS')?.lowCents, 7_500);
  assert.equal(priced.lines.find((line) => line.code === 'XFMR-40VA')?.lowCents, 5_625);
  assert.equal(priced.lines.find((line) => line.code === 'XFMR-40VA')?.highCents, 8_125);
  assert.equal(priced.subtotalLowCents, 17_825);
  assert.equal(priced.taxLowCents, 826);
  assert.equal(priced.grandLowCents, 18_651);
  assert.equal(priced.subtotalHighCents, 36_825);
  assert.equal(priced.taxHighCents, 2_346);
  assert.equal(priced.grandHighCents, 39_171);
  assert.equal(priced.declineCents, 16_400);

  const baseLow = priced.lines.filter((line) => line.scenario === 'base' && !line.creditsTowardRepair).reduce((sum, line) => sum + line.lowCents, 0);
  const high = priced.lines.filter((line) => !line.creditsTowardRepair).reduce((sum, line) => sum + line.highCents, 0);
  assert.equal(baseLow + priced.taxLowCents, priced.grandLowCents);
  assert.equal(high + priced.taxHighCents, priced.grandHighCents);
  assert.ok(priced.grandLowCents < priced.grandHighCents);
  const withDiagnostic = baseLow + priced.diagnosticCents;
  assert.equal(withDiagnostic - priced.creditLowCents, priced.subtotalLowCents);
});

test('turning the diagnostic credit off adds the fee and never stacks it twice', () => {
  const priced = priceQuote(fuseLines, HVAC_RATE_CARD, { creditDiagnosticFee: false, taxRateBps: 800 });
  assert.equal(priced.creditLowCents, 0);
  assert.equal(priced.subtotalLowCents, 17_825 + 8_900);
  assert.equal(priced.taxLowCents, 826);
  assert.equal(priced.grandLowCents, 27_551);
  assert.equal(priced.declineCents, 16_400);
  const diagnosticLines = priced.lines.filter((line) => line.creditsTowardRepair);
  assert.equal(diagnosticLines.length, 1);
});

test('a boss override replaces the rate card and tax follows only the taxable lines', () => {
  const lines = fuseLines.map((item) =>
    item.id === 'labor-wire'
      ? { ...item, priceSource: 'override' as const, unitLowCents: 10_000, unitHighCents: 12_000, qtyHundredths: 100 }
      : item,
  );
  const priced = priceQuote(lines, HVAC_RATE_CARD);
  assert.equal(priced.lines.find((line) => line.id === 'labor-wire')?.lowCents, 10_000);
  assert.equal(priced.lines.find((line) => line.id === 'labor-wire')?.highCents, 12_000);
  const card = priceQuote(fuseLines, HVAC_RATE_CARD);
  assert.notEqual(priced.grandLowCents, card.grandLowCents);
  assert.equal(priced.subtotalLowCents + priced.taxLowCents, priced.grandLowCents);
});

test('model line items cannot smuggle a unit price', () => {
  const lines = linesFromModel(
    [
      { code: 'FUSE-3A', description: 'Fuse', qty: 1, unitLowCents: 1, unitHighCents: 1, scenario: 'base' },
      { code: 'NOT-A-PART', description: 'Invented', qty: 1 },
    ],
    'hvac',
  );
  assert.ok(lines);
  assert.equal(lines?.[0].code, 'DIAG');
  assert.equal(lines?.[0].priceSource, 'card');
  const priced = priceQuote(lines ?? [], HVAC_RATE_CARD);
  const fuse = priced.lines.find((line) => line.code === 'FUSE-3A');
  assert.equal(fuse?.unitLowCents, 375);
  assert.equal(fuse?.lowCents, 375);
  assert.equal(priced.lines.some((line) => line.code === 'NOT-A-PART'), false);
});

test('the SMS range is inserted by code, not by the narrative', () => {
  const priced = priceQuote(fuseLines, HVAC_RATE_CARD);
  const sms = customerSms('Hi Maria, this is Northline. Reply YES to approve or call.', priced.grandLowCents, priced.grandHighCents);
  assert.match(sms, /\$186\.51/);
  assert.match(sms, /\$391\.71/);
  assert.match(sms, /Reply YES/);
  assert.doesNotMatch(sms, /Reply YES to approve or call\. Estimate/);
});
