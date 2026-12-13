import { formatUsd, withMarkup, type PriceTotals, type PricedLine, type RateCard } from './pricing';
import { FENCE_RATE_CARD } from './templates';

/**
 * Installed US ranges for 2025–2026, kept inside the published bands
 * (Angi 2026, Fixr 2025, Quotsey 2026, Visual Fence Pro 2026, Titan Fence 2025, BidOrca 2026).
 * Height splits sit inside each material's published per-foot envelope.
 * The per-foot rate includes posts set in concrete. POST-CONCRETE is the included per-post band.
 */
export const FENCE_MATERIALS = ['wood-privacy', 'vinyl', 'chain-link', 'aluminum', 'split-rail', 'composite'] as const;
export type FenceMaterial = (typeof FENCE_MATERIALS)[number];
export type FenceHeight = 4 | 5 | 6;

export type FenceJob = {
  material: FenceMaterial;
  heightFt: FenceHeight;
  linearFeet: number;
  walkGates: number;
  driveGates: number;
  removalFeet: number;
  slope: boolean;
  rocky: boolean;
  permit: boolean;
  survey: boolean;
};

export const SAMPLE_FENCE_JOB: FenceJob = {
  material: 'wood-privacy',
  heightFt: 6,
  linearFeet: 120,
  walkGates: 1,
  driveGates: 0,
  removalFeet: 0,
  slope: false,
  rocky: false,
  permit: false,
  survey: false,
};

const MATERIAL_CODE: Record<FenceMaterial, string> = {
  'wood-privacy': 'WOOD',
  vinyl: 'VINYL',
  'chain-link': 'CHAIN',
  aluminum: 'ALUM',
  'split-rail': 'SPLIT',
  composite: 'COMP',
};

const MATERIAL_LABEL: Record<FenceMaterial, string> = {
  'wood-privacy': 'wood privacy',
  vinyl: 'vinyl',
  'chain-link': 'chain link',
  aluminum: 'aluminum ornamental',
  'split-rail': 'split rail',
  composite: 'composite',
};

const OPTION_MATERIAL: Record<string, FenceMaterial> = {
  'wood privacy': 'wood-privacy',
  vinyl: 'vinyl',
  'chain link': 'chain-link',
  'aluminum / ornamental': 'aluminum',
  aluminum: 'aluminum',
  'split rail': 'split-rail',
  composite: 'composite',
};

export function fenceCode(material: FenceMaterial, heightFt: FenceHeight): string {
  return `${MATERIAL_CODE[material]}-${heightFt}`;
}

export function postCount(linearFeet: number): number {
  const feet = clampFeet(linearFeet);
  if (feet <= 0) return 0;
  return Math.ceil(feet / 8) + 1;
}

export function linearFeetFrom(text: string): number {
  const cleaned = text.toLowerCase().replace(/,/g, '');
  const pair = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)/);
  if (pair) return clampFeet(Math.round(2 * (Number(pair[1]) + Number(pair[2]))));
  const labeled = [...cleaned.matchAll(/(\d+(?:\.\d+)?)\s*(?:linear\s*)?(?:feet|foot|ft|lf)\b/g)].map((match) => Number(match[1]));
  if (labeled.length) {
    const larger = labeled.filter((value) => value > 6);
    const pick = larger.length ? larger[larger.length - 1] : labeled[labeled.length - 1];
    return clampFeet(Math.round(pick));
  }
  const one = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (!one) return 0;
  return clampFeet(Math.round(Number(one[1])));
}

function clampFeet(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(2000, Math.trunc(value)));
}

function clampCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(12, Math.trunc(value)));
}

function answer(answers: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = answers[key];
    if (value && value.trim()) return value.trim();
  }
  return '';
}

