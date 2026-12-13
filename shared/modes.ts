import { mode as applianceMode } from './copy/appliance';
import { mode as autoMode } from './copy/autoBody';
import { mode as electricalMode } from './copy/electrical';
import { mode as fenceMode } from './copy/fence';
import { mode as hvacMode } from './copy/hvac';
import { mode as plumbingMode } from './copy/plumbing';
import { mode as roofingMode } from './copy/roofing';
import type { Mode } from './types';

export type ModeInfo = {
  id: Mode;
  label: string;
  short: string;
  /** Business model shown as the customer pre-call hero. */
  businessModel: string;
  headline: string;
  path: string;
  summary: string;
  shots: string[];
  safety: string;
};

export const MODES: Record<Mode, ModeInfo> = {
  hvac: hvacMode,
  'auto-body': autoMode,
  plumbing: plumbingMode,
  roofing: roofingMode,
  electrical: electricalMode,
  'appliance-repair': applianceMode,
  fence: fenceMode,
};

export const MODE_LIST: ModeInfo[] = [
  MODES.hvac,
  MODES['auto-body'],
  MODES.plumbing,
  MODES.roofing,
  MODES.electrical,
  MODES['appliance-repair'],
  MODES.fence,
];

/** Dominant headline on /b/:slug, /call/:trade, and /embed/:trade. */
export function businessModelLabel(mode: Mode): string {
  return MODES[mode].businessModel;
}

/** Short camera instruction under the business-model headline. */
export function preCallHelper(mode: Mode): string {
  if (mode === 'hvac') return 'Show us the system.';
  if (mode === 'auto-body') return 'Show us the damage.';
  if (mode === 'plumbing') return 'Show us the leak.';
  if (mode === 'electrical') return 'Show us the device. Leave the panel closed.';
  if (mode === 'appliance-repair') return 'Show us the sticker and the symptom.';
  if (mode === 'fence') return 'Point your camera along the fence line.';
  return MODES[mode].headline;
}

/**
 * Display name for a trade template, including ones that are not a built-in mode.
 * Known templates use their business-model name. Anything else uses its own clear name.
 */
export function businessModelForTemplate(template: string): string {
  if (template === 'general-contracting') return 'General Contracting';
  if ((Object.keys(MODES) as Mode[]).includes(template as Mode)) return businessModelLabel(template as Mode);
  const words = template
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.join(' ') || template;
}
