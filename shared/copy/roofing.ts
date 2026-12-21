import { PRACTICE_CLOSE } from '../callFlow';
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
  problemLabel: "What's going on with the roof?",
  problemPlaceholder: 'For example: leaking into the bedroom after the storm, shingles missing',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    {
      id: 'symptom',
      label: 'What do you need',
      kind: 'choice',
      options: ['Leak', 'Missing or damaged shingles', 'Storm damage', 'Full replacement', 'Inspection', 'Not sure'],
      required: true,
    },
    {
      id: 'material',
      label: 'Roof type',
      kind: 'choice',
      options: ['Asphalt shingles', 'Metal', 'Tile', 'Flat / low slope', 'Not sure'],
    },
    { id: 'age', label: 'About how old is the roof', kind: 'text', placeholder: 'For example: about 15 years' },
    { id: 'stories', label: 'How many stories is the home', kind: 'choice', options: ['1 story', '2 stories', '3 or more', 'Not sure'] },
    {
      id: 'timing',
      label: 'When do you want this done',
      kind: 'choice',
      options: ['As soon as possible', 'Within a few weeks', 'Within a few months', 'Just looking for options'],
    },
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
    {
      id: 'close',
      label: 'Closing',
      caption: PRACTICE_CLOSE,
    },
  ];
}

export function safetyBanner(userText: string): string | null {
  if (activeBurn(userText)) return SMOKE_BANNER;
  return null;
}
