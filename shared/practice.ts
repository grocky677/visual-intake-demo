import { cleanBusinessName } from './clean';
import { practice as appliancePractice } from './copy/appliance';
import { practice as autoPractice } from './copy/autoBody';
import { practice as electricalPractice } from './copy/electrical';
import { practice as fencePractice } from './copy/fence';
import { practice as hvacPractice } from './copy/hvac';
import { practice as plumbingPractice } from './copy/plumbing';
import { practice as roofingPractice } from './copy/roofing';
import type { Mode } from './types';

export type PracticeStep = {
  id: string;
  label: string;
  caption: string;
};

export function practiceSteps(mode: Mode, businessName: string): PracticeStep[] {
  const name = cleanBusinessName(businessName);
  if (mode === 'hvac') return hvacPractice(name);
  if (mode === 'plumbing') return plumbingPractice(name);
  if (mode === 'roofing') return roofingPractice(name);
  if (mode === 'electrical') return electricalPractice(name);
  if (mode === 'appliance-repair') return appliancePractice(name);
  if (mode === 'fence') return fencePractice(name);
  return autoPractice(name);
}
