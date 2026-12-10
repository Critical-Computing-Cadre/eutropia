import { expect, test } from "vitest";
import { interfaceTexts } from "./interface-texts.ts";
import {
  clientMessageSchema,
  flowSchema,
  flowViewSchema,
  MAX_MESSAGE_LENGTH,
  serverMessageSchema,
} from "./protocol.ts";

test("hello needs the number to pick up from", () => {
  expect(clientMessageSchema.safeParse({ type: "hello", session: "s" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ type: "hello", session: "s", after: 0 }).success).toBe(
    true,
  );
});

test("a message over the limit is refused", () => {
  const send = { type: "send", channel: "main", clientId: "1" };
  const atLimit = { ...send, text: "x".repeat(MAX_MESSAGE_LENGTH) };
  const over = { ...send, text: "x".repeat(MAX_MESSAGE_LENGTH + 1) };
  expect(MAX_MESSAGE_LENGTH).toBe(100_000);
  expect(clientMessageSchema.safeParse(atLimit).success).toBe(true);
  expect(clientMessageSchema.safeParse(over).success).toBe(false);
});

test("an unknown kind of message is refused", () => {
  expect(clientMessageSchema.safeParse({ type: "shout", text: "hi" }).success).toBe(false);
});

test("a client can't send its own clock", () => {
  const withClock = { type: "send", channel: "main", clientId: "1", text: "hi", sentAt: "now" };
  expect(clientMessageSchema.safeParse(withClock).success).toBe(false);
});

test("a message with nothing in it, or a character that can't be stored, is refused", () => {
  const send = { type: "send", channel: "main", clientId: "1" };
  expect(clientMessageSchema.safeParse({ ...send, text: "" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...send, text: "  \n " }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...send, text: "a\u0000b" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...send, text: " ok " }).success).toBe(true);
});

test("declining names the stage it was pressed on", () => {
  expect(clientMessageSchema.safeParse({ type: "decline", stage: "consent" }).success).toBe(true);
  expect(clientMessageSchema.safeParse({ type: "decline" }).success).toBe(false);
});

test("a page says whether it has a decline button, and an end says how it ended", () => {
  const at = { key: "k", step: 1, of: 2 };
  const page = { ...at, kind: "page", blocks: [], button: "I agree", decline: "I don't agree" };
  expect(flowViewSchema.parse(page)).toEqual(page);
  expect(flowViewSchema.safeParse({ ...page, decline: undefined }).success).toBe(false);

  const end = {
    ...at,
    kind: "end",
    blocks: [],
    ending: "finished",
    completion: { code: "ABC", url: "https://example.org/c?cc=ABC" },
    returnSubmission: false,
  };
  expect(flowViewSchema.parse(end)).toEqual(end);
  expect(flowViewSchema.parse({ ...end, completion: null })).toMatchObject({ completion: null });
  expect(flowViewSchema.safeParse({ ...end, ending: "vanished" }).success).toBe(false);
});

const features = {
  typingIndicator: true,
  onlineStatus: true,
  timer: true,
  messageLabels: true,
  suggestions: true,
};
const at = { key: "check-1", step: 2, of: 5 };

test("a check view carries the options, the tries left and the last try", () => {
  const view = {
    ...at,
    kind: "check",
    text: "What will happen?",
    options: [
      { key: "a", text: "A" },
      { key: "b", text: "B" },
    ],
    tries: 2,
    triesLeft: 1,
    last: { option: "a", correct: false },
    answer: null,
  };
  expect(flowViewSchema.parse(view)).toEqual(view);
  expect(flowViewSchema.safeParse({ ...view, tries: undefined }).success).toBe(false);
  expect(flowViewSchema.safeParse({ ...view, answer: "b", last: null, triesLeft: 0 }).success).toBe(
    true,
  );
  expect(flowViewSchema.safeParse({ ...view, triesLeft: undefined }).success).toBe(false);
});

test("an activity view carries this seat's features, and a score view says how many rounds", () => {
  const activity = {
    ...at,
    kind: "activity",
    channel: "main",
    endsAt: null,
    round: null,
    role: null,
    task: null,
  };
  expect(flowViewSchema.safeParse(activity).success).toBe(false);
  expect(flowViewSchema.safeParse({ ...activity, features }).success).toBe(true);
  const score = { ...at, kind: "score", round: 2, reached: true, deviationPct: null };
  expect(flowViewSchema.safeParse(score).success).toBe(false);
  expect(flowViewSchema.parse({ ...score, rounds: 4 })).toMatchObject({
    round: 2,
    rounds: 4,
    of: 5,
  });
});

test("a client can answer a check, and say which stage a message was sent in", () => {
  // `try` is the number of the try being answered, so a second press of the same one counts once.
  const check = { type: "check", stage: "check-1", option: "a", try: 1 };
  expect(clientMessageSchema.safeParse(check).success).toBe(true);
  expect(clientMessageSchema.safeParse({ ...check, try: undefined }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...check, try: 0 }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...check, option: "" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...check, tries: 3 }).success).toBe(false);
  const send = { type: "send", channel: "main", clientId: "1", text: "hi" };
  expect(clientMessageSchema.safeParse({ ...send, stage: "round-1" }).success).toBe(true);
  expect(clientMessageSchema.safeParse({ ...send, stage: "" }).success).toBe(false);
});

