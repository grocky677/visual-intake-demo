import { useEffect, useRef, useState } from 'react';
import { createBrief, uploadRecording } from '../api';
import { getAudioContext, getPlaybackEnd, playPcmBase64, stopPlayback, unlockAudio } from '../lib/audio';
import { grabFrame } from '../lib/capture';
import { startMic } from '../lib/mic';
import { createCallMixer, type CallMixer } from '../lib/callMix';
import { createCallAudio, startRealtimeCall, type LiveStatus, type RealtimeCall } from '../lib/openaiRealtime';
import { startWalkthrough, type RecorderHandle } from '../lib/recorder';
import { CALL_AUDIO_CONSTRAINTS, measureLatency, shouldRollSession } from '../../shared/callMedia';
import { hvacCallPlan, missedForCall } from '../../shared/hvacSurvey';
import { assessFrame, frameCoach, type FrameHint } from '../../shared/frameQuality';
import type { RelayServerMessage } from '../../shared/live';
import type { Intake } from '../../shared/intake';
import { practiceSteps, type PracticeStep } from '../../shared/practice';
import { safetyBanner } from '../../shared/triage';
import type { CreateBriefInput, Mode, TranscriptLine, VisualBrief } from '../../shared/types';

type Engine = 'practice' | 'openai' | 'gemini';
type Phase = 'idle' | 'starting' | 'live' | 'ending' | 'done';
type Indicator = 'connecting' | 'speaking' | 'listening';
type Shot = { label: string; dataUrl: string; kind: 'manual' | 'auto' | 'step'; at: number; quality?: string; score?: number };
type Facing = 'user' | 'environment';

type RecHandle = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onresult: ((event: RecEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

type RecEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

export type StartArgs = {
  mode: Mode;
  engine: Engine;
  apiKey: string;
  businessName: string;
  customerName: string;
  customerPhone: string;
  /** Audio element created and unlocked synchronously inside the Start tap. */
  audioEl?: HTMLAudioElement;
  /** Mixer created inside the Start tap so the recording hears both sides. */
  mixer?: CallMixer;
  /** Answers from the pre-call form. */
  intake?: Intake | null;
  address?: string;
  consentAt?: number | null;
  recordingOptOut?: boolean;
  consentChoice?: 'yes' | 'no';
  tenantSlug?: string;
};

function mediaError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') {
    return 'Camera permission was blocked. On iPhone, allow Camera and Microphone for this site in Settings, then try again.';
  }
  if (name === 'NotFoundError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is in use by another app.';
  return 'Could not open the camera. You can try again.';
}

function mergeChunk(current: string, incoming: string): string {
  const next = incoming.trim();
  if (!next) return current;
  if (!current) return next;
  if (next.startsWith(current) || current.startsWith(next)) return next.length >= current.length ? next : current;
  if (current.endsWith(next)) return current;
  const spacer = current.endsWith(' ') || next.startsWith(' ') ? '' : ' ';
  return `${current}${spacer}${next}`;
}

function capShots(prev: Shot[], shot: Shot): Shot[] {
  if (prev.length < 12) return [...prev, shot];
  if (shot.kind === 'manual' || shot.kind === 'step') {
    const autoIndex = prev.findIndex((item) => item.kind === 'auto');
    if (autoIndex >= 0) {
      const copy = prev.slice();
      copy.splice(autoIndex, 1);
      return [...copy, shot];
    }
  }
  return prev;
}

function sampleFrame(video: HTMLVideoElement | null) {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(video, 0, 0, 64, 48);
    return assessFrame(ctx.getImageData(0, 0, 64, 48).data, 64, 48);
  } catch {
    return null;
  }
}

async function openStream(facing: Facing): Promise<MediaStream> {
  const video = { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } };
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: CALL_AUDIO_CONSTRAINTS,
      video,
    });
  } catch (error) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video });
    } catch {
      throw error;
    }
  }
}

function recognitionCtor(): (new () => RecHandle) | null {
  const host = window as Window & {
    SpeechRecognition?: new () => RecHandle;
    webkitSpeechRecognition?: new () => RecHandle;
  };
  return host.SpeechRecognition || host.webkitSpeechRecognition || null;
}

function pickVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis?.getVoices?.() ?? [];
  const ranked = [/Samantha/i, /Aaron/i, /Siri/i, /Google US English/i, /Natural/i, /en-US/i];
  for (const pattern of ranked) {
    const voice = voices.find((item) => pattern.test(`${item.name} ${item.lang}`) && item.lang.toLowerCase().startsWith('en'));
    if (voice) return voice;
  }
  return voices.find((item) => item.lang.toLowerCase().startsWith('en'));
}

