/** Browser capture constraints for noisy mechanical rooms and body shops. */
export const CALL_AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

export const SESSION_ROLLOVER_MS = 12 * 60 * 1000;

/** Clear enough to read a model sticker, and small enough to upload when the call ends. */
export const RECORDER_VIDEO_BPS = 1_600_000;
export const RECORDER_AUDIO_BPS = 96_000;

export function shouldRollSession(startedAt: number, now: number, maxMs = SESSION_ROLLOVER_MS): boolean {
  if (!startedAt || !Number.isFinite(startedAt) || !Number.isFinite(now)) return false;
  return now - startedAt >= maxMs;
}

export function measureLatency(userEndedAt: number | null, assistantStartedAt: number): number | null {
  if (!userEndedAt || !Number.isFinite(userEndedAt) || !Number.isFinite(assistantStartedAt)) return null;
  const ms = assistantStartedAt - userEndedAt;
  if (ms < 0 || ms > 20_000) return null;
  return Math.round(ms);
}

export type VoicePath = 'realtime' | 'websocket' | 'notes';

/** Realtime WebRTC, then the HTTPS 443 relay, then notes-only if the voice path stays down. */
export function nextVoicePath(current: VoicePath, failures: number): VoicePath {
  if (current === 'realtime' && failures >= 2) return 'websocket';
  if ((current === 'realtime' || current === 'websocket') && failures >= 5) return 'notes';
  return current;
}
