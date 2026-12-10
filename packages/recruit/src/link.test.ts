import { definitionSchema } from "@eutropia/core";
import { expect, test } from "vitest";
import { LINK_ID_PARAM, linkEntryUrl, returnLink } from "./link.ts";
import { codesFor } from "./prolific.ts";

test("a return link has the id filled in, encoded, everywhere it's asked for", () => {
  expect(returnLink("https://p.example/c?u={id}&again={id}", "a&b é")).toBe(
    "https://p.example/c?u=a%26b%20%C3%A9&again=a%26b%20%C3%A9",
  );
  expect(returnLink("https://p.example/done", "x")).toBe("https://p.example/done");
});

test("the link a panel is given ends with id=, for its own placeholder", () => {
  expect(LINK_ID_PARAM).toBe("id");
  expect(linkEntryUrl("https://x.example/?study=K")).toBe("https://x.example/?study=K&id=");
  expect(linkEntryUrl("https://x.example/")).toBe("https://x.example/?id=");
});

test("a link study's launch has no completion codes", () => {
  const study = definitionSchema.parse({
    name: "s",
    title: "S",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "link", links: { finished: "https://p.example/" } },
    flow: [{ key: "done", step: "end", blocks: [] }],
  });
  expect(codesFor(study)).toEqual({});
});
