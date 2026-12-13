import { cleanBusinessName } from './clean';
import { hvacCallPlan } from './hvacSurvey';
import type { Intake } from './intake';
import type { Mode } from './types';

export type PracticeStep = {
  id: string;
  label: string;
  caption: string;
};

export function practiceSteps(mode: Mode, businessName: string, intake?: Intake | null): PracticeStep[] {
  const name = cleanBusinessName(businessName);
  const plan = mode === 'hvac' ? hvacCallPlan(intake ?? null) : null;
  if (plan) {
    const steps: PracticeStep[] = [
      {
        id: 'open',
        label: plan.banner,
        caption: `Hi, I'm the visual intake assistant for ${name}. I already have your note: ${plan.problemLine}. This is not a price quote, and I won't guide any electrical, refrigerant, or gas repair. ${plan.opening}.`,
      },
    ];
    plan.shots.forEach((shot, index) => {
      steps.push({
        id: `shot-${index}`,
        label: shot.label,
        caption: plan.camera[index] || `Show me ${shot.label}. Hold still, and tap Photo when the view is clear.`,
      });
    });
    steps.push({
      id: 'close',
      label: 'Closing',
      caption: 'I have what the team needs for this problem. A technician will review the frames and follow up. I cannot give a binding price from the camera. End the call whenever you are ready.',
    });
    return steps;
  }
  if (mode === 'hvac') {
    return [
      {
        id: 'thermostat',
        label: 'Thermostat',
        caption: `Hi, I'm the visual dispatch assistant for ${name}. We'll film a short triage so the technician arrives prepared. This is not a price quote, and I won't guide any electrical, refrigerant, or gas repair. Please fill the frame with your thermostat screen.`,
      },
      {
        id: 'error',
        label: 'Error code',
        caption:
          'If you see an error code, hold steady on it. Tell me what the screen says, and whether the system is set to heat or cool.',
      },
      {
        id: 'indoor',
        label: 'Indoor unit',
        caption:
          'Next, show me the indoor furnace or air handler from the outside. Do not open any panels. A slow pan across the front is enough.',
      },
      {
        id: 'outdoor',
        label: 'Outdoor unit',
        caption:
          'If you can reach the outdoor unit safely, show the top and the sides. Stay off ladders and away from a spinning fan.',
      },
      {
        id: 'plate',
        label: 'Data plate',
        caption:
          'Find the model and serial plate, usually a sticker on the cabinet. Move close and hold still so the characters are readable.',
      },
      {
        id: 'leak',
        label: 'Leaks and ice',
        caption:
          'Last look: any water, ice, rust, or damage. Show me that spot if you see it. If you smell gas, leave the area and call your gas utility. Do not look for the leak yourself.',
      },
      {
        id: 'close',
        label: 'Closing',
        caption:
          'I have what dispatch needs. A technician will review these frames and follow up. I cannot give a binding price from the camera. End the call whenever you are ready.',
      },
    ];
  }

  if (mode !== 'auto-body') {
    const label = mode.replace('-', ' ');
    return [
      {
        id: 'overview',
        label: 'Overview',
        caption: `Hi, I'm the visual intake assistant for ${name}. We'll film the ${label} problem so a technician can prepare. This is not a binding price and not a repair lesson. Start with a wide, well-lit shot of the area.`,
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

  return [
    {
      id: 'corner',
      label: 'Front corner',
      caption: `Hi, I'm the visual intake assistant for ${name}. We'll do a well-lit walkaround so the shop can prep an estimate. This will not be a binding quote. Start at the front driver-side corner.`,
    },
    {
      id: 'walk',
      label: 'Walkaround',
      caption:
        'Walk slowly around the whole vehicle at about waist height. Pause anywhere you see a dent, scratch, or paint damage.',
    },
    {
      id: 'closeup',
      label: 'Damage close-up',
      caption:
        'Move in close on the worst panel. Give me a straight-on shot and one from the side so the depth of the damage shows.',
    },
    {
      id: 'interior',
      label: 'Interior',
      caption:
        'If the interior is part of the job, show the seat, dash, or headliner. If this is exterior only, say so and we will move to the VIN.',
    },
    {
      id: 'vin',
      label: 'VIN sticker',
      caption:
        'Open the driver door and show the VIN sticker on the door jamb. Hold steady so each character is readable.',
    },
    {
      id: 'close',
      label: 'Closing',
      caption:
        'That is the walkaround. The shop will review these frames before any number is written. End the call and I will save the brief.',
    },
  ];
}
