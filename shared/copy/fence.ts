import { PRACTICE_CLOSE } from '../callFlow';
import type { IntakeConfig } from '../intake';
import { activeBurn, gasMention, SMOKE_BANNER } from '../safetySignals';

export const niche = 'fences and gates';
export const greetingFirst = 'point your camera at the nearest fence corner and hold still';
export const helper = 'Point your camera along the fence line.';
export const standaloneHeadline = 'Jet Fence & Gate';
export const callBanner = '';

export const safety =
  'Visual estimate only. Stay on the ground, do not dig, and stay clear of utility boxes and downed lines. This call will not walk you through setting posts.';

const shotList = [
  'Point your camera at the full fence line, corner to corner',
  'Point your camera at each corner',
  'Point your camera at the gate locations',
  'Point your camera at any slope or grade change',
  'Point your camera at the existing fence or posts to remove',
  'Point your camera at obstacles such as trees, sheds, AC units, or utility boxes',
  'Point your camera at the ground and soil',
  'Point your camera at the house or garage tie-in',
];

export const mode = {
  id: 'fence' as const,
  label: 'Fence & Gate Pros',
  short: 'Fence',
  businessModel: 'Fence & Gate Pros',
  headline: 'Walk the fence line.',
  path: '/call/fence',
  summary: 'A ground-level walk of the fence line, gates, and grade so the crew can price the run.',
  shots: shotList,
  safety,
};

export const clientMode = {
  id: mode.id,
  label: 'Jet Fence & Gate',
  short: mode.short,
  headline: mode.headline,
  path: mode.path,
  summary: mode.summary,
  shots: mode.shots,
  safety: mode.safety,
};

export const intake: IntakeConfig = {
  problemLabel: 'What fence do you want, and why?',
  problemPlaceholder: 'For example: 6 ft wood privacy for the dogs, along the back and one side',
  durationLabel: 'When do you want this done?',
  durationOptions: ['As soon as you can', 'This month', 'This season', 'Just pricing it'],
  fields: [
    {
      id: 'material',
      label: 'Fence material',
      kind: 'choice',
      options: ['Wood privacy', 'Vinyl', 'Chain link', 'Aluminum / ornamental', 'Split rail', 'Composite'],
      required: true,
    },
    {
      id: 'height',
      label: 'Height',
      kind: 'choice',
      options: ['4 ft', '5 ft', '6 ft'],
      required: true,
    },
    {
      id: 'run',
      label: 'How big is the run',
      kind: 'text',
      placeholder: 'Linear feet, or the yard size such as 40 x 60',
      required: true,
    },
    {
      id: 'gates',
      label: 'Gates',
      kind: 'choice',
      options: ['Not sure yet', 'No gate', '1 walk gate', '2 walk gates', 'Double drive gate', 'Walk gate and a double drive'],
    },
    {
      id: 'removal',
      label: 'Old fence to remove',
      kind: 'choice',
      options: ['No', 'Yes, remove the old fence'],
    },
    {
      id: 'slope',
      label: 'Slope or grade',
      kind: 'choice',
      options: ['Mostly flat', 'Some slope', 'Steep grade'],
    },
    {
      id: 'ground',
      label: 'Ground',
      kind: 'choice',
      options: ['Ordinary soil', 'Rocky or roots'],
    },
    {
      id: 'rules',
      label: 'HOA, permit, or survey',
      kind: 'choice',
      options: ['Not sure', 'HOA or permit', 'Need a survey', 'Permit and a survey'],
    },
  ],
};

export const shots = [
  { label: shotList[0], pattern: /fence line|corner to corner|overview/i },
  { label: shotList[1], pattern: /corner/i },
  { label: shotList[2], pattern: /gate/i },
  { label: shotList[3], pattern: /slope|grade/i },
  { label: shotList[4], pattern: /existing|remove|old fence|posts/i },
  { label: shotList[5], pattern: /obstacle|tree|shed|utility/i },
  { label: shotList[6], pattern: /ground|soil/i },
  { label: shotList[7], pattern: /tie-in|house|garage/i },
];

export function practice(name: string) {
  const shop = name.trim();
  const brand = shop && shop !== 'Jet Fence & Gate' ? `Jet Fence & Gate, here for ${shop}` : 'Jet Fence & Gate';
  return [
    {
      id: 'line',
      label: 'Fence line',
      caption: `Hi, I'm the visual intake assistant for ${brand}. We'll walk the fence you want, one camera step at a time. This is a range, not a binding price, and I won't tell you how to set posts. Point your camera at the nearest corner and hold still.`,
    },
    {
      id: 'corners',
      label: 'Corners',
      caption: 'Point your camera at each corner, one at a time. Pause on the corner post or the spot where the new run will turn.',
    },
    {
      id: 'gates',
      label: 'Gates',
      caption: 'Point your camera at the gate locations. Tell me how many, and whether each one is a walk gate or a double drive gate.',
    },
    {
      id: 'grade',
      label: 'Grade',
      caption: 'Point your camera at any slope or grade change. A slow pan along the ground is enough. Stay off ladders.',
    },
    {
      id: 'old',
      label: 'Existing fence',
      caption: 'If an old fence or posts have to come out, point your camera at that run. If there is nothing to remove, say so and we will move on.',
    },
    {
      id: 'obstacles',
      label: 'Obstacles',
      caption: 'Point your camera at obstacles on the line: trees, sheds, AC units, and utility boxes. Do not dig, and stay clear of a downed line.',
    },
    {
      id: 'ground',
      label: 'Ground',
      caption: 'Point your camera at the ground and soil. I want to see whether it looks rocky or full of roots.',
    },
    {
      id: 'tie',
      label: 'Tie-in',
      caption: 'Point your camera at the house or garage tie-in, where the fence meets the building. That is the last step. The crew confirms feet and the property line on site.',
    },
    {
      id: 'close',
      label: 'Closing',
      caption: PRACTICE_CLOSE,
    },
  ];
}

export function safetyBanner(userText: string): string | null {
  if (gasMention(userText) || activeBurn(userText)) return SMOKE_BANNER;
  if (/\bdig\b|\bpost hole\b|\butility box\b/i.test(userText)) {
    return 'Stay on the ground and do not dig. Keep clear of utility boxes and marked lines. The crew sets the posts.';
  }
  return null;
}
