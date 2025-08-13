import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import http from 'http';
import { z } from 'zod';

import { createOrBindConnectionHandlers } from './ws/connection';
import { createSessionStore } from './ws/sessionStore';

const PORT = Number(process.env.PORT || 8080);
const ORIGIN = process.env.ORIGIN;
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 1000 * 60 * 60 * 2); // 2h

const app = express();

if (ORIGIN) {
  app.use(cors({ origin: ORIGIN }));
} else {
  app.use(cors());
}

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ ok: true });
});

const server = http.createServer(app);

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 }); // 2KB max

const sessionStore = createSessionStore({ ttlMs: SESSION_TTL_MS });

wss.on('connection', (ws, req) => {
  const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
  createOrBindConnectionHandlers({ ws, sessionStore, clientIp: ip });
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Parrot backend listening on http://localhost:${PORT} (ws at /ws)`);
});

// Validate env early
z.object({}).parse({});


