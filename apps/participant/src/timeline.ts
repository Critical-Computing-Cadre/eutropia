import type { Item } from "@eutropia/core";

/** One message on the screen. */
export interface Bubble {
  key: string;
  mine: boolean;
  text: string;
  /** What the study says to show under the message, if anything. */
  label: string | null;
  /** `sending` until the server sends my own message back to me. */
  state: "sending" | "shown" | "failed";
}

/** What the chat shows, oldest first, and the number of the last item it has. */
export interface Timeline {
  bubbles: Bubble[];
  lastSeq: number;
}

export const emptyTimeline: Timeline = { bubbles: [], lastSeq: 0 };

/** Shows my message at once. The key is the client id, so it can be matched when it comes back. */
export function addMine(timeline: Timeline, clientId: string, text: string): Timeline {
  return {
    ...timeline,
    bubbles: [
      ...timeline.bubbles,
      { key: clientId, mine: true, text, label: null, state: "sending" },
    ],
  };
}

/**
 * Takes in one numbered item from the server. Items arrive in order, so anything numbered at or
 * below the last one seen is a repeat, and changes nothing.
 */
export function addItem(timeline: Timeline, item: Item, myRole: string): Timeline {
  if (item.seq <= timeline.lastSeq) return timeline;
  const { delivery } = item;
  const mine = delivery.fromRole === myRole;
  const key = mine && delivery.clientId ? delivery.clientId : delivery.messageId;
  const shown: Bubble = {
    key,
    mine,
    text: delivery.text,
    label: delivery.label,
    state: "shown",
  };

  // Everything that has arrived sits above whatever is still on its way out.
  const arrived = timeline.bubbles.filter((bubble) => bubble.state === "shown");
  const sending = timeline.bubbles.filter(
    (bubble) => bubble.state !== "shown" && bubble.key !== key,
  );
  return { bubbles: [...arrived, shown, ...sending], lastSeq: item.seq };
}

/** My messages the server hasn't sent back yet. After a reconnect these are sent again. */
export function unsent(timeline: Timeline): { clientId: string; text: string }[] {
  return timeline.bubbles
    .filter((bubble) => bubble.state === "sending")
    .map((bubble) => ({ clientId: bubble.key, text: bubble.text }));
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
