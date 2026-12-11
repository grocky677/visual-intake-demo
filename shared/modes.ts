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
      'Thermostat screen and any error code',
      'Indoor furnace or air handler, panels closed',
      'Outdoor condenser, if you can reach it safely',
      'Model and serial data plate',
      'Visible water, ice, or damage',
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
      'A slow walkaround in even light',
      'Close-ups of dents, scratches, or paint damage',
      'Interior only if it is part of the job',
      'VIN sticker on the driver door jamb',
    ],
    safety:
      'Estimate prep only. The frames help the shop get ready. Nothing said on this call is a binding quote.',
  },
};

export const MODE_LIST: ModeInfo[] = [MODES.hvac, MODES['auto-body']];
