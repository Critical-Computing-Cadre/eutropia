/**
 * A panel that sends people by link (ADR 40): they arrive with the panel's id in the address, and
 * leave through the panel's return link for the way their part ended.
 */

/** The parameter in a study's address that carries a panel's id. Fixed, not a setting. */
export const LINK_ID_PARAM = "id";

/** A return link from the study's file, with the person's id put in wherever it says `{id}`. */
export function returnLink(template: string, id: string): string {
  return template.replaceAll("{id}", encodeURIComponent(id));
}

/** The link to give the panel. It ends with `id=`, for the panel's own placeholder. */
export function linkEntryUrl(link: string): string {
  return `${link}${link.includes("?") ? "&" : "?"}${LINK_ID_PARAM}=`;
}
