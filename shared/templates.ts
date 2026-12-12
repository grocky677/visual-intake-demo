import type { RateCard } from './pricing';
import type { Mode } from './types';

function card(partial: Omit<RateCard, 'catalogVersion'>): RateCard {
  return partial;
}

export const PLUMBING_RATE_CARD: RateCard = card({
  niche: 'plumbing',
  label: 'Plumbing',
  diagnosticFeeCents: 8_900,
  hourlyLaborCents: 12_500,
  afterHoursCents: 7_500,
  taxRateBps: 800,
  creditDiagnosticFee: true,
  partsMarkupBps: 2_500,
  parts: {
    'WAX-RING': { name: 'Wax ring and bolts', lowCents: 800, highCents: 1_500 },
    'SUPPLY-LINE': { name: 'Supply line', lowCents: 1_200, highCents: 2_800 },
    'FAUCET-CART': { name: 'Faucet cartridge', lowCents: 2_800, highCents: 6_500 },
    DISPOSAL: { name: 'Garbage disposal', lowCents: 12_000, highCents: 22_000 },
  },
});

export const ROOFING_RATE_CARD: RateCard = card({
  niche: 'roofing',
  label: 'Roofing',
  diagnosticFeeCents: 12_500,
  hourlyLaborCents: 8_500,
  afterHoursCents: 0,
  taxRateBps: 800,
  creditDiagnosticFee: true,
  partsMarkupBps: 2_000,
  parts: {
    'SHINGLE-BDL': { name: 'Architectural shingle bundle', lowCents: 3_500, highCents: 5_500 },
    FLASHING: { name: 'Step and drip flashing', lowCents: 1_800, highCents: 4_200 },
    UNDERLAY: { name: 'Synthetic underlayment', lowCents: 2_200, highCents: 4_800 },
  },
});

export const ELECTRICAL_RATE_CARD: RateCard = card({
  niche: 'electrical',
  label: 'Electrical',
  diagnosticFeeCents: 9_500,
  hourlyLaborCents: 14_500,
  afterHoursCents: 9_500,
  taxRateBps: 800,
  creditDiagnosticFee: true,
  partsMarkupBps: 2_500,
  parts: {
    OUTLET: { name: 'Outlet or switch', lowCents: 400, highCents: 1_200 },
    BREAKER: { name: 'Circuit breaker', lowCents: 1_500, highCents: 4_500 },
    GFCI: { name: 'GFCI device', lowCents: 2_200, highCents: 4_800 },
  },
});

export const APPLIANCE_RATE_CARD: RateCard = card({
  niche: 'appliance-repair',
  label: 'Appliance Repair',
  diagnosticFeeCents: 8_900,
  hourlyLaborCents: 11_000,
  afterHoursCents: 6_500,
  taxRateBps: 800,
  creditDiagnosticFee: true,
  partsMarkupBps: 3_000,
  parts: {
    'DOOR-SEAL': { name: 'Door gasket', lowCents: 4_500, highCents: 9_000 },
    'DRAIN-PUMP': { name: 'Drain pump', lowCents: 3_800, highCents: 8_500 },
    'APPL-IGNITER': { name: 'Appliance igniter', lowCents: 4_200, highCents: 8_900 },
  },
});

const EXTRA: Partial<Record<Mode, RateCard>> = {
  plumbing: PLUMBING_RATE_CARD,
  roofing: ROOFING_RATE_CARD,
  electrical: ELECTRICAL_RATE_CARD,
  'appliance-repair': APPLIANCE_RATE_CARD,
};

export function extraRateCard(mode: Mode): RateCard {
  return EXTRA[mode] ?? PLUMBING_RATE_CARD;
}

export const TRADE_FOCUS: Record<Mode, string> = {
  hvac: '',
  'auto-body': '',
  plumbing: 'Plumbing focus: fixtures, supply lines, drains, and visible leaks. Do not instruct the caller to solder, glue, or open a wall. Ask what is leaking or not draining, how long, and whether water is shut off.',
  roofing: 'Roofing focus: visible missing shingles, flashing, and interior stains. Tell the caller to stay off the roof and off ladders. Ask about the age of the roof, active leaks, and recent storms.',
  electrical: 'Electrical focus: dead outlets, breakers, and visible damage. Tell the caller not to open the panel or touch bare wires. If they smell burning or see sparks, tell them to leave and call emergency services.',
  'appliance-repair': 'Appliance focus: brand, what the machine is doing, any error code, and a clear photo of the model sticker. Do not tell them to bypass a switch or open a sealed system.',
};

export function tradeFocus(mode: Mode): string {
  return TRADE_FOCUS[mode] || '';
}
