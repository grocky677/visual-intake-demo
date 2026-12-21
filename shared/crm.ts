import { shots as applianceShots } from './copy/appliance';
import { shots as autoShots } from './copy/autoBody';
import { shots as electricalShots } from './copy/electrical';
import { shots as fenceShots } from './copy/fence';
import { shots as hvacShots } from './copy/hvac';
import { shots as plumbingShots } from './copy/plumbing';
import { shots as roofingShots } from './copy/roofing';
import { hvacNeedsAtticFlow } from './callFlow';
import type { Intake } from './intake';
import type { Mode, Urgency } from './types';
import type { PriceTotals, QuoteLineInput, QuoteMathAudit } from './pricing';
import type { LineEvidence } from './evidence';

export const STAGES = [
  'new_call',
  'estimating',
  'pending_approval',
  'estimate_approved',
  'sent',
  'accepted',
  'scheduled',
  'completed',
  'declined',
] as const;

export type CrmStage = (typeof STAGES)[number];

export const STAGE_LABEL: Record<CrmStage, string> = {
  new_call: 'New Call',
  estimating: 'Estimating',
  pending_approval: 'Pending Boss Approval',
  estimate_approved: 'Estimate Approved',
  sent: 'Sent to Customer',
  accepted: 'Customer Accepted',
  scheduled: 'Scheduled',
  completed: 'Completed',
  declined: 'Declined',
};

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export type ActivityKind = 'created' | 'quote' | 'edit' | 'approved' | 'rejected' | 'stage' | 'note' | 'sent' | 'accepted';

export type ActivityEvent = {
  id: string;
  at: number;
  actor: string;
  kind: ActivityKind;
  message: string;
};

export type Diagnosis = {
  cause: string;
  confidence: number;
  evidence: string;
  primary: boolean;
};

export type ScopeOfWork = {
  jobSummary: string[];
  urgencyNote: string;
  diagnoses: Diagnosis[];
  remarks: string;
  safetyNotes: string[];
  truckLoad: string[];
  procedure: string[];
  exclusions: string[];
  permitNotes: string[];
  confirmQuestions: string[];
  onSiteVerification: string;
};

export type CustomerCopy = {
  greeting: string;
  whatWeSaw: string;
  whatsWrong: string[];
  included: string[];
  notIncluded: string[];
  priceChangers: string[];
  arrivalWindow: string;
  safetyTips: string[];
  smsSummary: string;
  approveCta: string;
};

export type JobQuote = {
  id: string;
  createdAt: number;
  updatedAt: number;
  source: 'openai' | 'deterministic';
  model: string;
  approvalStatus: ApprovalStatus;
  approverName: string;
  approvedAt: number | null;
  rejectedAt: number | null;
  rejectionReason: string;
  creditDiagnosticFee: boolean;
  taxRateBps: number;
  scope: ScopeOfWork;
  customer: CustomerCopy;
  lines: QuoteLineInput[];
  priced: PriceTotals;
  catalogVersion?: string;
  mathAudit?: QuoteMathAudit;
  evidence?: LineEvidence[];
  /** True when the high total is above the tenant's own max_quote_cents. */
  overMax?: boolean;
};

export function isStage(value: unknown): value is CrmStage {
  return typeof value === 'string' && (STAGES as readonly string[]).includes(value);
}

export function isApproval(value: unknown): value is ApprovalStatus {
  return value === 'pending' || value === 'approved' || value === 'rejected';
}

const ON_SITE =
  'Final diagnosis and repair scope require on-site verification. Photos and the customer’s description are not a substitute for electrical, mechanical, or operational testing.';

export function onSiteVerification(): string {
  return ON_SITE;
}

export function collectSafetyAlerts(brief: {
  mode: Mode;
  summary: string;
  headline: string;
  fields: Record<string, string>;
  transcript: { text: string }[];
}): string[] {
  const text = [brief.headline, brief.summary, ...Object.values(brief.fields), ...brief.transcript.map((line) => line.text)]
    .join('\n')
    .replace(/\bno\s+burnt\s+smell\b/gi, ' ')
    .replace(/\bno\s+burn(?:t|ed)(?:\s+smell)?\b/gi, ' ')
    .replace(/\bno\s+smoke\b/gi, ' ')
    .replace(/\bno\s+sparks?\b/gi, ' ');
  const alerts: string[] = [];
  if (/burnt|burned|scorch|blown fuse|sparking|electrical burn|3\s?a fuse/i.test(text)) {
    alerts.push('Electrical burn or blown fuse. Lockout/tagout and power off before any board or wiring work.');
  }
  if (/gas smell|smell of gas|odor of gas|smells like gas/i.test(text)) {
    alerts.push('Possible gas. Leave the area and call the gas utility. Do not operate switches.');
  }
  if (/\bsmoke\b|\bfire\b/i.test(text)) {
    alerts.push('Smoke or fire was mentioned. Keep people clear and call emergency services if it is active.');
  }
  if (brief.mode === 'hvac' && /no heat|children|kids|cold inside/i.test(text)) {
    alerts.push('Heat is out with people at home. Treat the visit as urgent and keep children away from the equipment.');
  }
  return alerts;
}

export type MissedShot = { label: string; pattern: RegExp };

export const HVAC_SHOTS: MissedShot[] = hvacShots;
export const AUTO_SHOTS: MissedShot[] = autoShots;

const TRADE_SHOTS: Partial<Record<Mode, MissedShot[]>> = {
  plumbing: plumbingShots,
  roofing: roofingShots,
  electrical: electricalShots,
  'appliance-repair': applianceShots,
  fence: fenceShots,
};

export type ShotContext = {
  intake?: Intake | null;
  spoken?: string;
  attic?: boolean;
};

export function requiredShots(mode: Mode, context?: ShotContext): MissedShot[] {
  if (mode === 'hvac') {
    const attic = Boolean(context?.attic) || hvacNeedsAtticFlow(mode, context?.intake, context?.spoken);
    if (attic) return HVAC_SHOTS.filter((shot) => /thermostat/i.test(shot.label));
    return HVAC_SHOTS;
  }
  if (mode === 'auto-body') return AUTO_SHOTS;
  return TRADE_SHOTS[mode] ?? HVAC_SHOTS;
}

export function missedShotLabels(mode: Mode, labels: string[], context?: ShotContext): string[] {
  const blob = labels.join(' | ');
  return requiredShots(mode, context)
    .filter((shot) => !shot.pattern.test(blob))
    .map((shot) => shot.label);
}

/** 0–100 from how many required shots were captured. */
export function captureQualityScore(mode: Mode, labels: string[], context?: ShotContext): number {
  const shots = requiredShots(mode, context);
  if (!shots.length) return 0;
  const blob = labels.join(' | ');
  const hit = shots.filter((shot) => shot.pattern.test(blob)).length;
  return Math.round((hit / shots.length) * 100);
}

export function urgencySentence(urgency: Urgency): string {
  if (urgency === 'emergency') return 'Emergency. Dispatch now and keep the customer clear of the equipment.';
  if (urgency === 'urgent') return 'Urgent. Same-day or next-available arrival is recommended.';
  return 'Standard scheduling. Confirm an arrival window before the truck rolls.';
}
