import { randomUUID } from 'node:crypto';
import { cleanPersonName } from '../shared/clean';
import { isStage, STAGE_LABEL, type ActivityEvent, type CrmStage, type JobQuote } from '../shared/crm';
import { priceQuote, rateCardFor, type LineKind, type QuoteLineInput } from '../shared/pricing';
import type { BriefStatus, VisualBrief } from '../shared/types';
import { analyzeJob } from './analyze';
import { spendView, type SpendView } from './spend';
import { getBrief, getBusinessName, listBriefs, writeJob } from './store';

const LEGACY: Record<CrmStage, BriefStatus> = {
  new_call: 'new',
  estimating: 'reviewed',
  pending_approval: 'reviewed',
  estimate_approved: 'quoted',
  sent: 'quoted',
  accepted: 'booked',
  scheduled: 'booked',
  completed: 'booked',
  declined: 'reviewed',
};

const CUSTOMER_STAGES = new Set<CrmStage>(['sent', 'accepted', 'scheduled', 'completed']);

export function freshActivity(at: number): ActivityEvent[] {
  return [{ id: randomUUID(), at, actor: 'System', kind: 'created', message: 'Call saved from the visual intake.' }];
}

function withEvent(brief: VisualBrief, event: Omit<ActivityEvent, 'id'>): ActivityEvent[] {
  return [...brief.activity, { ...event, id: randomUUID() }];
}

