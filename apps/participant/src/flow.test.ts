import { interfaceTexts, type Question } from "@eutropia/core";
import { expect, test } from "vitest";
import {
  backFrom,
  clockText,
  deviationText,
  fillReturn,
  linkIdFrom,
  missing,
  needsAnswerText,
  prolificFrom,
  returnAddress,
  roundLabel,
  roundText,
  secondsLeft,
  secondsSince,
  sendable,
  skipped,
  stillNeeded,
  studyFrom,
} from "./flow";

test("time left is the server's count, moved on by the device's steady clock", () => {
  const now = "2026-11-29T10:00:00.000Z";
  const endsAt = "2026-11-29T10:03:42.000Z";
  // Received when the steady clock read 5,000 ms. Nothing here reads the wall clock.
  expect(secondsLeft(endsAt, now, 5000, 5000)).toBe(222);
  expect(secondsLeft(endsAt, now, 5000, 6000)).toBe(221);
  expect(secondsLeft(endsAt, now, 5000, 5400)).toBe(222);
  expect(secondsLeft(endsAt, now, 5000, 5000 + 222_000)).toBe(0);
  expect(secondsLeft(endsAt, now, 5000, 5000 + 999_000)).toBe(0);
});

test("the clock reads minutes and two digits of seconds", () => {
  expect(clockText(222)).toBe("3:42");
  expect(clockText(5)).toBe("0:05");
  expect(clockText(0)).toBe("0:00");
  expect(clockText(600)).toBe("10:00");
});

const questions: Question[] = [
  { key: "enjoy", kind: "scale", text: "?", optional: false, min: 1, max: 7 },
  {
    key: "agreed",
    kind: "choice",
    text: "?",
    optional: false,
    options: [
      { key: "yes", text: "Yes" },
      { key: "no", text: "No" },
    ],
  },
  { key: "more", kind: "text", text: "?", optional: true },
  { key: "why", kind: "text", text: "?", optional: false },
];

test("required questions with no answer are missing, and optional ones never are", () => {
  expect(missing(questions, {})).toEqual(["enjoy", "agreed", "why"]);
  expect(missing(questions, { enjoy: 1, agreed: "no", why: "  " })).toEqual(["why"]);
  expect(missing(questions, { enjoy: 1, agreed: "no", why: "because" })).toEqual([]);
});

test("what still needs an answer is said by number, in one sentence", () => {
  expect(needsAnswerText(questions, [], interfaceTexts)).toBe("");
  expect(needsAnswerText(questions, ["agreed"], interfaceTexts)).toBe(
    "Question 2 still needs an answer.",
  );
  expect(needsAnswerText(questions, ["enjoy", "why"], interfaceTexts)).toBe(
    "Questions 1 and 4 still need an answer.",
  );
  expect(needsAnswerText(questions, ["enjoy", "agreed", "why"], interfaceTexts)).toBe(
    "Questions 1, 2 and 4 still need an answer.",
  );
});

const measured: Question[] = [
  { key: "responsible", kind: "number", text: "?", optional: false, min: 0, max: 100 },
  {
    key: "own",
    kind: "split",
    text: "?",
    optional: false,
    rows: [
      { key: "you", text: "You" },
      { key: "partner", text: "Your partner" },
    ],
    total: 100,
    step: 1,
    unit: "points",
  },
  {
    key: "money",
    kind: "split",
    text: "?",
    optional: true,
    rows: [
      { key: "you", text: "You" },
      { key: "partner", text: "Your partner" },
    ],
    total: 50,
    step: 5,
    unit: "cents",
  },
  { key: "note", kind: "text", text: "?", optional: true, maxLength: 280 },
];

test("a number is missing until it's set, and zero is an answer", () => {
  expect(missing(measured.slice(0, 1), {})).toEqual(["responsible"]);
  expect(missing(measured.slice(0, 1), { responsible: 0 })).toEqual([]);
});

test("a split is missing until it adds up, and an optional one only once it's begun", () => {
  const own = (rows: Record<string, number>) => ({ responsible: 5, own: rows });
  expect(missing(measured, { responsible: 5 })).toEqual(["own"]);
  expect(missing(measured, own({ you: 60 }))).toEqual(["own"]);
  expect(missing(measured, own({ you: 60, partner: 40 }))).toEqual([]);
  expect(missing(measured, own({ you: 100 }))).toEqual([]);
  // The optional money split, begun and not finished, would be refused, so it's missing too.
  expect(missing(measured, { ...own({ you: 100 }), money: {} })).toEqual([]);
  expect(missing(measured, { ...own({ you: 100 }), money: { you: 20 } })).toEqual(["money"]);
  expect(missing(measured, { ...own({ you: 100 }), money: { you: 20, partner: 30 } })).toEqual([]);
});

