import { expect, test } from "vitest";
import type { Cell } from "./design.ts";
import { interfaceTexts } from "./interface-texts.ts";
import { DEFAULT_PARTNER_LEFT_NOTICE, definitionSchema } from "./study.ts";
import { dirOf, fill, languageOf, slotsOf, textsFor } from "./texts.ts";

const base = {
  name: "day-out",
  title: "Plan a day out",
  seats: [{ key: "a" }, { key: "b" }],
  channels: [{ key: "main" }],
};

function problems(raw: unknown): string {
  const result = definitionSchema.safeParse(raw);
  if (result.success) throw new Error("expected problems");
  return result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
}

const languages = {
  factors: [
    {
      key: "language",
      levels: [
        { key: "english", language: "en" },
        { key: "hinglish", language: "hi-Latn" },
      ],
    },
  ],
};
const cell = (language: string): Cell => ({ key: language, levels: { language } });

test("a study that says nothing gets English, and the app's own words", () => {
  const study = definitionSchema.parse(base);
  expect(study.language).toBeUndefined();
  expect(languageOf(study, null)).toBe("en");
  expect(textsFor(study, "en")).toEqual({ ...interfaceTexts });
  expect(textsFor(study, "en").partnerLeft).toBe(DEFAULT_PARTNER_LEFT_NOTICE);
});

test("the three notices a study could already set still set their keys", () => {
  const study = definitionSchema.parse({
    ...base,
    dropout: { others: { goTo: "done", notice: "They left." } },
    flow: [
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
    reports: { goTo: "done", notice: "Over.", confirm: "Sure?" },
  });
  const texts = textsFor(study, "en");
  expect(texts.partnerLeft).toBe("They left.");
  expect(texts.chatEnded).toBe("Over.");
  expect(texts.reportConfirm).toBe("Sure?");
});

test("a language's own words win, and a key it leaves out keeps the English", () => {
  const study = definitionSchema.parse({
    ...base,
    design: languages,
    texts: { "hi-Latn": { chatEnded: "Chat khatam ho gaya." } },
  });
  const texts = textsFor(study, "hi-Latn");
  expect(texts.chatEnded).toBe("Chat khatam ho gaya.");
  expect(texts.reportConfirm).toBe(interfaceTexts.reportConfirm);
  // English is untouched.
  expect(textsFor(study, "en").chatEnded).toBe(interfaceTexts.chatEnded);
});

test("a cell's language wins over the study's, and a seat without a world gets the study's", () => {
  const study = definitionSchema.parse({ ...base, design: languages, texts: { "hi-Latn": {} } });
  expect(languageOf(study, cell("hinglish"))).toBe("hi-Latn");
  expect(languageOf(study, cell("english"))).toBe("en");
  expect(languageOf(study, null)).toBe("en");
});

test("a template's slots are filled by name, and a missing one is left showing", () => {
  expect(slotsOf("Step {step} of {of}")).toEqual(["step", "of"]);
  expect(fill("Step {step} of {of}", { step: 2, of: 5 })).toBe("Step 2 of 5");
  expect(fill("{of} mein se {step}", { step: 2, of: 5 })).toBe("5 mein se 2");
  expect(fill("Step {step}", {})).toBe("Step {step}");
});

test("the page's direction follows the language", () => {
  expect(dirOf("en")).toBe("ltr");
  expect(dirOf("hi")).toBe("ltr");
  expect(dirOf("ar")).toBe("rtl");
  expect(dirOf("ur-PK")).toBe("rtl");
});

test("every default's slots are words, so a translation can name them", () => {
  for (const [key, text] of Object.entries(interfaceTexts)) {
    for (const slot of slotsOf(text)) expect(slot, key).toMatch(/^[a-zA-Z]+$/);
  }
});

test("a study's words are checked against the table", () => {
  expect(problems({ ...base, language: "english" })).toContain(
    "language: must be a language tag, such as en, hi or hi-Latn",
  );
  const said = problems({
    ...base,
    texts: {
      en: { nothingLikeThis: "x", partnerLeft: "Gone {who}" },
      fr: { chatEnded: "Fini." },
    },
  });
  expect(said).toContain('texts.en.nothingLikeThis: the app has no text called "nothingLikeThis"');
  expect(said).toContain("texts.en.partnerLeft: has {who}, and the English has no such slot");
  expect(said).toContain("texts.fr: no cell is in fr, so these words would never be shown");
});

test("a language set by cell needs every stage to come after the world is made", () => {
  const said = problems({
    ...base,
    design: languages,
    flow: [
      { key: "consent", step: "page", blocks: [] },
      { key: "lobby", step: "lobby" },
      { key: "chat", step: "activity", channel: "main", seconds: 60, start: "together" },
    ],
  });
  expect(said).toContain(
    "design.factors.0.levels.1.language: consent comes before the lobby, when there's no cell yet, so it would be in en",
  );
});