const aFlow = {
  version: 1,
  now: "2026-01-01T00:00:00Z",
  view: { kind: "waiting", key: "wait", step: 1, of: 2 },
  partner: { state: "here" },
  notice: null,
};

test("a flow always says whether there is a notice, and only known ones", () => {
  const view = flowViewSchema.safeParse(aFlow.view);
  expect(view.success, JSON.stringify(view)).toBe(true);
  expect(flowSchema.safeParse(aFlow).success).toBe(true);
  for (const notice of ["partner-left", "chat-ended"]) {
    expect(flowSchema.safeParse({ ...aFlow, notice }).success).toBe(true);
  }
  expect(flowSchema.safeParse({ ...aFlow, notice: "oops" }).success).toBe(false);
  const { notice: _, ...without } = aFlow;
  expect(flowSchema.safeParse(without).success).toBe(false);
});

test("ready says whether a report ends the chat", () => {
  const ready = {
    type: "ready",
    seat: "a",
    seq: 0,
    now: "2026-01-01T00:00:00Z",
    features: {
      typingIndicator: true,
      onlineStatus: true,
      timer: true,
      messageLabels: true,
      suggestions: true,
    },
    others: [],
    flow: aFlow,
    reportEndsChat: false,
    texts: { ...interfaceTexts, partnerLeft: "Left.", chatEnded: "Ended.", reportConfirm: "Sure?" },
  };
  const parsed = serverMessageSchema.safeParse(ready);
  expect(parsed.success, JSON.stringify(parsed)).toBe(true);
  const { reportEndsChat: _, ...without } = ready;
  expect(serverMessageSchema.safeParse(without).success).toBe(false);
  const { texts: _t, ...noTexts } = ready;
  expect(serverMessageSchema.safeParse(noTexts).success).toBe(false);
});

test("a report can be sent with no words, but not with broken ones", () => {
  const report = (text: string) =>
    clientMessageSchema.safeParse({ type: "report", clientId: "r", text }).success;
  expect(report("")).toBe(true);
  expect(report("Rude.")).toBe(true);
  expect(report("a\u0000b")).toBe(false);
});

test("an answer can be a split, a whole record of numbers, and nothing nested", () => {
  const answers = (values: unknown) =>
    clientMessageSchema.safeParse({ type: "answers", stage: "judge", values }).success;
  expect(answers({ text: "words", n: 3, split: { a: 60, b: 40 } })).toBe(true);
  expect(answers({ split: { a: { b: 1 } } })).toBe(false);
  expect(answers({ split: [1, 2] })).toBe(false);
  expect(answers({ split: { a: "x" } })).toBe(false);
  expect(answers({ split: { a: 1.5 } })).toBe(false);
  expect(answers({ split: null })).toBe(false);
  const tooMany = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`r${i}`, 1]));
  expect(answers({ split: tooMany })).toBe(false);
  expect(answers({ split: { ["k".repeat(201)]: 1 } })).toBe(false);
});

test("the questions view sends each question's text as a plain string", () => {
  const view = (text: unknown) => ({
    key: "q",
    step: 1,
    of: 2,
    kind: "questions",
    title: "t",
    questions: [{ key: "a", kind: "text", text, optional: false }],
  });
  expect(flowViewSchema.safeParse(view("How was it?")).success).toBe(true);
  expect(flowViewSchema.safeParse(view({ reached: "Good", missed: "Bad" })).success).toBe(false);
});

test("a held view carries its title, the words for nothing held, and the items", () => {
  const held = {
    key: "back",
    step: 3,
    of: 4,
    kind: "held",
    title: "From your partner",
    empty: "Nothing was held.",
    items: [
      { round: 2, label: "Round 2", text: "They liked the route." },
      { round: null, label: "Asked", text: null },
    ],
  };
  expect(flowViewSchema.parse(held)).toEqual(held);
  expect(flowViewSchema.safeParse({ ...held, items: [{ label: "x", text: "y" }] }).success).toBe(
    false,
  );
});

test("a client can say which made-up chat was tapped, and which call button, and nothing else", () => {
  const tapped = { type: "chat-tapped", stage: "round-1", chat: "family" };
  expect(clientMessageSchema.safeParse(tapped).success).toBe(true);
  expect(clientMessageSchema.safeParse({ ...tapped, chat: "" }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ ...tapped, text: "hi" }).success).toBe(false);
  const call = { type: "call", stage: "round-1", video: true };
  expect(clientMessageSchema.safeParse(call).success).toBe(true);
  expect(clientMessageSchema.safeParse({ ...call, video: "yes" }).success).toBe(false);
});

test("the chat list carries the study's other chats and the unread count; a group, its scene", () => {
  const chats = flowViewSchema.parse({
    kind: "chats",
    key: "round-1",
    step: 3,
    of: 9,
    group: { name: "Cousins", avatarUrl: null, preview: "Priya: hi", unread: 2 },
    others: [{ key: "family", name: "Family", avatarUrl: null, last: "hi", time: "6:12 pm" }],
  });
  expect(chats).toMatchObject({ group: { unread: 2 }, others: [{ key: "family" }] });
  // From a server before step 7b: one unread, no other chats.
  const older = flowViewSchema.parse({
    kind: "chats",
    key: "round-1",
    step: 3,
    of: 9,
    group: { name: "Cousins", avatarUrl: null, preview: "Priya: hi" },
  });
  expect(older).toMatchObject({ group: { unread: 1 }, others: [] });
});
