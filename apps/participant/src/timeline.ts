import type { Item, MessageKind, ShownContent } from "@eutropia/core";

/** One message on the screen. */
export interface Bubble {
  key: string;
  mine: boolean;
  text: string;
  /** What the study says to show under the message, if anything. */
  label: string | null;
  /**
   * The stage it was sent in: each activity, and each round, has a chat of its own. Null for a
   * message kept before stages were recorded with it.
   */
  stage: string | null;
  /** `sending` until the server sends my own message back to me. */
  state: "sending" | "shown" | "failed";
  /** What it is (ADR 33). People send only text; an image or card comes from a script. */
  kind: MessageKind;
  /** An image's address, a card's words, and marks such as forwarded. Null for plain text. */
  content: ShownContent | null;
  /** The server's id for it, once it has one: what an image's opening is recorded against. */
  messageId: string | null;
  /** The seat that sent it, by key: in a scripted group, whose name to show above it. */
  from: string | null;
  /** When the server took it, for the time in its corner. Null while it's on its way. */
  sentAt: string | null;
  /** On the person's own message, with read ticks on: when it reaches the others and is read. */
  ticks: { deliveredAt: string | null; readAt: string | null } | null;
  /** The earlier message it quotes, for a reply. */
  replyTo: Quote | null;
}

/** A quoted message: whose it was, and its words as this seat saw them. */
export interface Quote {
  messageId: string;
  fromSeat: string;
  text: string;
  /** What the quoted message is. Left out, text. */
  kind?: MessageKind;
}

/** What the chat shows, oldest first, and the number of the last item it has. */
export interface Timeline {
  bubbles: Bubble[];
  lastSeq: number;
}

export const emptyTimeline: Timeline = { bubbles: [], lastSeq: 0 };

/**
 * Shows my message at once, in the stage on screen. The key is the client id, so it can be
 * matched when it comes back.
 */
export function addMine(
  timeline: Timeline,
  clientId: string,
  text: string,
  stage: string | null,
  replyTo: Quote | null = null,
): Timeline {
  return {
    ...timeline,
    bubbles: [
      ...timeline.bubbles,
      {
        key: clientId,
        mine: true,
        text,
        label: null,
        stage,
        state: "sending",
        kind: "text",
        content: null,
        messageId: null,
        from: null,
        sentAt: null,
        ticks: null,
        replyTo,
      },
    ],
  };
}

/**
 * The messages to show in a stage: those sent in it. Each round starts with an empty chat, and
 * so does each activity. A message with no stage was kept before stages were, when a study had
 * one chat, so it shows wherever there's a chat.
 */
export function inStage(timeline: Timeline, stage: string): Bubble[] {
  return timeline.bubbles.filter((bubble) => bubble.stage === null || bubble.stage === stage);
}

/**
 * Takes in one numbered item from the server. Items arrive in order, so anything numbered at or
 * below the last one seen is a repeat, and changes nothing.
 */
export function addItem(timeline: Timeline, item: Item, mySeat: string): Timeline {
  if (item.seq <= timeline.lastSeq) return timeline;
  const { delivery } = item;
  const mine = delivery.fromSeat === mySeat;
  const key = mine && delivery.clientId ? delivery.clientId : delivery.messageId;
  const shown: Bubble = {
    key,
    mine,
    text: delivery.text,
    label: delivery.label,
    stage: delivery.stage,
    state: "shown",
    kind: delivery.kind,
    content: delivery.content,
    messageId: delivery.messageId,
    from: delivery.fromSeat,
    sentAt: delivery.sentAt,
    ticks: delivery.ticks ?? null,
    replyTo: delivery.replyTo ?? null,
  };

  // Everything that has arrived sits above whatever is still on its way out.
  const arrived = timeline.bubbles.filter((bubble) => bubble.state === "shown");
  const sending = timeline.bubbles.filter(
    (bubble) => bubble.state !== "shown" && bubble.key !== key,
  );
  return { bubbles: [...arrived, shown, ...sending], lastSeq: item.seq };
}

/**
 * My messages the server hasn't sent back yet. After a reconnect these are sent again, each with
 * the stage it was typed in, wherever the app is now.
 */
export function unsent(timeline: Timeline): { clientId: string; text: string; stage?: string }[] {
  return timeline.bubbles
    .filter((bubble) => bubble.state === "sending")
    .map((bubble) => ({
      clientId: bubble.key,
      text: bubble.text,
      ...(bubble.stage === null ? {} : { stage: bubble.stage }),
    }));
}

/** Marks a message the server refused. It stays on screen, says so, and isn't sent again. */
export function markFailed(timeline: Timeline, clientId: string): Timeline {
  if (!timeline.bubbles.some((bubble) => bubble.key === clientId && bubble.state === "sending")) {
    return timeline;
  }
  return {
    ...timeline,
    bubbles: timeline.bubbles.map((bubble) =>
      bubble.key === clientId ? { ...bubble, state: "failed" } : bubble,
    ),
  };
}
