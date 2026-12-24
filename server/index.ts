import { loadLocalEnv } from './loadEnv';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { tradeLockedByOrigin } from './cors';
import { reserveVisitorAi } from './limit';
import { originAllowed, attachRelay } from './relay';
import { attachRealtimeRelay } from './realtimeRelay';
import { inflightRequests, waitForDrain } from './lifecycle';
import { logError, logInfo, logWarn } from './log';
import { startFollowupWorker, stopFollowupWorker } from './followups';
import { startQuoteWorker, stopQuoteWorker } from './queue';
import { runtimeBusinessName } from './siteConfig';
import { businessNameNow, closeDb, openDb } from './store';
import { createApp } from './app';
import { archiveForRetention, hydrateEstimates } from './dashboardEstimates';
import { productionBootError } from './production';
import { runBootLeadCleanup } from './maintenance';

loadLocalEnv();

const app = createApp();
const server = http.createServer(app);
const sockets = new WebSocketServer({ noServer: true, maxPayload: 3 * 1024 * 1024 });
const realtimeSockets = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
let realtimeSessions = 0;

server.on('upgrade', (request, socket, head) => {
  const pathname = (request.url || '').split('?')[0];
  const target = pathname === '/api/live' ? sockets : pathname === '/api/realtime/ws' ? realtimeSockets : null;
  if (!target) {
    socket.destroy();
    return;
  }
  target.handleUpgrade(request, socket, head, (ws) => target.emit('connection', ws, request));
});

function wsClientIp(request: http.IncomingMessage): string {
  const forwarded = request.headers['x-forwarded-for'];
  if (process.env.TRUST_PROXY_HOPS && typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return request.socket.remoteAddress || 'local';
}

realtimeSockets.on('connection', (socket, request) => {
  if (!originAllowed(request)) {
    socket.close(1008, 'origin');
    return;
  }
  const origin = typeof request.headers.origin === 'string' ? request.headers.origin : '';
  const ai = reserveVisitorAi(wsClientIp(request), origin);
  if (!ai.ok) {
    socket.close(1008, 'rate_limited');
    return;
  }
  if (realtimeSessions >= 20) {
    socket.close(1013, 'busy');
    return;
  }
  realtimeSessions += 1;
  socket.on('close', () => {
    realtimeSessions = Math.max(0, realtimeSessions - 1);
  });
  attachRealtimeRelay(socket, {
    apiKey: () => process.env.OPENAI_API_KEY?.trim() || '',
    model: () => process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1',
    businessName: () => runtimeBusinessName(businessNameNow()),
    lockedMode: tradeLockedByOrigin(typeof request.headers.origin === 'string' ? request.headers.origin : undefined),
  });
});
let liveSessions = 0;

sockets.on('connection', (socket, request) => {
  if (!originAllowed(request)) {
    socket.close(1008, 'origin');
    return;
  }
  const origin = typeof request.headers.origin === 'string' ? request.headers.origin : '';
  const ai = reserveVisitorAi(wsClientIp(request), origin);
  if (!ai.ok) {
    socket.close(1008, 'rate_limited');
    return;
  }
  if (liveSessions >= 20) {
    socket.close(1013, 'busy');
    return;
  }
  liveSessions += 1;
  socket.on('close', () => {
    liveSessions = Math.max(0, liveSessions - 1);
  });
  attachRelay(socket, {
    businessName: () => runtimeBusinessName(businessNameNow()),
    serverApiKey: () => process.env.GEMINI_API_KEY || '',
    lockedMode: tradeLockedByOrigin(typeof request.headers.origin === 'string' ? request.headers.origin : undefined),
  });
});

const port = Number(process.env.PORT) || 3000;
let stopping = false;
const stopWorker = startQuoteWorker();
let stopFollowups: () => void = () => undefined;

async function main(): Promise<void> {
  const boot = productionBootError();
  if (boot?.startsWith('Refusing')) {
    logError(boot);
    process.exit(1);
  }
  if (boot) logWarn(boot);
  await openDb();
  stopFollowups = startFollowupWorker();
  try {
    await hydrateEstimates();
    runBootLeadCleanup();
    archiveForRetention();
  } catch (error) {
    logError(error instanceof Error ? error.message : 'retention archive failed');
  }
  const retentionTimer = setInterval(() => {
    try {
      archiveForRetention();
    } catch (error) {
      logError(error instanceof Error ? error.message : 'retention archive failed');
    }
  }, 24 * 60 * 60 * 1000);
  retentionTimer.unref();
  server.listen(port, '0.0.0.0', () => {
    logInfo(`Visual Intake listening on http://0.0.0.0:${port}`);
  });
}

function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logInfo(`received ${signal}, draining`);
  stopWorker();
  stopQuoteWorker();
  stopFollowupWorker();
  stopFollowups();
  for (const socket of sockets.clients) socket.close(1001, 'draining');
  for (const socket of realtimeSockets.clients) socket.close(1001, 'draining');
  server.close(() => {
    void closeDb().finally(() => process.exit(0));
  });
  void waitForDrain(8_000, inflightRequests).finally(() => {
    setTimeout(() => process.exit(0), 1000).unref();
  });
}

void main().catch((error) => {
  logInfo(error instanceof Error ? error.message : 'server failed to start');
  process.exit(1);
});

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
