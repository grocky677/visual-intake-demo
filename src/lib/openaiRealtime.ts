import type { Mode } from '../../shared/types';

type CaptionHandler = (role: 'assistant' | 'user', text: string, finished: boolean) => void;

export type OpenAICall = {
  close: () => void;
  setMuted: (muted: boolean) => void;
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
      voice: options.voice || 'marin',
    }),
  });
  const tokenText = await tokenResponse.text();
  const tokenBody = tokenText ? (JSON.parse(tokenText) as { value?: string; error?: string }) : {};
  if (!tokenResponse.ok || !tokenBody.value) {
    throw new Error(tokenBody.error || 'OpenAI did not open a live session.');
  }

  const pc = new RTCPeerConnection();
  const audio = document.createElement('audio');
  audio.autoplay = true;
  audio.setAttribute('playsinline', 'true');
  audio.style.display = 'none';
  document.body.appendChild(audio);
  pc.ontrack = (event) => {
    audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    void audio.play().catch(() => undefined);
  };
  const mic = options.stream.getAudioTracks()[0];
  if (mic) pc.addTrack(mic, options.stream);

  const channel = pc.createDataChannel('oai-events');
  const seenCalls = new Set<string>();
  let assistantSpeaking = false;
  let userSpeaking = false;
  let lastNudge = 0;
  let closed = false;
  let imageTimer = 0;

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

  channel.addEventListener('open', () => {
    const image = options.grabImage();
    if (image) {
      send({
        type: 'conversation.item.create',
        item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: image }] },
      });
    }
    send({ type: 'response.create' });
    imageTimer = window.setInterval(() => {
      if (closed || channel.readyState !== 'open') return;
      const frame = options.grabImage();
      if (!frame) return;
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
  const sdpResponse = await fetch('https://api.openai.com/v1/realtime/calls', {
    method: 'POST',
    body: offer.sdp,
    headers: {
      Authorization: `Bearer ${tokenBody.value}`,
      'Content-Type': 'application/sdp',
    },
  });
  const answer = await sdpResponse.text();
  if (!sdpResponse.ok || !answer.includes('v=0')) {
    pc.close();
    audio.remove();
    throw new Error('OpenAI rejected the live audio connection.');
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  options.onState('listening');

  return {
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
      audio.remove();
    },
  };
}
