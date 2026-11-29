import { z } from "zod";

/** The app says it's still there this often. */
export const PING_EVERY_MS = 10_000;
/** A connection that has said nothing for this long is treated as gone, by either end. */
export const SILENT_AFTER_MS = 25_000;
export const MAX_MESSAGE_LENGTH = 100_000;

/**
 * What an app sends the server. Schemas are strict: there's no field for the app's own clock,
 * because nothing recorded or compared ever comes from it.
 */
export const clientMessageSchema = z.discriminatedUnion("type", [
  /** First on every connection. `after` is the last numbered item this app has, or 0. */
  z.strictObject({
    type: z.literal("hello"),
    session: z.string().min(1).max(200),
    after: z.int().nonnegative(),
  }),
  z.strictObject({
    type: z.literal("send"),
    channel: z.string().min(1).max(200),
    /** Made by the app, so sending again after a lost connection isn't recorded twice. */
    clientId: z.string().min(1).max(200),
    text: z
      .string()
      .max(MAX_MESSAGE_LENGTH)
      // Nothing but spaces isn't a message, and Postgres can't store a NUL character.
      .refine((text) => text.trim().length > 0 && !text.includes("\u0000")),
  }),
  z.strictObject({
    type: z.literal("typing"),
    channel: z.string().min(1).max(200),
    on: z.boolean(),
  }),
  z.strictObject({ type: z.literal("ping") }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** One numbered thing a seat is sent. Only deliveries for now; stage changes come later. */
export const itemSchema = z.object({
  seq: z.int().positive(),
  kind: z.literal("delivery"),
  delivery: z.object({
    messageId: z.string(),
    /** Set only on the sender's own copy, so their app can match it to what they typed. */
    clientId: z.string().nullable(),
    fromRole: z.string(),
    channelKey: z.string(),
    text: z.string(),
    label: z.string().nullable(),
    sentAt: z.string(),
    deliverAt: z.string(),
  }),
});
export type Item = z.infer<typeof itemSchema>;

export const serverMessageSchema = z.discriminatedUnion("type", [
  /** The app may start. `now` is the server's time; `seq` is the newest number this seat has. */
  z.object({
    type: z.literal("ready"),
    role: z.string(),
    seq: z.int().nonnegative(),
    now: z.string(),
    /** What this seat can see or do. The server enforces each one; this is so the app can match. */
    features: z.object({
      typingIndicator: z.boolean(),
      onlineStatus: z.boolean(),
      timer: z.boolean(),
      messageLabels: z.boolean(),
    }),
    /**
     * Every other seat in the world. `name` is what the study says to call them, or null for
     * "Your partner". `online` is null for a seat that isn't shown who's online.
     */
    others: z.array(
      z.object({ role: z.string(), name: z.string().nullable(), online: z.boolean().nullable() }),
    ),
  }),
  z.object({ type: z.literal("accepted"), clientId: z.string(), messageId: z.string() }),
  itemSchema.extend({ type: z.literal("item") }),
  z.object({
    type: z.literal("typing"),
    role: z.string(),
    channel: z.string(),
    on: z.boolean(),
  }),
  z.object({ type: z.literal("presence"), role: z.string(), online: z.boolean() }),
  z.object({ type: z.literal("pong") }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["bad-message", "no-session", "too-long", "not-sent"]),
    /** Set when the error is about one message the app sent, so it can mark that message. */
    clientId: z.string().optional(),
  }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
