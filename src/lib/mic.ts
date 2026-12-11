import { floatTo16kBase64 } from './audio';

export async function startMic(
  audio: AudioContext,
  stream: MediaStream,
  onPcm: (base64: string) => void,
  onLevel: (rms: number) => void,
): Promise<() => void> {
  const source = audio.createMediaStreamSource(stream);
  const silent = audio.createGain();
  silent.gain.value = 0;
  let stopped = false;
  const pending: number[] = [];

  const handle = (floats: Float32Array) => {
    if (stopped || floats.length === 0) return;
    let sum = 0;
    for (let i = 0; i < floats.length; i += 1) {
      sum += floats[i] * floats[i];
      pending.push(floats[i]);
    }
    onLevel(Math.sqrt(sum / floats.length));
    const need = Math.floor(audio.sampleRate * 0.1);
    if (pending.length >= need) {
      const chunk = new Float32Array(pending.splice(0, need));
      onPcm(floatTo16kBase64(chunk, audio.sampleRate));
    }
  };

  try {
    await audio.audioWorklet.addModule('/pcm-worklet.js');
    const node = new AudioWorkletNode(audio, 'pcm-processor');
    node.port.onmessage = (event: MessageEvent<Float32Array>) => handle(event.data);
    source.connect(node);
    node.connect(silent);
    silent.connect(audio.destination);
    return () => {
      stopped = true;
      node.disconnect();
      source.disconnect();
      silent.disconnect();
    };
  } catch {
    const processor = audio.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (event) => handle(event.inputBuffer.getChannelData(0));
    source.connect(processor);
    processor.connect(silent);
    silent.connect(audio.destination);
    return () => {
      stopped = true;
      processor.disconnect();
      source.disconnect();
      silent.disconnect();
    };
  }
}
