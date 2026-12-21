import { randomUUID } from 'node:crypto';
import { cleanPersonName } from '../shared/clean';
import { isStage, STAGE_LABEL, type ActivityEvent, type CrmStage, type JobQuote } from '../shared/crm';
import { groundLines } from '../shared/evidence';
import { CATALOG_VERSION, mathAudit, priceQuote, type LineKind, type QuoteLineInput } from '../shared/pricing';
import { DEMO_TENANT_ID } from '../shared/tenant';
import type { PublicQuote } from '../shared/publicQuote';
import { fenceJobFromAnswers, quoteFence } from '../shared/fenceQuote';
import { bookingSlots, slotAllowed } from '../shared/slots';
import type { BriefStatus, VisualBrief } from '../shared/types';
import { analyzeJob } from './analyze';
import { publishBriefEstimate } from './dashboardEstimates';
import { emitTenantEvent } from './hooks';
import { deliverQuote } from './notify';
import { loadRateCard } from './pricebook';
import { quotingBudgetOpen, spendView, type SpendView } from './spend';
import { enqueueQuoteJob, getBrief, getBriefByToken, getBusinessName, listBriefs, recordAudit, recordQuoteAudit, writeJob } from './store';
import { peekTenant } from './tenants';
import { preApprovalNotes } from './validate';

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

async function rememberQuote(id: string, event: string, quote: JobQuote, tenantId = DEMO_TENANT_ID): Promise<void> {
  await recordQuoteAudit({
    tenantId,
    briefId: id,
    event,
    catalogVersion: quote.catalogVersion || quote.mathAudit?.catalogVersion || CATALOG_VERSION,
    inputs: quote.mathAudit?.lines ?? quote.lines,
    outputs: {
      grandLowCents: quote.priced.grandLowCents,
      grandHighCents: quote.priced.grandHighCents,
      taxLowCents: quote.priced.taxLowCents,
      taxHighCents: quote.priced.taxHighCents,
      subtotalLowCents: quote.priced.subtotalLowCents,
      subtotalHighCents: quote.priced.subtotalHighCents,
      approvedAt: quote.approvedAt,
      approverName: quote.approverName,
    },
  });
}

function tenantName(tenantId: string): string {
  return peekTenant(tenantId)?.name || '';
}

export async function ensureQuote(id: string, force = false, tenantId = DEMO_TENANT_ID, ownerId?: string): Promise<VisualBrief | null> {
  const brief = await getBrief(id, tenantId);
  if (!brief) return null;
  if (brief.quote && !force) return brief;
  const business = tenantName(tenantId) || (await getBusinessName());
  const analysis = await analyzeJob(brief, business);
  const card = await loadRateCard(tenantId, brief.mode);
  const now = Date.now();
  const priced = brief.mode === 'fence'
    ? quoteFence(fenceJobFromAnswers(brief.fields || {}), card)
    : priceQuote(analysis.lines, card, {
      taxRateBps: card.taxRateBps,
      creditDiagnosticFee: card.creditDiagnosticFee,
    });
  const catalogVersion = card.catalogVersion || CATALOG_VERSION;
  const audit = mathAudit(priced, now, catalogVersion);
  const max = card.maxQuoteCents ?? 0;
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
    creditDiagnosticFee: card.creditDiagnosticFee,
    taxRateBps: card.taxRateBps,
    scope: analysis.scope,
    customer: analysis.customer,
    lines: priced.lines,
    priced,
    catalogVersion,
    mathAudit: audit,
    overMax: max > 0 && priced.grandHighCents > max,
    evidence: groundLines(brief, priced.lines.map((line) => line.code)),
  };
  const qa = preApprovalNotes(brief, quote);
  const message =
    analysis.source === 'openai'
      ? `Estimate drafted with ${analysis.model}. Waiting on boss approval. Totals were calculated in the pricing engine.`
      : 'Estimate drafted from the trade rate card. Waiting on boss approval.';
  const activity = withEvent(brief, { at: now, actor: 'Quoting', kind: 'quote', message });
  if (qa.length) {
    activity.push({ id: randomUUID(), at: now, actor: 'QA', kind: 'note', message: qa.join(' ') });
  }
  const saved = await writeJob(id, {
    quote,
    stage: 'pending_approval',
    status: LEGACY.pending_approval,
    activity,
  }, tenantId);
  if (saved) await rememberQuote(id, 'draft', quote, tenantId);
  if (saved) void emitTenantEvent(tenantId, 'quote.pending', { briefId: id, catalogVersion: quote.catalogVersion });
  if (analysis.source !== 'openai' && process.env.OPENAI_API_KEY?.trim() && (await quotingBudgetOpen(new Date(), tenantId))) {
    await enqueueQuoteJob(id, 'deterministic fallback queued for retry', tenantId);
    await recordAudit({ briefId: id, kind: 'quote_retry', message: 'Queued a quoting retry after the deterministic fallback.', tenantId });
  }
  if (saved) publishBriefEstimate(saved, ownerId);
  return saved;
}

