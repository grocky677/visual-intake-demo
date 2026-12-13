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

/** Optional customer email. Empty when the value is missing or not an address. */
export function cleanEmail(input: string): string {
  const value = input.trim().toLowerCase().slice(0, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return '';
  return value;
}

export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
