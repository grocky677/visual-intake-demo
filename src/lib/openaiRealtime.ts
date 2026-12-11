import { greetingInstructions, resumeGreetingInstructions } from '../../shared/prompts';
import type { Mode } from '../../shared/types';

// 0.1s of silence. Playing it inside the tap unlocks the element for later remote audio on iOS Safari.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

/** Call this synchronously inside the Start tap, before any await, and pass the result to startRealtimeCall. */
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

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
type CaptionHandler = (role: 'assistant' | 'user', text: string, finished: boolean) => void;

export type RealtimeCall = {
  close: () => void;
  setMuted: (muted: boolean) => void;
  /** Retry playback from a user tap when the browser blocked remote audio. */
  enableSound: () => void;
  /** Send the current camera frame right away (throttled), for example after a capture. */
  sendFrameNow: () => void;
};

export type RealtimeOptions = {
  mode: Mode;
  businessName: string;
  apiKey: string;
  stream: MediaStream;
  audio: HTMLAudioElement;
  /** Feeds the assistant voice into the walkthrough recording. */
  onRemoteStream?: (stream: MediaStream) => void;
  grabImage: () => string | null;
  getResumeContext: () => string;
  onCaption: CaptionHandler;
  onTool: (label: string, note: string) => void;
  onState: (state: 'speaking' | 'listening') => void;
  onStatus: (status: LiveStatus) => void;
  onSoundBlocked: (blocked: boolean) => void;
  /** A problem retrying cannot fix, such as a missing key. */
  onFatal: (message: string) => void;
  log?: (message: string) => void;
};

const FRAME_EVERY_MS = 2800;
const FRAME_MIN_GAP_MS = 1200;
const MAX_BUFFERED = 256 * 1024;
const BACKOFF_MS = [400, 1000, 2000, 3500, 5000, 8000];
const CONNECT_TIMEOUT_MS = 15000;
const DISCONNECT_GRACE_MS = 3500;

export function backoffDelay(failures: number): number {
  return BACKOFF_MS[Math.min(Math.max(failures, 0), BACKOFF_MS.length - 1)];
}

