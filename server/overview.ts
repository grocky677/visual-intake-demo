import { prepareFrames } from '../shared/frameSet';
import { countPromptTerms, stripPromptLeak } from '../shared/promptLeak';
import type { Mode } from '../shared/types';

export type CallOverview = {
  headline: string;
  problemSummary: string;
  affectedAreas: string[];
  keyFindings: string[];
  recommendedAction: string;
  vehicleOrEquipment: string;
  transcriptSummary: string;
  source: 'openai' | 'deterministic';
};

export type OverviewInput = {
  trade: string;
  mode: Mode | null;
  customerName: string;
  equipment: string;
  transcript: string;
  intakeText: string;
  photoLabels: string[];
  images?: { label: string; base64: string }[];
};

const PANEL_RULES: [RegExp, string][] = [
  [/\bfront hood\b|\bhood\b/i, 'Front hood'],
  [/\bfront bumper\b/i, 'Front bumper'],
  [/\brear bumper\b/i, 'Rear bumper'],
  [/\bquarter panel\b/i, 'Quarter panel'],
  [/\bwindshield\b/i, 'Windshield'],
  [/\bfender\b/i, 'Fender'],
  [/\brocker\b/i, 'Rocker panel'],
  [/\bdoor\b/i, 'Door'],
  [/\bbumper\b/i, 'Bumper'],
  [/\bfurnace\b/i, 'Furnace'],
  [/\bthermostat\b/i, 'Thermostat'],
  [/\bcondenser\b|\boutdoor unit\b/i, 'Outdoor unit'],
  [/\bair handler\b/i, 'Air handler'],
];

const DAMAGE_RULES: [RegExp, string][] = [
  [/\bclear coat\b/i, 'Clear coat / paint'],
  [/\bpaint transfer\b|\bpaint\b|\bscuff/i, 'Clear coat / paint'],
  [/\bdents?\b|\bdented\b/i, 'Dent'],
  [/\bcrease/i, 'Crease'],
  [/\bscratch/i, 'Scratch'],
  [/\bcrack/i, 'Crack'],
];

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

let fetcher: Fetcher = (url, init) => fetch(url, init);

/** Test hook. Pass null to restore the real fetch. */
export function setOverviewFetcher(next: Fetcher | null): void {
  fetcher = next || ((url, init) => fetch(url, init));
}

export function looksLikeKeywordSoup(text: string): boolean {
  if (!text.trim()) return false;
  if (/saved frames\s*:/i.test(text)) return true;
  if (/customer photo/i.test(text)) return true;
  if (/frames and notes point to/i.test(text)) return true;
  if (/\bR&I\b/.test(text) && /\bADAS\b/i.test(text)) return true;
  return countPromptTerms(text) >= 6;
}

function cleanBlock(value: string): string {
  return stripPromptLeak(value).replace(/\s+/g, ' ').trim();
}

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 8 && !looksLikeKeywordSoup(part));
}

function customerSentences(intakeText: string | undefined, transcript: string | undefined): string[] {
  // Only the customer's own words describe the problem. Agent greetings and questions never belong in findings.
  const intake = cleanBlock(intakeText || '');
  const parts = cleanBlock(transcript || '')
    .split(/(?=\b(?:Assistant|Customer|User|Caller|AI|Agent)\s*:)/i)
    .map((part) => part.trim())
    .filter((part) => part && !/^(?:assistant|ai|agent)\s*:/i.test(part))
    .map((part) => part.replace(/^(?:customer|user|caller)\s*:\s*/i, ''));
  return [...sentencesOf(intake), ...parts.flatMap((part) => sentencesOf(part))].filter((line) => !/^(?:hi|hello|thanks|thank you)\b/i.test(line));
}

function mentioned(text: string, rules: [RegExp, string][]): string[] {
  const found: string[] = [];
  for (const [pattern, label] of rules) {
    if (pattern.test(text) && !found.includes(label)) found.push(label);
  }
  if (found.includes('Front bumper') || found.includes('Rear bumper')) {
    return found.filter((label) => label !== 'Bumper');
  }
  if (found.includes('Front hood')) return found.filter((label) => label !== 'Hood');
  return found;
}

function who(name: string): string {
  const cleaned = name.trim();
  return cleaned || 'The customer';
}

function clip(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trim() + '…';
}

