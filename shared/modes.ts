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
  hvac: {
    id: 'hvac',
    label: 'Heating & Cooling',
    short: 'HVAC',
    businessModel: 'Heating & Cooling / Plumbing',
    headline: 'Show the system.',
    path: '/call/hvac',
    summary: 'Thermostat, equipment, the data plate, and any leak or ice — so the technician rolls with the right context.',
    shots: [
      'Data plate / model and serial',
      'Wide shot of the unit',
      'Close-up of the issue, wiring, or capacitor',
      'Thermostat or error code',
    ],
    safety:
      'Visual dispatch and triage only. This call never gives a binding price, and it will not walk you through electrical, refrigerant, or gas-line repairs. If you smell gas, leave the area and call your gas utility.',
  },
  'auto-body': {
    id: 'auto-body',
    label: 'Auto Body & Detailing',
    short: 'Auto body',
    businessModel: 'Auto Body & Collision',
    headline: 'Walk the damage.',
    path: '/call/auto-body',
    summary: 'A lit walkaround, close-ups of the damage, and the VIN — estimate prep, not a final number.',
    shots: [
      'Wide vehicle angle',
      'Close-up of the damage',
      'Adjacent panel or gap',
      'VIN on the door jamb',
    ],
    safety:
      'Estimate prep only. The frames help the shop get ready. Nothing said on this call is a binding quote.',
  },
  plumbing: {
    id: 'plumbing',
    label: 'Plumbing',
    short: 'Plumbing',
    businessModel: 'Plumbing',
    headline: 'Show the leak.',
    path: '/call/plumbing',
    summary: 'The fixture, the shutoff, and the leak — so the plumber arrives with the right parts.',
    shots: ['Wide shot of the fixture', 'Close-up of the leak', 'Shutoff valve', 'Brand or model sticker'],
    safety: 'Visual intake only. Do not solder, glue, or open a wall from instructions on this call. Shut the water off if you already know how.',
  },
  roofing: {
    id: 'roofing',
    label: 'Roofing',
    short: 'Roofing',
    businessModel: 'Roofing',
    headline: 'Stay on the ground.',
    path: '/call/roofing',
    summary: 'Ground-level photos of the roof and any interior stain. Nobody climbs from this call.',
    shots: ['Ground-level roof overview', 'Close-up of missing material', 'Interior stain if any'],
    safety: 'Stay off the roof and off ladders. This call is estimate prep, not a binding price.',
  },
  electrical: {
    id: 'electrical',
    label: 'Electrical',
    short: 'Electrical',
    businessModel: 'Electrical',
    headline: 'Show the device. Leave the panel closed.',
    path: '/call/electrical',
    summary: 'The dead outlet or device, from a safe distance. The panel stays closed.',
    shots: ['Wide shot of the area', 'The device or outlet', 'Breaker door from a safe distance'],
    safety: 'Do not open the panel or touch bare wires. If you smell burning or see sparks, leave and call emergency services.',
  },
  'appliance-repair': {
    id: 'appliance-repair',
    label: 'Appliance Repair',
    short: 'Appliance',
    businessModel: 'Appliance Repair',
    headline: 'Show the sticker and the symptom.',
    path: '/call/appliance-repair',
    summary: 'The appliance, the model sticker, and what it is doing — prep for the technician, not a repair guide.',
    shots: ['The appliance', 'Model sticker', 'Error code or problem area'],
    safety: 'Do not bypass a safety switch or open a sealed system. Nothing on this call is a binding price.',
  },
};

export const MODE_LIST: ModeInfo[] = [
  MODES.hvac,
  MODES['auto-body'],
  MODES.plumbing,
  MODES.roofing,
  MODES.electrical,
  MODES['appliance-repair'],
];

/** Dominant headline on /b/:slug, /call/:trade, and /embed/:trade. */
export function businessModelLabel(mode: Mode): string {
  return MODES[mode].businessModel;
}

/** Short camera instruction under the business-model headline. */
export function preCallHelper(mode: Mode): string {
  if (mode === 'hvac') return 'A few questions about what is wrong, then a live video call.';
  if (mode === 'auto-body') return 'Show us the damage.';
  if (mode === 'plumbing') return 'Show us the leak.';
  if (mode === 'electrical') return 'Show us the device. Leave the panel closed.';
  if (mode === 'appliance-repair') return 'Show us the sticker and the symptom.';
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
