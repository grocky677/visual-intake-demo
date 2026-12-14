import { fieldKeys } from '../shared/fields';
import { buildLocalBrief, higherUrgency, sanitizeAssessment } from '../shared/triage';
import type { Mode, TranscriptLine, Urgency } from '../shared/types';
import { isUrgency } from '../shared/types';
import { redact } from './redact';

export type StructuredBrief = {
  urgency: Urgency;
  headline: string;
  summary: string;
  fields: Record<string, string>;
  prepNotes: string;
  structuredBy: 'local' | 'gemini';
};

function fallbackPrep(mode: Mode): string {
  return mode === 'hvac'
    ? 'Stage a visual diagnostic. The technician confirms the fault on site before any parts are ordered. No price was quoted.'
    : 'Estimate prep only. Review the frames on site before writing any number. No binding price was given on the call.';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

async function geminiStructure(
  input: {
    mode: Mode;
    customerName: string;
    transcript: TranscriptLine[];
    snapshotLabels: string[];
    images: { label: string; base64: string }[];
  },
  apiKey: string,
  local: ReturnType<typeof buildLocalBrief>,
): Promise<StructuredBrief> {
  const model = process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash';
  const keys = fieldKeys(input.mode);
  const fieldSchema = Object.fromEntries(keys.map((key) => [key, { type: 'string' }]));
  const transcript = input.transcript
    .map((line) => `${line.role === 'user' ? 'Caller' : 'Assistant'}: ${line.text}`)
    .join('\n')
    .slice(0, 12000);
  const prompt = [
    'You write a visual job brief for a dispatcher.',
    'Use only what the caller said or what is visible in the frames. Ignore examples in the assistant script, including any mention of gas, unless the caller reported it.',
    'Never quote a price or a dollar amount. Prep notes are non-binding staging notes for the technician.',
    'Do not include DIY electrical, refrigerant, or gas-line repair steps.',
    `Mode: ${input.mode}. Customer: ${input.customerName || 'not given'}.`,
    `Frame labels: ${input.snapshotLabels.join(', ') || 'none'}.`,
    'Transcript:',
    transcript || '(no transcript)',
    'Return JSON with urgency (emergency, urgent, or standard), a short headline, a summary, prepNotes, and fields.',
    `Field keys: ${keys.join(', ')}. Use an empty string when unknown.`,
  ].join('\n');

  const parts: Record<string, unknown>[] = [{ text: prompt }];
  for (const image of input.images.slice(0, 4)) {
    parts.push({ text: `Frame: ${image.label}` });
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: image.base64 } });
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'object',
            properties: {
              urgency: { type: 'string', enum: ['emergency', 'urgent', 'standard'] },
              headline: { type: 'string' },
              summary: { type: 'string' },
              prepNotes: { type: 'string' },
              fields: { type: 'object', properties: fieldSchema },
            },
            required: ['urgency', 'headline', 'summary', 'prepNotes', 'fields'],
          },
        },
      }),
      signal: AbortSignal.timeout(20000),
    },
  );
  if (!response.ok) {
    const detail = redact(await response.text(), apiKey).slice(0, 180);
    throw new Error(`Gemini text model returned ${response.status}. ${detail}`);
  }
  const payload = (await response.json()) as unknown;
  const root = asRecord(payload);
  const candidates = root?.candidates;
  const first = Array.isArray(candidates) ? asRecord(candidates[0]) : null;
  const content = asRecord(first?.content);
  const contentParts = Array.isArray(content?.parts) ? content.parts : [];
  const textPart = contentParts.map((part) => asRecord(part)?.text).find((text) => typeof text === 'string');
  if (typeof textPart !== 'string') throw new Error('Gemini returned no brief text.');
  const parsed = asRecord(JSON.parse(textPart));
  if (!parsed) throw new Error('Gemini brief was not an object.');
  const remoteFields = asRecord(parsed.fields) ?? {};
  const fields = { ...local.fields };
  for (const key of keys) {
    const value = remoteFields[key];
    if (typeof value === 'string' && value.trim()) fields[key] = value.trim().slice(0, 240);
  }
  const remoteUrgency = isUrgency(parsed.urgency) ? parsed.urgency : local.urgency;
  const urgency = higherUrgency(local.urgency, remoteUrgency);
  const headline = typeof parsed.headline === 'string' && parsed.headline.trim() ? parsed.headline.trim().slice(0, 90) : local.headline;
  let summary = sanitizeAssessment(typeof parsed.summary === 'string' ? parsed.summary : '', local.summary);
  const prepNotes = sanitizeAssessment(typeof parsed.prepNotes === 'string' ? parsed.prepNotes : '', local.prepNotes || fallbackPrep(input.mode));
  if (urgency === 'emergency' && remoteUrgency !== 'emergency') {
    summary = sanitizeAssessment(`${local.summary} ${summary}`, local.summary);
  }
  return { urgency, headline, summary, fields, prepNotes, structuredBy: 'gemini' };
}

export async function structureBrief(input: {
  mode: Mode;
  customerName: string;
  transcript: TranscriptLine[];
  snapshotLabels: string[];
  images: { label: string; base64: string }[];
  apiKey?: string;
  practice: boolean;
}): Promise<StructuredBrief> {
  const local = buildLocalBrief(input);
  const safeLocal: StructuredBrief = {
    ...local,
    prepNotes: sanitizeAssessment(local.prepNotes, fallbackPrep(input.mode)),
    structuredBy: 'local',
  };
  if (input.practice) return safeLocal;
  const clientKey = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true' ? '' : (input.apiKey || '');
  const apiKey = (clientKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return safeLocal;
  try {
    return await geminiStructure(input, apiKey, local);
  } catch (error) {
    const message = error instanceof Error ? redact(error.message, apiKey) : 'unknown error';
    console.error(`Brief structuring used the local intake: ${message}`);
    return safeLocal;
  }
}

