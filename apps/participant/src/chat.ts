import type { Features, FlowView, Texts } from "@eutropia/core";
import type { Partner } from "./useSocket";

/**
 * What this seat can see or do now. A round can change it, so the activity on screen says;
 * anywhere else, it's what `ready` said. Null until the server has said.
 */
export function featuresIn(view: FlowView | undefined, ready: Features | null): Features | null {
  return view?.kind === "activity" ? view.features : ready;
}

/** What the chat's header says about the others. Typing shows only where the features allow it. */
export function statusOf(partners: Partner[], features: Features | null, texts: Texts): string {
  if (features?.typingIndicator && partners.some((partner) => partner.typing)) return texts.typing;
  return partners.some((partner) => partner.online) ? texts.online : texts.offline;
}

/** One other person is "Your partner", unless the study gave them a name. More are "Your group". */
export function nameOf(partners: Partner[], texts: Texts): string {
  if (partners.length !== 1) return texts.yourGroup;
  return partners[0]?.name ?? texts.yourPartner;
}