test("a split at fault is told to add up, in its own unit", () => {
  expect(needsAnswerText(measured, ["own"], interfaceTexts)).toBe(
    "Question 2 needs to add up to 100.",
  );
  expect(needsAnswerText(measured, ["money"], interfaceTexts)).toBe(
    "Question 3 needs to add up to $0.50.",
  );
  expect(needsAnswerText(measured, ["responsible", "own", "money"], interfaceTexts)).toBe(
    "Question 1 still needs an answer. Question 2 needs to add up to 100. Question 3 needs to add up to $0.50.",
  );
});

test("only questions passed over are named before Continue is pressed", () => {
  // Nothing answered: nothing passed over yet.
  expect(skipped(questions, {})).toEqual([]);
  // The second answered, the first passed over.
  expect(skipped(questions, { agreed: "no" })).toEqual(["enjoy"]);
  // The last answered, so everything required before it.
  expect(skipped(questions, { more: "hi" })).toEqual(["enjoy", "agreed"]);
  expect(skipped(questions, { enjoy: 2, agreed: "no", more: "hi" })).toEqual([]);
  // A split begun counts as reached, and one before it that doesn't add up is named.
  expect(skipped(measured, { own: { you: 10 }, money: { you: 50 } })).toEqual([
    "responsible",
    "own",
  ]);
});

test("the way back keeps the link, names the stage, and drops an old way back", () => {
  expect(returnAddress("https://app.example/?link=abc", "survey")).toBe(
    "https://app.example/?link=abc&back=survey",
  );
  expect(returnAddress("https://app.example/?back=old&link=abc#top", "survey")).toBe(
    "https://app.example/?link=abc&back=survey",
  );
  expect(backFrom("https://app.example/?link=abc&back=survey")).toBe("survey");
  expect(backFrom("https://app.example/?link=abc")).toBeNull();
  expect(backFrom(null)).toBeNull();
});

test("the way back is put into a survey's address safely", () => {
  const address = "https://app.example/?link=a b&back=survey";
  const filled = fillReturn("https://survey.example/s?seat=1&return={return}", address);
  expect(filled).toBe(`https://survey.example/s?seat=1&return=${encodeURIComponent(address)}`);
  expect(new URL(filled).searchParams.get("return")).toBe(address);
  expect(fillReturn("https://survey.example/s?seat=1", address)).toBe(
    "https://survey.example/s?seat=1",
  );
});

test("a study's code is read from the address the app was opened with", () => {
  expect(studyFrom("http://localhost:8081/?study=abc123def456")).toBe("abc123def456");
  expect(studyFrom("http://localhost:8081/?back=survey&study=abc123def456#top")).toBe(
    "abc123def456",
  );
  expect(studyFrom("http://localhost:8081/?link=a-secret")).toBeNull();
  expect(studyFrom("http://localhost:8081/")).toBeNull();
  expect(studyFrom(null)).toBeNull();
});

test("the way back to a study's link has no secret in it", () => {
  const back = returnAddress("http://localhost:8081/?study=abc123def456", "survey");
  expect(back).toBe("http://localhost:8081/?study=abc123def456&back=survey");
  expect(backFrom(back)).toBe("survey");
  expect(studyFrom(back)).toBe("abc123def456");
});

test("what Prolific put in the address is read, and without its id there's nothing", () => {
  expect(
    prolificFrom(
      "http://localhost:8081/?study=abc&PROLIFIC_PID=5f3c%2Fa&STUDY_ID=st1&SESSION_ID=se1#top",
    ),
  ).toEqual({ pid: "5f3c/a", study: "st1", session: "se1" });
  expect(prolificFrom("http://localhost:8081/?study=abc&PROLIFIC_PID=p1")).toEqual({ pid: "p1" });
  expect(prolificFrom("http://localhost:8081/?study=abc&STUDY_ID=st1")).toBeNull();
  expect(prolificFrom("http://localhost:8081/?study=abc&PROLIFIC_PID=")).toBeNull();
  expect(prolificFrom(null)).toBeNull();
});

test("the way back from a survey keeps the Prolific id, so any browser lands on the same person", () => {
  const back = returnAddress(
    "http://localhost:8081/?study=abc&PROLIFIC_PID=p1&STUDY_ID=st1&SESSION_ID=se1",
    "survey",
  );
  expect(back).toBe(
    "http://localhost:8081/?study=abc&PROLIFIC_PID=p1&STUDY_ID=st1&SESSION_ID=se1&back=survey",
  );
  expect(prolificFrom(back)).toEqual({ pid: "p1", study: "st1", session: "se1" });
  expect(back).not.toContain("link=");
});