export function fenceJobFromAnswers(answers: Record<string, string>): FenceJob {
  const materialText = answer(answers, 'material', 'Pre-call: Fence material').toLowerCase();
  const heightText = answer(answers, 'height', 'Pre-call: Height');
  const heightMatch = heightText.match(/[456]/);
  const heightFt = (heightMatch ? Number(heightMatch[0]) : 6) as FenceHeight;
  const gates = answer(answers, 'gates', 'Pre-call: Gates').toLowerCase();
  const removal = answer(answers, 'removal', 'Pre-call: Old fence to remove').toLowerCase();
  const slope = answer(answers, 'slope', 'Pre-call: Slope or grade').toLowerCase();
  const ground = answer(answers, 'ground', 'Pre-call: Ground').toLowerCase();
  const rules = answer(answers, 'rules', 'Pre-call: HOA, permit, or survey').toLowerCase();
  const run = answer(answers, 'run', 'Pre-call: How big is the run', 'problem', 'Pre-call: What fence do you want, and why?');
  const feet = linearFeetFrom(run);
  let walkGates = 0;
  let driveGates = 0;
  if (!/no gate/.test(gates)) {
    if (/2 walk/.test(gates)) walkGates = 2;
    else if (/walk/.test(gates)) walkGates = 1;
    if (/double drive|drive gate/.test(gates)) driveGates = 1;
  }
  return {
    material: OPTION_MATERIAL[materialText] || 'wood-privacy',
    heightFt: heightFt === 4 || heightFt === 5 || heightFt === 6 ? heightFt : 6,
    linearFeet: feet,
    walkGates,
    driveGates,
    removalFeet: /yes|remove/.test(removal) ? feet : 0,
    slope: /slope|steep|grade/.test(slope) && !/flat/.test(slope),
    rocky: /rock|root/.test(ground),
    permit: /permit|hoa/.test(rules),
    survey: /survey/.test(rules),
  };
}

type DraftLine = {
  id: string;
  code: string;
  description: string;
  kind: PricedLine['kind'];
  qty: number;
  lowCents: number;
  highCents: number;
  notes: string;
};

function band(card: RateCard, code: string): { low: number; high: number; name: string } {
  const part = card.parts[code];
  if (!part) return { low: 0, high: 0, name: code };
  const low = withMarkup(part.lowCents, card.partsMarkupBps);
  const high = withMarkup(Math.max(part.lowCents, part.highCents), card.partsMarkupBps);
  return { low, high: Math.max(low, high), name: part.name };
}

function extend(qty: number, lowEach: number, highEach: number): { low: number; high: number } {
  const count = Math.max(0, Math.trunc(qty));
  return { low: count * lowEach, high: count * highEach };
}

function pricedLine(draft: DraftLine): PricedLine {
  const low = Math.max(0, draft.lowCents);
  const high = Math.max(0, draft.highCents);
  return {
    id: draft.id,
    code: draft.code,
    description: draft.description,
    kind: draft.kind,
    scenario: 'base',
    qtyHundredths: 100,
    taxable: true,
    creditsTowardRepair: false,
    notes: draft.notes,
    priceSource: 'override',
    unitLowCents: low,
    unitHighCents: high,
    lowCents: low,
    highCents: high,
  };
}

