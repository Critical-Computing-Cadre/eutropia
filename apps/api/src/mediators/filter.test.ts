import type { Mediator } from "@eutropia/core";
import { expect, test } from "vitest";
import { noteScreen } from "./filter.ts";

const filter = (
  key: string,
  list: string[],
  notes?: "flag" | "withhold",
  channel = "main",
): Mediator => ({
  kind: "filter",
  key,
  channel,
  list,
  messages: "flag",
  ...(notes && { notes }),
});

test("a note with nothing listed passes", () => {
  const study = { mediators: [filter("screen", ["idiot"], "withhold")] };
  expect(noteScreen(study, "Thanks, that was clear.")).toBeNull();
});

test("a listed word, in capitals or inside punctuation, is caught, and only as a whole word", () => {
  const study = { mediators: [filter("screen", ["idiot", "shut up"], "withhold")] };
  expect(noteScreen(study, "You IDIOT.")).toEqual({ screen: "withheld", matched: ["idiot"] });
  expect(noteScreen(study, "(idiot)")).toEqual({ screen: "withheld", matched: ["idiot"] });
  expect(noteScreen(study, "Just SHUT\nup!")).toEqual({ screen: "withheld", matched: ["shut up"] });
  expect(noteScreen(study, "an idiotic map")).toBeNull();
});

test("a filter that doesn't screen notes is left out, whatever it does to messages", () => {
  const study = { mediators: [filter("screen", ["idiot"])] };
  expect(noteScreen(study, "idiot")).toBeNull();
});

test("a flag lists the note, and withholding wins over flagging", () => {
  const flag = filter("mild", ["silly", "idiot"], "flag");
  const withhold = filter("strong", ["idiot"], "withhold", "other");
  expect(noteScreen({ mediators: [flag] }, "silly idiot")).toEqual({
    screen: "flagged",
    matched: ["silly", "idiot"],
  });
  expect(noteScreen({ mediators: [flag, withhold] }, "silly idiot")).toEqual({
    screen: "withheld",
    matched: ["silly", "idiot"],
  });
  expect(noteScreen({ mediators: [flag, withhold] }, "silly")).toEqual({
    screen: "flagged",
    matched: ["silly"],
  });
});