test("time waited is the server's count, moved on by the device's steady clock", () => {
  const since = "2026-11-30T10:00:00.000Z";
  const now = "2026-11-30T10:01:42.300Z";
  // Told when the steady clock read 5,000 ms: 102 seconds had passed by the server's reckoning.
  expect(secondsSince(since, now, 5000, 5000)).toBe(102);
  expect(secondsSince(since, now, 5000, 5900)).toBe(103);
  expect(clockText(secondsSince(since, now, 5000, 5000))).toBe("1:42");
  // A wait that began after the server's "now" by a hair isn't shown as a negative time.
  expect(secondsSince(now, since, 5000, 5000)).toBe(0);
});

test("the top bar says which round it is, and what this person does in it", () => {
  const round = { number: 2, practice: false, of: 4 };
  expect(roundText(round, false, interfaceTexts)).toBe("Round 2 of 4 · You're giving directions");
  expect(roundText(round, true, interfaceTexts)).toBe("Round 2 of 4 · You're drawing the route");
  expect(roundText(round, null, interfaceTexts)).toBe("Round 2 of 4");
  expect(roundText({ number: 2, practice: false, of: null }, null, interfaceTexts)).toBe("Round 2");
});

test("round 0 is the practice round", () => {
  expect(roundText({ number: 0, practice: true, of: 4 }, true, interfaceTexts)).toBe(
    "Practice round · You're drawing the route",
  );
});

test("how far the drawing strayed is a whole percent of the map's width, or a dash", () => {
  expect(deviationText(12.4, interfaceTexts)).toBe("12% of the map's width");
  expect(deviationText(0, interfaceTexts)).toBe("0% of the map's width");
  expect(deviationText(null, interfaceTexts)).toBe("—");
});

test("the score screen's top bar says which round of how many, after a reload too", () => {
  const score = {
    key: "score-2",
    step: 14,
    of: 30,
    kind: "score",
    round: 2,
    rounds: 4,
    reached: true,
    deviationPct: 12,
  } as const;
  expect(roundLabel(score, interfaceTexts)).toBe("Round 2 of 4");
  expect(roundLabel({ key: "end", step: 30, of: 30, kind: "waiting" }, interfaceTexts)).toBeNull();
});

test("what's sent leaves out a split that was begun and cleared, and fills a split's empty rows", () => {
  const values = {
    responsible: 0,
    own: { you: 100 },
    // Typed into, then deleted: nothing is left, so it's an unanswered optional question.
    money: {},
    note: "",
  };
  expect(missing(measured, values)).toEqual([]);
  expect(sendable(measured, values)).toEqual({
    responsible: 0,
    own: { you: 100, partner: 0 },
    note: "",
  });
  expect(sendable(measured, { ...values, money: { partner: 50 } })).toEqual({
    responsible: 0,
    own: { you: 100, partner: 0 },
    money: { you: 0, partner: 50 },
    note: "",
  });
});

test("while Continue is off, a question passed over is named, or else the first still needed once the page is begun", () => {
  // Nothing answered: an untouched page isn't scolded.
  expect(stillNeeded(questions, {})).toEqual([]);
  expect(stillNeeded(questions, { enjoy: 2 })).toEqual(["agreed"]);
  // Passed over, named as before.
  expect(stillNeeded(questions, { agreed: "no", more: "hi" })).toEqual(["enjoy"]);
  expect(stillNeeded(questions, { enjoy: 2, agreed: "no", why: "ok" })).toEqual([]);
});

test("the round's words come from the table, so another language can put them in its own order", () => {
  const texts = {
    ...interfaceTexts,
    roundOf: "{of} में से राउंड {number}",
    roundWithRole: "{role} · {round}",
    roleDrawing: "आप रास्ता बना रहे हैं",
  };
  expect(roundText({ number: 2, practice: false, of: 4 }, true, texts)).toBe(
    "आप रास्ता बना रहे हैं · 4 में से राउंड 2",
  );
});

test("a panel's id is read from id=, decoded, and only from id=", () => {
  expect(linkIdFrom("https://x.example/?study=K&id=a%26b")).toBe("a&b");
  expect(linkIdFrom("https://x.example/?id=p1&study=K#top")).toBe("p1");
  expect(linkIdFrom("https://x.example/?study=K&pid=p1&uid=p2")).toBeNull();
  expect(linkIdFrom("https://x.example/?study=K&id=")).toBeNull();
  expect(linkIdFrom(null)).toBeNull();
});

test("the way back from a survey keeps a panel's id", () => {
  const back = returnAddress("https://x.example/?study=K&id=p1", "survey");
  expect(linkIdFrom(back)).toBe("p1");
});
