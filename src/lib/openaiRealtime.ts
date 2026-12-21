import { greetingInstructions, resumeGreetingInstructions } from '../runtimeCopy';
import { COMPLETE_CALL_TOOL_NAME } from '../../shared/callFlow';
import type { Intake } from '../../shared/intake';
import { apiUrl, apiWsUrl } from './endpoint';
import { floatToPcm16Base64, pcm16Base64ToFloat } from '../../shared/pcm';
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
export type Transport = 'webrtc' | 'websocket';
type CaptionHandler = (role: 'assistant' | 'user', text: string, finished: boolean) => void;

export type RealtimeCall = {
  nudge: (text: string) => void;
  roll: () => void;
  close: () => void;
  setMuted: (muted: boolean) => void;
  enableSound: () => void;
  sendFrameNow: () => void;
  playbackIdle: () => boolean;
};

export type RealtimeOptions = {
  mode: Mode;
  businessName: string;
  apiKey: string;
  intake?: Intake | null;
  stream: MediaStream;
  audio: HTMLAudioElement;
  /** Shared, unlocked AudioContext (needed for the WebSocket transport). */
  audioContext?: AudioContext | null;
  /** Web Audio node that feeds the walkthrough recording. */
  mixInput?: AudioNode | null;
  /** Feeds the assistant voice (WebRTC) into the walkthrough recording. */
  onRemoteStream?: (stream: MediaStream) => void;
  grabImage: () => string | null;
  getResumeContext: () => string;
  onCaption: CaptionHandler;
  onTool: (label: string, note: string) => void;
  onState: (state: 'speaking' | 'listening') => void;
  onStatus: (status: LiveStatus) => void;
  onTransport?: (transport: Transport) => void;
  onSoundBlocked: (blocked: boolean) => void;
  onFatal: (message: string) => void;
  log?: (message: string) => void;
  /** Skip WebRTC and use the WebSocket transport from the start. */
  forceWebSocket?: boolean;
  recordingOptOut?: boolean;
  /** Fired after the assistant asks to complete the call. The session still waits for playback. */
  onCallComplete?: () => void;
};

/** Mic level that counts as the caller speaking while the assistant is audible. */
const HELD_SPEECH_RMS = 0.03;
const FRAME_EVERY_MS = 2800;
const FRAME_MIN_GAP_MS = 1200;
const MAX_BUFFERED = 256 * 1024;
const BACKOFF_MS = [300, 800, 1500, 3000, 5000, 8000];
const FETCH_TIMEOUT_MS = 8000;
const RTC_CONNECT_TIMEOUT_MS = 7000;
const WS_CONNECT_TIMEOUT_MS = 10000;
const DISCONNECT_GRACE_MS = 3500;
const ICE_SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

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
  kind: Transport;
  pc: RTCPeerConnection | null;
  channel: RTCDataChannel | null;
  ws: WebSocket | null;
  ready: boolean;
  opened: boolean;
  started: boolean;
  cleanup: (() => void)[];
};

function linkOpen(link: Link): boolean {
  if (link.kind === 'websocket') return link.ws?.readyState === WebSocket.OPEN;
  return link.channel?.readyState === 'open';
}

function linkBuffered(link: Link): number {
  return link.kind === 'websocket' ? link.ws?.bufferedAmount ?? 0 : link.channel?.bufferedAmount ?? 0;
}

