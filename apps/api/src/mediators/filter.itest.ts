import { randomUUID } from "node:crypto";
import { createWorld, events, importStudy, launches, launchStudy, mediations } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { monitor } from "../admin/monitor.ts";
import { enterFlow } from "../flow/advance.ts";
import { acceptMessage } from "../messages/accept.ts";
import { readSince } from "../messages/read.ts";

let t: TestDb;
beforeAll(async () => {
  t = await withTestDb();
});
afterAll(async () => {
  await t.close();
});

/** A launched study of two seats in an open chat, with a filter if it's given an action. */
async function launched(action: "flag" | "withhold" | null) {
  const name = `filter-${randomUUID()}`;
  const checked = parseStudy({
    name,
    title: "Filter",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    delay: { kind: "none" },
    mediators:
      action === null
        ? []
        : [
            {
              kind: "filter",
              key: "screen",
              channel: "main",
              list: ["idiot", "shut up"],
              messages: action,
            },
          ],
    flow: [
      { key: "chat", step: "activity", channel: "main", seconds: 600, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  const made = await createWorld(t.db, version.versionId, {
    launchId: launch.launchId,
    position: 1,
    cell: { key: "all", levels: {} },
  });
  const seat = (key: string) => {
    const found = made.seats.find((s) => s.key === key);
    if (!found) throw new Error(`No seat ${key}.`);
    return found.seatId;
  };
  for (const s of made.seats) await enterFlow(t.db, s.seatId);
  const [row] = await t.db.select().from(launches).where(eq(launches.id, launch.launchId));
  if (!row) throw new Error("no launch");
  return { name, launch: row, seat, worldId: made.worldId };
}

const send = (seatId: string, text: string) =>
  acceptMessage(t.db, { seatId, channelKey: "main", clientId: randomUUID(), text });

const mediationsOf = (messageId: string) =>
  t.db.select().from(mediations).where(eq(mediations.messageId, messageId));

test("a flagged message reaches the partner unchanged, is listed, and its event holds no text", async () => {
  const w = await launched("flag");
  const text = "You IDIOT, shut up";
  const { messageId } = await send(w.seat("a"), text);

  const rows = await mediationsOf(messageId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    mediator: "screen",
    kind: "filter",
    status: "flagged",
    matched: ["idiot", "shut up"],
  });

  const shown = await monitor(t.db, w.launch, w.name);
  expect(shown.flaggedMessages).toHaveLength(1);
  expect(shown.flaggedMessages[0]).toMatchObject({
    mediator: "screen",
    seat: "a",
    stage: "chat",
    text,
    matched: ["idiot", "shut up"],
    action: "flag",
  });

  const flagged = await t.db.select().from(events).where(eq(events.type, "message.flagged"));
  const mine = flagged.filter((e) => (e.payload as { messageId: string }).messageId === messageId);
  expect(mine).toHaveLength(1);
  expect(mine[0]?.payload).toEqual({ messageId, mediator: "screen", action: "flag", count: 2 });
  expect(JSON.stringify(mine[0]?.payload)).not.toContain("IDIOT");

  const partnerCopy = await t.db.query.deliveries.findMany({
    where: (d, { and, eq: same }) =>
      and(same(d.messageId, messageId), same(d.toSeatId, w.seat("b"))),
  });
  expect(partnerCopy.map((d) => d.text)).toEqual([text]);
});

test("a withheld message goes only to its sender, who sees nothing different", async () => {
  const w = await launched("withhold");
  const text = "you are an idiot";
  const accepted = await send(w.seat("a"), text);
  expect(accepted.repeat).toBe(false);
  expect(accepted.dueAt).toEqual([]);

  const copies = await t.db.query.deliveries.findMany({
    where: (d, { eq: same }) => same(d.messageId, accepted.messageId),
  });
  expect(copies.map((d) => d.toSeatId)).toEqual([w.seat("a")]);
  expect(copies[0]?.text).toBe(text);

  // Not even on reconnect.
  expect(await readSince(t.db, w.seat("b"), 0)).toEqual([]);

  const rows = await mediationsOf(accepted.messageId);
  expect(rows[0]).toMatchObject({ status: "withheld", matched: ["idiot"] });
  const shown = await monitor(t.db, w.launch, w.name);
  expect(shown.flaggedMessages[0]).toMatchObject({ text, matched: ["idiot"], action: "withhold" });
  const flagged = await t.db
    .select()
    .from(events)
    .where(inArray(events.type, ["message.flagged"]));
  expect(
    flagged.filter((e) => (e.payload as { messageId: string }).messageId === accepted.messageId),
  ).toHaveLength(1);
});

test("a message that matches nothing writes no row", async () => {
  const w = await launched("flag");
  const { messageId } = await send(w.seat("a"), "an idiotic plan");
  expect(await mediationsOf(messageId)).toEqual([]);
  expect((await monitor(t.db, w.launch, w.name)).flaggedMessages).toEqual([]);
});

test("a study with no filter behaves as before", async () => {
  const w = await launched(null);
  const { messageId, dueAt } = await send(w.seat("a"), "you idiot");
  expect(await mediationsOf(messageId)).toEqual([]);
  expect(dueAt).toHaveLength(1);
  expect((await monitor(t.db, w.launch, w.name)).flaggedMessages).toEqual([]);
});
