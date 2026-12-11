import http from 'node:http';
import { WebSocketServer } from 'ws';
import { originAllowed, attachRelay } from './relay';
import { attachRealtimeRelay } from './realtimeRelay';
import { closeDb, getBusinessName } from './store';
import { createApp } from './app';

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

realtimeSockets.on('connection', (socket, request) => {
  if (!originAllowed(request)) {
    socket.close(1008, 'origin');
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
    businessName: getBusinessName,
  });
});
let liveSessions = 0;

sockets.on('connection', (socket, request) => {
  if (!originAllowed(request)) {
    socket.close(1008, 'origin');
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
    businessName: getBusinessName,
    serverApiKey: () => process.env.GEMINI_API_KEY || '',
  });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => {
  console.log(`Visual Intake listening on http://0.0.0.0:${port}`);
});

function shutdown(): void {
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
