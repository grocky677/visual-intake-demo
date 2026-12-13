import type { IntakeConfig } from '../intake';
import { activeBurn, SMOKE_BANNER } from '../safetySignals';

export const niche = 'roofing';
export const greetingFirst = 'point your camera at the roof from the ground and stay off the roof';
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
  shots: [
    'Point your camera at the roof from the ground',
    'Point your camera at missing or lifted shingles',
    'Point your camera at flashing from the ground',
    'Point your camera at any ceiling stain',
  ],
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
  { label: 'Point your camera at the roof from the ground', pattern: /roof|overview|ground/i },
  { label: 'Point your camera at missing or lifted shingles', pattern: /shingle|missing|lifted|damage|close/i },
  { label: 'Point your camera at flashing from the ground', pattern: /flashing|vent|chimney/i },
  { label: 'Point your camera at any ceiling stain', pattern: /stain|ceiling|interior/i },
];

export function practice(name: string) {
  return [
    {
      id: 'ground',
      label: 'From the ground',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll look at the roof from the ground, one step at a time. Stay off the roof and off ladders. This is not a binding price. Point your camera at the roof from the ground and hold still.`,
    },
    {
      id: 'shingles',
      label: 'Shingles',
      caption: 'Point your camera at missing or lifted shingles. Stay on the ground. A slow pan along one slope is enough.',
    },
    {
      id: 'flashing',
      label: 'Flashing',
      caption: 'Point your camera at flashing, vents, or the chimney from the ground. Do not climb.',
    },
    {
      id: 'stain',
      label: 'Interior stain',
      caption: 'If water came inside, point your camera at the ceiling stain. If there is no stain, say so. That gives the crew a starting point.',
    },
  ];
}

export function safetyBanner(userText: string): string | null {
  if (activeBurn(userText)) return SMOKE_BANNER;
  return null;
}
