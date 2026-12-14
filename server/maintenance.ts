import { clearDashboardEstimates } from './dashboardEstimates';
import { logInfo, logWarn } from './log';
import { isConfiguredOwner } from './ownerRegistry';

/**
 * One-shot owner clean-up at boot, driven by SOFT_DELETE_LEADS_FOR_OWNERS (comma list of owner ids).
 * It soft-deletes (sets deletedAt) every active lead of those owners. Nothing is erased: rows and media stay.
 * Owners that currently have a configured login are skipped, so a live owner's desk can never be cleared by accident.
 * Unset the variable after the deploy that used it.
 */
export function runBootLeadCleanup(raw = process.env.SOFT_DELETE_LEADS_FOR_OWNERS || ''): Record<string, number> {
  const result: Record<string, number> = {};
  const ids = raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((id) => /^[a-z0-9-]{1,40}$/.test(id));
  for (const id of new Set(ids)) {
    if (isConfiguredOwner(id)) {
      logWarn(`boot lead clean-up skipped ${id}: that owner has a configured login`);
      continue;
    }
    result[id] = clearDashboardEstimates(id);
  }
  if (ids.length) logInfo(`boot lead clean-up done: ${JSON.stringify(result)}`);
  return result;
}
