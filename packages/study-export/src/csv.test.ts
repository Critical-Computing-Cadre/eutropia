import { expect, test } from "vitest";
import { toCsv } from "./csv.ts";

/** A small reader, as a spreadsheet would read it, to check a round trip. */
function read(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += c;
  }
  return rows;
}

test("a header, then one line per row, in the columns' order", () => {
  const text = toCsv(
    ["a", "b"],
    [
      { b: 2, a: 1 },
      { a: "x", b: null },
    ],
  );
  expect(text).toBe("a,b\r\n1,2\r\nx,\r\n");
});

test("words with commas, quotes and new lines come back as they went in", () => {
  const words = 'She said "yes, the museum",\nthen left.';
  const back = read(toCsv(["text"], [{ text: words }]));
  expect(back).toEqual([["text"], [words]]);
});

test("times are UTC in ISO 8601, and objects are JSON", () => {
  const at = new Date("2026-11-30T10:00:00.123Z");
  expect(toCsv(["at", "json"], [{ at, json: { x: [1, "a"] } }])).toBe(
    'at,json\r\n2026-11-30T10:00:00.123Z,"{""x"":[1,""a""]}"\r\n',
  );
});

test("a value that a spreadsheet would run as a formula is written as text", () => {
  // Someone's message can start with "=". Opened in a spreadsheet, it mustn't run.
  expect(toCsv(["text"], [{ text: "=HYPERLINK(1)" }])).toBe("text\r\n'=HYPERLINK(1)\r\n");
});
