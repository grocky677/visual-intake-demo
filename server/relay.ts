import type { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { kickoffText, liveSetupMessage } from '../shared/prompts';
import type { RelayServerMessage } from '../shared/live';
import { isMode, type Mode } from '../shared/types';
import { cleanBusinessName } from '../shared/clean';
import { isAllowedPublicOrigin } from './cors';
import { isProduction } from './production';
import { redact } from './redact';

type RelayOptions = {
  businessName: () => string;
  serverApiKey: () => string;
  lockedMode?: Mode | null;
};

const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (Array.isArray(origin)) return false;
  if (isAllowedPublicOrigin(origin)) return true;
  const host = req.headers.host;
  if (!host) return false;
  try {
    const url = new URL(origin);
    const hostname = host.split(':')[0];
    return url.hostname === hostname;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function textOf(value: unknown): string {
  const record = asRecord(value);
  return typeof record?.text === 'string' ? record.text : '';
}

export function attachRelay(browser: WebSocket, options: RelayOptions): void {
  let gemini: WebSocket | null = null;
  let ready = false;
  let apiKey = '';
  let closed = false;
  const audioQueue: string[] = [];
  let latestVideo: string | null = null;
  const startTimer = setTimeout(() => {
    if (!gemini && browser.readyState === WebSocket.OPEN) {
      sendBrowser({ type: 'error', message: 'The call did not send a start message.' });
      browser.close();
    }
  }, 10000);

  function sendBrowser(message: RelayServerMessage): void {
    if (browser.readyState === WebSocket.OPEN) browser.send(JSON.stringify(message));
  }

  function fail(message: string): void {
    sendBrowser({ type: 'error', message: redact(message, apiKey).slice(0, 240) });
  }

  function sendGemini(payload: unknown): void {
    if (!gemini || gemini.readyState !== WebSocket.OPEN || !ready) return;
    gemini.send(JSON.stringify(payload));
  }

  function flush(mode: Mode): void {
    if (!gemini || gemini.readyState !== WebSocket.OPEN) return;
    ready = true;
    gemini.send(JSON.stringify({ realtimeInput: { text: kickoffText(mode) } }));
    for (const data of audioQueue) {
      gemini.send(JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data } } }));
    }
    audioQueue.length = 0;
    if (latestVideo) {
      gemini.send(JSON.stringify({ realtimeInput: { video: { mimeType: 'image/jpeg', data: latestVideo } } }));
      latestVideo = null;
    }
  }

  function openGemini(mode: Mode, businessName: string): void {
    const url = `${LIVE_URL}?key=${encodeURIComponent(apiKey)}`;
    gemini = new WebSocket(url);
    gemini.on('open', () => {
      const model = process.env.GEMINI_LIVE_MODEL || 'gemini-4-live';
      gemini?.send(JSON.stringify(liveSetupMessage(mode, businessName, model)));
    });
    gemini.on('message', (data) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        return;
      }
      const message = asRecord(parsed);
      if (!message) return;
      if (message.setupComplete) {
        sendBrowser({ type: 'ready' });
        flush(mode);
        return;
      }
      if (message.error) {
        const detail = asRecord(message.error);
        fail(typeof detail?.message === 'string' ? detail.message : 'Gemini rejected the live session.');
        return;
      }
      if (message.goAway) {
        fail('The live assistant session is ending. You can keep the camera up and finish in Practice.');
        return;
      }
      const content = asRecord(message.serverContent);
      if (!content) return;
      if (content.interrupted) sendBrowser({ type: 'interrupted' });
      const turn = asRecord(content.modelTurn);
      const parts = Array.isArray(turn?.parts) ? turn.parts : [];
      for (const part of parts) {
        const record = asRecord(part);
        if (!record || record.thought) continue;
        const inline = asRecord(record.inlineData) ?? asRecord(record.inline_data);
        const mime = String(inline?.mimeType || inline?.mime_type || '');
        if (inline && typeof inline.data === 'string' && !mime.startsWith('image/')) {
          sendBrowser({ type: 'audio', data: inline.data });
        }
      }
      const output = textOf(content.outputTranscription ?? content.output_transcription);
      if (output) sendBrowser({ type: 'transcript', role: 'assistant', text: output, finished: Boolean(asRecord(content.outputTranscription)?.finished) });
      const interim = textOf(content.interimInputTranscription ?? content.interim_input_transcription);
      if (interim) sendBrowser({ type: 'transcript', role: 'user', text: interim, finished: false });
      const inputRecord = asRecord(content.inputTranscription ?? content.input_transcription);
      const input = typeof inputRecord?.text === 'string' ? inputRecord.text : '';
      if (input) sendBrowser({ type: 'transcript', role: 'user', text: input, finished: Boolean(inputRecord?.finished) });
      if (content.turnComplete) sendBrowser({ type: 'turnComplete' });
    });
    gemini.on('error', (error) => {
      fail(`Gemini connection failed. ${error.message}`);
    });
    gemini.on('close', () => {
      if (!closed && browser.readyState === WebSocket.OPEN) {
        fail('Gemini closed the live connection. Check the API key, or continue in Practice.');
      }
    });
  }

  browser.on('message', (raw) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      fail('The call sent a message the server could not read.');
      return;
    }
    const message = asRecord(parsed);
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'start') {
      if (gemini) return;
      if (!isMode(message.mode)) {
        fail('Unknown call mode.');
        return;
      }
      if (options.lockedMode && message.mode !== options.lockedMode) {
        fail('This call stays on its own trade.');
        return;
      }
      const clientKey = !isProduction() && typeof message.apiKey === 'string' ? message.apiKey.trim() : '';
      apiKey = clientKey || options.serverApiKey().trim();
      if (!apiKey || apiKey.length > 256) {
        fail('No Gemini API key is set. Add one in Settings, set GEMINI_API_KEY on the server, or use Practice mode.');
        return;
      }
      const businessName = cleanBusinessName(typeof message.businessName === 'string' ? message.businessName : options.businessName());
      clearTimeout(startTimer);
      openGemini(message.mode, businessName);
      return;
    }

    if (message.type === 'audio' && typeof message.data === 'string' && message.data.length < 500_000) {
      if (!ready) {
        audioQueue.push(message.data);
        if (audioQueue.length > 30) audioQueue.shift();
      } else {
        sendGemini({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: message.data } } });
      }
      return;
    }

    if (message.type === 'video' && typeof message.data === 'string' && message.data.length < 1_500_000) {
      if (!ready) latestVideo = message.data;
      else sendGemini({ realtimeInput: { video: { mimeType: 'image/jpeg', data: message.data } } });
      return;
    }

    if (message.type === 'mute') {
      if (!ready) return;
      sendGemini({ realtimeInput: { audioStreamEnd: true } });
      return;
    }

    if (message.type === 'stop') {
      closed = true;
      gemini?.close();
      browser.close();
    }
  });

  browser.on('close', () => {
    closed = true;
    clearTimeout(startTimer);
    gemini?.close();
  });

  browser.on('error', () => {
    closed = true;
    gemini?.close();
  });
}
