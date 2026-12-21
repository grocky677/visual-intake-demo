import { CATALOG_VERSION, mathAudit, priceQuote } from '../shared/pricing';
import { fenceJobFromAnswers, quoteFence } from '../shared/fenceQuote';
import { modeFromTradeLabel } from './cors';
import { analyzeJob } from './analyze';
import { findEstimate, updateEstimateRecord, type StoredEstimate } from './dashboardEstimates';
import { loadRateCard } from './pricebook';
import { DEMO_TENANT_ID } from '../shared/tenant';
import type { Mode, Urgency, VisualBrief } from '../shared/types';
import { logError } from './log';

function urgencyOf(value: string): Urgency {
  const key = value.trim().toLowerCase();
  if (key === 'emergency' || key === 'urgent') return key;
  return 'standard';
}

function transcriptLines(text: string): VisualBrief['transcript'] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => ({
      role: /^assistant:/i.test(line) ? 'assistant' as const : 'user' as const,
      text: line.replace(/^(assistant|homeowner):\s*/i, ''),
      at: index,
    }));
}

/** Build a quoting brief from a dashboard estimate so mock and live leads can be priced. */
export function briefFromEstimate(row: StoredEstimate): VisualBrief {
  const mode = (modeFromTradeLabel(row.trade) || 'hvac') as Mode;
  const transcript = transcriptLines(row.transcript || '');
  return {
    id: row.sessionId || row.id,
    mode,
    createdAt: Date.parse(row.createdAt) || Date.now(),
    customerName: row.customerName,
    customerPhone: row.customerPhone || row.phone,
    customerEmail: row.customerEmail || row.email,
    urgency: urgencyOf(row.urgency),
    status: 'new',
    headline: row.issueTitle,
    summary: row.issueSummary,
    fields: {
      equipment: row.equipment,
      run: `${row.issueSummary}\n${row.transcript}`,
      gates: row.transcript,
      removal: row.transcript,
      problem: row.issueSummary,
    },
    prepNotes: row.ownerNote,
    transcript,
    source: 'live',
    structuredBy: 'local',
    snapshots: [],
    hasRecording: Boolean(row.videoExt),
    recordingUrl: '',
    stage: 'pending_approval',
    address: row.address,
    assignedTech: '',
    scheduledAt: null,
    internalNotes: '',
    activity: [],
    quote: null,
    safetyAlerts: [],
  };
}

function dollars(cents: number): number {
  return Math.max(0, Math.round(cents / 100));
}

function hasRange(row: StoredEstimate): boolean {
  return typeof row.quoteLow === 'number' && row.quoteLow > 0 && typeof row.quoteHigh === 'number' && row.quoteHigh >= row.quoteLow;
}

function lineItemsFromPriced(priced: { lines: { description?: string; code?: string; notes?: string; kind?: string; scenario?: string; lowCents?: number; highCents?: number; creditsTowardRepair?: boolean }[]; creditDiagnosticFee?: boolean; creditLowCents?: number; taxLowCents?: number }): { lineItems: StoredEstimate['lineItems']; total: number } {
  const credited = Boolean(priced.creditDiagnosticFee) && (priced.creditLowCents ?? 0) > 0;
  const lines = priced.lines ?? [];
  const base = lines.filter((line) => line.scenario !== 'contingent');
  const paying = base.filter((line) => !(credited && line.creditsTowardRepair));
  const chosen = (paying.length ? paying : base).filter((line) => (line.lowCents || 0) > 0 || (line.highCents || 0) > 0);
  const lineItems = chosen.slice(0, 23).map((line, index) => ({
    id: `li_${index + 1}`,
    label: (line.description || line.code || 'Line').slice(0, 200),
    description: (line.notes || line.kind || '').slice(0, 500),
    price: Math.max(0, Math.round((line.lowCents || 0) / 100)),
  }));
  const tax = Math.max(0, Math.round((priced.taxLowCents || 0) / 100));
  if (tax > 0 && lineItems.length < 24) {
    lineItems.push({ id: `li_${lineItems.length + 1}`, label: 'Tax', description: 'Sales tax', price: tax });
  }
  return { lineItems, total: lineItems.reduce((sum, item) => sum + item.price, 0) };
}

/**
 * Fill a missing low–high range with the quoting agent.
 * Existing owner-edited ranges and posted line-item totals stay in place unless force is set.
 */
export async function ensureDashboardQuote(id: string, options?: { force?: boolean; businessName?: string }): Promise<StoredEstimate | null> {
  const row = findEstimate(id);
  if (!row) return null;
  if (!options?.force && hasRange(row)) return row;
  if (!options?.force && row.total > 0 && row.lineItems.length > 0 && row.quoteLow == null && row.quoteHigh == null) {
    return updateEstimateRecord(id, { quoteLow: row.total, quoteHigh: row.total }) || row;
  }
  try {
    const brief = briefFromEstimate(row);
    const analysis = await analyzeJob(brief, options?.businessName || row.businessName || 'Your service company');
    const card = await loadRateCard(DEMO_TENANT_ID, brief.mode);
    const priced = brief.mode === 'fence'
      ? quoteFence(fenceJobFromAnswers(brief.fields || {}), card)
      : priceQuote(analysis.lines, card, {
        taxRateBps: card.taxRateBps,
        creditDiagnosticFee: card.creditDiagnosticFee,
      });
    mathAudit(priced, Date.now(), card.catalogVersion || CATALOG_VERSION);
    const items = lineItemsFromPriced(priced);
    const quoteLow = dollars(priced.grandLowCents);
    const quoteHigh = Math.max(quoteLow, dollars(priced.grandHighCents));
    return updateEstimateRecord(id, {
      lineItems: items.lineItems,
      total: items.total || quoteLow,
      quoteLow,
      quoteHigh,
      scopeOfWork: analysis.scope.procedure?.length ? analysis.scope.procedure : row.scopeOfWork,
    }) || findEstimate(id) || row;
  } catch (error) {
    logError(error instanceof Error ? error.message : 'dashboard quote failed');
    return findEstimate(id) || row;
  }
}
