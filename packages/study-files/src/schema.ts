import type { DelayRule } from "@eutropia/core";
import { z } from "zod";

const wholeMs = z.int("must be a whole number of milliseconds").nonnegative("can't be negative");

const delaySchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("fixed"), ms: wholeMs }),
    z.strictObject({
      kind: z.literal("by-length"),
      baseMs: wholeMs,
      perCharMs: wholeMs,
      capMs: wholeMs,
    }),
  ],
  "must be one of: none, fixed, by-length",
) satisfies z.ZodType<DelayRule>;

function allDifferent(values: string[]): boolean {
  return new Set(values).size === values.length;
}

/**
 * The main file of a study folder. This is the first, small version: one fixed set of seats and
 * channels, and a delay rule. Nothing outside this package reads the files directly, because the
 * shape will grow.
 */
export const studySchema = z.strictObject({
  name: z
    .string("is missing")
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be lowercase letters, digits and hyphens"),
  title: z.string("is missing").min(1, "can't be empty"),
  seats: z
    .array(z.strictObject({ role: z.string().min(1) }), "is missing")
    .min(2, "needs at least two")
    .refine((seats) => allDifferent(seats.map((seat) => seat.role)), "has a role used twice"),
  channels: z
    .array(z.strictObject({ key: z.string().min(1) }), "is missing")
    .min(1, "needs at least one")
    .refine(
      (channels) => allDifferent(channels.map((channel) => channel.key)),
      "has a key used twice",
    ),
  delay: delaySchema.default({ kind: "none" }),
  /** A message never arrives before an earlier one from the same sender. */
  keepOrder: z.boolean().default(true),
});

export type StudyDefinition = z.infer<typeof studySchema>;
