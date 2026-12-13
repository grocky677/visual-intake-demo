import { intake as applianceIntake } from './copy/appliance';
import { intake as autoIntake } from './copy/autoBody';
import { intake as electricalIntake } from './copy/electrical';
import { intake as fenceIntake } from './copy/fence';
import { intake as hvacIntake } from './copy/hvac';
import { intake as plumbingIntake } from './copy/plumbing';
import { intake as roofingIntake } from './copy/roofing';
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
  /** Replaces the default "how long" question when this trade is not a repair. */
  durationLabel?: string;
  fields: IntakeField[];
};

export const DURATION_OPTIONS = ['Just started today', 'A few days', '1–2 weeks', 'Over a month'];

/** One config per niche. A new niche only needs an entry here. */
export const INTAKE: Record<Mode, IntakeConfig> = {
  hvac: hvacIntake,
  'auto-body': autoIntake,
  plumbing: plumbingIntake,
  roofing: roofingIntake,
  electrical: electricalIntake,
  'appliance-repair': applianceIntake,
  fence: fenceIntake,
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
