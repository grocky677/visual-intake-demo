export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const candidates = ios
    ? ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

export type RecorderHandle = {
  stop: () => Promise<Blob | null>;
};

/** Records the camera plus one audio track: the mixed caller + assistant track when available, else the microphone. */
export function startWalkthrough(video: HTMLVideoElement, stream: MediaStream, mixedAudio?: MediaStreamTrack | null): RecorderHandle | null {
  const mime = pickRecorderMime();
  if (!mime) return null;
  let recorded = stream;
  let frame = 0;
  const canvas = document.createElement('canvas');
  try {
    const sourceWidth = video.videoWidth || 720;
    const sourceHeight = video.videoHeight || 960;
    const scale = Math.min(1, 720 / sourceWidth);
    canvas.width = Math.max(2, Math.round((sourceWidth * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.round((sourceHeight * scale) / 2) * 2);
    const context = canvas.getContext('2d');
    if (!context || typeof canvas.captureStream !== 'function') throw new Error('canvas capture');
    const draw = () => {
      if (video.readyState >= 2 && video.videoWidth) context.drawImage(video, 0, 0, canvas.width, canvas.height);
      frame = requestAnimationFrame(draw);
    };
    draw();
    recorded = canvas.captureStream(15);
    const audio = mixedAudio ?? stream.getAudioTracks()[0];
    if (audio) recorded.addTrack(audio);
  } catch {
    const audio = mixedAudio ?? stream.getAudioTracks()[0];
    recorded = new MediaStream([...stream.getVideoTracks(), ...(audio ? [audio] : [])]);
  }

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(recorded, { mimeType: mime, videoBitsPerSecond: 800_000, audioBitsPerSecond: 64_000 });
  } catch {
    cancelAnimationFrame(frame);
    return null;
  }
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  try {
    recorder.start(1000);
  } catch {
    cancelAnimationFrame(frame);
    return null;
  }
  let stopped = false;
  return {
    stop: () =>
      new Promise((resolve) => {
        if (stopped) {
          resolve(null);
          return;
        }
        stopped = true;
        cancelAnimationFrame(frame);
        const finish = () => {
          const blob = new Blob(chunks, { type: recorder.mimeType || mime });
          resolve(blob.size > 0 ? blob : null);
        };
        if (recorder.state === 'inactive') {
          finish();
          return;
        }
        recorder.onstop = finish;
        recorder.stop();
      }),
  };
}
