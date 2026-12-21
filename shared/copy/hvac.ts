import { PRACTICE_CLOSE } from '../callFlow';
import type { IntakeConfig } from '../intake';
import { activeBurn, coMention, electricalBurn, gasMention, SMOKE_BANNER } from '../safetySignals';

export const niche = 'heating and cooling';
export const greetingFirst = 'point the camera at the thermostat screen';
export const helper = 'Show us the system.';
export const standaloneHeadline = 'Heating & Cooling';
export const callBanner =
  'Electrical safety: do not touch, test, or replace the fuse, wiring, or control board. Keep the furnace panel closed. If you smell gas, leave the area and call your gas utility.';

const shotList = [
  'Data plate / model and serial',
  'Wide shot of the unit',
  'Close-up of the issue, wiring, or capacitor',
  'Thermostat or error code',
];
export const safety =
  'Visual dispatch and triage only. This call never gives a binding price, and it will not walk you through electrical, refrigerant, or gas-line repairs. If you smell gas, leave the area and call your gas utility.';

export const mode = {
  id: 'hvac' as const,
  label: 'Heating & Cooling',
  short: 'HVAC',
  businessModel: 'Heating & Cooling / Plumbing',
  headline: 'Show the system.',
  path: '/call/hvac',
  summary: 'Thermostat, equipment, the data plate, and any leak or ice — so the technician rolls with the right context.',
  shots: shotList,
  safety,
};

/** Shown on the one-trade site. Omits the combined business-model line. */
export const clientMode = {
  id: 'hvac' as const,
  label: 'Heating & Cooling',
  short: 'HVAC',
  headline: 'Show the system.',
  path: '/call/hvac',
  summary: 'Thermostat, equipment, the data plate, and any leak or ice — so the technician rolls with the right context.',
  shots: shotList,
  safety,
};

export const intake: IntakeConfig = {
  problemLabel: "What's wrong, and what do you need fixed?",
  problemPlaceholder: 'For example: furnace runs but blows cold air',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    { id: 'systemType', label: 'System type', kind: 'choice', options: ['Furnace', 'Central AC', 'Heat pump', 'Mini-split', 'Not sure'], required: true },
    { id: 'furnaceLocation', label: 'Where is your furnace located?', kind: 'choice', options: ['Basement', 'Attic'], required: true },
    { id: 'equipment', label: 'Brand and about how old', kind: 'text', placeholder: 'For example: Carrier, about 10 years' },
  ],
};

export const shots = [
  { label: 'Data plate / model and serial', pattern: /plate|serial|data label/i },
  { label: 'Wide shot of the unit', pattern: /wide|outdoor|condenser|furnace|air handler|indoor unit/i },
  { label: 'Close-up of the issue, wiring, or capacitor', pattern: /close|wiring|capacitor|issue|damage|board|fuse/i },
  { label: 'Thermostat or error code', pattern: /thermostat|error/i },
];

export function practice(name: string) {
  return [
    {
      id: 'thermostat',
      label: 'Thermostat',
      caption: `Hi, I'm the visual dispatch assistant for ${name}. We'll film a short triage so the technician arrives prepared. This is not a price quote, and I won't guide any electrical, refrigerant, or gas repair. Please fill the frame with your thermostat screen.`,
    },
    {
      id: 'error',
      label: 'Error code',
      caption: 'If you see an error code, hold steady on it. Tell me what the screen says, and whether the system is set to heat or cool.',
    },
    {
      id: 'indoor',
      label: 'Indoor unit',
      caption: 'Next, show me the indoor furnace or air handler from the outside. Do not open any panels. A slow pan across the front is enough.',
    },
    {
      id: 'outdoor',
      label: 'Outdoor unit',
      caption: 'If you can reach the outdoor unit safely, show the top and the sides. Stay off ladders and away from a spinning fan.',
    },
    {
      id: 'plate',
      label: 'Data plate',
      caption: 'Find the model and serial plate, usually a sticker on the cabinet. Move close and hold still so the characters are readable.',
    },
    {
      id: 'leak',
      label: 'Leaks and ice',
      caption: 'Last look: any water, ice, rust, or damage. Show me that spot if you see it. If you smell gas, leave the area and call your gas utility. Do not look for the leak yourself.',
    },
    {
      id: 'close',
      label: 'Closing',
      caption: PRACTICE_CLOSE,
    },
  ];
}

export function safetyBanner(userText: string): string | null {
  if (gasMention(userText) || coMention(userText)) {
    return 'Leave the area, avoid light switches, and call your gas utility or emergency services. Do not look for the leak or work on a gas line.';
  }
  if (activeBurn(userText)) return SMOKE_BANNER;
  if (electricalBurn(userText)) {
    return 'Burnt fuse or burn marks are an electrical safety issue. Do not touch or replace the fuse, wiring, or control board. Keep the panel closed and leave the furnace alone until a technician inspects it. If you see smoke or sparks, leave the area and call emergency services.';
  }
  return null;
}
