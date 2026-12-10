import { expect, test } from "vitest";
import { eventPayloadSchemas } from "./events.ts";

const ids = {
  messageId: "5b0c4a0e-1f0a-4c57-9a3b-0d6d5c1e2f3a",
  channelId: "9a1d2c3b-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
};

test("a sent message is logged by its length", () => {
  const payload = { ...ids, length: 12 };
  expect(eventPayloadSchemas["message.sent"].parse(payload)).toEqual(payload);
});

test("message text is never copied into the log", () => {
  const withText = { ...ids, length: 12, text: "hello there!" };
  expect(eventPayloadSchemas["message.sent"].safeParse(withText).success).toBe(false);
});

test("every event type has a schema", () => {
  expect(Object.keys(eventPayloadSchemas).sort()).toEqual([
    "activity.ended",
    "activity.started",
    "agent.joined",
    "agent.replied",
    "answers.submitted",
    "bonus.drawn",
    "bonus.owed",
    "call.tapped",
    "chat.opened",
    "chat.tapped",
    "check.skipped",
    "check.tried",
    "delivery.created",
    "delivery.released",
    "entry.refused",
    "forward.cancelled",
    "forward.opened",
    "forward.sent",
    "held.made",
    "image.closed",
    "image.opened",
    "link.opened",
    "lobby.entered",
    "lobby.matched",
    "mediation.done",
    "message.flagged",
    "message.sent",
    "model.called",
    "participant.away",
    "participant.back",
    "payment.failed",
    "payment.paid",
    "payment.refused",
    "payment.set-up",
    "payment.settled",
    "payment.uncertain",
    "payments.paused",
    "payments.resumed",
    "problem.reported",
    "round.scored",
    "script.skipped",
    "seat.connected",
    "seat.disconnected",
    "seat.filled",
    "seat.moved",
    "session.ended",
    "session.started",
    "stage.entered",
    "stroke.saved",
    "study.exported",
    "study.imported",
    "study.launched",
    "study.stopped",
    "suggestion.used",
    "suggestions.offered",
    "typing.started",
    "typing.stopped",
    "window.answered",
    "window.closed",
    "window.opened",
    "withdrawal.asked",
    "withdrawal.done",
    "withdrawal.kept",
    "world.created",
    "world.incomplete",
    "world.replaced",
  ]);
});

test("a round's score and a saved stroke are logged without points", () => {
  const scored = { stage: "round-1", reached: true, deviationPct: 12.5 };
  expect(eventPayloadSchemas["round.scored"].parse(scored)).toEqual(scored);
  // Nothing drawn: no deviation to give.
  const empty = { stage: "round-1", reached: false, deviationPct: null };
  expect(eventPayloadSchemas["round.scored"].parse(empty)).toEqual(empty);
  const saved = { stage: "round-1", kind: "draw" };
  expect(eventPayloadSchemas["stroke.saved"].parse(saved)).toEqual(saved);
  expect(
    eventPayloadSchemas["stroke.saved"].safeParse({ ...saved, points: [[0, 0]] }).success,
  ).toBe(false);
  expect(
    eventPayloadSchemas["activity.ended"].parse({ stage: "r", reason: "finish" }),
  ).toBeTruthy();
  const created = {
    versionId: ids.messageId,
    seats: 2,
    launchId: null,
    position: null,
    cellKey: "all",
  };
  expect(eventPayloadSchemas["world.created"].parse({ ...created, firstSeat: "a" })).toBeTruthy();
});

test("what someone answered is never copied into the log", () => {
  const withValues = { stage: "after", questions: ["more"], values: { more: "my own words" } };
  expect(eventPayloadSchemas["answers.submitted"].safeParse(withValues).success).toBe(false);
});

test("a world's event says where it sits in its launch, or that it has none", () => {
  const versionId = ids.messageId;
  const inLaunch = { versionId, seats: 2, launchId: ids.channelId, position: 3, cellKey: "a.b" };
  expect(eventPayloadSchemas["world.created"].parse(inLaunch)).toEqual(inLaunch);
  const alone = { versionId, seats: 2, launchId: null, position: null, cellKey: "all" };
  expect(eventPayloadSchemas["world.created"].parse(alone)).toEqual(alone);
  expect(eventPayloadSchemas["world.created"].safeParse({ versionId, seats: 2 }).success).toBe(
    false,
  );
});

test("a launch is logged with its seed, so its cells can be worked out again", () => {
  const payload = {
    launchId: ids.messageId,
    studyId: ids.channelId,
    versionId: ids.channelId,
    seed: 12345,
  };
  expect(eventPayloadSchemas["study.launched"].parse(payload)).toEqual(payload);
  expect(eventPayloadSchemas["study.stopped"].parse({ launchId: ids.messageId })).toEqual({
    launchId: ids.messageId,
  });
});

