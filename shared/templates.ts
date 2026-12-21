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

/**
 * Fence price book. Installed US ranges for 2025–2026.
 * Per-foot bands sit inside Angi (Oct 2026), Fixr (Jan 2025), and the 2026 contractor guides.
 * The per-foot rate includes posts set in concrete. POST-CONCRETE is that included per-post band.
 * Gates, tear-out, slope, rock, permit, and survey are separate lines. MIN is minQuoteCents.
 */
export const FENCE_RATE_CARD: RateCard = card({
  niche: 'fence',
  label: 'Fence & Gate Pros',
  diagnosticFeeCents: 0,
  hourlyLaborCents: 4_500,
  afterHoursCents: 0,
  taxRateBps: 800,
  creditDiagnosticFee: false,
  partsMarkupBps: 0,
  minQuoteCents: 75_000,
  parts: {
    'WOOD-4': { name: '4 ft wood privacy, installed per ft', lowCents: 1_800, highCents: 2_800 },
    'WOOD-5': { name: '5 ft wood privacy, installed per ft', lowCents: 2_200, highCents: 3_600 },
    'WOOD-6': { name: '6 ft wood privacy, installed per ft', lowCents: 2_800, highCents: 4_500 },
    'VINYL-4': { name: '4 ft vinyl, installed per ft', lowCents: 1_800, highCents: 2_800 },
    'VINYL-5': { name: '5 ft vinyl, installed per ft', lowCents: 2_200, highCents: 3_400 },
    'VINYL-6': { name: '6 ft vinyl, installed per ft', lowCents: 2_600, highCents: 4_000 },
    'CHAIN-4': { name: '4 ft chain link, installed per ft', lowCents: 1_200, highCents: 2_200 },
    'CHAIN-5': { name: '5 ft chain link, installed per ft', lowCents: 1_500, highCents: 2_800 },
    'CHAIN-6': { name: '6 ft chain link, installed per ft', lowCents: 1_800, highCents: 3_600 },
    'ALUM-4': { name: '4 ft aluminum ornamental, installed per ft', lowCents: 2_400, highCents: 4_200 },
    'ALUM-5': { name: '5 ft aluminum ornamental, installed per ft', lowCents: 3_000, highCents: 5_200 },
    'ALUM-6': { name: '6 ft aluminum ornamental, installed per ft', lowCents: 3_600, highCents: 6_500 },
    'SPLIT-4': { name: '4 ft split rail, installed per ft', lowCents: 1_200, highCents: 2_200 },
    'SPLIT-5': { name: '5 ft split rail, installed per ft', lowCents: 1_500, highCents: 2_600 },
    'SPLIT-6': { name: '6 ft split rail, installed per ft', lowCents: 1_800, highCents: 3_000 },
    'COMP-4': { name: '4 ft composite, installed per ft', lowCents: 2_200, highCents: 3_200 },
    'COMP-5': { name: '5 ft composite, installed per ft', lowCents: 2_600, highCents: 3_800 },
    'COMP-6': { name: '6 ft composite, installed per ft', lowCents: 3_200, highCents: 4_500 },
    'GATE-WALK': { name: 'Walk gate, installed', lowCents: 20_000, highCents: 60_000 },
    'GATE-DRIVE': { name: 'Double drive gate, installed', lowCents: 55_000, highCents: 150_000 },
    TEAROUT: { name: 'Old fence tear-out and haul-away, per ft', lowCents: 300, highCents: 800 },
    SLOPE: { name: 'Slope or grade adder, per ft', lowCents: 400, highCents: 800 },
    ROCK: { name: 'Rocky ground or roots, per ft', lowCents: 300, highCents: 800 },
    PERMIT: { name: 'Permit or HOA review', lowCents: 7_500, highCents: 50_000 },
    SURVEY: { name: 'Property line survey', lowCents: 30_000, highCents: 75_000 },
    'POST-CONCRETE': { name: 'Post set in concrete, included per post', lowCents: 800, highCents: 1_500 },
  },
});

const EXTRA: Partial<Record<Mode, RateCard>> = {
  plumbing: PLUMBING_RATE_CARD,
  roofing: ROOFING_RATE_CARD,
  electrical: ELECTRICAL_RATE_CARD,
  'appliance-repair': APPLIANCE_RATE_CARD,
  fence: FENCE_RATE_CARD,
};

export function extraRateCard(mode: Mode): RateCard {
  return EXTRA[mode] ?? PLUMBING_RATE_CARD;
}

export const TRADE_FOCUS: Record<Mode, string> = {
  hvac: '',
  'auto-body': '',
  plumbing: 'Plumbing focus: fixtures, supply lines, drains, and visible leaks. Do not instruct the caller to solder, glue, or open a wall. Ask only 3 to 5 focused questions, one at a time: what is leaking or not draining, how long it has been like that, whether the water is shut off, whether they can show the fixture and shutoff from a safe angle, and how old the fixture or water heater is if they know. If a brand or model sticker is safely in reach, ask them to show it so the unit details can be read on camera.',
  roofing: 'Roofing focus: stay on roofing only. Tell the caller to stay off the roof and off ladders. NEVER ask the caller to climb onto the roof or get on a ladder. Narrate one camera step at a time, and start each step with "point your camera at". Safe steps: point your camera at the roof from the ground; point your camera at missing or lifted shingles from the ground; point your camera at flashing from the ground; point your camera at any ceiling stain from inside. Ask only 3 to 5 focused questions, one at a time: what they can see from the ground, whether water is coming in, how old the roof is if they know, and whether a storm just hit. Roof age is gathered on this call.',
  electrical: 'Electrical focus: dead outlets, breakers, and visible damage. Tell the caller not to open the panel or touch bare wires. If they smell burning or see sparks, tell them to leave and call emergency services.',
  'appliance-repair': 'Appliance focus: ask only 3 to 5 focused questions, one at a time: what the machine is doing, the brand if they know it, any error code, whether they can show the model sticker without opening panels, and how old the appliance is if they know. Brand, model, and age are gathered on this call. Do not tell them to bypass a switch or open a sealed system. Never ask them to touch live electrical connections, unscrew internal panels, or touch gas lines.',
  fence: 'Fence and gate focus for Jet Fence & Gate. Stay on fences and gates only. Ask only 3 to 5 focused fence questions, one at a time: what they want, how big the run is in linear feet, whether an existing fence or posts come out, how old the existing fence is if there is one, gates (how many, walk gate or double drive), and the timeline. Narrate one camera step at a time, and start each step with "point your camera at". Safe steps: point your camera at the full fence line from corner to corner; point your camera at each corner; point your camera at the gate locations; point your camera at any slope or grade change; point your camera at the house or garage tie-in. Tell them to stay on the ground and not to dig. Do not mention a dollar amount.',
};

export function tradeFocus(mode: Mode): string {
  return TRADE_FOCUS[mode] || '';
}
