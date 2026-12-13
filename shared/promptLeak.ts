import { APPLIANCE_TERMS, AUTO_KEYTERMS, ELECTRICAL_TERMS, HVAC_KEYTERMS, PLUMBING_TERMS, ROOFING_TERMS } from './glossary';

/** Trade words the transcriber is allowed to hear. Longest phrases first so "quarter panel" wins over "panel". */
const TERMS = [...new Set([
  ...HVAC_KEYTERMS,
  ...AUTO_KEYTERMS,
  ...PLUMBING_TERMS,
  ...ROOFING_TERMS,
  ...ELECTRICAL_TERMS,
  ...APPLIANCE_TERMS,
  'bumper',
  'windshield',
  'door',
  'rocker',
])].sort((a, b) => b.length - a.length);

const FILLER = /^(?:and|or|the|a|an|of|to)$/i;

export type TermHit = { start: number; end: number; term: string };

function boundaryBefore(text: string, index: number): boolean {
  return index === 0 || !/[A-Za-z0-9]/.test(text[index - 1] || '');
}

function boundaryAfter(text: string, index: number): boolean {
  return index >= text.length || !/[A-Za-z0-9&]/.test(text[index] || '');
}

/** Non-overlapping glossary hits, left to right. */
export function findPromptTerms(text: string): TermHit[] {
  const lower = text.toLowerCase();
  const found: TermHit[] = [];
  let index = 0;
  while (index < text.length) {
    if (!boundaryBefore(text, index)) {
      index += 1;
      continue;
    }
    let matched = '';
    for (const term of TERMS) {
      if (lower.startsWith(term.toLowerCase(), index) && boundaryAfter(text, index + term.length)) {
        matched = term;
        break;
      }
    }
    if (!matched) {
      index += 1;
      continue;
    }
    found.push({ start: index, end: index + matched.length, term: matched });
    index += matched.length;
  }
  return found;
}

function gapIsListSeparator(gap: string): boolean {
  const words = gap.replace(/[,;./…:\-–—|&]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return words.every((word) => FILLER.test(word));
}

/**
 * Removes a leaked transcriber vocabulary list (four or more glossary terms
 * separated only by commas, ellipses, or filler words). Real sentences stay.
 */
export function stripPromptLeak(text: string): string {
  if (!text) return '';
  const hits = findPromptTerms(text);
  if (hits.length < 4) return text.replace(/\s+/g, ' ').trim();
  const remove: { start: number; end: number }[] = [];
  let chain: TermHit[] = [];
  const flush = () => {
    if (chain.length >= 4) remove.push({ start: chain[0].start, end: chain[chain.length - 1].end });
    chain = [];
  };
  for (const hit of hits) {
    if (!chain.length) {
      chain = [hit];
      continue;
    }
    const previous = chain[chain.length - 1];
    if (gapIsListSeparator(text.slice(previous.end, hit.start))) chain.push(hit);
    else {
      flush();
      chain = [hit];
    }
  }
  flush();
  if (!remove.length) return text.replace(/\s+/g, ' ').trim();
  let cursor = 0;
  let out = '';
  for (const span of remove) {
    out += text.slice(cursor, span.start);
    cursor = span.end;
  }
  out += text.slice(cursor);
  return out
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/^[,\s.;:]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countPromptTerms(text: string): number {
  return new Set(findPromptTerms(text).map((hit) => hit.term.toLowerCase())).size;
}
