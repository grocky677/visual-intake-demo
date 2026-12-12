/** Explicit pre-call choice. Nothing is selected until the customer taps Yes or No. */
export type RecordingChoice = 'yes' | 'no';

export const RECORDING_QUESTION = 'Can we record and save this video call to prepare your estimate?';
export const RECORDING_NOTE = 'Saving the video helps the shop prepare an accurate estimate.';
export const RECORDING_YES_LABEL = 'Yes, record & save video';
export const RECORDING_YES_DETAIL = 'Saves the video and announces recording.';
export const RECORDING_NO_LABEL = "No, don't save video";
export const RECORDING_NO_DETAIL = 'The call continues without saving the recording.';

export type RecordingDecision = {
  /** Set only when the customer agrees to a saved recording. */
  consentAt: number | null;
  recordingOptOut: boolean;
};

/**
 * Maps the required Yes/No choice onto stored consent and whether the walkthrough video is saved.
 * Returns null until the customer picks one, so the call cannot start on a silent default.
 */
export function recordingDecision(choice: RecordingChoice | null | undefined, now: number): RecordingDecision | null {
  if (choice === 'yes') return { consentAt: now, recordingOptOut: false };
  if (choice === 'no') return { consentAt: null, recordingOptOut: true };
  return null;
}
