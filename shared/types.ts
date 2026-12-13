import type { ActivityEvent, CrmStage, JobQuote } from './crm';
import type { Intake } from './intake';
export type Mode = 'hvac' | 'auto-body' | 'plumbing' | 'roofing' | 'electrical' | 'appliance-repair' | 'fence';
export type Urgency = 'emergency' | 'urgent' | 'standard';
export type BriefStatus = 'new' | 'reviewed' | 'quoted' | 'booked';
export type BriefSource = 'practice' | 'live' | 'sample';
export type StructuredBy = 'local' | 'gemini' | 'sample';
export type LiveProvider = 'openai' | 'gemini';
export type ProviderChoice = 'auto' | LiveProvider;

export type TranscriptLine = {
  role: 'assistant' | 'user';
  text: string;
  at: number;
};

export type SnapshotMeta = {
  index: number;
  label: string;
  url: string;
  capturedAt?: number | null;
  quality?: string;
};

export type VisualBrief = {
  id: string;
  mode: Mode;
  createdAt: number;
  customerName: string;
  customerPhone: string;
  /** Optional address captured on the pre-call form. Not a database column. */
  customerEmail?: string;
  urgency: Urgency;
  status: BriefStatus;
  headline: string;
  summary: string;
  fields: Record<string, string>;
  prepNotes: string;
  transcript: TranscriptLine[];
  source: BriefSource;
  structuredBy: StructuredBy;
  snapshots: SnapshotMeta[];
  hasRecording: boolean;
  recordingUrl: string;
  stage: CrmStage;
  address: string;
  assignedTech: string;
  scheduledAt: number | null;
  internalNotes: string;
  activity: ActivityEvent[];
  quote: JobQuote | null;
  safetyAlerts: string[];
  consentAt?: number | null;
  consentVersion?: number | null;
  recordingOptOut?: boolean;
  shareToken?: string;
  qualityScore?: number | null;
  latencyMs?: number | null;
  tenantId?: string;
  /** Returned once, when the brief is created, so the caller can upload the recording. */
  intakeToken?: string;
  /** Owner-dashboard estimate created with this brief, when one was saved. */
  estimateId?: string;
};

export type CreateBriefInput = {
  mode: Mode;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  email?: string;
  transcript?: TranscriptLine[];
  snapshots?: { label?: string; dataUrl?: string; capturedAt?: number; quality?: string }[];
  practice?: boolean;
  apiKey?: string;
  intake?: Intake;
  consentAt?: number | null;
  recordingOptOut?: boolean;
  consentChoice?: 'yes' | 'no';
  tenantSlug?: string;
  /** Dashboard slice. Standalone builds send the baked owner id. */
  ownerId?: string;
  qualityScore?: number | null;
  latencyMs?: number | null;
};

export type AppConfig = {
  openaiConfigured: boolean;
  geminiConfigured: boolean;
  businessName: string;
  liveModel: string;
  realtimeModel: string;
  realtimeVoice: string;
};

export const URGENCY_LABEL: Record<Urgency, string> = {
  emergency: 'Emergency',
  urgent: 'Urgent',
  standard: 'Standard',
};

export const STATUS_LABEL: Record<BriefStatus, string> = {
  new: 'New',
  reviewed: 'Reviewed',
  quoted: 'Quoted',
  booked: 'Booked',
};

export const STATUSES: BriefStatus[] = ['new', 'reviewed', 'quoted', 'booked'];

const MODE_SET = new Set<string>(['hvac', 'auto-body', 'plumbing', 'roofing', 'electrical', 'appliance-repair', 'fence']);

export function isMode(value: unknown): value is Mode {
  return typeof value === 'string' && MODE_SET.has(value);
}

export function isUrgency(value: unknown): value is Urgency {
  return value === 'emergency' || value === 'urgent' || value === 'standard';
}

export function isStatus(value: unknown): value is BriefStatus {
  return value === 'new' || value === 'reviewed' || value === 'quoted' || value === 'booked';
}
