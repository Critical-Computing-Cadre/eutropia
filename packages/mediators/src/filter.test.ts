import { expect, test } from "vitest";
import { matchList } from "./filter.ts";

test("an entry matches a whole word, ignoring case", () => {
  expect(matchList("You IDIOT.", ["idiot"])).toEqual(["idiot"]);
  expect(matchList("idiotic", ["idiot"])).toEqual([]);
  expect(matchList("an idiot's map", ["idiot"])).toEqual(["idiot"]);
});

test("a phrase matches as a run of words", () => {
  expect(matchList("please shut up now", ["shut up"])).toEqual(["shut up"]);
  expect(matchList("please shut   up now", ["shut up"])).toEqual(["shut up"]);
  expect(matchList("shut the door, up there", ["shut up"])).toEqual([]);
  expect(matchList("shutup", ["shut up"])).toEqual([]);
});

test("each entry that matches is given once, in the list's order, as the list writes it", () => {
  expect(matchList("stupid, stupid idiot", ["Idiot", "shut up", "stupid"])).toEqual([
    "Idiot",
    "stupid",
  ]);
});

test("an entry with characters a pattern would treat specially is matched as written", () => {
  expect(matchList("well a.b then", ["a.b"])).toEqual(["a.b"]);
  expect(matchList("well axb then", ["a.b"])).toEqual([]);
});