export function useCallSession() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const stopMicRef = useRef<(() => void) | null>(null);
  const recRef = useRef<RecHandle | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const engineRef = useRef<Engine>('practice');
  const modeRef = useRef<Mode>('hvac');
  const facingRef = useRef<Facing>('environment');
  const mutedRef = useRef(false);
  const hearingRef = useRef(false);
  const readyRef = useRef(false);
  const intentionalClose = useRef(false);
  const mounted = useRef(true);
  const keyRef = useRef('');
  const nameRef = useRef('');
  const phoneRef = useRef('');
  const addressRef = useRef('');
  const businessRef = useRef('');
  const stepsRef = useRef<PracticeStep[]>([]);
  const stepIndexRef = useRef(0);
  const snapshotsRef = useRef<Shot[]>([]);
  const transcriptRef = useRef<TranscriptLine[]>([]);
  const pendingRef = useRef<CreateBriefInput | null>(null);
  const assistantBuf = useRef('');
  const userBuf = useRef('');
  const speakGen = useRef(0);
  const capturedLabels = useRef(new Set<string>());
  const lastShotRef = useRef(0);
  const startedAt = useRef(0);
  const elapsedTimer = useRef(0);
  const frameTimer = useRef(0);
  const keyTimer = useRef(0);
  const practiceTimer = useRef(0);
  const speakFallback = useRef(0);
  const speakUi = useRef(0);
  const speakStartedAt = useRef(0);
  const recorderRef = useRef<RecorderHandle | null>(null);
  const openaiRef = useRef<RealtimeCall | null>(null);
  const mixerRef = useRef<CallMixer | null>(null);
  const recordingBlobRef = useRef<Blob | null>(null);
  const savedBriefRef = useRef<VisualBrief | null>(null);
  const intakeRef = useRef<Intake | null>(null);
  const consentAtRef = useRef<number | null>(null);
  const optOutRef = useRef(false);
  const slugRef = useRef('');
  const latencyRef = useRef<number | null>(null);
  const userEndedRef = useRef<number | null>(null);
  const realtimeStartedRef = useRef(0);
  const lastCoachRef = useRef(0);
  const notesFallbackRef = useRef(false);
  const torchRef = useRef(false);
  const hintTimer = useRef(0);
  const teardownRef = useRef<() => void>(() => undefined);

  const [phase, setPhase] = useState<Phase>('idle');
  const [runningEngine, setRunningEngine] = useState<Engine>('practice');
  const [callMode, setCallMode] = useState<Mode>('hvac');
  const [facing, setFacing] = useState<Facing>('environment');
  const [muted, setMuted] = useState(false);
  const [micBlocked, setMicBlocked] = useState(false);
  const [indicator, setIndicator] = useState<Indicator>('listening');
  const [hearing, setHearing] = useState(false);
  const [assistantCaption, setAssistantCaption] = useState('');
  const [userCaption, setUserCaption] = useState('');
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [snapshots, setSnapshots] = useState<Shot[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [error, setError] = useState('');
  const [liveWarning, setLiveWarning] = useState('');
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [liveStatus, setLiveStatus] = useState<LiveStatus | ''>('');
  const [saveError, setSaveError] = useState('');
  const [saveStatus, setSaveStatus] = useState('');
  const [saveFraction, setSaveFraction] = useState(0);
  const [intake, setIntake] = useState<Intake | null>(null);
  const [brief, setBrief] = useState<VisualBrief | null>(null);
  const [flash, setFlash] = useState(false);
  const [photoNote, setPhotoNote] = useState('');
  const [frameHint, setFrameHint] = useState<FrameHint>('ok');
  const [torchOn, setTorchOn] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const photoNoteTimer = useRef(0);

  function pushTranscript(line: TranscriptLine) {
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === line.role && last.text === line.text) return prev;
      const next = [...prev, line].slice(-200);
      transcriptRef.current = next;
      return next;
    });
  }

  function addShot(shot: Omit<Shot, 'at'> & { at?: number }) {
    lastShotRef.current = Date.now();
    const full: Shot = { ...shot, at: shot.at ?? Date.now() };
    setSnapshots((prev) => {
      const next = capShots(prev, full);
      snapshotsRef.current = next;
      return next;
    });
  }

  function clearPracticeTimer() {
    window.clearTimeout(practiceTimer.current);
    practiceTimer.current = 0;
  }

  function teardownMedia() {
    window.clearInterval(elapsedTimer.current);
    window.clearInterval(frameTimer.current);
    window.clearInterval(keyTimer.current);
    window.clearInterval(hintTimer.current);
    clearPracticeTimer();
    window.clearTimeout(speakFallback.current);
    window.clearTimeout(speakUi.current);
    speakGen.current += 1;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    try {
      recRef.current?.stop();
    } catch {
      /* ignore */
    }
    recRef.current = null;
    stopMicRef.current?.();
    stopMicRef.current = null;
    void recorderRef.current?.stop();
    recorderRef.current = null;
    openaiRef.current?.close();
    openaiRef.current = null;
    mixerRef.current?.close();
    mixerRef.current = null;
    intentionalClose.current = true;
    readyRef.current = false;
    try {
      wsRef.current?.close();
    } catch {
      /* ignore */
    }
    wsRef.current = null;
    stopPlayback();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  teardownRef.current = teardownMedia;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      teardownRef.current();
    };
  }, []);

  function commitAssistant() {
    const line = assistantBuf.current.trim();
    if (!line) return;
    assistantBuf.current = '';
    setAssistantCaption(line);
    pushTranscript({ role: 'assistant', text: line, at: Date.now() });
  }

  function commitUser() {
    const line = userBuf.current.trim();
    if (!line) return;
    userBuf.current = '';
    setUserCaption(line);
    pushTranscript({ role: 'user', text: line, at: Date.now() });
  }

  function markSpeaking() {
    setIndicator('speaking');
    window.clearTimeout(speakUi.current);
    const audio = getAudioContext();
    const delay = Math.max(240, (getPlaybackEnd() - audio.currentTime) * 1000 + 80);
    speakUi.current = window.setTimeout(() => {
      if (phaseRef.current === 'live' && engineRef.current === 'gemini') setIndicator('listening');
    }, delay);
  }

  function handleServer(message: RelayServerMessage) {
    if (message.type === 'ready') {
      readyRef.current = true;
      setIndicator('listening');
      setAssistantCaption((current) => current || 'Connected. The assistant is joining.');
      return;
    }
    if (message.type === 'audio') {
      playPcmBase64(message.data);
      markSpeaking();
      return;
    }
    if (message.type === 'transcript') {
      if (message.role === 'user') {
        stopPlayback();
        window.clearTimeout(speakUi.current);
        setIndicator('listening');
      }
      if (message.role === 'assistant') {
        assistantBuf.current = mergeChunk(assistantBuf.current, message.text);
        setAssistantCaption(assistantBuf.current);
        if (message.finished) commitAssistant();
      } else if (message.finished) {
        userBuf.current = mergeChunk(userBuf.current, message.text);
        commitUser();
      } else {
        userBuf.current = mergeChunk(userBuf.current, message.text);
        setUserCaption(userBuf.current);
      }
      return;
    }
    if (message.type === 'turnComplete') {
      commitAssistant();
      commitUser();
      setIndicator('listening');
      return;
    }
    if (message.type === 'interrupted') {
      stopPlayback();
      window.clearTimeout(speakUi.current);
      assistantBuf.current = '';
      setIndicator('listening');
      return;
    }
    if (message.type === 'error') {
      setLiveWarning(message.message);
      setIndicator('listening');
    }
  }

  function sendVideoFrame() {
    if (engineRef.current !== 'gemini' || !readyRef.current) return;
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 800_000) return;
    const frame = grabFrame(videoRef.current, 640, 0.62);
    if (!frame) return;
    const data = frame.split(',')[1];
    if (data) socket.send(JSON.stringify({ type: 'video', data }));
  }

  function connectLive(args: StartArgs) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${proto}//${location.host}/api/live`);
    wsRef.current = socket;
    intentionalClose.current = false;
    readyRef.current = false;
    setIndicator('connecting');
    socket.onopen = () => {
      socket.send(JSON.stringify({
        type: 'start',
        mode: args.mode,
        apiKey: args.apiKey || undefined,
        businessName: args.businessName,
        intake: args.intake ?? undefined,
        customerName: args.customerName,
        customerPhone: args.customerPhone,
      }));
    };
    socket.onmessage = (event) => {
      try {
        handleServer(JSON.parse(String(event.data)) as RelayServerMessage);
      } catch {
        /* ignore malformed frames */
      }
    };
    socket.onerror = () => {
      if (!intentionalClose.current) {
        setLiveWarning('The live connection failed. You can continue in Practice and still save a brief.');
      }
    };
    socket.onclose = () => {
      readyRef.current = false;
      if (!intentionalClose.current && phaseRef.current === 'live') {
        setLiveWarning('The live assistant disconnected. Continue in Practice to finish the brief.');
      }
    };
  }

  function onPcm(data: string) {
    if (mutedRef.current || engineRef.current !== 'gemini') return;
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1_000_000) return;
    socket.send(JSON.stringify({ type: 'audio', data }));
  }

  function bargePractice() {
    speakGen.current += 1;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    window.clearTimeout(speakFallback.current);
    clearPracticeTimer();
    setIndicator('listening');
  }

  function onLevel(rms: number) {
    if (mutedRef.current) {
      if (hearingRef.current) {
        hearingRef.current = false;
        setHearing(false);
      }
      return;
    }
    const hot = rms > (engineRef.current === 'gemini' ? 0.05 : 0.03);
    if (hot !== hearingRef.current) {
      hearingRef.current = hot;
      setHearing(hot);
    }
    const gated = Date.now() - speakStartedAt.current > 700;
    if (hot && gated && engineRef.current === 'practice') bargePractice();
    if (hot && gated && engineRef.current === 'gemini') {
      stopPlayback();
      window.clearTimeout(speakUi.current);
      setIndicator('listening');
    }
  }

  function showPhotoNote(text: string) {
    setPhotoNote(text);
    window.clearTimeout(photoNoteTimer.current);
    photoNoteTimer.current = window.setTimeout(() => setPhotoNote(''), 1600);
  }

  function captureStep(label: string) {
    if (capturedLabels.current.has(label)) return;
    let tries = 0;
    const tick = () => {
      if (phaseRef.current !== 'live' || capturedLabels.current.has(label)) return;
      const frame = grabFrame(videoRef.current, 960, 0.72);
      if (frame) {
        capturedLabels.current.add(label);
        addShot({ label, dataUrl: frame, kind: 'step' });
        if (engineRef.current !== 'practice') showPhotoNote('Photo saved: ' + label);
        return;
      }
      tries += 1;
      if (tries < 16) window.setTimeout(tick, 150);
    };
    tick();
  }

  function speak(text: string, onDone: () => void) {
    speakStartedAt.current = Date.now();
    const generation = ++speakGen.current;
    let finished = false;
    const finish = () => {
      if (finished || generation !== speakGen.current) return;
      finished = true;
      window.clearTimeout(speakFallback.current);
      onDone();
    };
    const estimate = Math.min(14000, 900 + text.split(/\s+/).length * 320);
    speakFallback.current = window.setTimeout(finish, estimate);
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.02;
      const voice = pickVoice();
      if (voice) utterance.voice = voice;
      utterance.onend = finish;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    } catch {
      /* the timer still finishes the step */
    }
  }

  function scheduleAdvance(fromIndex: number) {
    clearPracticeTimer();
    practiceTimer.current = window.setTimeout(() => {
      if (stepIndexRef.current !== fromIndex || phaseRef.current !== 'live' || engineRef.current !== 'practice') return;
      goToStep(fromIndex + 1);
    }, 1400);
  }

  function goToStep(index: number) {
    const steps = stepsRef.current;
    if (index < 0 || index >= steps.length || phaseRef.current !== 'live') return;
    stepIndexRef.current = index;
    setStepIndex(index);
    const step = steps[index];
    setAssistantCaption(step.caption);
    pushTranscript({ role: 'assistant', text: step.caption, at: Date.now() });
    setIndicator('speaking');
    captureStep(step.label);
    const last = index === steps.length - 1;
    speak(step.caption, () => {
      if (phaseRef.current !== 'live') return;
      setIndicator('listening');
      captureStep(step.label);
      if (!last) scheduleAdvance(index);
    });
  }

  function startRecognition() {
    const Ctor = recognitionCtor();
    if (!Ctor || recRef.current) return;
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const piece = event.results[i][0]?.transcript ?? '';
        if (event.results[i].isFinal) finalText += piece;
        else interim += piece;
      }
      if (interim.trim()) setUserCaption(interim.trim());
      if (finalText.trim()) {
        const line = finalText.trim();
        setUserCaption(line);
        pushTranscript({ role: 'user', text: line, at: Date.now() });
      }
    };
    recognition.onerror = () => undefined;
    recognition.onend = () => {
      if (phaseRef.current !== 'live' || recRef.current !== recognition) return;
      if (engineRef.current !== 'practice' && !notesFallbackRef.current) return;
      window.setTimeout(() => {
        if (phaseRef.current !== 'live' || (engineRef.current !== 'practice' && !notesFallbackRef.current)) return;
        try {
          recognition.start();
        } catch {
          /* already running */
        }
      }, 250);
    };
    try {
      recognition.start();
      recRef.current = recognition;
    } catch {
      /* speech recognition is optional in practice mode */
    }
  }

  async function attachWhenReady() {
    for (let i = 0; i < 30; i += 1) {
      const video = videoRef.current;
      const stream = streamRef.current;
      if (video && stream) {
        if (video.srcObject !== stream) video.srcObject = stream;
        try {
          await video.play();
        } catch {
          /* the element is muted; playback usually still starts */
        }
        if (video.videoWidth > 0) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  function buildResumeContext(): string {
    const lines = transcriptRef.current.slice(-14).map((line) => (line.role === 'user' ? 'Customer: ' : 'Assistant: ') + line.text);
    const partial = assistantBuf.current.trim();
    if (partial) lines.push('Assistant (cut off): ' + partial);
    const labels = snapshotsRef.current.filter((shot) => shot.kind !== 'auto').map((shot) => shot.label);
    if (labels.length) lines.push('Photos already captured: ' + Array.from(new Set(labels)).join(', '));
    return lines.join('\n');
  }

  async function start(args: StartArgs) {
    if (phaseRef.current === 'starting' || phaseRef.current === 'live' || phaseRef.current === 'ending') return;
    setError('');
    setLiveWarning('');
    setSoundBlocked(false);
    setLiveStatus('');
    savedBriefRef.current = null;
    intakeRef.current = args.intake ?? null;
    setIntake(args.intake ?? null);
    addressRef.current = args.address || args.intake?.extras.address || '';
    setSaveStatus('');
    setSaveFraction(0);
    consentAtRef.current = args.consentAt ?? null;
    optOutRef.current = Boolean(args.recordingOptOut);
    slugRef.current = args.tenantSlug || '';
    latencyRef.current = null;
    userEndedRef.current = null;
    realtimeStartedRef.current = 0;
    notesFallbackRef.current = false;
    torchRef.current = false;
    setTorchOn(false);
    setFrameHint('ok');
    setDegraded(false);
    setSaveError('');
    setBrief(null);
    phaseRef.current = 'starting';
    setPhase('starting');
    modeRef.current = args.mode;
    setCallMode(args.mode);
    engineRef.current = args.engine;
    setRunningEngine(args.engine);
    keyRef.current = args.apiKey;
    nameRef.current = args.customerName;
    phoneRef.current = args.customerPhone;
    businessRef.current = args.businessName;
    stepsRef.current = practiceSteps(args.mode, args.businessName, args.intake);
    stepIndexRef.current = 0;
    setStepIndex(0);
    snapshotsRef.current = [];
    setSnapshots([]);
    transcriptRef.current = [];
    setTranscript([]);
    capturedLabels.current.clear();
    assistantBuf.current = '';
    userBuf.current = '';
    setAssistantCaption('');
    setUserCaption('');
    setElapsed(0);
    setMicBlocked(false);
    try {
      const stream = await openStream(facingRef.current);
      if (!mounted.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setMicBlocked(stream.getAudioTracks().length === 0);
      phaseRef.current = 'live';
      setPhase('live');
      startedAt.current = Date.now();
      window.clearInterval(elapsedTimer.current);
      elapsedTimer.current = window.setInterval(() => setElapsed(Date.now() - startedAt.current), 250);
      await attachWhenReady();
      if (phaseRef.current !== 'live') return;
      const stopMic = await startMic(getAudioContext(), stream, onPcm, onLevel);
      if (phaseRef.current !== 'live') {
        stopMic();
        return;
      }
      stopMicRef.current = stopMic;
      const mixer = args.engine === 'openai' ? args.mixer ?? createCallMixer(getAudioContext()) : null;
      mixerRef.current = mixer;
      if (mixer) {
        mixer.addMic(stream);
        mixer.resume();
      }
      if (videoRef.current && !optOutRef.current) recorderRef.current = startWalkthrough(videoRef.current, stream, mixer?.track ?? null);
      if (args.engine === 'practice') {
        startRecognition();
        goToStep(0);
      } else if (args.engine === 'openai') {
        setIndicator('connecting');
        openaiRef.current = startRealtimeCall({
          mode: args.mode,
          businessName: args.businessName,
          apiKey: args.apiKey,
          intake: args.intake ?? null,
          customerName: args.customerName,
          customerPhone: args.customerPhone,
          stream,
          audio: args.audioEl ?? createCallAudio(),
          audioContext: getAudioContext(),
          mixInput: mixerRef.current?.input ?? null,
          forceWebSocket: new URLSearchParams(location.search).get('transport') === 'ws',
          recordingOptOut: optOutRef.current,
          onRemoteStream: (remote) => mixerRef.current?.setRemote(remote),
          grabImage: () => grabFrame(videoRef.current, 768, 0.75),
          getResumeContext: buildResumeContext,
          onSoundBlocked: (blocked) => setSoundBlocked(blocked),
          onCaption: (role, text, finished) => {
            if (role === 'assistant') {
              // Realtime deltas carry their own spacing; the final transcript replaces them so a line is never doubled.
              if (finished) {
                if (text.trim()) assistantBuf.current = text.trim();
                setAssistantCaption(assistantBuf.current);
                commitAssistant();
              } else {
                assistantBuf.current += text;
                setAssistantCaption(assistantBuf.current);
              }
            } else if (finished) {
              userEndedRef.current = Date.now();
              userBuf.current = mergeChunk(userBuf.current, text);
              commitUser();
            } else {
              userBuf.current = mergeChunk(userBuf.current, text);
              setUserCaption(userBuf.current);
            }
          },
          onTool: (label) => captureStep(label),
          onState: (state) => {
            if (state === 'speaking') {
              speakStartedAt.current = Date.now();
              const latency = measureLatency(userEndedRef.current, speakStartedAt.current);
              if (latency != null) latencyRef.current = latency;
              userEndedRef.current = null;
            }
            setIndicator(state);
          },
          onStatus: (next) => {
            setLiveStatus(next);
            if (next === 'live') {
              if (!realtimeStartedRef.current) realtimeStartedRef.current = Date.now();
              setIndicator('listening');
            }
            else setIndicator('connecting');
            if (next === 'live') mixerRef.current?.resume();
          },
          onFatal: (message) => {
            setLiveWarning(message + ' Photos and notes will still save when you end the call.');
            setDegraded(true);
            notesFallbackRef.current = true;
            if (!recRef.current) startRecognition();
          },
          log: (message) => console.info('[visual-intake] ' + message),
        });
      } else {
        connectLive(args);
        window.clearInterval(frameTimer.current);
        frameTimer.current = window.setInterval(sendVideoFrame, 1000);
      }
      window.clearInterval(keyTimer.current);
      keyTimer.current = window.setInterval(() => {
        if (Date.now() - lastShotRef.current < 4000) return;
        const frame = grabFrame(videoRef.current, 960, 0.72);
        if (!frame) return;
        const score = sampleFrame(videoRef.current);
        const quality = score?.hint ?? 'ok';
        const sharpness = score?.sharpness ?? 0;
        setSnapshots((prev) => {
          const last = prev[prev.length - 1];
          const fresh = last && last.kind === 'auto' && Date.now() - last.at < 15000;
          if (fresh && sharpness <= (last.score ?? 0)) return prev;
          const shot: Shot = { label: 'Keyframe', dataUrl: frame, kind: 'auto', at: Date.now(), quality, score: sharpness };
          const next = fresh ? prev.slice(0, -1).concat(shot) : capShots(prev, shot);
          snapshotsRef.current = next;
          lastShotRef.current = Date.now();
          return next;
        });
        if (openaiRef.current && shouldRollSession(realtimeStartedRef.current, Date.now())) {
          realtimeStartedRef.current = Date.now();
          openaiRef.current.roll();
        }
      }, 12000);
      window.clearInterval(hintTimer.current);
      hintTimer.current = window.setInterval(() => {
        const score = sampleFrame(videoRef.current);
        if (!score) return;
        setFrameHint(score.hint);
        if (score.hint !== 'ok' && Date.now() - lastCoachRef.current > 25000) {
          lastCoachRef.current = Date.now();
          openaiRef.current?.nudge(frameCoach(score.hint) + ' Say it in one short sentence.');
        }
      }, 2000);
    } catch (err) {
      teardownMedia();
      phaseRef.current = 'idle';
      if (mounted.current) {
        setPhase('idle');
        setError(mediaError(err));
      }
    }
  }

  function flipCamera() {
    const stream = streamRef.current;
    if (!stream || phaseRef.current !== 'live') return;
    const next: Facing = facingRef.current === 'environment' ? 'user' : 'environment';
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: next } }, audio: false })
      .then((extra) => {
        const track = extra.getVideoTracks()[0];
        const previous = stream.getVideoTracks()[0];
        if (previous) {
          stream.removeTrack(previous);
          previous.stop();
        }
        if (track) stream.addTrack(track);
        facingRef.current = next;
        setFacing(next);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      })
      .catch(() => setLiveWarning('Could not switch cameras.'));
  }

  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    streamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
    if (next && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'mute' }));
    }
    openaiRef.current?.setMuted(next);
    if (next) {
      hearingRef.current = false;
      setHearing(false);
    }
  }

  function capture() {
    const frame = grabFrame(videoRef.current, 960, 0.72);
    if (!frame) {
      setLiveWarning('Hold on — the camera frame is not ready yet.');
      return;
    }
    const score = sampleFrame(videoRef.current);
    addShot({ label: 'Customer photo', dataUrl: frame, kind: 'manual', quality: score?.hint });
    const coach = score ? frameCoach(score.hint) : '';
    showPhotoNote(coach || 'Photo saved');
    if (coach) openaiRef.current?.nudge(coach + ' Say it in one short sentence.');
    openaiRef.current?.sendFrameNow();
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
  }

  function nextStep() {
    speakGen.current += 1;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    window.clearTimeout(speakFallback.current);
    clearPracticeTimer();
    goToStep(stepIndexRef.current + 1);
  }

  function continueInPractice() {
    engineRef.current = 'practice';
    setRunningEngine('practice');
    intentionalClose.current = true;
    readyRef.current = false;
    try {
      wsRef.current?.close();
    } catch {
      /* ignore */
    }
    wsRef.current = null;
    openaiRef.current?.close();
    openaiRef.current = null;
    window.clearInterval(frameTimer.current);
    stopPlayback();
    setLiveWarning('');
    if (!recRef.current) startRecognition();
    goToStep(0);
  }

  function recordingSaveError(uploaded: boolean, expected: boolean): string {
    if (!expected || uploaded) return '';
    return 'Your answers are saved. The walkthrough video still needs to upload. Tap Try saving again when you have signal.';
  }

  async function submitPending(blobTask?: Promise<void>) {
    const payload = pendingRef.current;
    if (!payload) return;
    phaseRef.current = 'ending';
    setPhase('ending');
    try {
      setSaveStatus('Saving your answers…');
      setSaveFraction((current) => Math.max(current, 0.2));
      // A retry after a failed video upload must not create a second brief.
      const saved = savedBriefRef.current ?? (await createBrief(payload));
      savedBriefRef.current = saved;
      setSaveFraction((current) => Math.max(current, 0.45));
      if (blobTask) await blobTask;
      const recording = recordingBlobRef.current;
      const expectVideo = Boolean(recording && recording.size > 0 && !optOutRef.current);
      let videoError = '';
      if (expectVideo && recording) {
        setSaveStatus('Uploading the walkthrough…');
        try {
          await uploadRecording(saved.id, recording, saved.intakeToken || '', slugRef.current, (done, total) => {
            setSaveStatus(`Uploading the walkthrough… ${done} of ${total}`);
            setSaveFraction(0.45 + (0.5 * done) / Math.max(total, 1));
          });
          recordingBlobRef.current = null;
          saved.hasRecording = true;
          saved.recordingUrl = `/api/briefs/${saved.id}/recording`;
        } catch (error) {
          console.info('[visual-intake] recording upload failed: ' + (error instanceof Error ? error.message : 'unknown'));
          videoError = recordingSaveError(false, true);
        }
      } else if (!optOutRef.current) {
        console.info('[visual-intake] no walkthrough video was recorded');
      }
      if (!mounted.current) return;
      setBrief({ ...saved });
      setSaveError(videoError);
      setSaveStatus(videoError ? 'Answers saved' : 'Saved');
      setSaveFraction(1);
      phaseRef.current = 'done';
      setPhase('done');
    } catch (err) {
      if (blobTask) await blobTask.catch(() => undefined);
      if (!mounted.current) return;
      const aborted = err instanceof Error && (err.name === 'AbortError' || /aborted|timeout/i.test(err.message));
      setSaveError(aborted ? 'Saving took too long. Tap Try saving again.' : err instanceof Error ? err.message : 'Could not save the brief');
      setSaveStatus('Could not finish saving');
      phaseRef.current = 'done';
      setPhase('done');
    }
  }

  async function endCall() {
    if (phaseRef.current === 'ending' || phaseRef.current === 'done' || phaseRef.current === 'idle') return;
    phaseRef.current = 'ending';
    setPhase('ending');
    setSaveError('');
    setSaveStatus('Wrapping up the recording…');
    setSaveFraction(0.08);
    const recorder = recorderRef.current;
    recorderRef.current = null;
    pendingRef.current = {
      mode: modeRef.current,
      customerName: nameRef.current,
      customerPhone: phoneRef.current,
      address: addressRef.current,
      transcript: transcriptRef.current,
      snapshots: snapshotsRef.current.map((shot) => ({ label: shot.label, dataUrl: shot.dataUrl, capturedAt: shot.at, quality: shot.quality })),
      practice: engineRef.current === 'practice',
      apiKey: engineRef.current === 'gemini' ? keyRef.current : undefined,
      intake: intakeRef.current ?? undefined,
      consentAt: consentAtRef.current,
      recordingOptOut: optOutRef.current,
      consentChoice: optOutRef.current ? 'no' : 'yes',
      tenantSlug: slugRef.current || undefined,
      latencyMs: latencyRef.current,
    };
    // The brief does not need the video bytes, so it starts while the recorder flushes its last chunk.
    const blobTask = (async () => {
      try {
        const blob = (await recorder?.stop()) ?? null;
        if (blob && blob.size > 0) recordingBlobRef.current = blob;
      } catch {
        /* the answers still save */
      }
      teardownMedia();
    })();
    void submitPending(blobTask);
  }

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchRef.current;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] } as unknown as MediaTrackConstraints);
      torchRef.current = next;
      setTorchOn(next);
      if (next) openaiRef.current?.nudge('The flashlight is on. Ask them to hold the label steady and tap Photo. One short sentence.');
    } catch {
      setLiveWarning('This phone did not turn the flashlight on. Use another light if you can.');
    }
  }

  function nudgeMissing() {
    const missing = missedForCall(modeRef.current, intakeRef.current, snapshotsRef.current.map((shot) => shot.label));
    if (!missing.length) return;
    openaiRef.current?.nudge('The caller is about to hang up and these required shots are still missing: ' + missing.join(', ') + '. Ask for one of them in a single calm sentence.');
  }

  function reset() {
    teardownMedia();
    pendingRef.current = null;
    savedBriefRef.current = null;
    phaseRef.current = 'idle';
    setPhase('idle');
    setBrief(null);
    setError('');
    setSaveError('');
    setSaveStatus('');
    setSaveFraction(0);
    setIntake(null);
    setLiveWarning('');
    setElapsed(0);
    setSnapshots([]);
    snapshotsRef.current = [];
    setTranscript([]);
    transcriptRef.current = [];
    setAssistantCaption('');
    setUserCaption('');
    setStepIndex(0);
    capturedLabels.current.clear();
  }

  const steps = stepsRef.current;
  const step = runningEngine === 'practice' && phase === 'live' && steps[stepIndex]
    ? { index: stepIndex, count: steps.length, label: steps[stepIndex].label }
    : null;
  const spoken = [intakeRef.current?.problem ?? '', ...transcript.filter((line) => line.role === 'user').map((line) => line.text), userCaption]
    .filter(Boolean)
    .join('\n');

  return {
    videoRef,
    phase,
    runningEngine,
    facing,
    muted,
    micBlocked,
    indicator,
    hearing,
    assistantCaption,
    userCaption,
    transcript,
    snapshots,
    elapsed,
    step,
    error,
    liveWarning,
    liveStatus,
    soundBlocked,
    enableSound: () => {
      unlockAudio();
      mixerRef.current?.resume();
      openaiRef.current?.enableSound();
    },
    saveError,
    brief,
    flash,
    photoNote,
    frameHint,
    torchOn,
    degraded,
    missingShots: missedForCall(callMode, intake, snapshots.map((shot) => shot.label)),
    coach: hvacCallPlan(intake)?.banner || '',
    saveStatus,
    saveFraction,
    safety: safetyBanner(callMode, spoken),
    start,
    flipCamera,
    toggleMute,
    toggleTorch,
    nudgeMissing,
    capture,
    nextStep,
    endCall,
    retrySave: () => void submitPending(),
    continueInPractice,
    reset,
  };
}
