import type { SeatFeatures } from "../resolve.ts";

/** Plain: a study chat. One channel, a timer, and labels on messages. No suggestions. */
export const plain: SeatFeatures = {
  typingIndicator: true,
  onlineStatus: true,
  timer: true,
  messageLabels: true,
  suggestions: false,
  readMarks: false,
  reactions: false,
  replies: false,
  forward: false,
};
