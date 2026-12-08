import { z } from "zod";
import type { StudyDefinition } from "./study.ts";

/** What a message is (ADR 33). Every message so far is text. */
export const MESSAGE_KINDS = ["text", "image", "card"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** Marks change how a message looks, not what it is: a forwarded image is still an image. */
export const MARKS = ["forwarded", "forwarded-many"] as const;
export type Mark = (typeof MARKS)[number];

/**
 * What a message holds beyond its text, by key into the study's files, never uploaded. Stored on
 * the message and on each seat's copy. Null for a plain text message.
 */
export const messageContentSchema = z.strictObject({
  image: z.string().optional(),
  card: z.string().optional(),
  marks: z.array(z.enum(MARKS)).optional(),
});
export type MessageContent = z.infer<typeof messageContentSchema>;

/** The image types a study can use: ones every browser shows. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** What the app is sent of a message's content: addresses and words, never keys or paths. */
export const shownContentSchema = z.object({
  image: z.object({ url: z.string() }).nullable(),
  card: z
    .object({
      title: z.string(),
      line: z.string(),
      site: z.string(),
      imageUrl: z.string().nullable(),
    })
    .nullable(),
  marks: z.array(z.enum(MARKS)),
});
export type ShownContent = z.infer<typeof shownContentSchema>;

/** Where the server serves one of a version's images. The app puts its own server in front. */
export function mediaPath(versionId: string, key: string): string {
  return `/media/${encodeURIComponent(versionId)}/${encodeURIComponent(key)}`;
}

/**
 * A message's content as the app is shown it, or null for plain text with no marks. A key the
 * study doesn't have shows nothing, rather than failing the seat's whole read: the study's check
 * and the sender make sure that can't happen.
 */
export function shownContent(
  study: Pick<StudyDefinition, "cards" | "media">,
  versionId: string,
  kind: MessageKind,
  content: MessageContent | null,
): ShownContent | null {
  if (!content) return null;
  const image =
    kind === "image" && content.image && study.media?.[content.image]
      ? { url: mediaPath(versionId, content.image) }
      : null;
  const written = kind === "card" && content.card ? study.cards?.[content.card] : undefined;
  const card = written
    ? {
        title: written.title,
        line: written.line,
        site: written.site,
        imageUrl:
          written.image && study.media?.[written.image]
            ? mediaPath(versionId, written.image)
            : null,
      }
    : null;
  return { image, card, marks: content.marks ?? [] };
}