test("a session's ending is logged by name, and only an ending that exists", () => {
  const ended = { participantId: ids.messageId, ending: "declined" };
  expect(eventPayloadSchemas["session.ended"].parse(ended)).toEqual(ended);
  expect(
    eventPayloadSchemas["session.ended"].safeParse({ ...ended, ending: "vanished" }).success,
  ).toBe(false);
  // The code someone was given is never in the log.
  expect(eventPayloadSchemas["session.ended"].safeParse({ ...ended, code: "X" }).success).toBe(
    false,
  );
});

test("a try at a check is logged by its option's key, and nothing else", () => {
  const tried = { stage: "check-1", try: 1, option: "no-rewriter", correct: false };
  expect(eventPayloadSchemas["check.tried"].parse(tried)).toEqual(tried);
  expect(eventPayloadSchemas["check.tried"].safeParse({ ...tried, text: "words" }).success).toBe(
    false,
  );
  expect(eventPayloadSchemas["check.tried"].safeParse({ ...tried, try: 0 }).success).toBe(false);
});

test("a skipped check is logged by its stage, and nothing else", () => {
  const skipped = { stage: "check-1" };
  expect(eventPayloadSchemas["check.skipped"].parse(skipped)).toEqual(skipped);
  expect(
    eventPayloadSchemas["check.skipped"].safeParse({ ...skipped, option: "both" }).success,
  ).toBe(false);
});

test("a settled spell-check is logged by its status and time, and nothing else", () => {
  const done = { messageId: ids.messageId, mediator: "spell", status: "applied", ms: 640 };
  expect(eventPayloadSchemas["mediation.done"].parse(done)).toEqual(done);
  expect(
    eventPayloadSchemas["mediation.done"].safeParse({ ...done, text: "corrected" }).success,
  ).toBe(false);
  for (const status of ["unchanged", "rejected", "late", "failed", "over-budget"]) {
    expect(eventPayloadSchemas["mediation.done"].safeParse({ ...done, status }).success).toBe(true);
  }
  // A spell-check is logged once it's settled, so never as pending, and a typo is caught.
  for (const status of ["pending", "aplied", "flagged"]) {
    expect(eventPayloadSchemas["mediation.done"].safeParse({ ...done, status }).success).toBe(
      false,
    );
  }
});

test("a flagged message is logged by how many entries matched, not which", () => {
  const flagged = { messageId: ids.messageId, mediator: "filter", action: "withhold", count: 2 };
  expect(eventPayloadSchemas["message.flagged"].parse(flagged)).toEqual(flagged);
  expect(
    eventPayloadSchemas["message.flagged"].safeParse({ ...flagged, matched: ["word"] }).success,
  ).toBe(false);
  expect(
    eventPayloadSchemas["message.flagged"].safeParse({ ...flagged, action: "delete" }).success,
  ).toBe(false);
});

test("a world left incomplete says why, and nothing else", () => {
  const worldId = ids.channelId;
  for (const because of ["dropped", "left", "declined", "moved"]) {
    expect(eventPayloadSchemas["world.incomplete"].safeParse({ worldId, because }).success).toBe(
      true,
    );
  }
  expect(
    eventPayloadSchemas["world.incomplete"].safeParse({ worldId, because: "bored" }).success,
  ).toBe(false);
  expect(
    eventPayloadSchemas["world.incomplete"].safeParse({ worldId, because: "left", extra: 1 })
      .success,
  ).toBe(false);
});

test("a replacement names both worlds and the cell", () => {
  const replaced = {
    replacedWorldId: ids.messageId,
    byWorldId: ids.channelId,
    cell: { condition: "a" },
  };
  expect(eventPayloadSchemas["world.replaced"].parse(replaced)).toEqual(replaced);
  expect(eventPayloadSchemas["world.replaced"].safeParse({ ...replaced, text: "x" }).success).toBe(
    false,
  );
  expect(
    eventPayloadSchemas["world.replaced"].safeParse({ ...replaced, byWorldId: undefined }).success,
  ).toBe(false);
});

test("a seat moving names the stages and the reason, and refuses extra fields", () => {
  const moved = { from: "round-1", to: "after", because: "partner-left", skipped: ["round-2"] };
  expect(eventPayloadSchemas["seat.moved"].parse(moved)).toEqual(moved);
  expect(
    eventPayloadSchemas["seat.moved"].safeParse({ ...moved, because: "reported" }).success,
  ).toBe(true);
  expect(eventPayloadSchemas["seat.moved"].safeParse({ ...moved, because: "bored" }).success).toBe(
    false,
  );
  expect(eventPayloadSchemas["seat.moved"].safeParse({ ...moved, text: "x" }).success).toBe(false);
  expect(
    eventPayloadSchemas["seat.moved"].safeParse({ ...moved, skipped: undefined }).success,
  ).toBe(false);
});

