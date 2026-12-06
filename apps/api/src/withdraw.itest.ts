import {
  addReport,
  answers,
  askToWithdraw,
  BY_PARTICIPANT,
  channels,
  checkTries,
  deliveries,
  events,
  heldItems,
  ledger,
  mediations,
  messages,
  modelCalls,
  modelJobs,
  NotWithdrawable,
  participants,
  reports,
  strokes,
  suggestions,
} from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { oweBonuses } from "./bonuses/ledger.ts";
import { answerMoney, finishPeople, makePair, type Pair } from "./bonuses/test-pairs.ts";
import { heldFor } from "./flow/holds.ts";
import { placeOf } from "./place.ts";
import { withdrawSweep } from "./withdraw.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/** A word nobody else would write, so finding it anywhere means it wasn't overwritten. */
const markerFor = (who: string) => `zq${who}${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * Puts a person's marker everywhere a person's words can be: a message and both its copies, a
 * spell-check's correction of it and the call behind it, a note held for the partner, a free-text
 * answer, a report, suggestions made for them, a comprehension try, and a stroke. Returns the
 * message's id.
 */
async function writeEverywhere(p: Pair, key: string, other: string, marker: string) {
  const db = t.db;
  const [channel] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.worldId, p.worldId), eq(channels.key, "main")));
  if (!channel) throw new Error("expected the main channel");
  const said = `meet at the ${marker} mill`;
  const [message] = await db
    .insert(messages)
    .values({
      channelId: channel.id,
      fromSeatId: p.seat(key),
      clientId: crypto.randomUUID(),
      text: said,
      stageKey: "round-1",
    })
    .returning({ id: messages.id });
  if (!message) throw new Error("expected a message");
  for (const to of [key, other]) {
    await db.insert(deliveries).values({
      messageId: message.id,
      toSeatId: p.seat(to),
      text: said,
      steps: [],
      ruleAt: new Date(),
      deliverAt: new Date(),
    });
  }
  const [launchRow] = await db.execute<{ study_id: string }>(
    sql`select study_id from launches where id = ${p.launchId}`,
  );
  const call = (purpose: string, seat: string) => ({
    purpose,
    studyId: launchRow?.study_id ?? "",
    launchId: p.launchId,
    worldId: p.worldId,
    seatId: p.seat(seat),
    provider: "anthropic",
    modelAsked: "claude-haiku-5-5",
    settings: {},
    input: { system: "Correct the spelling.", messages: [{ role: "user", content: said }] },
    output: { text: said, stop: "end" },
    status: "ok",
    ms: 100,
    inputTokens: 20,
  });
  const [spell] = await db
    .insert(modelCalls)
    .values(call("spell", key))
    .returning({ id: modelCalls.id });
  // A suggestion for the partner: recorded under the partner's seat, with this person's words in.
  // Its output is the partner's suggestions, what the partner was shown, and stays.
  await db
    .insert(modelCalls)
    .values({ ...call("suggest", other), output: { text: '["Sounds good"]', stop: "end" } });
  await db.insert(mediations).values({
    messageId: message.id,
    mediator: "spell",
    kind: "spell-check",
    status: "applied",
    proposed: said,
    checks: [{ check: "protect", passed: false, detail: `"${marker}" is 1 from "Mill"` }],
    matched: [marker],
    callId: spell?.id,
  });
  const [note] = await db
    .insert(answers)
    .values({ seatId: p.seat(key), stageKey: "judge-1", questionKey: "note", value: marker })
    .returning({ id: answers.id });
  if (!note) throw new Error("expected a note");
  await db.insert(heldItems).values({
    worldId: p.worldId,
    fromSeatId: p.seat(key),
    toSeatId: p.seat(other),
    answerId: note.id,
    stageKey: "judge-1",
    questionKey: "note",
    untilStageKey: "from-partner",
    round: 1,
    screen: "flagged",
    matched: [marker],
  });
  await db.insert(reports).values({
    participantId: p.person(key),
    launchId: p.launchId,
    worldId: p.worldId,
    seatId: p.seat(key),
    stageKey: "round-1",
    text: `my partner said ${marker}`,
  });
  await db.insert(suggestions).values({
    seatId: p.seat(key),
    channelId: channel.id,
    items: [`ok ${marker}`],
    source: "model",
  });
  await db.insert(checkTries).values({
    seatId: p.seat(key),
    stageKey: "check-1",
    try: 1,
    option: `yes-${marker}`,
    correct: true,
    state: "rewriter",
  });
  await db.insert(strokes).values({
    worldId: p.worldId,
    seatId: p.seat(key),
    stageKey: "round-1",
    clientId: crypto.randomUUID(),
    kind: "line",
    points: [
      [0.1, 0.2],
      [0.3, 0.4],
    ],
  });
  return { messageId: message.id, said };
}

/** Every column of every table that holds text or JSON, and how many of its rows hold `marker`. */
async function whereIs(marker: string): Promise<string[]> {
  const columns = await t.db.execute<{ table_name: string; column_name: string }>(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public'
      and data_type in ('text', 'jsonb', 'json', 'ARRAY', 'character varying')`);
  const found: string[] = [];
  for (const { table_name: table, column_name: column } of columns) {
    const [row] = await t.db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(table)}
        where ${sql.identifier(column)}::text like ${`%${marker}%`}`,
    );
    if (row && row.n > 0) found.push(`${table}.${column}`);
  }
  return found.sort();
}

/** A finished pair of map-task, with money splits, each having written its marker everywhere. */
async function finishedPair(options: { noBonuses?: boolean } = {}) {
  const p = await makePair(t.db, options);
  const a = markerFor("a");
  const b = markerFor("b");
  const wroteA = await writeEverywhere(p, "a", "b", a);
  await writeEverywhere(p, "b", "a", b);
  await answerMoney(t.db, p, ["a", "b"]);
  return { p, a, b, wroteA };
}

async function doneEvents(participantId: string) {
  return t.db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.type, "withdrawal.done"), eq(events.participantId, participantId)));
}

describe("withdrawal", () => {
  test("afterwards, nothing they wrote is in any table, and their partner's words are untouched", async () => {
    const { p, a, b } = await finishedPair();
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await oweBonuses(t.db);
    expect(await whereIs(a)).not.toEqual([]);

    expect(await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT })).toBe(
      true,
    );
    expect(await withdrawSweep(t.db)).toBeGreaterThanOrEqual(1);

    expect(await whereIs(a)).toEqual([]);
    // The partner's own words are where they were. Model calls' input is the exception: every
    // call in the world was sent the chat, so B's words go from there too.
    expect(await whereIs(b)).toEqual([
      "answers.value",
      "check_tries.option",
      "deliveries.text",
      "held_items.matched",
      "mediations.checks",
      "mediations.matched",
      "mediations.proposed",
      "messages.text",
      "model_calls.output",
      "reports.text",
      "suggestions.items",
    ]);
    const [person] = await t.db
      .select()
      .from(participants)
      .where(eq(participants.id, p.person("a")));
    expect(person?.withdrawnAt).not.toBeNull();
    expect(person?.withdrawAskedBy).toBe(BY_PARTICIPANT);
    // Still finished, still their Prolific id: withdrawing isn't an ending.
    expect(person?.ending).toBe("finished");
    expect(person?.externalId).toMatch(/^pid/);
  });

  test("what stays: each message's length and time, the correction's outcome, a try's result, the stroke", async () => {
    const { p, wroteA } = await finishedPair({ noBonuses: true });
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    await withdrawSweep(t.db);

    const [message] = await t.db.select().from(messages).where(eq(messages.id, wroteA.messageId));
    expect(message).toMatchObject({ text: "", chars: wroteA.said.length, stageKey: "round-1" });
    expect(message?.sentAt).toBeInstanceOf(Date);
    const copies = await t.db
      .select({ text: deliveries.text })
      .from(deliveries)
      .where(eq(deliveries.messageId, wroteA.messageId));
    expect(copies).toEqual([{ text: "" }, { text: "" }]);
    const [mediation] = await t.db
      .select()
      .from(mediations)
      .where(eq(mediations.messageId, wroteA.messageId));
    expect(mediation).toMatchObject({ status: "applied", proposed: null, checks: null });
    const [tried] = await t.db
      .select()
      .from(checkTries)
      .where(eq(checkTries.seatId, p.seat("a")));
    expect(tried).toMatchObject({ option: "", correct: true, try: 1 });
    const [stroke] = await t.db
      .select()
      .from(strokes)
      .where(eq(strokes.seatId, p.seat("a")));
    expect(stroke).toMatchObject({ kind: "line", points: [] });
    const values = await t.db
      .select({ value: answers.value })
      .from(answers)
      .where(eq(answers.seatId, p.seat("a")));
    expect(values.length).toBeGreaterThan(0);
    for (const { value } of values) expect(value).toBeNull();
    const calls = await t.db
      .select({ input: modelCalls.input, tokens: modelCalls.inputTokens })
      .from(modelCalls)
      .where(eq(modelCalls.worldId, p.worldId));
    for (const call of calls) expect(call).toEqual({ input: null, tokens: 20 });
  });

  test("asked before the ledger is written: it waits, and both are owed as if nobody withdrew", async () => {
    const { p, a } = await finishedPair();
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });

    await withdrawSweep(t.db);
    // Their splits decide the bonus, so they're still there.
    expect(await whereIs(a)).not.toEqual([]);
    expect(await doneEvents(p.person("a"))).toEqual([]);

    await oweBonuses(t.db);
    const owed = await t.db
      .select({ cents: ledger.amountCents })
      .from(ledger)
      .where(eq(ledger.worldId, p.worldId));
    // Four rounds, each paying a's and b's rows of the split drawn: 50 cents between them.
    expect(owed).toHaveLength(8);
    expect(owed.reduce((sum, row) => sum + row.cents, 0)).toBe(200);

    await withdrawSweep(t.db);
    expect(await whereIs(a)).toEqual([]);
  });

  test("asked after the ledger is written: the ledger and its draws are left alone", async () => {
    const { p } = await finishedPair();
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await oweBonuses(t.db);
    const before = await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: "ada@example.org" });
    await withdrawSweep(t.db);
    expect(await t.db.select().from(ledger).where(eq(ledger.worldId, p.worldId))).toEqual(before);
  });

  test("it waits while the partner's session is still going and a bonus may yet be owed", async () => {
    const { p, a } = await finishedPair();
    await finishPeople(t.db, p.person("a"));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    await withdrawSweep(t.db);
    expect(await whereIs(a)).not.toEqual([]);

    // The partner drops out: nobody will be owed anything, so it goes ahead.
    await t.db
      .update(participants)
      .set({ ending: "dropped", endedAt: new Date() })
      .where(eq(participants.id, p.person("b")));
    await withdrawSweep(t.db);
    expect(await whereIs(a)).toEqual([]);
  });

  test("it waits for their own session to end, so nothing they write later is missed", async () => {
    const { p, a } = await finishedPair({ noBonuses: true });
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    await withdrawSweep(t.db);
    expect(await whereIs(a)).not.toEqual([]);
    await finishPeople(t.db, p.person("a"));
    await withdrawSweep(t.db);
    expect(await whereIs(a)).toEqual([]);
  });

  test("their notes aren't shown to the partner from the moment they ask", async () => {
    const { p, b } = await finishedPair();
    const notesFor = async (key: string) =>
      (await heldFor(t.db, await placeOf(t.db, p.seat(key)), "from-partner")).map(
        (item) => item.text,
      );
    expect(await notesFor("b")).toHaveLength(1);
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    expect(await notesFor("b")).toEqual([]);
    // Their partner's note to them is still shown to them.
    expect(await notesFor("a")).toEqual([b]);
  });

  test("asked twice, or swept twice at once, it's done once", async () => {
    const { p } = await finishedPair({ noBonuses: true });
    await finishPeople(t.db, p.person("a"), p.person("b"));
    expect(await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT })).toBe(
      true,
    );
    expect(await askToWithdraw(t.db, { participantId: p.person("a"), by: "ada@example.org" })).toBe(
      false,
    );
    await Promise.all([withdrawSweep(t.db), withdrawSweep(t.db)]);
    const done = await doneEvents(p.person("a"));
    expect(done).toHaveLength(1);
    expect(done[0]?.payload).toMatchObject({
      participantId: p.person("a"),
      rows: { messages: 1, deliveries: 2, answers: 5, reports: 1 },
    });
    const asked = await t.db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.type, "withdrawal.asked"), eq(events.participantId, p.person("a"))));
    expect(asked).toEqual([{ payload: { participantId: p.person("a"), by: BY_PARTICIPANT } }]);
  });

  test("a researcher can't withdraw someone whose session is still going, or an AI", async () => {
    const p = await makePair(t.db, { noBonuses: true, ai: "b" });
    await expect(
      askToWithdraw(t.db, { participantId: p.person("a"), by: "ada@example.org" }),
    ).rejects.toBeInstanceOf(NotWithdrawable);
    await expect(
      askToWithdraw(t.db, { participantId: p.person("b"), by: "ada@example.org" }),
    ).rejects.toBeInstanceOf(NotWithdrawable);
    await expect(
      askToWithdraw(t.db, { participantId: crypto.randomUUID(), by: "ada@example.org" }),
    ).rejects.toBeInstanceOf(NotWithdrawable);
  });

  test("someone who never had a seat has their answers and reports overwritten at once", async () => {
    const p = await makePair(t.db, { noBonuses: true });
    const marker = markerFor("c");
    const [person] = await t.db
      .insert(participants)
      .values({ launchId: p.launchId, ending: "declined", endedAt: new Date() })
      .returning({ id: participants.id });
    if (!person) throw new Error("expected a person");
    await t.db
      .insert(answers)
      .values({ participantId: person.id, stageKey: "before", questionKey: "age", value: marker });
    await t.db.insert(reports).values({ participantId: person.id, text: marker });
    await askToWithdraw(t.db, { participantId: person.id, by: "ada@example.org" });
    await withdrawSweep(t.db);
    expect(await whereIs(marker)).toEqual([]);
  });

  test("a report sent after asking keeps that there was one, and no words", async () => {
    const { p } = await finishedPair({ noBonuses: true });
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    await withdrawSweep(t.db);
    const late = markerFor("late");
    await addReport(t.db, p.person("a"), `late ${late}`);
    expect(await whereIs(late)).toEqual([]);
    expect(await t.db.$count(reports, eq(reports.participantId, p.person("a")))).toBe(2);
  });

  test("people waiting on a partner don't hold up those who are ready", async () => {
    // More waiting than one beat withdraws, every one of them for a bonus that may still be owed.
    for (let i = 0; i < 21; i++) {
      const p = await makePair(t.db);
      await answerMoney(t.db, p, ["a", "b"]);
      await finishPeople(t.db, p.person("a"));
      await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    }
    const { p, a } = await finishedPair({ noBonuses: true });
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    await withdrawSweep(t.db);
    expect(await whereIs(a)).toEqual([]);
  });

  test("it waits while a model is still working on their world", async () => {
    const { p, a, wroteA } = await finishedPair({ noBonuses: true });
    await finishPeople(t.db, p.person("a"), p.person("b"));
    await t.db
      .update(mediations)
      .set({ status: "pending" })
      .where(eq(mediations.messageId, wroteA.messageId));
    await askToWithdraw(t.db, { participantId: p.person("a"), by: BY_PARTICIPANT });
    await withdrawSweep(t.db);
    expect(await whereIs(a)).not.toEqual([]);
    await t.db
      .update(mediations)
      .set({ status: "applied" })
      .where(eq(mediations.messageId, wroteA.messageId));
    const [job] = await t.db
      .insert(modelJobs)
      .values({ kind: "suggest", seatId: p.seat("b") })
      .returning({ id: modelJobs.id });
    await withdrawSweep(t.db);
    expect(await whereIs(a)).not.toEqual([]);
    await t.db
      .update(modelJobs)
      .set({ doneAt: new Date() })
      .where(eq(modelJobs.id, job?.id ?? ""));
    await withdrawSweep(t.db);
    expect(await whereIs(a)).toEqual([]);
  });

  test("someone who came by a seat's testing link has nothing to withdraw", async () => {
    const p = await makePair(t.db, { noBonuses: true });
    const [tester] = await t.db
      .insert(participants)
      .values({ seatId: p.seat("a"), ending: "finished", endedAt: new Date() })
      .returning({ id: participants.id });
    expect(await askToWithdraw(t.db, { participantId: tester?.id ?? "", by: BY_PARTICIPANT })).toBe(
      false,
    );
  });
});