/** Linear feet × material/height, plus gates, tear-out, and adders. Applies the minimum job charge. */
export function quoteFence(job: FenceJob, card: RateCard = FENCE_RATE_CARD): PriceTotals {
  const feet = clampFeet(job.linearFeet);
  const heightFt: FenceHeight = job.heightFt === 4 || job.heightFt === 5 ? job.heightFt : 6;
  const material: FenceMaterial = FENCE_MATERIALS.includes(job.material) ? job.material : 'wood-privacy';
  const code = fenceCode(material, heightFt);
  const run = band(card, code);
  const runAmount = extend(feet, run.low, run.high);
  const posts = postCount(feet);
  const concrete = band(card, 'POST-CONCRETE');
  const drafts: DraftLine[] = [];
  if (feet > 0 && (runAmount.low > 0 || runAmount.high > 0)) {
    drafts.push({
      id: 'run',
      code,
      description: `${feet} ft of ${heightFt} ft ${MATERIAL_LABEL[material]}, installed, posts set in concrete`,
      kind: 'part',
      qty: feet,
      lowCents: runAmount.low,
      highCents: runAmount.high,
      notes: posts
        ? `${posts} posts at about 8 ft spacing. Concrete set is included in the per-foot rate (${formatUsd(concrete.low)}–${formatUsd(concrete.high)} per post) and is not added again.`
        : '',
    });
  }
  const walk = clampCount(job.walkGates);
  const walkBand = band(card, 'GATE-WALK');
  const walkAmount = extend(walk, walkBand.low, walkBand.high);
  if (walk > 0) {
    drafts.push({
      id: 'walk',
      code: 'GATE-WALK',
      description: walk === 1 ? 'Walk gate, installed' : `${walk} walk gates, installed`,
      kind: 'part',
      qty: walk,
      lowCents: walkAmount.low,
      highCents: walkAmount.high,
      notes: 'Hardware, latch, and hinges. The gate opening is not also billed as fence.',
    });
  }
  const drive = clampCount(job.driveGates);
  const driveBand = band(card, 'GATE-DRIVE');
  const driveAmount = extend(drive, driveBand.low, driveBand.high);
  if (drive > 0) {
    drafts.push({
      id: 'drive',
      code: 'GATE-DRIVE',
      description: drive === 1 ? 'Double drive gate, installed' : `${drive} double drive gates, installed`,
      kind: 'part',
      qty: drive,
      lowCents: driveAmount.low,
      highCents: driveAmount.high,
      notes: 'Heavier posts, drop rod, and center stop.',
    });
  }
  const removalFeet = clampFeet(job.removalFeet);
  const tear = band(card, 'TEAROUT');
  const tearAmount = extend(removalFeet, tear.low, tear.high);
  if (removalFeet > 0) {
    drafts.push({
      id: 'tear',
      code: 'TEAROUT',
      description: `Remove and haul away ${removalFeet} ft of old fence`,
      kind: 'fee',
      qty: removalFeet,
      lowCents: tearAmount.low,
      highCents: tearAmount.high,
      notes: 'Tear-out and haul-away, priced per foot and not folded into the new fence.',
    });
  }
  if (job.slope && feet > 0) {
    const slope = band(card, 'SLOPE');
    const amount = extend(feet, slope.low, slope.high);
    drafts.push({
      id: 'slope',
      code: 'SLOPE',
      description: `Slope or grade adder, ${feet} ft`,
      kind: 'fee',
      qty: feet,
      lowCents: amount.low,
      highCents: amount.high,
      notes: 'Stepped or racked panels where the grade changes.',
    });
  }
  if (job.rocky && feet > 0) {
    const rock = band(card, 'ROCK');
    const amount = extend(feet, rock.low, rock.high);
    drafts.push({
      id: 'rock',
      code: 'ROCK',
      description: `Rocky ground or roots, ${feet} ft`,
      kind: 'fee',
      qty: feet,
      lowCents: amount.low,
      highCents: amount.high,
      notes: 'Extra time to set posts where the soil is rocky or full of roots.',
    });
  }
  if (job.permit) {
    const permit = band(card, 'PERMIT');
    drafts.push({
      id: 'permit',
      code: 'PERMIT',
      description: 'Permit or HOA review',
      kind: 'fee',
      qty: 1,
      lowCents: permit.low,
      highCents: permit.high,
      notes: 'City permit or HOA application. The office confirms the local fee.',
    });
  }
  if (job.survey) {
    const survey = band(card, 'SURVEY');
    drafts.push({
      id: 'survey',
      code: 'SURVEY',
      description: 'Property line survey',
      kind: 'fee',
      qty: 1,
      lowCents: survey.low,
      highCents: survey.high,
      notes: 'Used when the property line is not already marked.',
    });
  }

  const minimum = Math.max(0, card.minQuoteCents ?? 0);
  const subLow = drafts.reduce((sum, line) => sum + line.lowCents, 0);
  const subHigh = drafts.reduce((sum, line) => sum + line.highCents, 0);
  if (minimum > 0 && subLow < minimum) {
    drafts.push({
      id: 'minimum',
      code: 'MIN-JOB',
      description: `Minimum job charge, ${formatUsd(minimum)}`,
      kind: 'fee',
      qty: 1,
      lowCents: minimum - subLow,
      highCents: Math.max(0, minimum - subHigh),
      notes: 'Small runs and gate-only visits meet this floor before tax. It is not added on top of a larger job.',
    });
  }

  const lines = drafts.map(pricedLine);
  const subtotalLowCents = lines.reduce((sum, line) => sum + line.lowCents, 0);
  const subtotalHighCents = lines.reduce((sum, line) => sum + line.highCents, 0);
  const taxRateBps = Math.max(0, card.taxRateBps);
  const taxLowCents = Math.round((subtotalLowCents * taxRateBps) / 10_000);
  const taxHighCents = Math.round((subtotalHighCents * taxRateBps) / 10_000);
  return {
    lines,
    taxRateBps,
    creditDiagnosticFee: false,
    diagnosticCents: 0,
    creditLowCents: 0,
    creditHighCents: 0,
    subtotalLowCents,
    subtotalHighCents,
    taxLowCents,
    taxHighCents,
    grandLowCents: subtotalLowCents + taxLowCents,
    grandHighCents: subtotalHighCents + taxHighCents,
    declineCents: 0,
  };
}
