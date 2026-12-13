import type { IntakeConfig } from '../intake';
import { activeBurn, SMOKE_BANNER } from '../safetySignals';

export const niche = 'roofing';
export const greetingFirst = 'point the camera at the problem and hold still';
export const helper = 'Stay on the ground.';
export const standaloneHeadline = 'Roofing';
export const callBanner = '';

export const safety =
  'Visual estimate only. Stay safely on the ground or indoors. Never climb onto the roof or a ladder for this call.';

export const mode = {
  id: 'roofing' as const,
  label: 'Roofing',
  short: 'Roofing',
  businessModel: 'Roofing',
  headline: 'Stay on the ground.',
  path: '/call/roofing',
  summary: 'Ground-level photos of the roof and any interior stain. Nobody climbs from this call.',
  shots: ['Ground-level roof overview', 'Close-up of missing material', 'Interior stain if any'],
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
  problemLabel: 'What do you see from the ground?',
  problemPlaceholder: 'For example: missing shingles after the storm, stain on the ceiling',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    { id: 'symptom', label: 'What is happening', kind: 'choice', options: ['Active leak', 'Missing shingles', 'Interior stain', 'Not sure'], required: true },
    { id: 'age', label: 'About how old is the roof', kind: 'text', placeholder: 'For example: about 15 years' },
  ],
};

export const shots = [
  { label: 'Ground-level roof overview', pattern: /wide|overview|roof/i },
  { label: 'Close-up of the damage', pattern: /close|damage|shingle|missing/i },
  { label: 'Interior stain if any', pattern: /interior|stain|ceiling/i },
];

export function practice(name: string) {
  return [
    {
      id: 'overview',
      label: 'Overview',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll film the roofing problem so a technician can prepare. This is not a binding price and not a repair lesson. Start with a wide, well-lit shot of the area.`,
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