export async function ensureQuote(id: string, force = false): Promise<VisualBrief | null> {
  const brief = getBrief(id);
  if (!brief) return null;
  if (brief.quote && !force) return brief;
  const analysis = await analyzeJob(brief, getBusinessName());
  const card = rateCardFor(brief.mode);
  const now = Date.now();
  const priced = priceQuote(analysis.lines, card, {
    taxRateBps: analysis.taxRateBps,
    creditDiagnosticFee: analysis.creditDiagnosticFee,
  });
  const quote: JobQuote = {
    id: brief.quote?.id || randomUUID(),
    createdAt: brief.quote?.createdAt || now,
    updatedAt: now,
    source: analysis.source,
    model: analysis.model,
    approvalStatus: 'pending',
    approverName: '',
    approvedAt: null,
    rejectedAt: null,
    rejectionReason: '',
    creditDiagnosticFee: analysis.creditDiagnosticFee,
    taxRateBps: analysis.taxRateBps,
    scope: analysis.scope,
    customer: analysis.customer,
    lines: priced.lines,
    priced,
  };
  const message =
    analysis.source === 'openai'
      ? `Estimate drafted with ${analysis.model}. Waiting on boss approval. Totals were calculated in the pricing engine.`
      : 'Estimate drafted from the trade rate card. Waiting on boss approval.';
  return writeJob(id, {
    quote,
    stage: 'pending_approval',
    status: LEGACY.pending_approval,
    activity: withEvent(brief, { at: now, actor: 'Quoting', kind: 'quote', message }),
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function parseLines(value: unknown): QuoteLineInput[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 24) return null;
  const lines: QuoteLineInput[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) return null;
    if (typeof record.code !== 'string' || typeof record.description !== 'string') return null;
    const kind = record.kind;
    if (kind !== 'diagnostic' && kind !== 'labor' && kind !== 'part' && kind !== 'fee') return null;
    const qty = typeof record.qtyHundredths === 'number' ? record.qtyHundredths : Number(record.qtyHundredths);
    if (!Number.isFinite(qty)) return null;
    const unitLow = typeof record.unitLowCents === 'number' ? record.unitLowCents : undefined;
    const unitHigh = typeof record.unitHighCents === 'number' ? record.unitHighCents : undefined;
    lines.push({
      id: typeof record.id === 'string' && record.id ? record.id.slice(0, 40) : `line-${lines.length + 1}`,
      code: record.code,
      description: record.description,
      kind: kind as LineKind,
      scenario: record.scenario === 'contingent' ? 'contingent' : 'base',
      qtyHundredths: qty,
      taxable: Boolean(record.taxable),
      creditsTowardRepair: Boolean(record.creditsTowardRepair),
      notes: typeof record.notes === 'string' ? record.notes : '',
      priceSource: record.priceSource === 'override' ? 'override' : 'card',
      unitLowCents: unitLow,
      unitHighCents: unitHigh,
    });
  }
  return lines;
}

export type JobResult = { ok: true; brief: VisualBrief } | { ok: false; status: number; error: string };

export function editEstimate(id: string, body: unknown): JobResult {
  const brief = getBrief(id);
  if (!brief?.quote) return { ok: false, status: 409, error: 'Generate an estimate before editing it.' };
  const record = asRecord(body);
  const lines = parseLines(record?.lineItems);
  if (!lines) return { ok: false, status: 400, error: 'Line items need a code, description, and quantity.' };
  const card = rateCardFor(brief.mode);
  const taxRateBps = typeof record?.taxRateBps === 'number' ? record.taxRateBps : brief.quote.taxRateBps;
  const creditDiagnosticFee = typeof record?.creditDiagnosticFee === 'boolean' ? record.creditDiagnosticFee : brief.quote.creditDiagnosticFee;
  const priced = priceQuote(lines, card, { taxRateBps, creditDiagnosticFee });
  const now = Date.now();
  const quote: JobQuote = {
    ...brief.quote,
    lines: priced.lines,
    priced,
    taxRateBps: priced.taxRateBps,
    creditDiagnosticFee: priced.creditDiagnosticFee,
    approvalStatus: 'pending',
    approverName: '',
    approvedAt: null,
    rejectedAt: null,
    rejectionReason: brief.quote.approvalStatus === 'rejected' ? brief.quote.rejectionReason : '',
    updatedAt: now,
  };
  const saved = writeJob(id, {
    quote,
    stage: 'pending_approval',
    status: LEGACY.pending_approval,
    activity: withEvent(brief, {
      at: now,
      actor: 'Lead tech',
      kind: 'edit',
      message: 'Line items edited. Totals were recalculated and the estimate returned to boss approval.',
    }),
  });
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  return { ok: true, brief: saved };
}

export function decideApproval(id: string, body: unknown): JobResult {
  const brief = getBrief(id);
  if (!brief?.quote) return { ok: false, status: 409, error: 'There is no estimate to approve.' };
  const record = asRecord(body);
  const action = record?.action;
  const approverName = cleanPersonName(typeof record?.approverName === 'string' ? record.approverName : '');
  if (!approverName) return { ok: false, status: 400, error: 'Enter the approver’s name.' };
  const now = Date.now();
  if (action === 'approve') {
    const quote: JobQuote = {
      ...brief.quote,
      approvalStatus: 'approved',
      approverName,
      approvedAt: now,
      rejectedAt: null,
      rejectionReason: '',
      updatedAt: now,
    };
    const saved = writeJob(id, {
      quote,
      stage: 'estimate_approved',
      status: LEGACY.estimate_approved,
      activity: withEvent(brief, { at: now, actor: approverName, kind: 'approved', message: `Estimate approved by ${approverName}.` }),
    });
    if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
    return { ok: true, brief: saved };
  }
  if (action === 'reject') {
    const reason = typeof record?.reason === 'string' ? record.reason.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    if (!reason) return { ok: false, status: 400, error: 'A rejection needs a reason.' };
    const quote: JobQuote = {
      ...brief.quote,
      approvalStatus: 'rejected',
      approverName,
      rejectedAt: now,
      rejectionReason: reason,
      updatedAt: now,
    };
    const saved = writeJob(id, {
      quote,
      stage: 'estimating',
      status: LEGACY.estimating,
      activity: withEvent(brief, { at: now, actor: approverName, kind: 'rejected', message: `Revision requested by ${approverName}: ${reason}` }),
    });
    if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
    return { ok: true, brief: saved };
  }
  return { ok: false, status: 400, error: 'Choose approve or reject.' };
}

export function updateCrm(id: string, body: unknown): JobResult {
  const brief = getBrief(id);
  if (!brief) return { ok: false, status: 404, error: 'Brief not found.' };
  const record = asRecord(body);
  if (!record) return { ok: false, status: 400, error: 'Missing job details.' };
  const now = Date.now();
  let activity = brief.activity;
  const patch: Parameters<typeof writeJob>[1] = {};
  if (record.stage !== undefined) {
    if (!isStage(record.stage)) return { ok: false, status: 400, error: 'Unknown stage.' };
    if (CUSTOMER_STAGES.has(record.stage) && brief.quote?.approvalStatus !== 'approved') {
      return { ok: false, status: 409, error: 'Approve the estimate before it is sent to the customer.' };
    }
    patch.stage = record.stage;
    patch.status = LEGACY[record.stage];
    if (record.stage !== brief.stage) {
      const kind = record.stage === 'sent' ? 'sent' : record.stage === 'accepted' ? 'accepted' : 'stage';
      activity = withEvent({ ...brief, activity }, {
        at: now,
        actor: 'Lead tech',
        kind,
        message: `Stage set to ${STAGE_LABEL[record.stage]}.`,
      });
    }
  }
  if (typeof record.address === 'string') patch.address = record.address.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (typeof record.assignedTech === 'string') patch.assignedTech = cleanPersonName(record.assignedTech).slice(0, 80);
  if (record.scheduledAt === null) patch.scheduledAt = null;
  if (typeof record.scheduledAt === 'number' && Number.isFinite(record.scheduledAt)) patch.scheduledAt = record.scheduledAt;
  if (typeof record.internalNotes === 'string' && record.internalNotes !== brief.internalNotes) {
    patch.internalNotes = record.internalNotes.replace(/\u0000/g, '').slice(0, 4000);
    activity = withEvent({ ...brief, activity }, { at: now, actor: 'Lead tech', kind: 'note', message: 'Internal notes updated.' });
  }
  patch.activity = activity;
  const saved = writeJob(id, patch);
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  return { ok: true, brief: saved };
}

export function addNote(id: string, body: unknown): JobResult {
  const brief = getBrief(id);
  if (!brief) return { ok: false, status: 404, error: 'Brief not found.' };
  const record = asRecord(body);
  const text = typeof record?.text === 'string' ? record.text.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  if (!text) return { ok: false, status: 400, error: 'Write a note first.' };
  const actor = cleanPersonName(typeof record?.actor === 'string' ? record.actor : '') || 'Lead tech';
  const saved = writeJob(id, {
    activity: withEvent(brief, { at: Date.now(), actor, kind: 'note', message: text }),
  });
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  return { ok: true, brief: saved };
}

export type CrmSummary = {
  total: number;
  pendingApprovals: number;
  pipelineLowCents: number;
  pipelineHighCents: number;
  wonLowCents: number;
  wonHighCents: number;
  wonCount: number;
  conversionRate: number;
  spend: SpendView;
};

export function crmSummary(): CrmSummary {
  const jobs = listBriefs({});
  const pipeline = new Set<CrmStage>(['estimate_approved', 'sent']);
  const won = new Set<CrmStage>(['accepted', 'scheduled', 'completed']);
  let pendingApprovals = 0;
  let pipelineLowCents = 0;
  let pipelineHighCents = 0;
  let wonLowCents = 0;
  let wonHighCents = 0;
  let wonCount = 0;
  for (const job of jobs) {
    if (job.stage === 'pending_approval' && job.quote?.approvalStatus === 'pending') pendingApprovals += 1;
    if (pipeline.has(job.stage) && job.quote) {
      pipelineLowCents += job.quote.priced.grandLowCents;
      pipelineHighCents += job.quote.priced.grandHighCents;
    }
    if (won.has(job.stage)) {
      wonCount += 1;
      if (job.quote) {
        wonLowCents += job.quote.priced.grandLowCents;
        wonHighCents += job.quote.priced.grandHighCents;
      }
    }
  }
  return {
    total: jobs.length,
    pendingApprovals,
    pipelineLowCents,
    pipelineHighCents,
    wonLowCents,
    wonHighCents,
    wonCount,
    conversionRate: jobs.length ? wonCount / jobs.length : 0,
    spend: spendView(),
  };
}
