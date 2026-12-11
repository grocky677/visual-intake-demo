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

export async function uploadRecording(id: string, blob: Blob): Promise<void> {
  const response = await fetch(`/api/briefs/${id}/recording`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'video/webm' },
    body: blob,
  });
  if (!response.ok) {
    let message = 'The walkthrough video did not upload.';
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* keep the fallback */
    }
    throw new Error(message);
  }
}
