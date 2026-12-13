import type { IntakeConfig } from '../intake';
import { activeBurn, SMOKE_BANNER } from '../safetySignals';

export const niche = 'appliance repair';
export const greetingFirst = 'point the camera at the problem and hold still';
export const helper = 'Show us the sticker and the symptom.';
export const standaloneHeadline = 'Appliance Repair';
export const callBanner = '';

export const safety =
  'Visual estimate only. This call will not walk you through live electrical, gas-line, or high-voltage repairs. Unplug the appliance or leave the panels closed during the call.';

export const mode = {
  id: 'appliance-repair' as const,
  label: 'Appliance Repair',
  short: 'Appliance',
  businessModel: 'Appliance Repair',
  headline: 'Show the sticker and the symptom.',
  path: '/call/appliance-repair',
  summary: 'The appliance, the model sticker, and what it is doing — prep for the technician, not a repair guide.',
  shots: ['The appliance', 'Model sticker', 'Error code or problem area'],
  safety,
};

export const clientMode = {
  id: mode.id,
  label: mode.label,
  short: mode.short,
  headline: mode.headline,
  path: mode.path,
  summary: mode.summary,
  shots: mode.shots,
  safety: mode.safety,
};

export const intake: IntakeConfig = {
  problemLabel: 'What is the appliance doing?',
  problemPlaceholder: 'For example: dryer tumbles but does not heat',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    { id: 'appliance', label: 'Appliance', kind: 'choice', options: ['Washer', 'Dryer', 'Range', 'Refrigerator', 'Dishwasher', 'Other'], required: true },
    { id: 'brand', label: 'Brand and model if you can see it', kind: 'text', placeholder: 'For example: Whirlpool, model on the door frame' },
  ],
};

export const shots = [
  { label: 'The appliance', pattern: /wide|appliance|washer|dryer|range|fridge|refrigerator/i },
  { label: 'Model sticker', pattern: /model|sticker|serial|label/i },
  { label: 'The error or the problem area', pattern: /error|close|damage|issue/i },
];

export function practice(name: string) {
  return [
    {
      id: 'overview',
      label: 'Overview',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll film the appliance repair problem so a technician can prepare. This is not a binding price and not a repair lesson. Start with a wide, well-lit shot of the area.`,
    },
    {
      id: 'close',
      label: 'Close-up',
      caption: 'Move in on the problem and hold still. If there is a model sticker you can reach safely, show that next.',
    },
    {
      id: 'done',
      label: 'Closing',
      caption: 'That gives the team a starting point. End the call when you are ready and the shop will review the frames.',
    },
  ];
}

export function safetyBanner(userText: string): string | null {
  if (activeBurn(userText)) return SMOKE_BANNER;
  return null;
}
