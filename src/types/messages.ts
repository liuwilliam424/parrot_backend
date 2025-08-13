import { z } from 'zod';

export const Mood = z.enum(['happy', 'neutral', 'sad']);
export type Mood = z.infer<typeof Mood>;

// Client → Server
const SessionJoin = z.object({
  event: z.literal('session:join'),
  payload: z.object({ code: z.string().min(4).max(16) }),
});

const SessionStart = z.object({
  event: z.literal('session:start'),
});

const MessageSend = z.object({
  event: z.literal('message:send'),
  payload: z.object({ content: z.string().max(2048) }),
});

const MoodSend = z.object({
  event: z.literal('mood:send'),
  payload: z.object({ mood: Mood }),
});

const PresenceVisibility = z.object({
  event: z.literal('presence:visibility'),
  payload: z.object({ visible: z.boolean() }),
});

export const ClientToServerEventSchema = z.discriminatedUnion('event', [
  SessionJoin,
  SessionStart,
  MessageSend,
  MoodSend,
  PresenceVisibility,
]);
export type ClientToServerEvent = z.infer<typeof ClientToServerEventSchema>;

// Server → Client
export const ServerSessionStarted = z.object({
  event: z.literal('session:started'),
  payload: z.object({ code: z.string() }),
});

export const ServerSessionJoined = z.object({
  event: z.literal('session:joined'),
  payload: z.object({}).strict(),
});

export const ServerMessageNew = z.object({
  event: z.literal('message:new'),
  payload: z.object({
    id: z.string(),
    content: z.string(),
    timestamp: z.string(),
  }),
});

export const ServerMoodUpdate = z.object({
  event: z.literal('mood:update'),
  payload: z.object({
    happy: z.number().int().nonnegative(),
    neutral: z.number().int().nonnegative(),
    sad: z.number().int().nonnegative(),
  }),
});

export const ServerError = z.object({
  event: z.literal('error'),
  payload: z.object({ message: z.string() }),
});

export const ServerModerationFlag = z.object({
  event: z.literal('moderation:flag'),
  payload: z.object({
    kind: z.enum(['spam', 'troll']),
    score: z.number().min(0).max(1),
    reasons: z.array(z.string()).max(5),
  }),
});

export const ServerStudentVisibility = z.object({
  event: z.literal('student:visibility'),
  payload: z.object({ visible: z.boolean() }),
});

export const ServerMessageBlocked = z.object({
  event: z.literal('message:blocked'),
  payload: z.object({ reasons: z.array(z.string()).min(1).max(5) }),
});

export const ServerToClientEventSchema = z.discriminatedUnion('event', [
  ServerSessionStarted,
  ServerSessionJoined,
  ServerMessageNew,
  ServerMoodUpdate,
  ServerError,
  ServerModerationFlag,
  ServerStudentVisibility,
  ServerMessageBlocked,
]);
export type ServerToClientEvent = z.infer<typeof ServerToClientEventSchema>;


