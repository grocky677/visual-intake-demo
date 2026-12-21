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
  ['age', 'Age'],
] as const;

export const AUTO_FIELDS = [
  ['make', 'Make'],
  ['model', 'Model'],
  ['year', 'Year'],
  ['age', 'Age'],
  ['color', 'Color'],
  ['vin', 'VIN'],
  ['affectedPanels', 'Panels'],
  ['damageTypes', 'Damage'],
  ['interiorNotes', 'Interior'],
] as const;

const GENERIC_FIELDS = [
  ['brand', 'Brand'],
  ['model', 'Model'],
  ['age', 'Age'],
  ['equipmentType', 'Equipment'],
  ['issueType', 'Issue'],
  ['symptoms', 'What they reported'],
] as const;

export function fieldList(mode: Mode): readonly (readonly [string, string])[] {
  if (mode === 'hvac') return HVAC_FIELDS;
  if (mode === 'auto-body') return AUTO_FIELDS;
  return GENERIC_FIELDS;
}

export function fieldKeys(mode: Mode): string[] {
  return fieldList(mode).map(([key]) => key);
}