export async function retryOpenAiQuote(id: string, tenantId = DEMO_TENANT_ID): Promise<boolean> {
  const brief = await getBrief(id, tenantId);
  if (!brief?.quote) return false;
  if (brief.quote.source === 'openai' || brief.quote.approvalStatus === 'approved') return true;
  const next = await ensureQuote(id, true, tenantId);
  if (next) {
    const { findEstimate } = await import('./dashboardEstimates');
    const { ensureDashboardQuote } = await import('./dashboardQuote');
    const stored = findEstimate(next.id) || (await import('./dashboardEstimates')).findEstimateBySession(next.id);
    if (stored && (!stored.quoteLow || !stored.quoteHigh)) await ensureDashboardQuote(stored.id, { force: true });
  }
  return next?.quote?.source === 'openai';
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

export async function editEstimate(id: string, body: unknown, tenantId = DEMO_TENANT_ID): Promise<JobResult> {
  const brief = await getBrief(id, tenantId);
  if (!brief) return { ok: false, status: 404, error: 'Brief not found.' };
  if (!brief.quote) return { ok: false, status: 409, error: 'Generate an estimate before editing it.' };
  const record = asRecord(body);
  const lines = parseLines(record?.lineItems);
  if (!lines) return { ok: false, status: 400, error: 'Line items need a code, description, and quantity.' };
  const card = await loadRateCard(tenantId, brief.mode);
  const taxRateBps = typeof record?.taxRateBps === 'number' ? record.taxRateBps : brief.quote.taxRateBps;
  const creditDiagnosticFee = typeof record?.creditDiagnosticFee === 'boolean' ? record.creditDiagnosticFee : brief.quote.creditDiagnosticFee;
  const now = Date.now();
  const priced = priceQuote(lines, card, { taxRateBps, creditDiagnosticFee });
  const catalogVersion = card.catalogVersion || CATALOG_VERSION;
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
    catalogVersion,
    mathAudit: mathAudit(priced, now, catalogVersion),
    overMax: (card.maxQuoteCents ?? 0) > 0 && priced.grandHighCents > (card.maxQuoteCents ?? 0),
    evidence: groundLines(brief, priced.lines.map((line) => line.code)),
  };
  const saved = await writeJob(id, {
    quote,
    stage: 'pending_approval',
    status: LEGACY.pending_approval,
    activity: withEvent(brief, {
      at: now,
      actor: 'Lead tech',
      kind: 'edit',
      message: 'Line items edited. Totals were recalculated and the estimate returned to boss approval.',
    }),
  }, tenantId);
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  await rememberQuote(id, 'edit', quote, tenantId);
  return { ok: true, brief: saved };
}

export async function decideApproval(id: string, body: unknown, tenantId = DEMO_TENANT_ID): Promise<JobResult> {
  const brief = await getBrief(id, tenantId);
  if (!brief) return { ok: false, status: 404, error: 'Brief not found.' };
  if (!brief.quote) return { ok: false, status: 409, error: 'There is no estimate to approve.' };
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
    const saved = await writeJob(id, {
      quote,
      stage: 'estimate_approved',
      status: LEGACY.estimate_approved,
      activity: withEvent(brief, { at: now, actor: approverName, kind: 'approved', message: `Estimate approved by ${approverName}.` }),
    }, tenantId);
    if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
    await rememberQuote(id, 'approved', quote, tenantId);
    await recordAudit({ briefId: id, kind: 'approved', message: `Approved by ${approverName}.`, data: { at: now }, tenantId });
    void emitTenantEvent(tenantId, 'quote.approved', { briefId: id });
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
    const saved = await writeJob(id, {
      quote,
      stage: 'estimating',
      status: LEGACY.estimating,
      activity: withEvent(brief, { at: now, actor: approverName, kind: 'rejected', message: `Revision requested by ${approverName}: ${reason}` }),
    }, tenantId);
    if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
    await rememberQuote(id, 'rejected', quote, tenantId);
    return { ok: true, brief: saved };
  }
  return { ok: false, status: 400, error: 'Choose approve or reject.' };
}

export async function updateCrm(id: string, body: unknown, tenantId = DEMO_TENANT_ID): Promise<JobResult> {
  const brief = await getBrief(id, tenantId);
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
  const saved = await writeJob(id, patch, tenantId);
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  if (saved.stage === 'accepted') void emitTenantEvent(tenantId, 'quote.accepted', { briefId: id });
  return { ok: true, brief: saved };
}

export async function addNote(id: string, body: unknown, tenantId = DEMO_TENANT_ID): Promise<JobResult> {
  const brief = await getBrief(id, tenantId);
  if (!brief) return { ok: false, status: 404, error: 'Brief not found.' };
  const record = asRecord(body);
  const text = typeof record?.text === 'string' ? record.text.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  if (!text) return { ok: false, status: 400, error: 'Write a note first.' };
  const actor = cleanPersonName(typeof record?.actor === 'string' ? record.actor : '') || 'Lead tech';
  const saved = await writeJob(id, {
    activity: withEvent(brief, { at: Date.now(), actor, kind: 'note', message: text }),
  }, tenantId);
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  return { ok: true, brief: saved };
}

