import { WebSocket } from 'ws';
import { cleanIntake } from '../shared/intake';
import { TURN_DETECTION_LADDER, cleanResumeContext, realtimeSession } from '../shared/prompts';
import { isMode, type Mode } from '../shared/types';
import { redact } from './redact';

type Options = {
  apiKey: () => string;
  model: () => string;
  businessName: () => string;
};

/** Event types a browser may send upstream. Anything else (for example session.update) is dropped so the voice stays cedar. */
const ALLOWED = new Set([
  'input_audio_buffer.append',
  'input_audio_buffer.commit',
  'input_audio_buffer.clear',
  'conversation.item.create',
  'response.create',
]);

/**
 * WebSocket fallback for networks where WebRTC media cannot get through (carrier NAT, strict firewalls).
 * Everything runs over HTTPS port 443. The browser sends a start message, the server opens OpenAI Realtime
 * with the server key, applies the same cedar session, and then relays events both ways.
 */
export function attachRealtimeRelay(browser: WebSocket, options: Options): void {
  let upstream: WebSocket | null = null;
  let ready = false;
  let closed = false;
  let attempt = 0;
  let sessionArgs: { mode: Mode; businessName: string; resumeContext: string; intake: ReturnType<typeof cleanIntake>; customerName: string; customerPhone: string } | null = null;
  const pending: string[] = [];
  const key = options.apiKey();
  const shapes = [
    ...TURN_DETECTION_LADDER.map((turnDetection) => ({ turnDetection, transcription: true })),
    ...TURN_DETECTION_LADDER.map((turnDetection) => ({ turnDetection, transcription: false })),
  ];

  const toBrowser = (data: string) => {
    if (browser.readyState === WebSocket.OPEN) browser.send(data);
  };
  const fail = (message: string) => {
    toBrowser(JSON.stringify({ type: 'relay.error', message: redact(message, key).slice(0, 240) }));
    browser.close(1011, 'upstream');
  };
  const shutdown = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    clearTimeout(startTimer);
    try {
      upstream?.close();
    } catch {
      /* ignore */
    }
  };
  const ping = setInterval(() => {
    if (browser.readyState === WebSocket.OPEN) browser.ping();
    if (upstream?.readyState === WebSocket.OPEN) upstream.ping();
  }, 15000);
  const startTimer = setTimeout(() => {
    if (!upstream) fail('The call did not send a start message.');
  }, 10000);

  function sendSessionUpdate() {
    if (!upstream || !sessionArgs) return;
    const shape = shapes[Math.min(attempt, shapes.length - 1)];
    upstream.send(
      JSON.stringify({
        type: 'session.update',
        session: realtimeSession(sessionArgs.mode, sessionArgs.businessName, options.model(), {
          resumeContext: sessionArgs.resumeContext,
          intake: sessionArgs.intake,
          customerName: sessionArgs.customerName,
          customerPhone: sessionArgs.customerPhone,
          turnDetection: shape.turnDetection,
          transcription: shape.transcription,
        }, true),
      }),
    );
  }

  function start(message: Record<string, unknown>) {
    if (upstream) return;
    if (!key) {
      fail('No OpenAI API key is set on the server.');
      return;
    }
    if (!isMode(message.mode)) {
      fail('Choose HVAC or auto body.');
      return;
    }
    sessionArgs = {
      mode: message.mode,
      businessName: typeof message.businessName === 'string' ? message.businessName : options.businessName(),
      resumeContext: cleanResumeContext(message.resumeContext),
      intake: cleanIntake(message.mode, message.intake),
      customerName: typeof message.customerName === 'string' ? message.customerName : '',
      customerPhone: typeof message.customerPhone === 'string' ? message.customerPhone : '',
    };
    upstream = new WebSocket('wss://api.openai.com/v1/realtime?model=' + encodeURIComponent(options.model()), {
      headers: { Authorization: 'Bearer ' + key, 'OpenAI-Safety-Identifier': 'visual-intake' },
      handshakeTimeout: 10000,
    });
    upstream.on('open', () => sendSessionUpdate());
    upstream.on('message', (raw) => {
      const text = raw.toString();
      let type = '';
      try {
        type = String((JSON.parse(text) as { type?: unknown }).type || '');
      } catch {
        return;
      }
      if (!ready && type === 'error') {
        // OpenAI rejected this session shape. Try the next, more compatible one before giving up.
        attempt += 1;
        if (attempt < shapes.length) {
          console.warn('Realtime relay session shape ' + (attempt - 1) + ' rejected: ' + redact(text, key).slice(0, 200));
          sendSessionUpdate();
          return;
        }
        fail('OpenAI rejected the live session.');
        return;
      }
      if (!ready && type === 'session.updated') {
        ready = true;
        toBrowser(JSON.stringify({ type: 'relay.ready', turnDetection: shapes[Math.min(attempt, shapes.length - 1)].turnDetection.type }));
        for (const queued of pending.splice(0)) upstream?.send(queued);
      }
      toBrowser(text);
    });
    upstream.on('close', () => {
      if (!closed && browser.readyState === WebSocket.OPEN) browser.close(1011, 'upstream closed');
    });
    upstream.on('error', (error) => {
      console.error('Realtime relay upstream error: ' + redact(error.message, key));
    });
  }

  browser.on('message', (raw) => {
    const text = raw.toString();
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (message.type === 'relay.start') {
      start(message);
      return;
    }
    if (!ALLOWED.has(String(message.type))) return;
    if (!upstream) return;
    if (!ready) {
      if (pending.length < 200) pending.push(text);
      return;
    }
    if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
  });
  browser.on('close', shutdown);
  browser.on('error', shutdown);
}
