import type { IntakeConfig } from '../intake';
import { activeBurn, gasMention, SMOKE_BANNER } from '../safetySignals';

export const niche = 'auto body and detailing';
export const greetingFirst = 'start a slow walkaround from the front driver-side corner of the car';
export const helper = 'Show us the damage.';
export const standaloneHeadline = 'Auto Body & Detailing';
export const callBanner = '';

export const safety =
  'Visual estimate only. Stay parked in a safe, well-lit spot. Final pricing may adjust after an in-shop teardown for hidden structural damage.';

export const mode = {
  id: 'auto-body' as const,
  label: 'Auto Body & Detailing',
  short: 'Auto body',
  businessModel: 'Auto Body & Collision',
  headline: 'Walk the damage.',
  path: '/call/auto-body',
  summary: 'A lit walkaround, close-ups of the damage, and the VIN — estimate prep, not a final number.',
  shots: ['Wide vehicle angle', 'Close-up of the damage', 'Adjacent panel or gap', 'VIN on the door jamb'],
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
  problemLabel: "What's damaged, and what do you need fixed?",
  problemPlaceholder: 'For example: rear bumper dent and a cracked taillight',
  durationOptions: ['Just started today', 'A few days', '1–2 weeks', 'Over a month'],
  fields: [
    { id: 'vehicle', label: 'Vehicle (year, make, model)', kind: 'text', placeholder: 'For example: 2019 Toyota Camry', required: true },
    { id: 'payment', label: 'Paying with', kind: 'choice', options: ['Insurance', 'Out of pocket', 'Not sure yet'], required: true },
  ],
};

export const shots = [
  { label: 'Wide vehicle angle', pattern: /wide|walkaround|full vehicle|vehicle angle/i },
  { label: 'Close-up of the damage', pattern: /close|damage|dent|scratch|scrape|bumper|fender/i },
  { label: 'Adjacent panel or gap', pattern: /gap|adjacent/i },
  { label: 'VIN on the door jamb', pattern: /vin|jamb/i },
];

export function practice(name: string) {
  return [
    {
      id: 'corner',
      label: 'Front corner',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll do a well-lit walkaround so the shop can prep an estimate. This will not be a binding quote. Start at the front driver-side corner.`,
    },
    {
      id: 'walk',
      label: 'Walkaround',
      caption: 'Walk slowly around the whole vehicle at about waist height. Pause anywhere you see a dent, scratch, or paint damage.',
    },
    {
      id: 'closeup',
      label: 'Damage close-up',
      caption: 'Move in close on the worst panel. Give me a straight-on shot and one from the side so the depth of the damage shows.',
    },
    {
      id: 'interior',
      label: 'Interior',
      caption: 'If the interior is part of the job, show the seat, dash, or headliner. If this is exterior only, say so and we will move to the VIN.',
    },
    {
      id: 'vin',
      label: 'VIN sticker',
      caption: 'Open the driver door and show the VIN sticker on the door jamb. Hold steady so each character is readable.',
    },
    {
      id: 'close',
      label: 'Closing',
      caption: 'That is the walkaround. The shop will review these frames before any number is written. End the call and I will save the brief.',
    },
  ];
}

export function safetyBanner(userText: string): string | null {
  if (gasMention(userText)) return 'Step away from the vehicle. If you smell fuel, call emergency services. Do not try to repair a fuel leak.';
  if (activeBurn(userText)) return SMOKE_BANNER;
  return null;
}
