import { greetingInstructions } from '../../shared/prompts';
import type { Mode } from '../../shared/types';

// 0.1s of silence. Playing it inside the tap unlocks the element for later remote audio on iOS Safari.
const SILENT_WAV =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

/** Call this synchronously inside the Start tap, before any await, and pass the result to connectOpenAI. */
export function createCallAudio(): HTMLAudioElement {
  const audio = document.createElement('audio');
  audio.setAttribute('playsinline', 'true');
  audio.setAttribute('webkit-playsinline', 'true');
  (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  audio.autoplay = true;
  audio.muted = false;
  audio.volume = 1;
  audio.setAttribute('aria-hidden', 'true');
  audio.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  audio.src = SILENT_WAV;
  document.body.appendChild(audio);
  void audio.play().catch(() => undefined);
  return audio;
}

type CaptionHandler = (role: 'assistant' | 'user', text: string, finished: boolean) => void;

export type OpenAICall = {
  close: () => void;
  setMuted: (muted: boolean) => void;
  /** Retry playback from a user tap when the browser blocked remote audio. */
  enableSound: () => void;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export async function connectOpenAI(options: {
  mode: Mode;
  businessName: string;
  apiKey: string;
  voice: string;
  stream: MediaStream;
  audio: HTMLAudioElement;
  onSoundBlocked: (blocked: boolean) => void;
  grabImage: () => string | null;
  onCaption: CaptionHandler;
  onTool: (label: string, note: string) => void;
  onState: (state: 'speaking' | 'listening') => void;
  onFailure: (message: string) => void;
}): Promise<OpenAICall> {
  const tokenResponse = await fetch('/api/realtime/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: options.mode,
      businessName: options.businessName,
      apiKey: options.apiKey || undefined,
      voice: options.voice || 'cedar',
    }),
  });
  const tokenText = await tokenResponse.text();
  let tokenBody: { value?: string; error?: string } = {};
  try {
    tokenBody = tokenText ? (JSON.parse(tokenText) as { value?: string; error?: string }) : {};
  } catch {
    tokenBody = { error: 'The server sent an unreadable session reply.' };
  }
  if (!tokenResponse.ok || !tokenBody.value) {
    throw new Error(tokenBody.error || 'OpenAI did not open a live session.');
  }

  const pc = new RTCPeerConnection();
  const audio = options.audio;
  audio.muted = false;
  audio.volume = 1;
  const tryPlay = () => {
    audio
      .play()
      .then(() => options.onSoundBlocked(false))
      .catch(() => options.onSoundBlocked(true));
  };
  audio.addEventListener('playing', () => options.onSoundBlocked(false));
  pc.ontrack = (event) => {
    audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    tryPlay();
    // iOS can accept play() and still stay paused. Check again and show the tap pill if so.
    window.setTimeout(() => {
      if (!closed && audio.paused) options.onSoundBlocked(true);
    }, 1200);
  };
  pc.onconnectionstatechange = () => {
    if (closed) return;
    if (pc.connectionState === 'failed') {
      options.onFailure('The live audio connection dropped. Tap Continue in Practice or end the call and try again.');
    }
  };
  const mic = options.stream.getAudioTracks()[0];
  if (mic) pc.addTrack(mic, options.stream);
  else pc.addTransceiver('audio', { direction: 'sendrecv' });

  const channel = pc.createDataChannel('oai-events');
  const seenCalls = new Set<string>();
  let assistantSpeaking = false;
  let userSpeaking = false;
  let lastNudge = 0;
  let closed = false;
  let imageTimer = 0;
  let greeted = false;
  let sessionReady = false;
  let channelOpen = false;

  function send(event: unknown) {
    if (channel.readyState === 'open') channel.send(JSON.stringify(event));
  }

  function finishTool(name: string, callId: string, raw: string) {
    if (!callId || seenCalls.has(callId) || name !== 'capture_clear_shot') return;
    seenCalls.add(callId);
    let label = 'Clear shot';
    let note = '';
    try {
      const parsed = JSON.parse(raw || '{}') as { label?: unknown; note?: unknown };
      if (typeof parsed.label === 'string' && parsed.label.trim()) label = parsed.label.trim();
      if (typeof parsed.note === 'string') note = parsed.note.trim();
    } catch {
      /* the shot still saves under a generic label */
    }
    options.onTool(label, note);
    send({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ saved: true, label }) },
    });
    send({ type: 'response.create' });
  }

  channel.addEventListener('message', (event) => {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(String(event.data)) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(payload.type || '');
    if (type === 'error') {
      const detail = asRecord(payload.error);
      options.onFailure(typeof detail?.message === 'string' ? detail.message : 'The live assistant hit an error.');
      return;
    }
    if (type === 'session.created' || type === 'session.updated') {
      sessionReady = true;
      maybeGreet();
      return;
    }
    if (type === 'input_audio_buffer.speech_started') {
      userSpeaking = true;
      assistantSpeaking = false;
      options.onState('listening');
      return;
    }
    if (type === 'input_audio_buffer.speech_stopped') {
      userSpeaking = false;
      return;
    }
    if (type === 'response.created') {
      assistantSpeaking = true;
      options.onState('speaking');
      return;
    }
    if (type === 'response.done' || type === 'output_audio_buffer.stopped') {
      assistantSpeaking = false;
      lastNudge = Date.now();
      options.onState('listening');
    }
    if (type === 'response.output_audio_transcript.delta' || type === 'response.audio_transcript.delta') {
      options.onCaption('assistant', String(payload.delta || ''), false);
    }
    if (type === 'response.output_audio_transcript.done' || type === 'response.audio_transcript.done') {
      options.onCaption('assistant', String(payload.transcript || ''), true);
    }
    if (type === 'conversation.item.input_audio_transcription.completed') {
      options.onCaption('user', String(payload.transcript || ''), true);
    }
    if (type === 'response.function_call_arguments.done') {
      finishTool(String(payload.name || ''), String(payload.call_id || ''), String(payload.arguments || ''));
    }
    const item = asRecord(payload.item);
    if (type === 'response.output_item.done' && item?.type === 'function_call') {
      finishTool(String(item.name || ''), String(item.call_id || ''), String(item.arguments || ''));
    }
  });

  function validImage(value: string | null): value is string {
    return typeof value === 'string' && value.startsWith('data:image/') && value.length > 200;
  }

  function maybeGreet() {
    if (greeted || closed || !channelOpen || !sessionReady || channel.readyState !== 'open') return;
    greeted = true;
    lastNudge = Date.now();
    const image = options.grabImage();
    if (validImage(image)) {
      send({
        type: 'conversation.item.create',
        item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: image }] },
      });
    }
    send({
      type: 'response.create',
      response: { instructions: greetingInstructions(options.mode, options.businessName) },
    });
  }

  channel.addEventListener('error', () => {
    if (!closed) options.onFailure('The live assistant connection had an error. Try ending the call and starting again.');
  });
  channel.addEventListener('close', () => {
    if (!closed) options.onFailure('The live assistant disconnected. Tap Continue in Practice or start the call again.');
  });

  channel.addEventListener('open', () => {
    channelOpen = true;
    // session.created normally arrives right away. If it does not, greet after a short wait anyway.
    window.setTimeout(() => {
      sessionReady = true;
      maybeGreet();
    }, 300);
    maybeGreet();
    imageTimer = window.setInterval(() => {
      if (closed || channel.readyState !== 'open') return;
      const frame = options.grabImage();
      if (!validImage(frame)) return;
      if (!greeted) return;
      send({
        type: 'conversation.item.create',
        item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: frame }] },
      });
      const idle = !assistantSpeaking && !userSpeaking && Date.now() - lastNudge > 8000;
      if (idle) {
        lastNudge = Date.now();
        send({
          type: 'response.create',
          response: {
            instructions:
              'Look only at the newest camera frame. One or two sentences. If the target is unclear, say how to move the phone. If it is clear, confirm and call capture_clear_shot, then move them to the next thing. If you already confirmed this exact view, stay quiet.',
          },
        });
      }
    }, 1800);
  });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  let sdpResponse: Response;
  try {
    sdpResponse = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      body: offer.sdp,
      headers: {
        Authorization: `Bearer ${tokenBody.value}`,
        'Content-Type': 'application/sdp',
      },
    });
  } catch {
    pc.close();
    throw new Error('Could not reach OpenAI to start the live audio. Check your connection and try again.');
  }
  const answer = await sdpResponse.text();
  if (!sdpResponse.ok || !answer.includes('v=0')) {
    pc.close();
    let detail = '';
    try {
      const parsed = JSON.parse(answer) as { error?: { message?: string } };
      detail = parsed.error?.message ? `: ${parsed.error.message.slice(0, 140)}` : '';
    } catch {
      /* body was not JSON */
    }
    throw new Error(`OpenAI rejected the live audio connection (${sdpResponse.status})${detail}`);
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  options.onState('listening');

  return {
    enableSound: () => {
      void audio.play().then(() => options.onSoundBlocked(false)).catch(() => options.onSoundBlocked(true));
    },
    setMuted: (muted) => {
      pc.getSenders().forEach((sender) => {
        if (sender.track?.kind === 'audio') sender.track.enabled = !muted;
      });
    },
    close: () => {
      if (closed) return;
      closed = true;
      window.clearInterval(imageTimer);
      try {
        channel.close();
      } catch {
        /* already closed */
      }
      pc.close();
      audio.srcObject = null;
      audio.pause();
      audio.remove();
    },
  };
}
