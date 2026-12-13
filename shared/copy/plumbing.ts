import type { IntakeConfig } from '../intake';
import { activeBurn, SMOKE_BANNER } from '../safetySignals';

export const niche = 'plumbing';
export const greetingFirst = 'point the camera at the problem and hold still';
export const helper = 'Show us the leak.';
export const standaloneHeadline = 'Plumbing';
export const callBanner = '';

export const safety =
  'Visual estimate only. This call will not walk you through opening pressurized pipes or gas water heater repairs. If there is active flooding, shut off the main water valve.';

export const mode = {
  id: 'plumbing' as const,
  label: 'Plumbing',
  short: 'Plumbing',
  businessModel: 'Plumbing',
  headline: 'Show the leak.',
  path: '/call/plumbing',
  summary: 'The fixture, the shutoff, and the leak — so the plumber arrives with the right parts.',
  shots: ['Wide shot of the fixture', 'Close-up of the leak', 'Shutoff valve', 'Brand or model sticker'],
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
  problemLabel: "What's leaking, clogged, or not working?",
  problemPlaceholder: 'For example: kitchen sink leaks under the cabinet',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    { id: 'fixture', label: 'What fixture', kind: 'choice', options: ['Sink', 'Toilet', 'Tub or shower', 'Water heater', 'Not sure'], required: true },
    { id: 'water', label: 'Is the water shut off?', kind: 'choice', options: ['Yes', 'No', 'Not sure'], required: true },
  ],
};

export const shots = [
  { label: 'Wide shot of the fixture', pattern: /wide|fixture|sink|toilet|under/i },
  { label: 'Close-up of the leak or issue', pattern: /close|leak|drip|issue|damage/i },
  { label: 'Shutoff valve', pattern: /shut|valve/i },
  { label: 'Brand or model sticker', pattern: /brand|model|sticker|label/i },
];

export function practice(name: string) {
  return [
    {
      id: 'overview',
      label: 'Overview',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll film the plumbing problem so a technician can prepare. This is not a binding price and not a repair lesson. Start with a wide, well-lit shot of the area.`,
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
