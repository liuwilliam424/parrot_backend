// src/index.ts
import express from "express";
import cors from "cors";
import { WebSocketServer } from "ws";
import http from "http";
import { z as z3 } from "zod";

// src/ws/connection.ts
import { WebSocket as Ws } from "ws";
import "zod";
import { nanoid } from "nanoid";

// src/ws/rateLimit.ts
function createTokenBucket(capacity, refillIntervalMs) {
  return {
    capacity,
    tokens: capacity,
    refillIntervalMs,
    lastRefillAt: Date.now()
  };
}
function refill(bucket) {
  const now = Date.now();
  const elapsed = now - bucket.lastRefillAt;
  if (elapsed >= bucket.refillIntervalMs) {
    const steps = Math.floor(elapsed / bucket.refillIntervalMs);
    bucket.tokens = Math.min(bucket.capacity, bucket.tokens + steps);
    bucket.lastRefillAt = bucket.lastRefillAt + steps * bucket.refillIntervalMs;
  }
}
function tryRemoveToken(bucket) {
  refill(bucket);
  if (bucket.tokens > 0) {
    bucket.tokens -= 1;
    return true;
  }
  return false;
}
function rateLimitersForSocket() {
  const messageBucket = createTokenBucket(1, 500);
  const moodBucket = createTokenBucket(1, 300);
  return {
    message: {
      tryRemoveToken: () => tryRemoveToken(messageBucket)
    },
    mood: {
      tryRemoveToken: () => tryRemoveToken(moodBucket)
    }
  };
}

// src/types/messages.ts
import { z } from "zod";
var Mood = z.enum(["happy", "neutral", "sad"]);
var SessionJoin = z.object({
  event: z.literal("session:join"),
  payload: z.object({ code: z.string().min(4).max(16) })
});
var SessionStart = z.object({
  event: z.literal("session:start")
});
var MessageSend = z.object({
  event: z.literal("message:send"),
  payload: z.object({ content: z.string().max(2048) })
});
var MoodSend = z.object({
  event: z.literal("mood:send"),
  payload: z.object({ mood: Mood })
});
var ClientToServerEventSchema = z.discriminatedUnion("event", [
  SessionJoin,
  SessionStart,
  MessageSend,
  MoodSend
]);
var ServerSessionStarted = z.object({
  event: z.literal("session:started"),
  payload: z.object({ code: z.string() })
});
var ServerSessionJoined = z.object({
  event: z.literal("session:joined"),
  payload: z.object({}).strict()
});
var ServerMessageNew = z.object({
  event: z.literal("message:new"),
  payload: z.object({
    id: z.string(),
    content: z.string(),
    timestamp: z.string()
  })
});
var ServerMoodUpdate = z.object({
  event: z.literal("mood:update"),
  payload: z.object({
    happy: z.number().int().nonnegative(),
    neutral: z.number().int().nonnegative(),
    sad: z.number().int().nonnegative()
  })
});
var ServerError = z.object({
  event: z.literal("error"),
  payload: z.object({ message: z.string() })
});
var ServerToClientEventSchema = z.discriminatedUnion("event", [
  ServerSessionStarted,
  ServerSessionJoined,
  ServerMessageNew,
  ServerMoodUpdate,
  ServerError
]);

