/**
 * Mixes the caller's microphone and the assistant's voice into one audio track for the walkthrough
 * recording. Create it synchronously inside the Start tap with the unlocked AudioContext.
 */
export type CallMixer = {
  /** The mixed track, or null when Web Audio mixing is not available. */
  track: MediaStreamTrack | null;
  /** Audio nodes connected here are recorded (used for assistant audio played through Web Audio). */
  input: AudioNode | null;
  addMic: (stream: MediaStream) => void;
  setRemote: (stream: MediaStream | null) => void;
  resume: () => void;
  close: () => void;
};

export function createCallMixer(ctx: AudioContext | null): CallMixer {
  let destination: MediaStreamAudioDestinationNode | null = null;
  let micSource: MediaStreamAudioSourceNode | null = null;
  let remoteSource: MediaStreamAudioSourceNode | null = null;
  let remoteGain: GainNode | null = null;
  let input: GainNode | null = null;
  let keepalive: OscillatorNode | null = null;
  try {
    if (ctx && typeof ctx.createMediaStreamDestination === 'function') {
      destination = ctx.createMediaStreamDestination();
      input = ctx.createGain();
      input.gain.value = 1;
      input.connect(destination);
      // iOS Safari's MediaRecorder stalls (and can save an empty file) if the destination has no samples flowing.
      // A practically silent tone keeps audio frames moving from the first second.
      keepalive = ctx.createOscillator();
      keepalive.frequency.value = 40;
      const hush = ctx.createGain();
      hush.gain.value = 0.0001;
      keepalive.connect(hush);
      hush.connect(destination);
      keepalive.start();
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    }
  } catch (error) {
    console.warn('[visual-intake] audio mixer unavailable, recording the microphone only', error);
    destination = null;
  }
  const track = destination?.stream.getAudioTracks()[0] ?? null;

  return {
    track,
    input,
    addMic: (stream) => {
      if (!ctx || !destination) return;
      const mic = stream.getAudioTracks()[0];
      if (!mic) return;
      try {
        micSource?.disconnect();
        micSource = ctx.createMediaStreamSource(new MediaStream([mic]));
        micSource.connect(destination);
      } catch (error) {
        console.warn('[visual-intake] could not mix the microphone', error);
      }
    },
    setRemote: (stream) => {
      if (!ctx || !destination) return;
      try {
        remoteSource?.disconnect();
      } catch {
        /* already disconnected */
      }
      remoteSource = null;
      if (!stream || stream.getAudioTracks().length === 0) return;
      try {
        if (!remoteGain) {
          remoteGain = ctx.createGain();
          remoteGain.gain.value = 1;
          remoteGain.connect(destination);
        }
        remoteSource = ctx.createMediaStreamSource(stream);
        remoteSource.connect(remoteGain);
        if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      } catch (error) {
        console.warn('[visual-intake] could not mix the assistant voice into the recording', error);
      }
    },
    resume: () => {
      if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    },
    close: () => {
      try {
        micSource?.disconnect();
        remoteSource?.disconnect();
        remoteGain?.disconnect();
        keepalive?.stop();
        input?.disconnect();
      } catch {
        /* ignore */
      }
      micSource = null;
      remoteSource = null;
      remoteGain = null;
    },
  };
}
