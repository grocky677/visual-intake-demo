import { missedShotLabels } from '../shared/crm';
import type { JobQuote } from '../shared/crm';
import type { VisualBrief } from '../shared/types';

/** Flags missing shots and price outliers before the owner gate. It does not change the totals. */
export function preApprovalNotes(brief: Pick<VisualBrief, 'mode' | 'snapshots'>, quote: JobQuote): string[] {
  const notes: string[] = [];
  const missed = missedShotLabels(
    brief.mode,
    brief.snapshots.map((shot) => shot.label),
  );
  if (missed.length) notes.push(`Missing shots: ${missed.join(', ')}.`);
  if (quote.priced.grandHighCents <= 0) notes.push('The high end of the range is zero.');
  if (quote.priced.grandHighCents > 1_500_000) notes.push('The high end is above the usual outlier band. Confirm the quantities.');
  if (quote.priced.grandLowCents > quote.priced.grandHighCents) notes.push('The low total is above the high total.');
  return notes;
}