/**
 * One live call that survives network changes. It tries WebRTC first and switches to a WebSocket relay
 * over HTTPS (port 443) whenever WebRTC cannot connect, which is common on cellular data. It never falls
 * back to a browser voice: while reconnecting the camera and recording keep running and a fresh cedar
 * session resumes with notes from the call so far.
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
  let transport: Transport = options.forceWebSocket || typeof RTCPeerConnection === 'undefined' ? 'websocket' : 'webrtc';
  let retryTimer = 0;
  let graceTimer = 0;
  let connectTimer = 0;
  let frameTimer = 0;
  let offlineTimer = 0;
  let lastFrameAt = 0;
  let assistantSpeaking = false;
  let lastAudibleAt = 0;
  let remoteAnalyser: AnalyserNode | null = null;
  let remoteMonitor: number | null = null;
  let completeRequested = false;
  const aborts = new Set<AbortController>();
  const seenCalls = new Set<string>();
  const isClosed = () => closed;

  // WebSocket audio state
  const ctx = options.audioContext ?? null;
  let playGain: GainNode | null = null;
  let playEnd = 0;
  let playing: AudioBufferSourceNode[] = [];
  let micStop: (() => void) | null = null;

  audio.muted = false;
  audio.volume = 1;
  options.onTransport?.(transport);

  function setStatus(next: LiveStatus) {
    if (status === next) return;
    status = next;
    log('status ' + next + ' via ' + transport);
    options.onStatus(next);
  }

  function useWebSocket(reason: string) {
    if (transport === 'websocket') return;
    transport = 'websocket';
    log('switching to websocket: ' + reason);
    options.onTransport?.(transport);
  }

  function tryPlay() {
    audio
      .play()
      .then(() => options.onSoundBlocked(false))
      .catch(() => options.onSoundBlocked(true));
  }
  const onPlaying = () => options.onSoundBlocked(false);
  audio.addEventListener('playing', onPlaying);

  async function timedFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    aborts.add(controller);
    const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
      aborts.delete(controller);
    }
  }

  function send(target: Link | null, event: unknown): boolean {
    if (!target || target !== link || !linkOpen(target)) return false;
    try {
      const data = JSON.stringify(event);
      if (target.kind === 'websocket') target.ws?.send(data);
      else target.channel?.send(data);
      return true;
    } catch {
      return false;
    }
  }

  function sendFrame(force: boolean) {
    const current = link;
    if (!current || !current.started || !linkOpen(current)) return;
    const now = Date.now();
    if (!force && now - lastFrameAt < FRAME_MIN_GAP_MS) return;
    if (linkBuffered(current) > MAX_BUFFERED) return;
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
    const instructions = greeted ? resumeGreetingInstructions() : greetingInstructions(options.mode, options.businessName, Boolean(options.recordingOptOut), options.intake);
    greeted = true;
    send(current, { type: 'response.create', response: { instructions } });
    window.clearInterval(frameTimer);
    frameTimer = window.setInterval(() => sendFrame(false), FRAME_EVERY_MS);
  }

  function remoteQuiet(): boolean {
    if (!remoteAnalyser) return lastAudibleAt > 0 && Date.now() - lastAudibleAt > 900;
    const data = new Uint8Array(remoteAnalyser.fftSize);
    remoteAnalyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const centered = (data[i] - 128) / 128;
      sum += centered * centered;
    }
    const rms = Math.sqrt(sum / data.length);
    if (rms > 0.02) lastAudibleAt = Date.now();
    return rms <= 0.02 && Date.now() - lastAudibleAt > 500;
  }

  function watchRemote(stream: MediaStream) {
    const context = options.audioContext;
    if (!context) return;
    try {
      const source = context.createMediaStreamSource(stream);
      remoteAnalyser = context.createAnalyser();
      remoteAnalyser.fftSize = 512;
      source.connect(remoteAnalyser);
    } catch {
      remoteAnalyser = null;
    }
  }

  function playbackIdle(): boolean {
    if (assistantSpeaking) return false;
    if (transport === 'websocket') {
      if (playing.length) return false;
      if (ctx && playEnd > ctx.currentTime + 0.05) return false;
      return Date.now() - lastAudibleAt > 350;
    }
    return remoteQuiet();
  }

  function maybeFinishCall() {
    if (!completeRequested || closed) return;
    if (!playbackIdle()) return;
    completeRequested = false;
    options.onCallComplete?.();
  }

  function requestComplete() {
    completeRequested = true;
    maybeFinishCall();
  }

  function finishTool(current: Link, name: string, callId: string, raw: string) {
    if (!callId || seenCalls.has(callId)) return;
    if (name === COMPLETE_CALL_TOOL_NAME) {
      seenCalls.add(callId);
      send(current, {
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ completed: true }) },
      });
      requestComplete();
      return;
    }
    if (name !== 'capture_clear_shot') return;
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

  // ---- WebSocket audio: playback through Web Audio (speakers + recording) ----
  function ensurePlayGain(): GainNode | null {
    if (!ctx) return null;
    if (!playGain) {
      playGain = ctx.createGain();
      playGain.gain.value = 1;
      playGain.connect(ctx.destination);
      if (options.mixInput) playGain.connect(options.mixInput);
    }
    return playGain;
  }

  function playChunk(base64: string) {
    const gain = ensurePlayGain();
    if (!ctx || !gain) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const floats = pcm16Base64ToFloat(base64);
    if (!floats.length) return;
    const buffer = ctx.createBuffer(1, floats.length, 24000);
    buffer.getChannelData(0).set(floats);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    const startAt = Math.max(ctx.currentTime + 0.03, playEnd);
    source.start(startAt);
    playEnd = startAt + buffer.duration;
    lastAudibleAt = Date.now() + Math.round(buffer.duration * 1000);
    playing.push(source);
    source.onended = () => {
      playing = playing.filter((item) => item !== source);
      if (!playing.length && !assistantSpeaking) {
        options.onState('listening');
        maybeFinishCall();
      }
    };
  }

  /** The assistant is (or is about to be) audible. The mic is held back so the speaker is not heard as the caller. */
  function assistantAudible(): boolean {
    return !!ctx && playEnd > ctx.currentTime - 0.25;
  }

  async function startWsMic(current: Link) {
    if (!ctx || micStop) return;
    const track = options.stream.getAudioTracks().find((item) => item.readyState === 'live');
    if (!track) return;
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const silent = ctx.createGain();
    silent.gain.value = 0;
    let pending: Float32Array[] = [];
    let pendingLength = 0;
    let held: Float32Array[] = [];
    let heldLength = 0;
    let lastLoud = 0;
    const flushAt = Math.round(ctx.sampleRate * 0.1);
    const handle = (floats: Float32Array) => {
      const target = link;
      if (!target || target.kind !== 'websocket' || !target.started) return;
      if (muted) {
        pending = [];
        pendingLength = 0;
        held = [];
        heldLength = 0;
        return;
      }
      if (assistantAudible()) {
        // Never send the speaker back as the caller, but keep clearly spoken words so a caller who talks over the assistant is not lost.
        let sum = 0;
        for (let i = 0; i < floats.length; i += 1) sum += floats[i] * floats[i];
        const now = performance.now();
        if (Math.sqrt(sum / Math.max(1, floats.length)) > HELD_SPEECH_RMS) lastLoud = now;
        pending = [];
        pendingLength = 0;
        if (now - lastLoud < 450) {
          held.push(floats);
          heldLength += floats.length;
          while (heldLength > ctx.sampleRate * 8 && held.length > 1) heldLength -= held.shift()!.length;
        }
        return;
      }
      if (held.length) {
        pending = held;
        pendingLength = heldLength;
        held = [];
        heldLength = 0;
      }
      pending.push(floats);
      pendingLength += floats.length;
      if (pendingLength < flushAt) return;
      const joined = new Float32Array(pendingLength);
      let offset = 0;
      for (const part of pending) {
        joined.set(part, offset);
        offset += part.length;
      }
      pending = [];
      pendingLength = 0;
      send(target, { type: 'input_audio_buffer.append', audio: floatToPcm16Base64(joined, ctx.sampleRate) });
    };
    try {
      await ctx.audioWorklet.addModule('/pcm-worklet.js');
      const node = new AudioWorkletNode(ctx, 'pcm-processor');
      node.port.onmessage = (event: MessageEvent<Float32Array>) => handle(event.data);
      source.connect(node);
      node.connect(silent);
      silent.connect(ctx.destination);
      micStop = () => {
        node.port.onmessage = null;
        source.disconnect();
        node.disconnect();
        silent.disconnect();
      };
    } catch {
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => handle(new Float32Array(event.inputBuffer.getChannelData(0)));
      source.connect(processor);
      processor.connect(silent);
      silent.connect(ctx.destination);
      micStop = () => {
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        silent.disconnect();
      };
    }
    void current;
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
    if (type === 'relay.ready') {
      current.opened = true;
      current.ready = true;
      void startWsMic(current);
      startConversation(current);
      return;
    }
    if (type === 'relay.error') {
      const message = String(payload.message || 'relay error');
      if (/api key/i.test(message)) {
        options.onFatal(message);
        return;
      }
      recover('relay: ' + message);
      return;
    }
    if (type === 'session.created' || type === 'session.updated') {
      if (current.kind === 'webrtc') {
        current.ready = true;
        startConversation(current);
      }
      return;
    }
    if (type === 'error') {
      const detail = asRecord(payload.error);
      log('realtime error: ' + (typeof detail?.message === 'string' ? detail.message : 'unknown'));
      return;
    }
    if (type === 'input_audio_buffer.speech_started') {
      // The assistant keeps talking (interrupt_response is off). Never stop or flush its audio here.
      sendFrame(false);
      return;
    }
    if (type === 'response.created') {
      assistantSpeaking = true;
      lastAudibleAt = Date.now();
      options.onState('speaking');
      return;
    }
    if (type === 'response.output_audio.delta' || type === 'response.audio.delta') {
      if (current.kind === 'websocket' && typeof payload.delta === 'string') playChunk(payload.delta);
      return;
    }
    if (type === 'response.done' || type === 'output_audio_buffer.stopped') {
      assistantSpeaking = false;
      if (type === 'output_audio_buffer.stopped') lastAudibleAt = Date.now();
      if (current.kind === 'webrtc' || !playing.length) options.onState('listening');
      maybeFinishCall();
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
    for (const controller of aborts) controller.abort();
    aborts.clear();
    window.clearInterval(frameTimer);
    window.clearTimeout(graceTimer);
    window.clearTimeout(connectTimer);
    if (!current) return;
    for (const fn of current.cleanup) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    try {
      current.channel?.close();
    } catch {
      /* already closed */
    }
    try {
      current.pc?.close();
    } catch {
      /* already closed */
    }
    try {
      current.ws?.close();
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

  function recover(reason: string) {
    if (closed) return;
    log('recover: ' + reason);
    const wasRtc = link?.kind === 'webrtc';
    const neverStarted = link ? !link.started : true;
    dropLink();
    connecting = false;
    // WebRTC that cannot connect (or drops) is usually a network that blocks UDP. Stay on WebSocket for this call.
    if (wasRtc && (neverStarted || !offlineNow())) useWebSocket(reason);
    setStatus(offlineNow() ? 'offline' : greeted ? 'reconnecting' : 'connecting');
    scheduleRetry(wasRtc && transport === 'websocket' && !offlineNow());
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
    try {
      if (transport === 'websocket') connectWs();
      else await connectRtc();
    } catch (error) {
      connecting = false;
      log('connect failed: ' + (error instanceof Error ? error.message : 'unknown'));
      if (isClosed()) return;
      recover('connect failed');
    }
  }

  function connectWs() {
    const id = ++linkSeq;
    const ws = new WebSocket(apiWsUrl('/api/realtime/ws'));
    const current: Link = { id, kind: 'websocket', pc: null, channel: null, ws, ready: false, opened: false, started: false, cleanup: [] };
    link = current;
    current.cleanup.push(() => {
      micStop?.();
      micStop = null;
    });
    ws.onopen = () => {
      connecting = false;
      ws.send(
        JSON.stringify({
          type: 'relay.start',
          mode: options.mode,
          businessName: options.businessName,
          intake: options.intake ?? undefined,
          resumeContext: greeted ? options.getResumeContext() : undefined,
        }),
      );
    };
    ws.onmessage = (event) => onMessage(current, event.data);
    ws.onclose = () => {
      connecting = false;
      if (current === link && !closed) recover('websocket closed');
    };
    ws.onerror = () => undefined;
    window.clearTimeout(connectTimer);
    connectTimer = window.setTimeout(() => {
      if (current === link && !current.started) recover('websocket connect timeout');
    }, WS_CONNECT_TIMEOUT_MS);
  }

  async function connectRtc() {
    const id = ++linkSeq;
    const tokenResponse = await timedFetch(apiUrl('/api/realtime/session'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({
        mode: options.mode,
        businessName: options.businessName,
        apiKey: options.apiKey || undefined,
        intake: options.intake ?? undefined,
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
      connecting = false;
      options.onFatal(tokenBody.error || 'Live voice is not set up on the server.');
      return;
    }
    if (!tokenResponse.ok || !tokenBody.value) throw new Error('session ' + tokenResponse.status);
    if (closed || id !== linkSeq) {
      connecting = false;
      return;
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const channel = pc.createDataChannel('oai-events');
    const current: Link = { id, kind: 'webrtc', pc, channel, ws: null, ready: false, opened: false, started: false, cleanup: [] };
    link = current;

    pc.ontrack = (event) => {
      if (current !== link) return;
      const remote = event.streams[0] ?? new MediaStream([event.track]);
      audio.srcObject = remote;
      watchRemote(remote);
      tryPlay();
      options.onRemoteStream?.(remote);
      window.setTimeout(() => {
        if (!closed && current === link && audio.paused) options.onSoundBlocked(true);
      }, 1200);
    };
    const watch = () => {
      if (current !== link || closed) return;
      const state = pc.connectionState;
      const ice = pc.iceConnectionState;
      if (state === 'failed' || ice === 'failed' || state === 'closed') {
        recover('peer ' + state + '/' + ice);
        return;
      }
      if (state === 'disconnected' || ice === 'disconnected') {
        setStatus(greeted ? 'reconnecting' : 'connecting');
        window.clearTimeout(graceTimer);
        graceTimer = window.setTimeout(() => {
          if (current === link && pc.connectionState !== 'connected') recover('still ' + pc.connectionState);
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
      if (current === link && !current.started) recover('webrtc connect timeout');
    }, RTC_CONNECT_TIMEOUT_MS);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    // Give ICE a brief moment to gather (STUN), but never block on it.
    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const done = () => resolve();
      pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && done());
      window.setTimeout(done, 1000);
    });
    if (current !== link || closed) {
      connecting = false;
      return;
    }
    const sdpResponse = await timedFetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      body: pc.localDescription?.sdp || offer.sdp,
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
  }

  const onOnline = () => {
    if (closed) return;
    log('online');
    window.clearTimeout(offlineTimer);
    if (link && link.started && linkOpen(link) && (link.kind === 'websocket' || link.pc?.connectionState === 'connected')) {
      setStatus('live');
      return;
    }
    failures = 0;
    if (!connecting) {
      dropLink();
      scheduleRetry(true);
    }
  };
  const onOffline = () => {
    if (closed) return;
    log('offline');
    setStatus('offline');
    window.clearTimeout(offlineTimer);
    offlineTimer = window.setTimeout(() => {
      if (!closed && offlineNow()) {
        dropLink();
        connecting = false;
        setStatus('offline');
        scheduleRetry();
      }
    }, 2500);
  };
  const onVisible = () => {
    if (closed || document.visibilityState !== 'visible') return;
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    if (audio.paused && audio.srcObject) tryPlay();
    if (!link && !connecting) scheduleRetry(true);
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);

  remoteMonitor = window.setInterval(() => {
    if (closed) return;
    if (transport === 'webrtc') remoteQuiet();
    maybeFinishCall();
  }, 160);

  void connect();

  return {
    nudge: (text: string) => {
      const note = text.replace(/\s+/g, ' ').trim().slice(0, 400);
      if (!note || !link?.started) return;
      send(link, { type: 'response.create', response: { instructions: note } });
    },
    roll: () => {
      if (closed || !greeted) return;
      log('session rollover');
      dropLink();
      connecting = false;
      scheduleRetry(true);
    },
    enableSound: () => {
      if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      tryPlay();
    },
    sendFrameNow: () => sendFrame(false),
    playbackIdle,
    setMuted: (next) => {
      muted = next;
      link?.pc?.getSenders().forEach((sender) => {
        if (sender.track?.kind === 'audio') sender.track.enabled = !next;
      });
    },
    close: () => {
      if (closed) return;
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(offlineTimer);
      if (remoteMonitor) window.clearInterval(remoteMonitor);
      remoteMonitor = null;
      remoteAnalyser = null;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      dropLink();
      for (const source of playing) {
        try {
          source.stop();
        } catch {
          /* ignore */
        }
      }
      playing = [];
      try {
        playGain?.disconnect();
      } catch {
        /* ignore */
      }
      audio.removeEventListener('playing', onPlaying);
      audio.srcObject = null;
      audio.pause();
      audio.remove();
    },
  };
}
