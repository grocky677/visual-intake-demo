import type { Mode } from './types';

const GENERIC = /^(?:customer photo|photo|frame|keyframe|snapshot|image|walkthrough)(?:\s*\d+)?$/i;

const SEQUENCES: Record<string, string[]> = {
  hvac: [
    'Furnace / unit overview',
    'Model / serial sticker',
    'Close-up of the issue',
    'Thermostat or error code',
    'Wide shot of the unit',
  ],
  'auto-body': [
    'Wide vehicle angle',
    'Damage close-up',
    'Adjacent panel or gap',
    'VIN on the door jamb',
    'Model / serial sticker',
  ],
  plumbing: ['Fixture overview', 'Leak close-up', 'Shutoff valve', 'Model / serial sticker'],
  roofing: ['Roof overview', 'Missing material', 'Interior stain', 'Model / serial sticker'],
  electrical: ['Device overview', 'Outlet or switch', 'Breaker door', 'Model / serial sticker'],
  'appliance-repair': ['Appliance overview', 'Model / serial sticker', 'Error code', 'Close-up of the issue'],
  fence: ['Fence line', 'Corner', 'Gate location', 'Slope or grade', 'Existing fence', 'Obstacle', 'Ground and soil', 'House tie-in'],
};

export const FRAME_CAP = 12;

export function sequenceFor(mode: string): string[] {
  return SEQUENCES[mode] || SEQUENCES.hvac;
}

export function isGenericFrameLabel(label: string): boolean {
  return GENERIC.test(label.trim());
}

/** Next meaningful label for a manual shutter press. Never "Customer photo". */
export function nextCaptureLabel(mode: string, existing: string[]): string {
  const used = new Set(existing.map((label) => label.trim().toLowerCase()));
  const open = sequenceFor(mode).find((label) => !used.has(label.toLowerCase()));
  if (open) return open;
  const extra = existing.length + 1;
  return `Additional angle ${extra}`;
}

export type FrameDraft = {
  label: string;
  token?: string;
  timestampSec?: number;
  score?: number;
};

function hashToken(token: string): string {
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(token.length / 4000));
  for (let i = 0; i < token.length; i += step) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= token.length;
  return (hash >>> 0).toString(16);
}

/**
 * Drops duplicate frames, caps the set, and replaces generic labels
 * ("Customer photo", "Keyframe") with trade-specific names.
 */
export function prepareFrames<T extends FrameDraft>(mode: string, frames: T[]): T[] {
  const ranked = frames.map((frame, index) => ({ frame, index }));
  const seen = new Set<string>();
  const unique: typeof ranked = [];
  for (const item of ranked) {
    const token = item.frame.token?.trim() || '';
    if (token) {
      const hash = hashToken(token);
      if (seen.has(hash)) {
        const previous = unique.find((row) => row.frame.token && hashToken(row.frame.token) === hash);
        if (previous && (item.frame.score ?? 0) > (previous.frame.score ?? 0)) previous.frame = item.frame;
        continue;
      }
      seen.add(hash);
    }
    unique.push({ ...item });
  }
  unique.sort((a, b) => {
    const aGeneric = isGenericFrameLabel(a.frame.label) ? 1 : 0;
    const bGeneric = isGenericFrameLabel(b.frame.label) ? 1 : 0;
    if (aGeneric !== bGeneric) return aGeneric - bGeneric;
    const score = (b.frame.score ?? 0) - (a.frame.score ?? 0);
    if (score !== 0) return score;
    return a.index - b.index;
  });
  const chosen = unique.slice(0, FRAME_CAP);
  chosen.sort((a, b) => a.index - b.index);
  const sequence = sequenceFor(mode);
  const used = new Set<string>();
  return chosen.map((item, order) => {
    const current = item.frame.label.trim();
    let label = !isGenericFrameLabel(current) && !used.has(current.toLowerCase()) ? current : '';
    if (!label) {
      label = sequence.find((name) => !used.has(name.toLowerCase())) || `Additional angle ${order + 1}`;
    }
    used.add(label.toLowerCase());
    const timestamp = Number.isFinite(item.frame.timestampSec) ? Math.max(0, Math.round(item.frame.timestampSec as number)) : order * 4;
    return { ...item.frame, label, timestampSec: timestamp };
  });
}

export function relabelGenericFrames(mode: Mode | string, labels: string[]): string[] {
  return prepareFrames(mode, labels.map((label) => ({ label }))).map((frame) => frame.label);
}
