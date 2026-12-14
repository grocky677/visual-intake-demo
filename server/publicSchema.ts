import { z } from 'zod';

const text = (max: number) => z.string().max(max);
const optionalText = (max: number) => text(max).optional();

const lineItem = z.object({
  id: optionalText(80),
  label: optionalText(200),
  description: optionalText(500),
  detail: optionalText(500),
  price: z.union([z.number(), z.string().max(40)]).optional(),
  code: optionalText(40),
  kind: optionalText(40),
  notes: optionalText(500),
  scenario: optionalText(40),
  lowCents: z.number().optional(),
  highCents: z.number().optional(),
  creditsTowardRepair: z.boolean().optional(),
  taxable: z.boolean().optional(),
}).strict();

const mediaItem = z.object({
  type: optionalText(20),
  url: optionalText(2000),
  label: optionalText(120),
  timestamp: optionalText(40),
}).strict();

const photoItem = z.object({
  label: optionalText(80),
  dataUrl: optionalText(4_000_000),
  base64: optionalText(4_000_000),
  timestampSec: z.number().optional(),
  token: optionalText(80),
}).strict();

/** Public lead posts. Unknown keys are rejected. ownerId is accepted and ignored. */
export const dashboardEstimateBody = z.object({
  id: optionalText(80),
  sessionId: optionalText(80),
  intakeId: optionalText(80),
  ownerId: optionalText(40),
  trade: optionalText(80),
  mode: optionalText(40),
  customerName: optionalText(120),
  name: optionalText(120),
  phone: optionalText(40),
  customerPhone: optionalText(40),
  email: optionalText(160),
  customerEmail: optionalText(160),
  businessName: optionalText(80),
  address: optionalText(200),
  equipment: optionalText(200),
  issueTitle: optionalText(200),
  issue: optionalText(200),
  issueSummary: optionalText(4000),
  summary: optionalText(4000),
  urgency: optionalText(24),
  transcript: z.union([text(20000), z.array(z.record(z.string(), z.unknown())).max(400)]).optional(),
  media: z.array(mediaItem).max(12).optional(),
  scopeOfWork: z.array(text(500)).max(24).optional(),
  scope: z.array(text(500)).max(24).optional(),
  lineItems: z.array(lineItem).max(24).optional(),
  lines: z.array(lineItem).max(24).optional(),
  total: z.union([z.number(), z.string().max(40)]).optional(),
  quoteLow: z.union([z.number(), z.string().max(40), z.null()]).optional(),
  quoteHigh: z.union([z.number(), z.string().max(40), z.null()]).optional(),
  ownerNote: optionalText(2000),
  ownerNotes: optionalText(2000),
  notes: optionalText(2000),
  note: optionalText(2000),
  status: optionalText(40),
  approvedAt: optionalText(40).nullable(),
  createdAt: optionalText(40),
  booking: z.record(z.string(), z.unknown()).optional(),
  photos: z.array(photoItem).max(12).optional(),
  frames: z.array(photoItem).max(12).optional(),
  videoBase64: optionalText(80_000_000),
  video: optionalText(80_000_000),
  videoMimeType: optionalText(80),
  videoDurationSec: z.union([z.number(), z.string().max(20)]).optional(),
  hasAudio: z.union([z.boolean(), z.string().max(10)]).optional(),
  textConsent: z.boolean().optional(),
  textConsentText: optionalText(500),
  recordingConsent: z.boolean().optional(),
  formToken: optionalText(800),
  hp_company_site: optionalText(200),
  source: optionalText(40),
}).strict();

const snapshot = z.object({
  label: optionalText(80),
  dataUrl: optionalText(4_000_000),
  base64: optionalText(4_000_000),
  capturedAt: z.number().optional(),
  quality: optionalText(16),
  timestampSec: z.number().optional(),
}).strict();

const transcriptLine = z.object({
  role: optionalText(20),
  text: optionalText(4000),
  at: z.number().optional(),
}).strict();

export const briefBody = z.object({
  mode: text(40),
  tenantSlug: optionalText(80),
  customerName: optionalText(120),
  customerPhone: optionalText(40),
  customerEmail: optionalText(160),
  email: optionalText(160),
  transcript: z.array(transcriptLine).max(400).optional(),
  snapshots: z.array(snapshot).max(24).optional(),
  intake: z.record(z.string(), z.unknown()).optional(),
  practice: z.boolean().optional(),
  consentChoice: z.enum(['yes', 'no']).optional(),
  // Trade sites send null when the customer declines recording, or when no latency was measured.
  consentAt: z.number().nullable().optional(),
  recordingOptOut: z.boolean().optional(),
  recordingConsent: z.boolean().optional(),
  textConsent: z.boolean().optional(),
  textConsentText: optionalText(500),
  qualityScore: z.number().optional(),
  latencyMs: z.number().nullable().optional(),
  ownerId: optionalText(40),
  apiKey: optionalText(256),
  formToken: optionalText(800),
  hp_company_site: optionalText(200),
}).strict();

export const realtimeBody = z.object({
  mode: text(40),
  tenantSlug: optionalText(80),
  // Accepted so the strict check matches the pre-schema body. The session name still comes from the tenant.
  businessName: optionalText(120),
  resumeContext: z.unknown().optional(),
  intake: z.unknown().optional(),
  apiKey: optionalText(256),
  formToken: optionalText(800),
}).strict();

export const bookingBody = z.object({
  date: optionalText(20),
  window: optionalText(20),
  start: z.union([z.number(), z.string().max(20)]).optional(),
  notes: optionalText(500),
  email: optionalText(160),
  phone: optionalText(40),
  textConsent: z.boolean().optional(),
  textConsentText: optionalText(500),
  recordingConsent: z.boolean().optional(),
  formToken: optionalText(800),
  hp_company_site: optionalText(200),
}).strict();

export const publicBookBody = z.object({
  slotStart: z.union([z.number(), z.string().max(20)]),
}).strict();

export const loginBody = z.object({
  email: text(200),
  password: text(200),
}).strict();

export const magicLinkBody = z.object({
  email: text(200),
}).strict();

export const magicRedeemBody = z.object({
  token: text(500),
}).strict();

export const joinRedeemBody = z.object({
  mode: optionalText(40),
}).strict();

export const widgetEventBody = z.object({
  type: optionalText(40),
  kind: optionalText(40),
}).strict();

export const widgetPingBody = z.object({}).strict();

export const mediaJsonBody = z.object({
  photos: z.array(photoItem).max(12).optional(),
  frames: z.array(photoItem).max(12).optional(),
  videoBase64: optionalText(80_000_000),
  video: optionalText(80_000_000),
  videoMimeType: optionalText(80),
  videoDurationSec: z.union([z.number(), z.string().max(20)]).optional(),
  hasAudio: z.union([z.boolean(), z.string().max(10)]).optional(),
}).strict();

export function publicError(): { error: string } {
  return { error: 'Check the form and try again.' };
}

export function parsePublic<T>(schema: z.ZodType<T>, body: unknown): { ok: true; value: T } | { ok: false } {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) return { ok: false };
  return { ok: true, value: parsed.data };
}
