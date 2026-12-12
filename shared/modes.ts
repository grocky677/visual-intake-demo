import type { Mode } from './types';

export type ModeInfo = {
  id: Mode;
  label: string;
  short: string;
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
};

export const MODE_LIST: ModeInfo[] = [MODES.hvac, MODES['auto-body']];
