import type { SeatFeatures } from "../resolve.ts";

/**
 * Messenger: a phone's group chat app (the Messenger template design). Typing, read ticks,
 * reactions, replies and forwarding are on, as in the apps people know. There's no timer on
 * screen and no "online": the study's pages say how long a round lasts.
 */
export const messenger: SeatFeatures = {
  typingIndicator: true,
  onlineStatus: false,
  timer: false,
  messageLabels: true,
  suggestions: false,
  readMarks: true,
  reactions: true,
  replies: true,
  forward: true,
};
