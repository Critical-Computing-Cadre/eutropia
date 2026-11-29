import { expect, test } from "vitest";
import { pageBlocks } from "./page.ts";

function blocks(markdown: string) {
  const result = pageBlocks(markdown, "pages/welcome.md");
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.blocks;
}

function problems(markdown: string): string[] {
  const result = pageBlocks(markdown, "pages/welcome.md");
  if (result.ok) throw new Error("expected problems");
  return result.problems;
}

test("headings, paragraphs and marks become blocks", () => {
  expect(
    blocks(
      "# Welcome\n\nTom & Jerry's **bold** and *slanted* [link](https://example.org/a).\n\n### Small",
    ),
  ).toEqual([
    { kind: "heading", level: 1, spans: [{ text: "Welcome" }] },
    {
      kind: "paragraph",
      spans: [
        { text: "Tom & Jerry's " },
        { text: "bold", bold: true },
        { text: " and " },
        { text: "slanted", italic: true },
        { text: " " },
        { text: "link", href: "https://example.org/a" },
        { text: "." },
      ],
    },
    { kind: "heading", level: 3, spans: [{ text: "Small" }] },
  ]);
});

test("lists keep their order and their marks", () => {
  expect(blocks("- one\n- **two**\n\n1. first\n2. second")).toEqual([
    { kind: "list", ordered: false, items: [[{ text: "one" }], [{ text: "two", bold: true }]] },
    { kind: "list", ordered: true, items: [[{ text: "first" }], [{ text: "second" }]] },
  ]);
});

test("a line break inside a paragraph is kept as a space", () => {
  expect(blocks("one\ntwo")).toEqual([{ kind: "paragraph", spans: [{ text: "one\ntwo" }] }]);
});

test.each([
  ["![a cat](cat.png)", "an image"],
  ["| a | b |\n|---|---|\n| 1 | 2 |", "a table"],
  ["<div>hello</div>", "HTML"],
  ["text with <b>html</b> inside", "HTML"],
  ["```\ncode\n```", "a code block"],
  ["#### Too deep", "a level-4 heading"],
  ["> quoted", "a quote"],
  ["- one\n  - inside", "a list inside a list"],
])("%s is refused, and the problem names it", (markdown, name) => {
  const found = problems(markdown);
  expect(found).toHaveLength(1);
  expect(found[0]).toBe(
    `pages/welcome.md has ${name}. Pages can use headings, paragraphs, lists, bold, italic and links.`,
  );
});

test("a link has to be a web address", () => {
  expect(problems("[go](javascript:alert(1))")[0]).toContain("http");
});
