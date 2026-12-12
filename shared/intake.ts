import type { Mode } from './types';

/** Answers from the short form the customer fills in before the call. */
export type Intake = {
  problem: string;
  duration: string;
  /** Niche-specific answers keyed by field id. */
  extras: Record<string, string>;
};

export type IntakeField = {
  id: string;
  label: string;
  kind: 'choice' | 'text';
  options?: string[];
  placeholder?: string;
  required?: boolean;
};

export type IntakeConfig = {
  problemLabel: string;
  problemPlaceholder: string;
  durationOptions: string[];
  fields: IntakeField[];
};

export const DURATION_OPTIONS = ['Just started today', 'A few days', '1–2 weeks', 'Over a month'];

/** One config per niche. A new niche only needs an entry here. */
export const INTAKE: Record<Mode, IntakeConfig> = {
  hvac: {
    problemLabel: "What's wrong, and what do you need fixed?",
    problemPlaceholder: 'For example: furnace runs but blows cold air',
    durationOptions: DURATION_OPTIONS,
    fields: [
      { id: 'systemType', label: 'System type', kind: 'choice', options: ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', 'Not sure'], required: true },
      { id: 'equipment', label: 'Brand and about how old', kind: 'text', placeholder: 'For example: Carrier, about 10 years' },
    ],
  },
  'auto-body': {
    problemLabel: "What's damaged, and what do you need fixed?",
    problemPlaceholder: 'For example: rear bumper dent and a cracked taillight',
    durationOptions: DURATION_OPTIONS,
    fields: [
      { id: 'vehicle', label: 'Vehicle (year, make, model)', kind: 'text', placeholder: 'For example: 2019 Toyota Camry', required: true },
      { id: 'payment', label: 'Paying with', kind: 'choice', options: ['Insurance', 'Out of pocket', 'Not sure yet'], required: true },
    ],
  },
  plumbing: {
    problemLabel: "What's leaking, clogged, or not working?",
    problemPlaceholder: 'For example: kitchen sink leaks under the cabinet',
    durationOptions: DURATION_OPTIONS,
    fields: [
      { id: 'fixture', label: 'What fixture', kind: 'choice', options: ['Sink', 'Toilet', 'Tub or shower', 'Water heater', 'Not sure'], required: true },
      { id: 'water', label: 'Is the water shut off?', kind: 'choice', options: ['Yes', 'No', 'Not sure'], required: true },
    ],
  },
  roofing: {
    problemLabel: 'What do you see from the ground?',
    problemPlaceholder: 'For example: missing shingles after the storm, stain on the ceiling',
    durationOptions: DURATION_OPTIONS,
    fields: [
      { id: 'symptom', label: 'What is happening', kind: 'choice', options: ['Active leak', 'Missing shingles', 'Interior stain', 'Not sure'], required: true },
      { id: 'age', label: 'About how old is the roof', kind: 'text', placeholder: 'For example: about 15 years' },
    ],
  },
  electrical: {
    problemLabel: "What's not working, from a safe distance?",
    problemPlaceholder: 'For example: two outlets in the kitchen are dead',
    durationOptions: DURATION_OPTIONS,
    fields: [
      { id: 'device', label: 'What is affected', kind: 'choice', options: ['Outlet', 'Switch', 'Light', 'Breaker', 'Not sure'], required: true },
      { id: 'burning', label: 'Any burning smell or sparks right now?', kind: 'choice', options: ['No', 'Yes — I left the area', 'Not sure'], required: true },
    ],
  },
  'appliance-repair': {
    problemLabel: 'What is the appliance doing?',
    problemPlaceholder: 'For example: dryer tumbles but does not heat',
    durationOptions: DURATION_OPTIONS,
    fields: [
      { id: 'appliance', label: 'Appliance', kind: 'choice', options: ['Washer', 'Dryer', 'Range', 'Refrigerator', 'Dishwasher', 'Other'], required: true },
      { id: 'brand', label: 'Brand and model if you can see it', kind: 'text', placeholder: 'For example: Whirlpool, model on the door frame' },
    ],
  },
};

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function cleanIntake(mode: Mode, value: unknown): Intake | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const extrasIn = record.extras && typeof record.extras === 'object' ? (record.extras as Record<string, unknown>) : {};
  const extras: Record<string, string> = {};
  for (const field of INTAKE[mode].fields) {
    const answer = clean(extrasIn[field.id], 120);
    if (!answer) continue;
    if (field.kind === 'choice' && field.options && !field.options.includes(answer)) continue;
    extras[field.id] = answer;
  }
  const intake = { problem: clean(record.problem, 500), duration: clean(record.duration, 60), extras };
  return intake.problem || intake.duration || Object.keys(extras).length ? intake : null;
}

/** Which required answers are missing, as labels to show the customer. */
export function missingIntake(mode: Mode, intake: Intake): string[] {
  const missing: string[] = [];
  if (!intake.problem.trim()) missing.push('what is wrong');
  if (!intake.duration.trim()) missing.push('how long it has been like this');
  for (const field of INTAKE[mode].fields) {
    if (field.required && !intake.extras[field.id]?.trim()) missing.push(field.label.toLowerCase());
  }
  return missing;
}

/** Label/answer pairs, in form order, for the Owner Desk and the model. */
export function intakePairs(mode: Mode, intake: Intake | null): [string, string][] {
  if (!intake) return [];
  const pairs: [string, string][] = [];
  if (intake.problem) pairs.push(['What is wrong', intake.problem]);
  if (intake.duration) pairs.push(['How long', intake.duration]);
  for (const field of INTAKE[mode].fields) {
    const answer = intake.extras[field.id];
    if (answer) pairs.push([field.label, answer]);
  }
  return pairs;
}

export const PRECALL_PREFIX = 'Pre-call: ';

/** Stored with the brief's fields so no schema change is needed. */
export function intakeFields(mode: Mode, intake: Intake | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [label, answer] of intakePairs(mode, intake)) out[PRECALL_PREFIX + label] = answer;
  return out;
}

export function intakeSummaryText(mode: Mode, intake: Intake | null): string {
  return intakePairs(mode, intake)
    .map(([label, answer]) => label + ': ' + answer)
    .join('\n');
}