test("a held item names the answer's stage, question and partner, and carries no text", () => {
  const held = {
    heldId: ids.messageId,
    stage: "judge-2",
    question: "note",
    toSeat: ids.channelId,
    screen: null,
  };
  expect(eventPayloadSchemas["held.made"].parse(held)).toEqual(held);
  for (const screen of ["flagged", "withheld"]) {
    expect(eventPayloadSchemas["held.made"].safeParse({ ...held, screen }).success).toBe(true);
  }
  expect(eventPayloadSchemas["held.made"].safeParse({ ...held, screen: "hidden" }).success).toBe(
    false,
  );
  expect(eventPayloadSchemas["held.made"].safeParse({ ...held, text: "x" }).success).toBe(false);
  expect(eventPayloadSchemas["held.made"].safeParse({ ...held, toSeat: undefined }).success).toBe(
    false,
  );
});

test("the money events carry ids, keys and cents, and refuse anything else", () => {
  const drawn = { worldId: ids.messageId, stage: "judge-2", seat: ids.channelId };
  const owed = { participantId: ids.messageId, reason: "money:judge-2", amountCents: 150 };
  const payment = {
    paymentId: ids.messageId,
    worldId: ids.channelId,
    status: "paid",
    amountCents: 150,
    totalCents: 300,
  };
  const paused = { launchId: ids.messageId, by: "dominic" };
  expect(eventPayloadSchemas["bonus.drawn"].parse(drawn)).toEqual(drawn);
  expect(eventPayloadSchemas["bonus.owed"].parse(owed)).toEqual(owed);
  expect(eventPayloadSchemas["payments.paused"].parse(paused)).toEqual(paused);
  expect(eventPayloadSchemas["payments.resumed"].parse(paused)).toEqual(paused);
  expect(eventPayloadSchemas["bonus.owed"].safeParse({ ...owed, amountCents: 1.5 }).success).toBe(
    false,
  );
  expect(eventPayloadSchemas["bonus.owed"].safeParse({ ...owed, amountCents: -1 }).success).toBe(
    false,
  );
  const kinds = [
    "payment.set-up",
    "payment.paid",
    "payment.refused",
    "payment.uncertain",
    "payment.failed",
  ] as const;
  for (const kind of kinds) {
    expect(eventPayloadSchemas[kind].parse(payment)).toEqual(payment);
    expect(eventPayloadSchemas[kind].parse({ ...payment, problem: "over the cap" }).problem).toBe(
      "over the cap",
    );
    expect(eventPayloadSchemas[kind].safeParse({ ...payment, token: "x" }).success).toBe(false);
  }
  const settled = { ...payment, by: "dominic", as: "not-paid" };
  expect(eventPayloadSchemas["payment.settled"].parse(settled)).toEqual(settled);
  expect(
    eventPayloadSchemas["payment.settled"].safeParse({ ...settled, as: "maybe" }).success,
  ).toBe(false);
  const extras = [
    ["bonus.drawn", drawn],
    ["bonus.owed", owed],
    ["payment.settled", settled],
    ["payments.paused", paused],
    ["payments.resumed", paused],
  ] as const;
  for (const [kind, payload] of extras) {
    expect(eventPayloadSchemas[kind].safeParse({ ...payload, text: "x" }).success, kind).toBe(
      false,
    );
  }
});

test("a payment event refuses an unknown status and a problem over 500 characters", () => {
  const payment = { paymentId: ids.messageId, worldId: ids.channelId, amountCents: 1 };
  for (const kind of ["payment.paid", "payment.settled"] as const) {
    const base = kind === "payment.settled" ? { ...payment, by: "x", as: "paid" } : payment;
    expect(eventPayloadSchemas[kind].safeParse({ ...base, status: "lost" }).success).toBe(false);
    expect(eventPayloadSchemas[kind].safeParse({ ...base, status: "paid" }).success).toBe(true);
    const long = { ...base, status: "paid", problem: "x".repeat(501) };
    expect(eventPayloadSchemas[kind].safeParse(long).success).toBe(false);
    const ok = { ...base, status: "paid", problem: "x".repeat(500) };
    expect(eventPayloadSchemas[kind].safeParse(ok).success).toBe(true);
  }
});

test("withdrawal events carry who and how many rows, never words", () => {
  const participantId = ids.messageId;
  expect(
    eventPayloadSchemas["withdrawal.asked"].parse({ participantId, by: "participant" }),
  ).toEqual({ participantId, by: "participant" });
  const done = { participantId, rows: { messages: 3, answers: 12 } };
  expect(eventPayloadSchemas["withdrawal.done"].parse(done)).toEqual(done);
  expect(
    eventPayloadSchemas["withdrawal.done"].safeParse({ ...done, text: "my words" }).success,
  ).toBe(false);
  expect(
    eventPayloadSchemas["withdrawal.done"].safeParse({ participantId, rows: { messages: "x" } })
      .success,
  ).toBe(false);
});