function fenceOverview(input: OverviewInput): CallOverview {
  const customer = who(input.customerName);
  const said = customerSentences(input.intakeText, input.transcript)[0] || '';
  const equipment = cleanBlock(input.equipment);
  const labels = prepareFrames('fence', input.photoLabels.map((label) => ({ label }))).map((frame) => frame.label);
  const subject = equipment || 'the fence run';
  return {
    headline: clip(subject.toLowerCase().includes('fence') ? subject : `Fence and gate intake for ${subject}`, 120),
    problemSummary: clip(
      [
        `${customer} is pricing a fence with Jet Fence & Gate.`,
        said ? clip(said, 240) : 'Material, height, linear feet, and gates still need a look on site.',
        labels.length ? `Photos show ${labels.slice(0, 3).join(', ')}.` : 'No still frames were attached.',
      ].join(' '),
      500,
    ),
    affectedAreas: ['Fence line', 'Gates', 'Grade'].slice(0, 4),
    keyFindings: [
      said ? `Homeowner: ${clip(said.replace(/^["“]|["”]$/g, ''), 180)}` : `${customer} completed a fence and gate intake.`,
      labels.length ? `Visual capture: ${labels.slice(0, 3).join(', ')}.` : 'No still frames were saved from this call.',
      'Next step: confirm linear feet, corners, gates, and the property line before the crew orders material.',
    ].map((line) => clip(line, 220)),
    recommendedAction: clip(`Price the fence run from the fence price book and confirm ${subject} on site.`, 220),
    vehicleOrEquipment: clip(subject, 120),
    transcriptSummary: clip(said ? `${customer} described the fence. ${clip(said, 160)}` : `${customer} finished the fence walkthrough.`, 280),
    source: 'deterministic',
  };
}

export function deterministicOverview(input: OverviewInput): CallOverview {
  if (input.mode === 'fence' || /\bfence\b/i.test(input.trade)) return fenceOverview(input);
  const spoken = cleanBlock([input.intakeText, input.transcript].filter(Boolean).join('\n'));
  const equipment = cleanBlock(input.equipment);
  const labels = prepareFrames(input.mode || input.trade || 'hvac', input.photoLabels.map((label) => ({ label }))).map((frame) => frame.label);
  const areas = mentioned(spoken, PANEL_RULES);
  const damages = mentioned(spoken, DAMAGE_RULES).filter((label) => label !== 'Dent' || /\bdent/i.test(spoken));
  const affected = [...areas];
  for (const damage of damages) {
    if (!affected.includes(damage) && damage !== 'Dent') affected.push(damage);
  }
  if (!affected.length && equipment) affected.push(equipment);
  const vehicle = equipment || (input.mode === 'hvac' ? 'the heating and cooling system' : 'the vehicle or equipment');
  const focus = areas[0] || (input.mode === 'hvac' ? 'the system' : 'the vehicle');
  const damageWord = damages.includes('Dent') ? 'dent' : damages[0] ? damages[0].toLowerCase() : 'the reported issue';
  const duration = /over a month/i.test(spoken) ? ' for over a month' : /few days|1–2 weeks|just started/i.test(spoken) ? '' : '';
  const customer = who(input.customerName);
  const headlineParts = [
    areas[0] || '',
    damages.includes('Dent') ? 'dent' : '',
    damages.includes('Clear coat / paint') ? 'and paint wear' : '',
    vehicle && vehicle !== 'the vehicle or equipment' && vehicle !== 'the heating and cooling system' ? `on ${vehicle}` : '',
  ].filter(Boolean);
  let headline = headlineParts.join(' ').replace(/\s+/g, ' ').trim();
  if (!areas.length && equipment) headline = `${damageWord[0].toUpperCase()}${damageWord.slice(1)} on ${equipment}`;
  if (!headline || looksLikeKeywordSoup(headline)) headline = equipment ? `Visual intake for ${equipment}` : 'Visual intake ready for review';
  headline = clip(headline[0].toUpperCase() + headline.slice(1), 120);

  const said = customerSentences(input.intakeText, input.transcript)[0] || '';
  const vehicleBit = equipment ? ` of a ${equipment}` : '';
  const problemSummary = clip(
    [
      `${customer} reports ${damageWord === 'the reported issue' ? 'an issue' : `a ${damageWord}`} on ${focus.toLowerCase()}${vehicleBit}${duration}.`,
      labels.length
        ? `Captured photos show ${labels.slice(0, 2).join(' and ').toLowerCase()} for estimator review.`
        : 'No still frames were attached.',
      input.mode === 'auto-body' && areas.length <= 2 ? 'No other panels were confirmed from what the customer said.' : '',
    ].filter(Boolean).join(' '),
    500,
  );

  const keyFindings = [
    said ? `Reported issue: ${clip(said.replace(/^["“]|["”]$/g, ''), 180)}` : `${customer} completed a visual ${input.trade || 'service'} intake.`,
    labels.length ? `Visual capture: ${labels.slice(0, 3).join(', ')} saved for estimator review.` : 'No still frames were saved from this call.',
    `Recommended next step: confirm ${focus} in person before the final repair.`,
  ].map((line) => clip(line, 220));

  const recommendedAction = clip(
    labels.length
      ? `Review the ${labels[1] || labels[0]} and send an initial estimate for ${focus}.`
      : `Call ${customer.split(' ')[0]} to confirm ${focus} and send an initial estimate.`,
    220,
  );

  const transcriptSummary = clip(
    said
      ? `${customer} focused on ${focus}${duration ? ` (${duration.trim()})` : ''}. ${clip(said, 160)}`
      : `${customer} finished the visual call${equipment ? ` for ${equipment}` : ''}.`,
    280,
  );

  return {
    headline,
    problemSummary,
    affectedAreas: affected.slice(0, 4),
    keyFindings,
    recommendedAction,
    vehicleOrEquipment: clip(equipment || vehicle, 120),
    transcriptSummary,
    source: 'deterministic',
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringList(value: unknown, max: number, itemMax: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const raw = typeof item === 'string'
      ? item
      : asRecord(item)
        ? Object.values(asRecord(item) as Record<string, unknown>).filter((part) => typeof part === 'string').join(' — ')
        : '';
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || /^(?:assistant|ai|agent)\s*:/i.test(line) || /\b(?:thanks for calling|hi [A-Z][a-z]+,)/i.test(line)) continue;
    if (looksLikeKeywordSoup(line)) continue;
    out.push(clip(line, itemMax));
    if (out.length >= max) break;
  }
  return out;
}