export function toPublicQuote(brief: VisualBrief, businessName: string): PublicQuote {
  const approved = brief.quote?.approvalStatus === 'approved';
  return {
    token: brief.shareToken || '',
    businessName,
    customerName: brief.customerName,
    mode: brief.mode,
    headline: brief.headline,
    stage: brief.stage,
    approved,
    customer: approved && brief.quote ? brief.quote.customer : null,
    lowCents: approved && brief.quote ? brief.quote.priced.grandLowCents : null,
    highCents: approved && brief.quote ? brief.quote.priced.grandHighCents : null,
    slots: approved ? bookingSlots() : [],
    scheduledAt: brief.scheduledAt,
    catalogVersion: brief.quote?.catalogVersion || brief.quote?.mathAudit?.catalogVersion || '',
    disclaimer: peekTenant(brief.tenantId || '')?.disclaimerText || '',
  };
}

export async function publicQuote(token: string): Promise<PublicQuote | null> {
  const brief = await getBriefByToken(token);
  if (!brief) return null;
  const tenantId = brief.tenantId || DEMO_TENANT_ID;
  return toPublicQuote(brief, tenantName(tenantId) || (await getBusinessName()));
}

export async function bookPublic(token: string, slotStart: number): Promise<{ ok: true; quote: PublicQuote } | { ok: false; status: number; error: string }> {
  const brief = await getBriefByToken(token);
  if (!brief) return { ok: false, status: 404, error: 'This quote link is not valid.' };
  if (brief.quote?.approvalStatus !== 'approved') {
    return { ok: false, status: 409, error: 'This estimate is still waiting on the shop.' };
  }
  if (!slotAllowed(slotStart)) return { ok: false, status: 400, error: 'Choose one of the open arrival windows.' };
  const now = Date.now();
  const tenantId = brief.tenantId || DEMO_TENANT_ID;
  const saved = await writeJob(brief.id, {
    stage: 'scheduled',
    status: LEGACY.scheduled,
    scheduledAt: slotStart,
    activity: withEvent(brief, { at: now, actor: brief.customerName || 'Customer', kind: 'accepted', message: 'Customer confirmed a booking window.' }),
  }, tenantId);
  if (!saved) return { ok: false, status: 404, error: 'This quote link is not valid.' };
  await recordAudit({ briefId: brief.id, kind: 'booked', message: 'Customer confirmed a booking window.', data: { slotStart }, tenantId });
  void emitTenantEvent(tenantId, 'quote.accepted', { briefId: brief.id });
  return { ok: true, quote: toPublicQuote(saved, tenantName(tenantId) || (await getBusinessName())) };
}

export async function sendCustomerQuote(id: string, origin: string, tenantId = DEMO_TENANT_ID): Promise<JobResult & { delivery?: Awaited<ReturnType<typeof deliverQuote>>; url?: string }> {
  const brief = await getBrief(id, tenantId);
  if (!brief) return { ok: false, status: 404, error: 'Brief not found.' };
  if (!brief.quote) return { ok: false, status: 409, error: 'There is no estimate to send.' };
  if (brief.quote.approvalStatus !== 'approved') {
    return { ok: false, status: 409, error: 'Approve the estimate before it is sent to the customer.' };
  }
  const token = brief.shareToken || '';
  const url = `${origin}/quote/${token}`;
  const business = tenantName(tenantId) || (await getBusinessName());
  const range = brief.quote.customer.smsSummary;
  const delivery = await deliverQuote({
    toPhone: brief.customerPhone,
    toEmail: '',
    smsBody: `${range} View and book: ${url}`,
    emailSubject: `${business} estimate`,
    emailBody: `${brief.quote.customer.whatWeSaw}\n\n${url}`,
    payload: { id: brief.id, url, stage: 'sent', customerName: brief.customerName },
  });
  const now = Date.now();
  const saved = await writeJob(id, {
    stage: 'sent',
    status: LEGACY.sent,
    activity: withEvent(brief, { at: now, actor: 'Lead tech', kind: 'sent', message: 'Quote link prepared for the customer.' }),
  }, tenantId);
  if (!saved) return { ok: false, status: 404, error: 'Brief not found.' };
  await recordAudit({ briefId: id, kind: 'sent', message: 'Send quote.', data: { url, delivery }, tenantId });
  return { ok: true, brief: saved, delivery, url };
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

export async function crmSummary(tenantId = DEMO_TENANT_ID): Promise<CrmSummary> {
  const jobs = await listBriefs({}, tenantId);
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
    spend: await spendView(new Date(), tenantId),
  };
}
