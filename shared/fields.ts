import type { Mode } from './types';

export const HVAC_FIELDS = [
  ['brand', 'Brand'],
  ['model', 'Model'],
  ['serial', 'Serial'],
  ['equipmentType', 'Equipment'],
  ['issueType', 'Issue'],
  ['errorCode', 'Error code'],
  ['symptoms', 'What they reported'],
  ['leakOrIce', 'Water or ice'],
] as const;

export const AUTO_FIELDS = [
  ['make', 'Make'],
  ['model', 'Model'],
  ['year', 'Year'],
  ['color', 'Color'],
  ['vin', 'VIN'],
  ['affectedPanels', 'Panels'],
  ['damageTypes', 'Damage'],
  ['interiorNotes', 'Interior'],
] as const;

export function fieldList(mode: Mode): readonly (readonly [string, string])[] {
  return mode === 'hvac' ? HVAC_FIELDS : AUTO_FIELDS;
}

export function fieldKeys(mode: Mode): string[] {
  return fieldList(mode).map(([key]) => key);
}