function offlineNow(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function validImage(value: string | null): value is string {
  return typeof value === 'string' && value.startsWith('data:image/') && value.length > 200;
}

type Link = {
  id: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
  ready: boolean;
  opened: boolean;
  started: boolean;
};

/**
 * One live call that survives network changes. It never falls back to a browser voice: when the
 * connection drops it reports reconnecting or offline, keeps the camera and recording running,
 * and opens a fresh OpenAI session (with notes from the call so far) until the caller hangs up.
 */
export function startRealtimeCall(options: RealtimeOptions): RealtimeCall {
  const audio = options.audio;
  const log = options.log ?? (() => undefined);
  let closed = false;
  let muted = false;
  let greeted = false;
  let failures = 0;
  let linkSeq = 0;
  let link: Link | null = null;
  let connecting = false;
  let status: LiveStatus | '' = '';
  let retryTimer = 0;
  let graceTimer = 0;
  let connectTimer = 0;
  let frameTimer = 0;
  let lastFrameAt = 0;
  let assistantSpeaking = false;
  const seenCalls = new Set<string>();
  const isClosed = () => closed;

  audio.muted = false;
  audio.volume = 1;

  function setStatus(next: LiveStatus) {
    if (status === next) return;
    status = next;
    log('status ' + next);
    options.onStatus(next);
  }

  function tryPlay() {
    audio
      .play()
      .then(() => options.onSoundBlocked(false))
      .catch(() => options.onSoundBlocked(true));
  }
  const onPlaying = () => options.onSoundBlocked(false);
  audio.addEventListener('playing', onPlaying);

  function send(target: Link | null, event: unknown): boolean {
    if (!target || target !== link || target.channel.readyState !== 'open') return false;
    try {
      target.channel.send(JSON.stringify(event));
      return true;
    } catch {
      return false;
    }
  }

  function sendFrame(force: boolean) {
    const current = link;
    if (!current || !current.started || current.channel.readyState !== 'open') return;
    const now = Date.now();
    if (!force && now - lastFrameAt < FRAME_MIN_GAP_MS) return;
    if (current.channel.bufferedAmount > MAX_BUFFERED) return;
    const frame = options.grabImage();
    if (!validImage(frame)) return;
    if (send(current, { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: frame }] } })) {
      lastFrameAt = now;
    }
  }

  function startConversation(current: Link) {
    if (current.started || current !== link || !current.opened || !current.ready) return;
    current.started = true;
    window.clearTimeout(connectTimer);
    failures = 0;
    setStatus('live');
    sendFrame(true);
    const instructions = greeted ? resumeGreetingInstructions() : greetingInstructions(options.mode, options.businessName);
    greeted = true;
    send(current, { type: 'response.create', response: { instructions } });
    window.clearInterval(frameTimer);
    frameTimer = window.setInterval(() => sendFrame(false), FRAME_EVERY_MS);
  }

  function finishTool(current: Link, name: string, callId: string, raw: string) {
    if (!callId || seenCalls.has(callId) || name !== 'capture_clear_shot') return;
    seenCalls.add(callId);
    let label = 'Clear shot';
    let note = '';
    try {
      const parsed = JSON.parse(raw || '{}') as { label?: unknown; note?: unknown };
      if (typeof parsed.label === 'string' && parsed.label.trim()) label = parsed.label.trim().slice(0, 60);
      if (typeof parsed.note === 'string') note = parsed.note.trim().slice(0, 300);
    } catch {
      /* the shot still saves under a generic label */
    }
    options.onTool(label, note);
    send(current, {
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ saved: true, label }) },
    });
    send(current, { type: 'response.create' });
  }

  function onMessage(current: Link, raw: unknown) {
    if (current !== link) return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(String(raw)) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(payload.type || '');
    if (type === 'session.created' || type === 'session.updated') {
      current.ready = true;
      startConversation(current);
      return;
    }
    if (type === 'error') {
      const detail = asRecord(payload.error);
      // Most realtime errors are recoverable (for example a response cancelled mid-turn). Log, do not drop the call.
      log('realtime error: ' + (typeof detail?.message === 'string' ? detail.message : 'unknown'));
      return;
    }
    if (type === 'input_audio_buffer.speech_started') {
      assistantSpeaking = false;
      options.onState('listening');
      sendFrame(false);
      return;
    }
    if (type === 'response.created') {
      assistantSpeaking = true;
      options.onState('speaking');
      return;
    }
    if (type === 'response.done' || type === 'output_audio_buffer.stopped') {
      if (assistantSpeaking || type === 'output_audio_buffer.stopped') options.onState('listening');
      assistantSpeaking = false;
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
      finishTool(current, String(payload.name || ''), String(payload.call_id || ''), String(payload.arguments || ''));
    }
    const item = asRecord(payload.item);
    if (type === 'response.output_item.done' && item?.type === 'function_call') {
      finishTool(current, String(item.name || ''), String(item.call_id || ''), String(item.arguments || ''));
    }
  }

  function dropLink() {
    const current = link;
    link = null;
    window.clearInterval(frameTimer);
    window.clearTimeout(graceTimer);
    window.clearTimeout(connectTimer);
    if (!current) return;
    try {
      current.channel.close();
    } catch {
      /* already closed */
    }
    try {
      current.pc.close();
    } catch {
      /* already closed */
    }
  }

  function scheduleRetry(immediate = false) {
    if (closed) return;
    window.clearTimeout(retryTimer);
    const delay = immediate ? 0 : backoffDelay(failures);
    failures += 1;
    retryTimer = window.setTimeout(() => void connect(), delay);
  }

  /** The current link is gone or stuck. Tear it down and open a new one. */
  function recover(reason: string) {
    if (closed) return;
    log('recover: ' + reason);
    dropLink();
    setStatus(offlineNow() ? 'offline' : greeted ? 'reconnecting' : 'connecting');
    // The online event also reconnects right away; the backoff retry covers browsers that never fire it.
    scheduleRetry();
  }

  async function connect() {
    if (closed || connecting || link) return;
    window.clearTimeout(retryTimer);
    if (offlineNow()) {
      setStatus('offline');
      scheduleRetry();
      return;
    }
    connecting = true;
    setStatus(greeted ? 'reconnecting' : 'connecting');
    const id = ++linkSeq;
    let pc: RTCPeerConnection | null = null;
    try {
      const tokenResponse = await fetch('/api/realtime/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          mode: options.mode,
          businessName: options.businessName,
          apiKey: options.apiKey || undefined,
          resumeContext: greeted ? options.getResumeContext() : undefined,
        }),
      });
      const tokenText = await tokenResponse.text();
      let tokenBody: { value?: string; error?: string } = {};
      try {
        tokenBody = tokenText ? (JSON.parse(tokenText) as { value?: string; error?: string }) : {};
      } catch {
        tokenBody = {};
      }
      if (tokenResponse.status === 400) {
        // Missing key or bad mode. Retrying cannot fix it.
        connecting = false;
        options.onFatal(tokenBody.error || 'Live voice is not set up on the server.');
        return;
      }
      if (!tokenResponse.ok || !tokenBody.value) throw new Error('session ' + tokenResponse.status);
      if (closed || id !== linkSeq) {
        connecting = false;
        return;
      }

      pc = new RTCPeerConnection();
      const channel = pc.createDataChannel('oai-events');
      const current: Link = { id, pc, channel, ready: false, opened: false, started: false };
      link = current;

      pc.ontrack = (event) => {
        if (current !== link) return;
        const remote = event.streams[0] ?? new MediaStream([event.track]);
        audio.srcObject = remote;
        tryPlay();
        options.onRemoteStream?.(remote);
        window.setTimeout(() => {
          if (!closed && current === link && audio.paused) options.onSoundBlocked(true);
        }, 1200);
      };
      const watch = () => {
        if (current !== link || closed) return;
        const state = current.pc.connectionState;
        const ice = current.pc.iceConnectionState;
        if (state === 'failed' || ice === 'failed' || state === 'closed') {
          recover('peer ' + state + '/' + ice);
          return;
        }
        if (state === 'disconnected' || ice === 'disconnected') {
          // Wi-Fi to cellular hand-offs often heal on their own. Give it a moment, then rebuild.
          setStatus(greeted ? 'reconnecting' : 'connecting');
          window.clearTimeout(graceTimer);
          graceTimer = window.setTimeout(() => {
            if (current !== link) return;
            const s = current.pc.connectionState;
            if (s !== 'connected') recover('still ' + s);
          }, DISCONNECT_GRACE_MS);
          return;
        }
        if (state === 'connected' && current.started) {
          window.clearTimeout(graceTimer);
          setStatus('live');
        }
      };
      pc.onconnectionstatechange = watch;
      pc.oniceconnectionstatechange = watch;

      const mic = options.stream.getAudioTracks().find((track) => track.readyState === 'live');
      if (mic) {
        const sender = pc.addTrack(mic, options.stream);
        if (sender.track) sender.track.enabled = !muted;
      } else {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }

      channel.addEventListener('message', (event) => onMessage(current, event.data));
      channel.addEventListener('open', () => {
        current.opened = true;
        // session.created normally arrives right away. If it does not, start anyway after a short wait.
        window.setTimeout(() => {
          current.ready = true;
          startConversation(current);
        }, 400);
        startConversation(current);
      });
      channel.addEventListener('close', () => {
        if (current === link && !closed) recover('data channel closed');
      });

      window.clearTimeout(connectTimer);
      connectTimer = window.setTimeout(() => {
        if (current === link && !current.started) recover('connect timeout');
      }, CONNECT_TIMEOUT_MS);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdpResponse = await fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST',
        body: offer.sdp,
        headers: {
          Authorization: 'Bearer ' + tokenBody.value,
          'Content-Type': 'application/sdp',
        },
      });
      const answer = await sdpResponse.text();
      if (!sdpResponse.ok || !answer.includes('v=0')) throw new Error('sdp ' + sdpResponse.status);
      if (current !== link || closed) {
        connecting = false;
        return;
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      connecting = false;
    } catch (error) {
      connecting = false;
      log('connect failed: ' + (error instanceof Error ? error.message : 'unknown'));
      if (link && link.id === id) dropLink();
      else if (pc) {
        try {
          pc.close();
        } catch {
          /* ignore */
        }
      }
      if (isClosed()) return;
      setStatus(offlineNow() ? 'offline' : greeted ? 'reconnecting' : 'connecting');
      scheduleRetry();
    }
  }

  let offlineTimer = 0;
  const onOnline = () => {
    if (closed) return;
    log('online');
    window.clearTimeout(offlineTimer);
    if (link && link.started && link.pc.connectionState === 'connected') {
      setStatus('live');
      return;
    }
    if (!link || !link.started || link.pc.connectionState !== 'connected') {
      failures = 0;
      if (!connecting) {
        dropLink();
        scheduleRetry(true);
      }
    }
  };
  const onOffline = () => {
    if (closed) return;
    log('offline');
    setStatus('offline');
    // A real loss of network kills the media path. If it lasts, rebuild the link once the signal is back.
    window.clearTimeout(offlineTimer);
    offlineTimer = window.setTimeout(() => {
      if (!closed && offlineNow()) {
        dropLink();
        setStatus('offline');
        scheduleRetry();
      }
    }, 2500);
  };
  const onVisible = () => {
    if (closed || document.visibilityState !== 'visible') return;
    if (audio.paused && audio.srcObject) tryPlay();
    if (!link && !connecting) scheduleRetry(true);
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);

  void connect();

  return {
    enableSound: () => tryPlay(),
    sendFrameNow: () => sendFrame(false),
    setMuted: (next) => {
      muted = next;
      link?.pc.getSenders().forEach((sender) => {
        if (sender.track?.kind === 'audio') sender.track.enabled = !next;
      });
    },
    close: () => {
      if (closed) return;
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(offlineTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      dropLink();
      audio.removeEventListener('playing', onPlaying);
      audio.srcObject = null;
      audio.pause();
      audio.remove();
    },
  };
}
