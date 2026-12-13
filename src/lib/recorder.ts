export type RecorderHandle = {
  stop: () => Promise<Blob | null>;
};

function isIOS(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** Mime types to try, in order. '' means "let the browser choose", which iOS Safari often prefers. */
export function recorderMimeCandidates(ios: boolean): string[] {
  const mp4 = ['video/mp4'];
  const webm = ['video/webm;codecs=vp8,opus', 'video/webm'];
  // Desktop and Android record a compact vp8/opus file. iOS Safari still needs mp4.
  const list = ios ? [...mp4, ...webm] : [...webm, ...mp4];
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return [''];
  return [...list.filter((type) => MediaRecorder.isTypeSupported(type)), ''];
}

export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return recorderMimeCandidates(isIOS())[0] ?? '';
}

function log(message: string) {
  console.info('[visual-intake] recorder: ' + message);
}

type Attempt = { name: string; stream: () => MediaStream | null; cleanup?: () => void };

/**
 * Records the whole call. Prefers camera + mixed (caller + assistant) audio, and falls back step by step
 * (camera + mixed audio, camera + microphone, camera only) whenever a recorder throws or produces no data
 * within a few seconds. Data is flushed every second, so a recording is never lost.
 */
export function startWalkthrough(video: HTMLVideoElement, stream: MediaStream, mixedAudio?: MediaStreamTrack | null): RecorderHandle | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const mic = () => stream.getAudioTracks().find((track) => track.readyState === 'live') ?? null;
  const cam = () => stream.getVideoTracks().find((track) => track.readyState === 'live') ?? null;
  let frame = 0;
  let canvasStream: MediaStream | null = null;

  function canvasVideo(): MediaStreamTrack | null {
    if (canvasStream) return canvasStream.getVideoTracks()[0] ?? null;
    try {
      const canvas = document.createElement('canvas');
      const sourceWidth = video.videoWidth || 480;
      const sourceHeight = video.videoHeight || 854;
      const portrait = sourceHeight >= sourceWidth;
      const maxWidth = portrait ? 480 : 854;
      const maxHeight = portrait ? 854 : 480;
      const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight);
      canvas.width = Math.max(2, Math.round((sourceWidth * scale) / 2) * 2);
      canvas.height = Math.max(2, Math.round((sourceHeight * scale) / 2) * 2);
      const context = canvas.getContext('2d');
      if (!context || typeof canvas.captureStream !== 'function') return null;
      const draw = () => {
        if (video.readyState >= 2 && video.videoWidth) context.drawImage(video, 0, 0, canvas.width, canvas.height);
        frame = requestAnimationFrame(draw);
      };
      draw();
      canvasStream = canvas.captureStream(15);
      return canvasStream.getVideoTracks()[0] ?? null;
    } catch {
      return null;
    }
  }

  const build = (videoTrack: MediaStreamTrack | null, audioTrack: MediaStreamTrack | null) =>
    videoTrack ? new MediaStream([videoTrack, ...(audioTrack ? [audioTrack] : [])]) : null;
  const attempts: Attempt[] = [];
  // The canvas copy keeps a steady frame size even when the camera flips. iOS records the camera track directly more reliably.
  if (!isIOS() && mixedAudio) attempts.push({ name: 'canvas+mixed', stream: () => build(canvasVideo(), mixedAudio) });
  if (mixedAudio) attempts.push({ name: 'camera+mixed', stream: () => build(cam(), mixedAudio) });
  attempts.push({ name: 'camera+mic', stream: () => build(cam(), mic()) });
  attempts.push({ name: 'camera-only', stream: () => build(cam(), null) });

  const chunks: Blob[] = [];
  let recorder: MediaRecorder | null = null;
  let mimeUsed = '';
  let attemptIndex = 0;
  let watchdog = 0;
  let stopped = false;

  function tryStart(): boolean {
    while (attemptIndex < attempts.length) {
      const attempt = attempts[attemptIndex];
      const recorded = attempt.stream();
      if (!recorded) {
        attemptIndex += 1;
        continue;
      }
      for (const mime of recorderMimeCandidates(isIOS())) {
        try {
          const options: MediaRecorderOptions = mime
            ? { mimeType: mime, videoBitsPerSecond: 600_000, audioBitsPerSecond: 64_000 }
            : { videoBitsPerSecond: 600_000, audioBitsPerSecond: 64_000 };
          const next = new MediaRecorder(recorded, options);
          next.ondataavailable = (event) => {
            if (event.data && event.data.size > 0 && next === recorder) chunks.push(event.data);
          };
          next.onerror = () => {
            log(attempt.name + ' errored');
            if (next !== recorder || stopped) return;
            // Early failure: switch configuration. Late failure: keep what was recorded rather than throw it away.
            if (chunks.length < 5) fallBack();
            else recorder = null;
          };
          next.start(1000);
          recorder = next;
          mimeUsed = next.mimeType || mime;
          log('started ' + attempt.name + ' ' + (mimeUsed || 'default'));
          armWatchdog();
          return true;
        } catch {
          /* try the next mime type */
        }
      }
      attemptIndex += 1;
    }
    log('no recorder configuration worked');
    return false;
  }

  function armWatchdog() {
    window.clearTimeout(watchdog);
    const startedWith = chunks.length;
    // iOS Safari can accept a stream and then emit nothing. If no data arrives, switch configuration.
    watchdog = window.setTimeout(() => {
      if (stopped) return;
      if (chunks.length === startedWith) {
        log('no data after 4s, falling back');
        fallBack();
      }
    }, 4000);
  }

  function fallBack() {
    const old = recorder;
    recorder = null;
    try {
      if (old && old.state !== 'inactive') old.stop();
    } catch {
      /* ignore */
    }
    // Chunks from different recorders cannot be joined into one file. Start clean with the next configuration.
    chunks.length = 0;
    attemptIndex += 1;
    tryStart();
  }

  if (!tryStart()) {
    cancelAnimationFrame(frame);
    return null;
  }

  return {
    stop: () =>
      new Promise((resolve) => {
        if (stopped) {
          resolve(null);
          return;
        }
        stopped = true;
        window.clearTimeout(watchdog);
        const active = recorder;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          cancelAnimationFrame(frame);
          canvasStream?.getTracks().forEach((track) => track.stop());
          const blob = new Blob(chunks, { type: mimeUsed || chunks[0]?.type || 'video/mp4' });
          log('stopped with ' + chunks.length + ' chunks, ' + blob.size + ' bytes');
          resolve(blob.size > 0 ? blob : null);
        };
        if (!active || active.state === 'inactive') {
          finish();
          return;
        }
        active.onstop = () => window.setTimeout(finish, 50);
        try {
          active.requestData();
        } catch {
          /* not supported everywhere */
        }
        try {
          active.stop();
        } catch {
          finish();
        }
        // Never hang the end of the call waiting on a recorder.
        window.setTimeout(finish, 4000);
      }),
  };
}
