let ctx: AudioContext | null = null;
let nextTime = 0;
const active: AudioBufferSourceNode[] = [];

export function unlockAudio(): AudioContext {
  if (!ctx || ctx.state === 'closed') ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  return ctx;
}

export function getAudioContext(): AudioContext {
  return ctx ?? unlockAudio();
}

function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const outLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const output = new Float32Array(outLength);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLength; i += 1) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const mix = position - left;
    output[i] = input[left] * (1 - mix) + input[right] * mix;
  }
  return output;
}

function downsampleAverage(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);
  let offset = 0;
  for (let i = 0; i < outLength; i += 1) {
    const next = Math.min(input.length, Math.round((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = offset; j < next; j += 1) {
      sum += input[j];
      count += 1;
    }
    output[i] = count ? sum / count : 0;
    offset = next;
  }
  return output;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function floatTo16kBase64(input: Float32Array, sampleRate: number): string {
  const down = downsampleAverage(input, sampleRate, 16000);
  const pcm = new Int16Array(down.length);
  for (let i = 0; i < down.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, down[i]));
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return bytesToBase64(new Uint8Array(pcm.buffer));
}

export function stopPlayback(): void {
  for (const source of active) {
    try {
      source.stop();
    } catch {
      /* already stopped */
    }
  }
  active.length = 0;
  nextTime = 0;
}

export function getPlaybackEnd(): number {
  const audio = getAudioContext();
  return Math.max(audio.currentTime, nextTime);
}

export function playPcmBase64(value: string): void {
  const audio = getAudioContext();
  void audio.resume();
  const bytes = base64ToBytes(value);
  const length = bytes.byteLength - (bytes.byteLength % 2);
  if (length < 2) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  const pcm = new Int16Array(length / 2);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = view.getInt16(i * 2, true);
  const floats = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) floats[i] = pcm[i] / 32768;
  const shaped = resample(floats, 24000, audio.sampleRate);
  const buffer = audio.createBuffer(1, shaped.length, audio.sampleRate);
  buffer.getChannelData(0).set(shaped);
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  if (nextTime < audio.currentTime + 0.02) nextTime = audio.currentTime + 0.04;
  source.start(nextTime);
  nextTime += buffer.duration;
  active.push(source);
  source.onended = () => {
    const index = active.indexOf(source);
    if (index >= 0) active.splice(index, 1);
  };
}
