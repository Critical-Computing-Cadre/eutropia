import type { Flow, Texts } from "@eutropia/core";

/** The line shown above the stage a seat was moved to, or null when it wasn't moved. */
export function noticeText(notice: Flow["notice"], texts: Texts): string | null {
  if (notice === "partner-left") return texts.partnerLeft;
  if (notice === "chat-ended") return texts.chatEnded;
  return null;
}

/** True in a chat whose study ends it on a report: there, the report link reports the partner. */
export function reportsPartner(
  ready: { reportEndsChat: boolean },
  view: { kind: string } | undefined,
): boolean {
  return ready.reportEndsChat && view?.kind === "activity";
}

/**
 * What the report link says. In a chat whose study ends it on a report, it's "Report your
 * partner", because that's what it does. Anywhere else it's the plain "Report a problem".
 */
export function reportLabel(
  ready: { reportEndsChat: boolean },
  view: { kind: string } | undefined,
  texts: Texts,
): string {
  return reportsPartner(ready, view) ? texts.reportPartner : texts.reportProblem;
}
