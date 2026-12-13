export const DEFAULT_BUSINESS_NAME = 'Northline Service Co.';

export function cleanBusinessName(input: string): string {
  const cleaned = input
    .replace(/[^\p{L}\p{N}&.,'’ -]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || DEFAULT_BUSINESS_NAME;
}

export function cleanPersonName(input: string): string {
  return input
    .replace(/[^\p{L}\p{N}&.,'’ -]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function cleanPhone(input: string): string {
  return input.replace(/[^0-9+().\-\s]/g, '').trim().slice(0, 32);
}

export function cleanAddress(input: string): string {
  return input.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
