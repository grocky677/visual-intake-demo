import type { Intake } from './intake';
import type { Mode } from './types';

export const FURNACE_LOCATION_FIELD = 'furnaceLocation';
export const FURNACE_LOCATION_LABEL = 'Where is your furnace located?';
export const FURNACE_LOCATIONS = ['Basement', 'Attic'] as const;
export type FurnaceLocation = (typeof FURNACE_LOCATIONS)[number];

export const ATTIC_GREETING_FIRST =
  'ask to see the thermostat on camera if it is available, and never ask them to climb into the attic or go up to the furnace';

export const COMPLETE_CALL_TOOL_NAME = 'complete_call';

export const CALL_PACING =
  'Pacing is strictly internal behavior only. 5 to 9 minutes is a natural average target for most calls, not a strict countdown or hard cutoff. Stay patient, calm, and friendly. NEVER rush the homeowner or cut them off. NEVER say "this call will take 5 to 9 minutes" or mention call-length minutes, a timer, or how long the call will take. Ask only the right 3 to 5 concise diagnostic questions about the exact problem, plus the relevant safe camera angles, so the call stays focused without rambling or interrogating them. Never overwhelm the homeowner or stack extra questions. If they need a little longer to talk, move, or show a safe view, give them that time. Skip anything already answered on the pre-call form or clearly visible.';

/** Hang up only after the closing has finished playing. Never cut speech off mid-sentence. */
export function hangupDecision(input: { completeRequested: boolean; speaking: boolean; playbackIdle: boolean }): 'wait' | 'end' | 'stay' {
  if (!input.completeRequested) return 'stay';
  if (input.speaking || !input.playbackIdle) return 'wait';
  return 'end';
}

/** Pre-call furnace location, if the HVAC form captured one. */
export function furnaceLocation(intake: Intake | null | undefined): FurnaceLocation | '' {
  const value = intake?.extras?.[FURNACE_LOCATION_FIELD];
  return value === 'Basement' || value === 'Attic' ? value : '';
}

/** Homeowner said the furnace is upstairs or in the attic. */
export function mentionsAtticOrUpstairs(text: string): boolean {
  return /\b(attic|upstairs|up stairs|second[ -]?floor|2nd floor)\b/i.test(text);
}

/** HVAC attic / upstairs path: selected on the form, or mentioned during the call. */
export function hvacNeedsAtticFlow(mode: Mode | string, intake?: Intake | null, spoken?: string): boolean {
  if (mode !== 'hvac') return false;
  if (furnaceLocation(intake) === 'Attic') return true;
  return mentionsAtticOrUpstairs(spoken || '');
}

/**
 * Backup close detection when the model paraphrases the goodbye.
 * The complete_call tool is the primary signal; this only fires on a full closing.
 */
export function looksLikeCallComplete(text: string): boolean {
  const value = text.toLowerCase();
  const sentToOwner = /\bowner\b/.test(value) && /\b(sent|sending|send|over to)\b/.test(value);
  const review = /\b(review|reviewed|approv)/.test(value);
  const goodbye = /(goodbye|good-bye|good bye|\bbye\b|hang up|call is complete|call is over|you can hang up)/.test(value);
  return sentToOwner && review && goodbye;
}

export function atticNudge(): string {
  return [
    'The homeowner just said the furnace is upstairs or in the attic.',
    'Do not ask them to climb into the attic, go upstairs, or use a ladder.',
    'Stay with them where they are. Ask to see the thermostat on camera if it is available.',
    'Then ask concise general diagnostic questions, one at a time: what is happening, rough age, brand or type if known, and any error lights or noises.',
    'Once those general questions are answered, deliver the professional closing and call complete_call after the goodbye has fully finished.',
  ].join(' ');
}

/** Scripted practice-mode goodbye. Live calls paraphrase the same points. */
export const PRACTICE_CLOSE =
  'Thank you, I have everything I need. I am sending this straight over to the owner, and they will get back to you once they have reviewed and approved the quote. The call is complete, so you can hang up. Goodbye.';
