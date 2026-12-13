const GAS_RE = /\b(smells?(?:\s+of)?\s+gas|gas smell|odor of gas|rotten egg|smell gas)\b/i;
const CO_RE = /\bcarbon monoxide\b|\bco alarm\b|\bco detector\b/i;
const BURN_RE = /\b(burning smell|smoke|smoking|sparking|sparks?|flames?)\b/i;
const NEGATED_BURN_RE = /\b(?:no|not|without|never)\b(?:\s+(?:any|visible|more|a))?\s+(?:smoke|smoking|sparks?|sparking|flames?|fire)(?:\s*(?:,|or|and|nor)\s*(?:no\s+)?(?:smoke|smoking|sparks?|sparking|flames?|fire))*/gi;
const ELECTRICAL_BURN_RE =
  /\b(?:burnt|burned|blown|blew|charred|scorched|melted|fried)\s+(?:out\s+)?(?:\w+\s+)?(?:fuse|wire|wires|wiring|board|transformer|plastic|connector)\b|\bfuse\b[^.!?\n]{0,24}\b(?:burnt|burned|blown|blew|charred|scorched)\b|\b(?:burnt|burned|burning)\s+(?:plastic\s+|electrical\s+|wire\s+)?(?:smell|odor)\b|\bsmell(?:ed|s)?\s+(?:of\s+|like\s+)?(?:something\s+)?(?:burnt|burning|burned)\b|\bscorch(?:ed|ing)?\b|\bburn marks?\b/i;

export const SMOKE_BANNER = 'If you see smoke, sparks, or flames, leave the area and call emergency services. Do not open panels or try a repair.';

export function gasMention(text: string): boolean {
  return GAS_RE.test(text);
}

export function coMention(text: string): boolean {
  return CO_RE.test(text);
}

/** Smoke, sparks, flames, or a burning smell that is happening, not one the caller said was absent. */
export function activeBurn(text: string): boolean {
  return BURN_RE.test(text.replace(NEGATED_BURN_RE, ' '));
}

export function electricalBurn(text: string): boolean {
  return ELECTRICAL_BURN_RE.test(text);
}
