import { expect, test } from "vitest";
import { shownContent } from "./content.ts";
import { definitionSchema } from "./study.ts";

const base = {
  name: "verdicts",
  title: "Verdicts",
  seats: [{ key: "a" }, { key: "b" }],
  channels: [{ key: "main" }],
};

const png = { file: "media/ai.png", type: "image/png", sha256: "ab".repeat(32), bytes: 10 };

function problems(raw: unknown): string {
  const result = definitionSchema.safeParse(raw);
  if (result.success) throw new Error("expected problems");
  return result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
}

test("a study without media or cards has neither, so a version frozen before reads the same", () => {
  const study = definitionSchema.parse(base);
  expect(study.media).toBeUndefined();
  expect(study.cards).toBeUndefined();
});

test("a card's picture has to be one of the study's images", () => {
  const said = problems({
    ...base,
    media: { ai: png },
    cards: { check: { title: "No", line: "It's false.", site: "news.example", image: "nope" } },
  });
  expect(said).toContain('cards.check.image: there\'s no image called "nope" in media');
});

test("an image's type is one a browser shows", () => {
  expect(problems({ ...base, media: { ai: { ...png, type: "image/tiff" } } })).toContain(
    "media.ai.type: must be one of: image/png, image/jpeg, image/webp",
  );
});

test("what the app is shown of a message: an image's address, a card's words, and the marks", () => {
  const study = definitionSchema.parse({
    ...base,
    media: { ai: png, pic: { ...png, file: "media/pic.jpg", type: "image/jpeg" } },
    cards: { check: { title: "No", line: "It's false.", site: "news.example", image: "pic" } },
  });
  expect(shownContent(study, "v1", "text", null, "en")).toBeNull();
  expect(shownContent(study, "v1", "image", { image: "ai", marks: ["forwarded"] }, "en")).toEqual({
    image: { url: "/media/v1/ai" },
    card: null,
    marks: ["forwarded"],
  });
  expect(shownContent(study, "v1", "card", { card: "check" }, "en")).toEqual({
    image: null,
    card: {
      title: "No",
      line: "It's false.",
      site: "news.example",
      imageUrl: "/media/v1/pic",
      article: null,
    },
    marks: [],
  });
  // A text message can still carry marks: a forwarded line of text.
  expect(shownContent(study, "v1", "text", { marks: ["forwarded"] }, "en")).toEqual({
    image: null,
    card: null,
    marks: ["forwarded"],
  });
});

test("in the Messenger look a card carries its article, in the seat's language, and no key", () => {
  const article = {
    headline: "No, it isn't so",
    outlet: "Check Desk",
    date: "9 December",
    body: [{ kind: "paragraph", spans: [{ text: "It isn't." }] }],
  };
  const card = { title: "No", line: "", site: "Check Desk", article: { en: article } };
  const study = (links?: "notice") =>
    definitionSchema.parse({
      ...base,
      platform: { template: "messenger", ...(links ? { links } : {}) },
      cards: { check: card },
    });
  expect(shownContent(study(), "v1", "card", { card: "check" }, "en")?.card).toEqual({
    title: "No",
    line: "",
    site: "Check Desk",
    imageUrl: null,
    article: { ...article, imageUrl: null },
  });
  // With links: notice, or in a language it has none in, it opens nothing.
  expect(shownContent(study("notice"), "v1", "card", { card: "check" }, "en")?.card?.article).toBe(
    null,
  );
  expect(shownContent(study(), "v1", "card", { card: "check" }, "hi")?.card?.article).toBe(null);
});
