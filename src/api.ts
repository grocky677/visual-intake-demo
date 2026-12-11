import type { AppConfig, BriefStatus, CreateBriefInput, Mode, Urgency, VisualBrief } from '../shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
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

export function listBriefs(filters: { mode?: Mode | ''; urgency?: Urgency | ''; status?: BriefStatus | '' }): Promise<VisualBrief[]> {
  const params = new URLSearchParams();
  if (filters.mode) params.set('mode', filters.mode);
  if (filters.urgency) params.set('urgency', filters.urgency);
  if (filters.status) params.set('status', filters.status);
  const query = params.toString();
  return request<VisualBrief[]>(`/api/briefs${query ? `?${query}` : ''}`);
}

export function createBrief(input: CreateBriefInput): Promise<VisualBrief> {
  return request<VisualBrief>('/api/briefs', { method: 'POST', body: JSON.stringify(input) });
}

export function updateBriefStatus(id: string, status: BriefStatus): Promise<VisualBrief> {
  return request<VisualBrief>(`/api/briefs/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
}

export function deleteBrief(id: string): Promise<void> {
  return request<void>(`/api/briefs/${id}`, { method: 'DELETE' });
}

const PART_BYTES = 1_500_000;

/** Sends the walkthrough in small slices so a weak connection only has to resend one slice, not the whole video. */
export async function uploadRecording(id: string, blob: Blob): Promise<void> {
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
        const response = await fetch(`/api/briefs/${id}/recording/part?index=${index}&total=${total}&mime=${encodeURIComponent(mime)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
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