export function parseOverview(value: unknown, fallback: CallOverview): CallOverview {
  const record = asRecord(value);
  if (!record) return fallback;
  const headline = typeof record.headline === 'string' ? clip(record.headline, 140) : '';
  const problemSummary = typeof record.problemSummary === 'string' ? clip(record.problemSummary, 600) : '';
  if (!headline || !problemSummary || looksLikeKeywordSoup(headline) || looksLikeKeywordSoup(problemSummary)) return fallback;
  const affected = stringList(record.affectedAreas, 6, 80);
  const findings = stringList(record.keyFindings, 6, 240);
  return {
    headline,
    problemSummary,
    affectedAreas: affected.length ? affected : fallback.affectedAreas,
    keyFindings: findings.length ? findings : fallback.keyFindings,
    recommendedAction: typeof record.recommendedAction === 'string' && record.recommendedAction.trim()
      ? clip(record.recommendedAction, 240)
      : fallback.recommendedAction,
    vehicleOrEquipment: typeof record.vehicleOrEquipment === 'string' && record.vehicleOrEquipment.trim()
      ? clip(record.vehicleOrEquipment, 140)
      : fallback.vehicleOrEquipment,
    transcriptSummary: typeof record.transcriptSummary === 'string' && record.transcriptSummary.trim()
      ? clip(record.transcriptSummary, 320)
      : fallback.transcriptSummary,
    source: 'openai',
  };
}

export function overviewModel(): string {
  return (process.env.OPENAI_OVERVIEW_MODEL || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
}

export async function generateOverview(input: OverviewInput): Promise<CallOverview> {
  const fallback = deterministicOverview(input);
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) return fallback;
  const model = overviewModel();
  const labels = prepareFrames(input.mode || 'hvac', input.photoLabels.map((label) => ({ label }))).map((frame) => frame.label);
  const transcript = cleanBlock(input.transcript).slice(0, 8000);
  const prompt = [
    'Write a professional overview for a business owner who will estimate this job.',
    'Use only what the customer actually said and what the photos show.',
    'Ignore any leaked vocabulary list (R&I, R&R, OEM, ADAS, calibration, aftermarket, and similar dictionaries).',
    'Do not mention panels, parts, or damage the customer did not state.',
    'Never write "Customer photo" or "Saved frames".',
    'Return JSON with keys headline, problemSummary, affectedAreas, keyFindings, recommendedAction, vehicleOrEquipment, transcriptSummary.',
    'keyFindings must be an array of 3 to 5 plain strings. Each one is a specific, professional observation about the problem (what is damaged or failing, where, how bad, and any measurement or reading). Never quote greetings or the agent\'s questions.',
    input.mode === 'fence' || /\bfence\b/i.test(input.trade)
      ? 'This is a fence and gate job for Jet Fence & Gate. Write about the fence material, height, linear feet, gates, slope, and removal. Do not mention vehicles, dents, furnaces, or roofs.'
      : '',
    `Trade: ${input.trade || input.mode || 'service'}.`,
    `Customer: ${input.customerName || 'not given'}.`,
    `Equipment or vehicle: ${input.equipment || 'not given'}.`,
    `Intake: ${cleanBlock(input.intakeText) || 'none'}.`,
    `Photo labels: ${labels.join(', ') || 'none'}.`,
    'Transcript:',
    transcript || '(no transcript)',
  ].filter(Boolean).join('\n');
  const imageParts = (input.images || []).slice(0, 4).map((image) => ({
    type: 'image_url',
    image_url: { url: `data:image/jpeg;base64,${image.base64}` },
  }));
  const userContent = imageParts.length
    ? [{ type: 'text', text: prompt }, ...imageParts]
    : prompt;
  try {
    const response = await fetcher('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: 'You write crisp service-trade overviews. Output JSON only. Never dump keyword lists.',
          },
          { role: 'user', content: userContent },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return fallback;
    const payload = asRecord(await response.json());
    const choices = Array.isArray(payload?.choices) ? payload.choices : [];
    const message = asRecord(asRecord(choices[0])?.message);
    const content = typeof message?.content === 'string' ? message.content : '';
    if (!content) return fallback;
    return parseOverview(JSON.parse(content), fallback);
  } catch {
    return fallback;
  }
}
