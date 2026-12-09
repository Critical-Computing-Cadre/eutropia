import { z } from "zod";
import { blockSchema } from "./blocks.ts";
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
      /**
       * The page a tap opens, in the Messenger look with `links: article`, in the seat's
       * language. Null where a tap opens nothing.
       */
      article: z
        .object({
          headline: z.string(),
          outlet: z.string(),
          date: z.string(),
          imageUrl: z.string().nullable(),
          body: z.array(blockSchema),
        })
        .nullable()
        .default(null),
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
  study: Pick<StudyDefinition, "cards" | "media" | "platform">,
  versionId: string,
  kind: MessageKind,
  content: MessageContent | null,
  /** The seat's language, for a card's article. */
  language: string,
): ShownContent | null {
  if (!content) return null;
  const image =
    kind === "image" && content.image && study.media?.[content.image]
      ? { url: mediaPath(versionId, content.image) }
      : null;
  const written = kind === "card" && content.card ? study.cards?.[content.card] : undefined;
  const pictured = (key: string | undefined) =>
    key && study.media?.[key] ? mediaPath(versionId, key) : null;
  const opens =
    study.platform.template === "messenger" && (study.platform.links ?? "article") === "article";
  const page = opens ? written?.article?.[language] : undefined;
  const card = written
    ? {
        title: written.title,
        line: written.line,
        site: written.site,
        imageUrl: pictured(written.image),
        article: page
          ? {
              headline: page.headline,
              outlet: page.outlet,
              date: page.date,
              imageUrl: pictured(page.image),
              body: page.body,
            }
          : null,
      }
    : null;
  return { image, card, marks: content.marks ?? [] };
}
