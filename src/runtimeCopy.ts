import { missedShotLabels, requiredShots } from '../shared/crm';
import { greetingInstructions, resumeGreetingInstructions } from '../shared/prompts';
import { INTAKE, missingIntake } from '../shared/intake';
import { MODES, businessModelLabel, preCallHelper } from '../shared/modes';
import { practiceSteps } from '../shared/practice';
import { safetyBanner } from '../shared/triage';
import { tradeHeadline } from '../shared/tradeSite';
import type { Mode } from '../shared/types';
import { callBanner as applianceBanner } from '../shared/copy/appliance';
import { callBanner as autoBanner } from '../shared/copy/autoBody';
import { callBanner as electricalBanner } from '../shared/copy/electrical';
import { callBanner as fenceBanner } from '../shared/copy/fence';
import { callBanner as hvacBanner } from '../shared/copy/hvac';
import { callBanner as plumbingBanner } from '../shared/copy/plumbing';
import { callBanner as roofingBanner } from '../shared/copy/roofing';

const BANNERS: Record<Mode, string> = {
  hvac: hvacBanner,
  plumbing: plumbingBanner,
  roofing: roofingBanner,
  electrical: electricalBanner,
  'appliance-repair': applianceBanner,
  'auto-body': autoBanner,
  fence: fenceBanner,
};

export {
  MODES,
  INTAKE,
  preCallHelper,
  businessModelLabel,
  tradeHeadline,
  practiceSteps,
  requiredShots,
  missedShotLabels,
  greetingInstructions,
  resumeGreetingInstructions,
  safetyBanner,
  missingIntake,
};

export function callBanner(mode: Mode): string {
  return BANNERS[mode];
}

export { hvacNeedsAtticFlow, looksLikeCallComplete, atticNudge, furnaceLocation } from '../shared/callFlow';
