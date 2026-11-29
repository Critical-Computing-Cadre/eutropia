import { z } from "zod";

/** What a client sends. `clientId` is made by the client, so a resend isn't recorded twice. */
export const sendSchema = z.object({
  type: z.literal("send"),
  clientId: z.string().min(1).max(200),
  text: z.string().max(100_000),
});

export interface Accepted {
  type: "accepted";
  clientId: string;
  messageId: string;
}

export interface Delivery {
  type: "delivery";
  messageId: string;
  fromSeat: string;
  text: string;
  /** When the server accepted the message. */
  sentAt: string;
  /** When the rule said it should be shown. */
  deliverAt: string;
}

export type ServerMessage = Accepted | Delivery;

/** What one copy tells the others when a held message is released. Never the text. */
export const releasedSchema = z.object({
  id: z.string(),
  world: z.string(),
  seat: z.string(),
});
export type Released = z.infer<typeof releasedSchema>;

export const NOTIFY_CHANNEL = "spike_delivery";
