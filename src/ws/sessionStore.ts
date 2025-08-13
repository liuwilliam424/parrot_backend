import type { WebSocket } from 'ws';
import { generateSessionCode } from '../utils/code.js';
import type { Mood } from '../types/messages.js';

export type Session = {
  code: string;
  createdAt: number;
  lastActivity: number;
  teacher?: WebSocket;
  students: Set<WebSocket>;
  moodCounts: { happy: number; neutral: number; sad: number };
  studentMoodBySocket: Map<WebSocket, Mood>;
};

export type SessionStore = ReturnType<typeof createSessionStore>;

export function createSessionStore({ ttlMs }: { ttlMs: number }) {
  const sessions = new Map<string, Session>();

  function createSession({ teacher }: { teacher: WebSocket }): { session: Session; created: boolean } {
    const code = generateUniqueCode();
    const now = Date.now();
    const session: Session = {
      code,
      createdAt: now,
      lastActivity: now,
      teacher,
      students: new Set<WebSocket>(),
      moodCounts: { happy: 0, neutral: 0, sad: 0 },
      studentMoodBySocket: new Map<WebSocket, Mood>(),
    };
    sessions.set(code, session);
    return { session, created: true };
  }

  function generateUniqueCode(): string {
    let code: string;
    do {
      code = generateSessionCode();
    } while (sessions.has(code));
    return code;
  }

  function getSession(code?: string): Session | undefined {
    if (!code) return undefined;
    return sessions.get(code);
  }

  function addStudent(code: string, ws: WebSocket): void {
    const s = sessions.get(code);
    if (!s) return;
    s.students.add(ws);
    s.lastActivity = Date.now();
  }

  function incrementMood(code: string, mood: Mood): void {
    const s = sessions.get(code);
    if (!s) return;
    s.moodCounts[mood] += 1;
    s.lastActivity = Date.now();
  }

  function setStudentMood(code: string, ws: WebSocket, mood: Mood): void {
    const s = sessions.get(code);
    if (!s) return;
    const previous = s.studentMoodBySocket.get(ws);
    if (previous === mood) {
      return;
    }
    if (previous) {
      s.moodCounts[previous] = Math.max(0, s.moodCounts[previous] - 1);
    }
    s.studentMoodBySocket.set(ws, mood);
    s.moodCounts[mood] += 1;
    s.lastActivity = Date.now();
  }

  function touch(code?: string): void {
    if (!code) return;
    const s = sessions.get(code);
    if (s) s.lastActivity = Date.now();
  }

  function removeSocket(code: string, ws: WebSocket): void {
    const s = sessions.get(code);
    if (!s) return;
    if (s.teacher === ws) {
      s.teacher = undefined;
    }
    // If a student disconnects and had selected a mood, decrement it
    const previous = s.studentMoodBySocket.get(ws);
    if (previous) {
      s.moodCounts[previous] = Math.max(0, s.moodCounts[previous] - 1);
      s.studentMoodBySocket.delete(ws);
    }
    s.students.delete(ws);
    s.lastActivity = Date.now();
  }

  function gc(): void {
    const now = Date.now();
    for (const [code, s] of sessions) {
      const hasAnyClient = Boolean(s.teacher) || s.students.size > 0;
      const idleTooLong = now - s.lastActivity > ttlMs;
      if (!hasAnyClient && idleTooLong) {
        sessions.delete(code);
      }
    }
  }

  const interval = setInterval(gc, Math.min(ttlMs, 60_000));
  // @ts-expect-error Node type in ESM
  if (interval && typeof interval.unref === 'function') interval.unref();

  return {
    createSession,
    generateUniqueCode,
    getSession,
    addStudent,
    incrementMood,
    setStudentMood,
    removeSocket,
    touch,
  };
}


