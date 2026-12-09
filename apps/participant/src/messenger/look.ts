import type { ShownContent } from "@eutropia/core";
import type { Quote } from "../timeline";

/**
 * The small decisions the Messenger template's chat makes about what to draw, kept apart from
 * the drawing so they can be tested.
 */

/**
 * Where each bubble sits in its sender's run: a member's name goes on the first bubble of a run,
 * and their avatar beside the last. Your own messages are never part of a member's run.
 */
export function runsOf(
  bubbles: { from: string | null; mine: boolean }[],
): { first: boolean; last: boolean }[] {
  const same = (a: (typeof bubbles)[number] | undefined, b: (typeof bubbles)[number]) =>
    a !== undefined && !a.mine && !b.mine && a.from === b.from;
  return bubbles.map((bubble, at) => ({
    first: !same(bubbles[at - 1], bubble),
    last: !same(bubbles[at + 1], bubble),
  }));
}

/** A message's time on the phone's clock, as "7:40 pm". Empty while it's still on its way. */
export function clockOf(sentAt: string | null): string {
  if (sentAt === null) return "";
  const at = new Date(sentAt);
  const hours = at.getHours();
  const minutes = String(at.getMinutes()).padStart(2, "0");
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? "am" : "pm"}`;
}

/** The header's second line: each member's first name, then "You". */
export function membersLine(cast: Record<string, { name: string }>, you: string): string {
  const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;
  return [...Object.values(cast).map((member) => first(member.name)), you].join(", ");
}

/**
 * What's unread while someone has scrolled up: the others' messages after the last one they
 * saw at the bottom. `seen` is null while they're at the bottom.
 */
export function unreadAfter(
  bubbles: { key: string; mine: boolean }[],
  seen: string | null,
): { count: number; first: string | null } {
  if (seen === null) return { count: 0, first: null };
  const at = bubbles.findIndex((bubble) => bubble.key === seen);
  const after = bubbles.slice(at + 1).filter((bubble) => !bubble.mine);
  return { count: after.length, first: after[0]?.key ?? null };
}

/** When a seat's own message reaches the others and when they read it, as the server says. */
export type Ticks = { deliveredAt: string | null; readAt: string | null };

/**
 * Which ticks the person's message shows now, by the server's clock, and how long until they
 * change. `serverNow` is the server's time when the app's steady clock read `receivedAt`.
 */
export function tickState(
  ticks: Ticks,
  serverNow: string,
  receivedAt: number,
  at: number,
): { state: "sent" | "delivered" | "read"; nextInMs: number | null } {
  const now = Date.parse(serverNow) + (at - receivedAt);
  const until = (when: string | null) => (when === null ? null : Date.parse(when) - now);
  const delivered = until(ticks.deliveredAt);
  const read = until(ticks.readAt);
  if (read !== null && read <= 0) return { state: "read", nextInMs: null };
  if (delivered !== null && delivered <= 0) return { state: "delivered", nextInMs: read };
  return { state: "sent", nextInMs: delivered };
}

/**
 * What a reply quotes of a message the server has: its words, or a card's title when it has
 * none, and what kind of message it is.
 */
export function quoteOf(bubble: {
  messageId: string;
  from: string | null;
  text: string;
  content: ShownContent | null;
}): Quote {
  const card = bubble.content?.card ?? null;
  return {
    messageId: bubble.messageId,
    fromSeat: bubble.from ?? "",
    text: bubble.text || card?.title || "",
    kind: card ? "card" : bubble.content?.image ? "image" : "text",
  };
}

/** A quote's words as the chat shows them: a picture's are marked as one, or say it's a photo. */
export function quoteWords(quote: Pick<Quote, "text" | "kind">, photo: string): string {
  if (quote.kind !== "image") return quote.text;
  return `📷 ${quote.text || photo}`;
}
