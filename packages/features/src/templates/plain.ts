import type { SeatFeatures } from "../resolve.ts";

/** Plain: a study chat. One channel, a timer, and labels on messages. */
export const plain: SeatFeatures = {
  typingIndicator: true,
  onlineStatus: true,
  timer: true,
  messageLabels: true,
};
