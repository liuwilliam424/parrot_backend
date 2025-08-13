import type { WebSocket } from 'ws';
import { WebSocket as Ws } from 'ws';
import { z } from 'zod';
import { nanoid } from 'nanoid';

import type { SessionStore, Session } from './sessionStore';
import { rateLimitersForSocket } from './rateLimit';
import { ClientToServerEventSchema, type ServerToClientEvent, type Mood } from '../types/messages';

export type SocketMeta = {
  role: 'teacher' | 'student' | 'unknown';
  sessionCode?: string;
  lastMessageAt?: number;
  lastMessageText?: string;
  lastMoodAt?: number;
  ip?: string;
};

export function createOrBindConnectionHandlers(args: {
  ws: WebSocket;
  sessionStore: SessionStore;
  clientIp?: string;
}): void {
  const { ws, sessionStore, clientIp } = args;
  const meta: SocketMeta = clientIp ? { role: 'unknown', ip: clientIp } : { role: 'unknown' };
  const limiters = rateLimitersForSocket();

  const send = (msg: ServerToClientEvent) => {
    try {
      ws.send(JSON.stringify(msg));
    } catch (_err) {
      // ignore
    }
  };

  const broadcast = (session: Session, msg: ServerToClientEvent, opts?: { exclude?: WebSocket }) => {
    const payload = JSON.stringify(msg);
    if (session.teacher && session.teacher.readyState === Ws.OPEN) {
      if (!opts?.exclude || opts.exclude !== session.teacher) {
        session.teacher.send(payload);
      }
    }
    for (const student of session.students) {
      if (student.readyState === Ws.OPEN) {
        if (!opts?.exclude || opts.exclude !== student) {
          student.send(payload);
        }
      }
    }
  };

  // No longer needed for moderation; keeping util if needed for other notifications
  const sendToTeacher = (session: Session, msg: ServerToClientEvent) => {
    if (session.teacher && session.teacher.readyState === Ws.OPEN) {
      try { session.teacher.send(JSON.stringify(msg)); } catch {}
    }
  };

  const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

  const levenshtein = (a: string, b: string): number => {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = new Array(n + 1);
    for (let j = 0; j <= n; j++) dp[j] = j;
    for (let i = 1; i <= m; i++) {
      let prev = i - 1;
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const tmp = dp[j];
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        dp[j] = Math.min(
          dp[j] + 1,
          dp[j - 1] + 1,
          prev + cost,
        );
        prev = tmp;
      }
    }
    return dp[n];
  };

  const computeTrollScore = (text: string): { score: number; reasons: string[] } => {
    const reasons: string[] = [];
    const trimmed = text.trim();
    if (!trimmed) return { score: 0, reasons };
    const letters = trimmed.replace(/[^a-zA-Z]/g, '');
    const upper = letters.replace(/[^A-Z]/g, '');
    const upperRatio = letters.length ? upper.length / letters.length : 0;
    let score = 0;
    if (upperRatio > 0.7 && letters.length >= 6) {
      score += 0.35; reasons.push('excessive caps');
    }
    if (/(.)\1{4,}/.test(trimmed)) {
      score += 0.25; reasons.push('character spam');
    }
    const exclam = (trimmed.match(/!/g) || []).length;
    if (exclam >= 5) {
      score += 0.15; reasons.push('excessive punctuation');
    }
    const rude = /(idiot|dumb|stupid|trash|kill|die|shut\s*up|loser|noob)/i;
    if (rude.test(trimmed)) {
      score += 0.35; reasons.push('rude language');
    }
    const urlSpam = /(https?:\/\/|www\.)/i.test(trimmed);
    if (urlSpam) {
      score += 0.15; reasons.push('link');
    }
    return { score: clamp01(score), reasons };
  };

  ws.on('message', (raw) => {
    // Convert raw data to string consistently
    const text = Array.isArray(raw)
      ? Buffer.concat(raw).toString('utf8')
      : Buffer.isBuffer(raw)
      ? raw.toString('utf8')
      : raw instanceof ArrayBuffer
      ? Buffer.from(raw).toString('utf8')
      : String(raw);

    if (text.length > 2 * 1024) {
      send({ event: 'error', payload: { message: 'Payload too large.' } });
      return;
    }

    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      send({ event: 'error', payload: { message: 'Invalid JSON.' } });
      return;
    }

    const parsed = ClientToServerEventSchema.safeParse(data);
    if (!parsed.success) {
      send({ event: 'error', payload: { message: 'Invalid message.' } });
      return;
    }

    const msg = parsed.data;
    sessionStore.touch(meta.sessionCode);

    switch (msg.event) {
      case 'session:start': {
        if (meta.sessionCode) {
          send({ event: 'error', payload: { message: 'Already in a session.' } });
          return;
        }
        const { session, created } = sessionStore.createSession({ teacher: ws });
        meta.sessionCode = session.code;
        meta.role = 'teacher';
        if (!created) {
          // should not happen because store ensures unique
        }
        send({ event: 'session:started', payload: { code: session.code } });
        break;
      }
      case 'session:join': {
        const code = msg.payload.code;
        const session = sessionStore.getSession(code);
        if (!session) {
          send({ event: 'error', payload: { message: 'Invalid session code.' } });
          return;
        }
        sessionStore.addStudent(code, ws);
        meta.sessionCode = code;
        meta.role = 'student';
        send({ event: 'session:joined', payload: {} });
        // optionally share current mood counts immediately
        broadcast(session, { event: 'mood:update', payload: { ...session.moodCounts } });
        break;
      }
      case 'message:send': {
        if (!meta.sessionCode) {
          send({ event: 'error', payload: { message: 'Not in a session.' } });
          return;
        }
        if (!limiters.message.tryRemoveToken()) {
          send({ event: 'error', payload: { message: 'Too many messages. Slow down.' } });
          return;
        }
        const content = msg.payload.content.trim();
        if (!content) {
          send({ event: 'error', payload: { message: 'Message content required.' } });
          return;
        }
        const session = sessionStore.getSession(meta.sessionCode);
        if (!session) return;

        const now = Date.now();
        const prevText = meta.lastMessageText || '';
        const prevAt = meta.lastMessageAt || 0;
        const withinWindow = now - prevAt < 15000;
        if (prevText && withinWindow) {
          const dist = levenshtein(prevText, content);
          const norm = dist / Math.max(prevText.length, content.length, 1);
          if (norm <= 0.25) {
            send({ event: 'message:blocked', payload: { reasons: ['levenshtein duplicate'] } });
            return;
          }
        }

        const troll = computeTrollScore(content);
        if (troll.score >= 0.7) {
          send({ event: 'message:blocked', payload: { reasons: troll.reasons.slice(0, 3) } });
          return;
        }

        meta.lastMessageText = content;
        meta.lastMessageAt = now;
        const event = {
          event: 'message:new' as const,
          payload: { id: nanoid(), content, timestamp: new Date().toISOString() },
        } satisfies ServerToClientEvent;
        broadcast(session, event);
        break;
      }
      case 'presence:visibility': {
        if (!meta.sessionCode) {
          send({ event: 'error', payload: { message: 'Not in a session.' } });
          return;
        }
        const session = sessionStore.getSession(meta.sessionCode);
        if (!session) return;
        sendToTeacher(session, { event: 'student:visibility', payload: { visible: msg.payload.visible } });
        break;
      }
      case 'mood:send': {
        if (!meta.sessionCode) {
          send({ event: 'error', payload: { message: 'Not in a session.' } });
          return;
        }
        if (!limiters.mood.tryRemoveToken()) {
          send({ event: 'error', payload: { message: 'Too many mood updates. Slow down.' } });
          return;
        }
        const mood = msg.payload.mood;
        const session = sessionStore.getSession(meta.sessionCode);
        if (!session) return;
        // Track per-socket last mood to adjust counts when students change mood
        sessionStore.setStudentMood(meta.sessionCode, ws, mood);
        broadcast(session, { event: 'mood:update', payload: { ...session.moodCounts } });
        break;
      }
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
        send({ event: 'error', payload: { message: 'Unsupported event.' } });
      }
    }
  });

  ws.on('close', () => {
    if (meta.sessionCode) {
      sessionStore.removeSocket(meta.sessionCode, ws);
    }
  });
}


