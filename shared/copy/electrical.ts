import type { IntakeConfig } from '../intake';
import { activeBurn, SMOKE_BANNER } from '../safetySignals';

export const niche = 'electrical';
export const greetingFirst = 'point the camera at the problem and hold still';
export const helper = 'Show us the device. Leave the panel closed.';
export const standaloneHeadline = 'Electrical';
export const callBanner = '';

export const safety =
  'Visual estimate only. Never open a live breaker panel cover or touch exposed wiring. If you smell burning or see sparks, shut off power if it is safe and call emergency services.';

export const mode = {
  id: 'electrical' as const,
  label: 'Electrical',
  short: 'Electrical',
  businessModel: 'Electrical',
  headline: 'Show the device. Leave the panel closed.',
  path: '/call/electrical',
  summary: 'The dead outlet or device, from a safe distance. The panel stays closed.',
  shots: ['Wide shot of the area', 'The device or outlet', 'Breaker door from a safe distance'],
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
  problemLabel: "What's not working, from a safe distance?",
  problemPlaceholder: 'For example: two outlets in the kitchen are dead',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    { id: 'device', label: 'What is affected', kind: 'choice', options: ['Outlet', 'Switch', 'Light', 'Breaker', 'Not sure'], required: true },
    { id: 'burning', label: 'Any burning smell or sparks right now?', kind: 'choice', options: ['No', 'Yes — I left the area', 'Not sure'], required: true },
  ],
};

export const shots = [
  { label: 'Wide shot of the area', pattern: /wide|panel|room|area/i },
  { label: 'The device or outlet', pattern: /outlet|switch|device|fixture/i },
  { label: 'Breaker label if it is safe to photograph the door', pattern: /breaker|panel|label/i },
];

export function practice(name: string) {
  return [
    {
      id: 'overview',
      label: 'Overview',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll film the electrical problem so a technician can prepare. This is not a binding price and not a repair lesson. Start with a wide, well-lit shot of the area.`,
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
