import type { CrmStage } from '../shared/crm';
import type { QuoteLineInput } from '../shared/pricing';
import type { PublicQuote } from '../shared/publicQuote';
import type { AppConfig, BriefStatus, CreateBriefInput, Mode, Urgency, VisualBrief } from '../shared/types';
import { apiUrl } from './lib/endpoint';

export type CrmSummary = {
  total: number;
  pendingApprovals: number;
  pipelineLowCents: number;
  pipelineHighCents: number;
  wonLowCents: number;
  wonHighCents: number;
  wonCount: number;
  conversionRate: number;
  spend: {
    capNanos: number;
    spentNanos: number;
    remainingNanos: number;
    warn: boolean;
    spentCents: number;
    capCents: number;
    day: string;
  };
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(url), {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const body = text ? (JSON.parse(text) as { error?: string }) : {};
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body as T;
}

export function getConfig(): Promise<AppConfig> {
  return request<AppConfig>('/api/config');
}

export function saveBusinessName(businessName: string): Promise<AppConfig> {
  return request<AppConfig>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ businessName }),
  });
}

export function listBriefs(filters: {
  mode?: Mode | '';
  urgency?: Urgency | '';
  status?: BriefStatus | '';
  stage?: CrmStage | '';
  q?: string;
}): Promise<VisualBrief[]> {
  const params = new URLSearchParams();
  if (filters.mode) params.set('mode', filters.mode);
  if (filters.urgency) params.set('urgency', filters.urgency);
  if (filters.status) params.set('status', filters.status);
  if (filters.stage) params.set('stage', filters.stage);
  if (filters.q) params.set('q', filters.q);
  const query = params.toString();
  return request<VisualBrief[]>(`/api/briefs${query ? `?${query}` : ''}`);
}

export function getCrmSummary(): Promise<CrmSummary> {
  return request<CrmSummary>('/api/crm/summary');
}

export function generateQuote(id: string): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}/quote`, { method: 'POST', body: '{}' });
}

export function saveEstimate(
  id: string,
  body: { lineItems: QuoteLineInput[]; taxRateBps: number; creditDiagnosticFee: boolean },
): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}/estimate`, { method: 'PATCH', body: JSON.stringify(body) });
}

export function decideApproval(
  id: string,
  body: { action: 'approve' | 'reject'; approverName: string; reason?: string },
): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}/approval`, { method: 'POST', body: JSON.stringify(body) });
}

export function updateCrm(
  id: string,
  body: { stage?: CrmStage; address?: string; assignedTech?: string; scheduledAt?: number | null; internalNotes?: string },
): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}/crm`, { method: 'PATCH', body: JSON.stringify(body) });
}

export function addJobNote(id: string, text: string, actor: string): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}/notes`, { method: 'POST', body: JSON.stringify({ text, actor }) });
}

export function createBrief(input: CreateBriefInput): Promise<VisualBrief> {
  return request<VisualBrief>('/api/briefs', { method: 'POST', body: JSON.stringify(input) });
}

/** Uploads the mixed call video onto the owner estimate. One request, no quoting wait. */
export async function uploadEstimateMedia(estimateId: string, blob: Blob, meta: { durationSec: number; hasAudio: boolean }): Promise<void> {
  const mime = blob.type || 'video/webm';
  const params = new URLSearchParams({
    durationSec: String(Math.max(0, Math.round(meta.durationSec))),
    hasAudio: meta.hasAudio ? '1' : '0',
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(apiUrl(`/api/dashboard/estimates/${encodeURIComponent(estimateId)}/media?${params}`), {
      method: 'POST',
      headers: { 'Content-Type': mime },
      body: blob,
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || 'The call video did not upload.');
    }
  } finally {
    clearTimeout(timer);
  }
}

export function updateBriefStatus(id: string, status: BriefStatus): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
}

export function deleteBrief(id: string): Promise<void> {
  return request<void>(`/api/briefs/${id}`, { method: 'DELETE' });
}

const PART_BYTES = 1_500_000;

/** Sends the walkthrough in small slices so a weak connection only has to resend one slice, not the whole video. */
export async function uploadRecording(id: string, blob: Blob, intakeToken = '', slug = ''): Promise<void> {
  const total = Math.max(1, Math.ceil(blob.size / PART_BYTES));
  const mime = blob.type || 'video/webm';
  for (let index = 0; index < total; index += 1) {
    const part = blob.slice(index * PART_BYTES, Math.min(blob.size, (index + 1) * PART_BYTES));
    let sent = false;
    let lastError = 'The walkthrough video did not upload.';
    for (let attempt = 0; attempt < 5 && !sent; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        const response = await fetch(apiUrl(`/api/briefs/${id}/recording/part?index=${index}&total=${total}&mime=${encodeURIComponent(mime)}${slug ? `&slug=${encodeURIComponent(slug)}` : ''}`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', ...(intakeToken ? { 'X-Intake-Token': intakeToken } : {}) },
          body: part,
          signal: controller.signal,
        });
        if (response.ok) {
          sent = true;
        } else {
          try {
            const body = (await response.json()) as { error?: string };
            if (body.error) lastError = body.error;
          } catch {
            /* keep the fallback */
          }
          if (response.status >= 400 && response.status < 500) throw new Error(lastError);
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : lastError;
        if (/not valid|not found/i.test(lastError)) throw new Error(lastError);
      } finally {
        clearTimeout(timer);
      }
    }
    if (!sent) throw new Error(lastError);
  }
}

export function getPublicQuote(token: string): Promise<PublicQuote> {
  return request<PublicQuote>(`/api/public/quotes/${encodeURIComponent(token)}`);
}

export function bookQuote(token: string, slotStart: number): Promise<PublicQuote> {
  return request<PublicQuote>(`/api/public/quotes/${encodeURIComponent(token)}/book`, {
    method: 'POST',
    body: JSON.stringify({ slotStart }),
  });
}

export function sendQuote(id: string): Promise<{ brief: VisualBrief; url: string; delivery: { webhook: string; sms: string; email: string } }> {
  return request(`/api/briefs/${id}/send`, { method: 'POST', body: '{}' });
}