// src/ws/connection.ts
function createOrBindConnectionHandlers(args) {
  const { ws, sessionStore: sessionStore2, clientIp } = args;
  const meta = clientIp ? { role: "unknown", ip: clientIp } : { role: "unknown" };
  const limiters = rateLimitersForSocket();
  const send = (msg) => {
    try {
      ws.send(JSON.stringify(msg));
    } catch (_err) {
    }
  };
  const broadcast = (session, msg, opts) => {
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
  ws.on("message", (raw) => {
    const text = Array.isArray(raw) ? Buffer.concat(raw).toString("utf8") : Buffer.isBuffer(raw) ? raw.toString("utf8") : raw instanceof ArrayBuffer ? Buffer.from(raw).toString("utf8") : String(raw);
    if (text.length > 2 * 1024) {
      send({ event: "error", payload: { message: "Payload too large." } });
      return;
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      send({ event: "error", payload: { message: "Invalid JSON." } });
      return;
    }
    const parsed = ClientToServerEventSchema.safeParse(data);
    if (!parsed.success) {
      send({ event: "error", payload: { message: "Invalid message." } });
      return;
    }
    const msg = parsed.data;
    sessionStore2.touch(meta.sessionCode);
    switch (msg.event) {
      case "session:start": {
        if (meta.sessionCode) {
          send({ event: "error", payload: { message: "Already in a session." } });
          return;
        }
        const { session, created } = sessionStore2.createSession({ teacher: ws });
        meta.sessionCode = session.code;
        meta.role = "teacher";
        if (!created) {
        }
        send({ event: "session:started", payload: { code: session.code } });
        break;
      }
      case "session:join": {
        const code = msg.payload.code;
        const session = sessionStore2.getSession(code);
        if (!session) {
          send({ event: "error", payload: { message: "Invalid session code." } });
          return;
        }
        sessionStore2.addStudent(code, ws);
        meta.sessionCode = code;
        meta.role = "student";
        send({ event: "session:joined", payload: {} });
        broadcast(session, { event: "mood:update", payload: { ...session.moodCounts } });
        break;
      }
      case "message:send": {
        if (!meta.sessionCode) {
          send({ event: "error", payload: { message: "Not in a session." } });
          return;
        }
        if (!limiters.message.tryRemoveToken()) {
          send({ event: "error", payload: { message: "Too many messages. Slow down." } });
          return;
        }
        const content = msg.payload.content.trim();
        if (!content) {
          send({ event: "error", payload: { message: "Message content required." } });
          return;
        }
        const session = sessionStore2.getSession(meta.sessionCode);
        if (!session) return;
        const event = {
          event: "message:new",
          payload: { id: nanoid(), content, timestamp: (/* @__PURE__ */ new Date()).toISOString() }
        };
        broadcast(session, event);
        break;
      }
      case "mood:send": {
        if (!meta.sessionCode) {
          send({ event: "error", payload: { message: "Not in a session." } });
          return;
        }
        if (!limiters.mood.tryRemoveToken()) {
          send({ event: "error", payload: { message: "Too many mood updates. Slow down." } });
          return;
        }
        const mood = msg.payload.mood;
        const session = sessionStore2.getSession(meta.sessionCode);
        if (!session) return;
        sessionStore2.incrementMood(meta.sessionCode, mood);
        broadcast(session, { event: "mood:update", payload: { ...session.moodCounts } });
        break;
      }
      default: {
        const _exhaustive = msg;
        void _exhaustive;
        send({ event: "error", payload: { message: "Unsupported event." } });
      }
    }
  });
  ws.on("close", () => {
    if (meta.sessionCode) {
      sessionStore2.removeSocket(meta.sessionCode, ws);
    }
  });
}

// src/utils/code.ts
import { customAlphabet } from "nanoid";
var alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var nano = customAlphabet(alphabet, 7);
function generateSessionCode() {
  return nano();
}

// src/ws/sessionStore.ts
function createSessionStore({ ttlMs }) {
  const sessions = /* @__PURE__ */ new Map();
  function createSession({ teacher }) {
    const code = generateUniqueCode();
    const now = Date.now();
    const session = {
      code,
      createdAt: now,
      lastActivity: now,
      teacher,
      students: /* @__PURE__ */ new Set(),
      moodCounts: { happy: 0, neutral: 0, sad: 0 }
    };
    sessions.set(code, session);
    return { session, created: true };
  }
  function generateUniqueCode() {
    let code;
    do {
      code = generateSessionCode();
    } while (sessions.has(code));
    return code;
  }
  function getSession(code) {
    if (!code) return void 0;
    return sessions.get(code);
  }
  function addStudent(code, ws) {
    const s = sessions.get(code);
    if (!s) return;
    s.students.add(ws);
    s.lastActivity = Date.now();
  }
  function incrementMood(code, mood) {
    const s = sessions.get(code);
    if (!s) return;
    s.moodCounts[mood] += 1;
    s.lastActivity = Date.now();
  }
  function touch(code) {
    if (!code) return;
    const s = sessions.get(code);
    if (s) s.lastActivity = Date.now();
  }
  function removeSocket(code, ws) {
    const s = sessions.get(code);
    if (!s) return;
    if (s.teacher === ws) {
      s.teacher = void 0;
    }
    s.students.delete(ws);
    s.lastActivity = Date.now();
  }
  function gc() {
    const now = Date.now();
    for (const [code, s] of sessions) {
      const hasAnyClient = Boolean(s.teacher) || s.students.size > 0;
      const idleTooLong = now - s.lastActivity > ttlMs;
      if (!hasAnyClient && idleTooLong) {
        sessions.delete(code);
      }
    }
  }
  const interval = setInterval(gc, Math.min(ttlMs, 6e4));
  if (interval && typeof interval.unref === "function") interval.unref();
  return {
    createSession,
    generateUniqueCode,
    getSession,
    addStudent,
    incrementMood,
    removeSocket,
    touch
  };
}

// src/index.ts
var PORT = Number(process.env.PORT || 8080);
var ORIGIN = process.env.ORIGIN;
var SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 1e3 * 60 * 60 * 2);
var app = express();
if (ORIGIN) {
  app.use(cors({ origin: ORIGIN }));
} else {
  app.use(cors());
}
app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true });
});
var server = http.createServer(app);
var wss = new WebSocketServer({ server, path: "/ws", maxPayload: 2 * 1024 });
var sessionStore = createSessionStore({ ttlMs: SESSION_TTL_MS });
wss.on("connection", (ws, req) => {
  const ip = (req.socket.remoteAddress || "").replace("::ffff:", "");
  createOrBindConnectionHandlers({ ws, sessionStore, clientIp: ip });
});
server.listen(PORT, () => {
  console.log(`Parrot backend listening on http://localhost:${PORT} (ws at /ws)`);
});
z3.object({}).parse({});
