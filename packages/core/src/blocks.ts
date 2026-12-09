import { z } from "zod";

/** A run of text on a page, with the marks on it. */
export const spanSchema = z.strictObject({
  text: z.string(),
  bold: z.literal(true).optional(),
  italic: z.literal(true).optional(),
  href: z.string().optional(),
});
export type Span = z.infer<typeof spanSchema>;

/** One piece of a page. Pages are kept as these, not as Markdown, so the app never parses any. */
export const blockSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("heading"),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    spans: z.array(spanSchema),
  }),
  z.strictObject({ kind: z.literal("paragraph"), spans: z.array(spanSchema) }),
  z.strictObject({
    kind: z.literal("list"),
    ordered: z.boolean(),
    items: z.array(z.array(spanSchema)),
  }),
]);
export type PageBlock = z.infer<typeof blockSchema>;
