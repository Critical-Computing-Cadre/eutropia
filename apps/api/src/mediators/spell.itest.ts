import { randomUUID } from "node:crypto";
import path from "node:path";
import type { DeliveryStep, StudyDefinition } from "@eutropia/core";
import {
  createWorld,
  deliveries,
  events,
  importStudy,
  mediations,
  messages,
  modelCalls,
  modelJobs,
} from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { anthropicProvider, type Providers } from "@eutropia/models";
import { type Scripted, type StandIn, standInServer } from "@eutropia/models/testing";
import { loadStudy, parseStudy } from "@eutropia/study-files";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { enterFlow } from "../flow/advance.ts";
import type { Job } from "../jobs.ts";
import { acceptMessage } from "../messages/accept.ts";
import { releaseDue } from "../messages/release.ts";
import { placeOf } from "../place.ts";
import { startServer } from "../server.ts";
import { connect, type TestClient } from "../test-client.ts";
import { checkSpelling } from "./spell.ts";
import { askForSuggestions } from "./suggestions.ts";

const examples = path.resolve(import.meta.dirname, "../../../../studies/examples");

/** The delay every test study gives a message. The spell-check has until 250 ms before it. */
const DELAY_MS = 1000;

// The stand-in answers each request by the message it was sent: the model is shown only what was
// typed, so a test says what the model makes of each message, and how long it takes.
let model: StandIn;
let answers = new Map<string, Scripted>();
const typedIn = (body: Record<string, unknown>) =>
  String((body.messages as { content: string }[] | undefined)?.at(-1)?.content ?? "");
/** The model's answer to a message: the whole message, as JSON. */
const corrects = (typed: string, to: string, more: Omit<Scripted, "text"> = {}) =>
  answers.set(typed, { text: JSON.stringify({ text: to }), ...more });

/** A spell-check step, as a delivery records it. */
const step = (status: string) => ({ kind: "spell-check", status, mediator: "spell" });

beforeAll(async () => {
  model = await standInServer();
  model.fallback = (body) =>
    answers.get(typedIn(body)) ?? { text: JSON.stringify({ text: typedIn(body) }) };
});
afterEach(() => {
  answers = new Map();
});
afterAll(async () => {
  await model.close();
});

/**
 * Most tests call the parts directly, with no server running: they decide when the spell-check
 * runs and when deliveries are released, so nothing else can take the job or release a message.
 */
describe("the parts, called directly", () => {
  let t: TestDb;
  let providers: Providers;
  beforeAll(async () => {
    t = await withTestDb();
    providers = { anthropic: anthropicProvider({ apiKey: "test-key", baseUrl: model.url }) };
  });
  afterAll(async () => {
    await t.close();
  });

  const told = [{ kind: "paragraph", spans: [{ text: "Told." }] }];

  /**
   * A pair in the practice round of a one-round map task, with the spell-check running. Its map
   * has the landmarks given. `spell: false` leaves the spell-check out; `suggest` gives seat a
   * suggested replies from a list.
   */
  async function pair(
    options: { landmarks?: string[]; spell?: boolean; limitUsd?: number; suggest?: boolean } = {},
  ) {
    const view = {
      start: [0.1, 0.9],
      landmarks: (options.landmarks ?? ["Lighthouse", "Cathedral"]).map((name, at) => ({
        name,
        at: [0.2 + at * 0.1, 0.5],
      })),
    };
    const running = [
      ...(options.spell === false ? [] : ["spell"]),
      ...(options.suggest ? ["suggest"] : []),
    ];
    const checked = parseStudy({
      name: `spell-${randomUUID()}`,
      title: "Spell-check",
      seats: [{ key: "a", features: { suggestions: options.suggest ?? false } }, { key: "b" }],
      roles: ["giver", "follower"],
      channels: [
        {
          key: "main",
          states: {
            on: {
              label: "Spell-checked by AI",
              telling: told,
              claims: running,
              mediators: running,
            },
          },
        },
      ],
      delay: { kind: "fixed", ms: DELAY_MS },
      models: {
        spell: {
          provider: "anthropic",
          model: "claude-haiku-5-5",
          effort: "low",
          thinking: false,
          maxTokens: 600,
        },
      },
      spending: { limitUsd: options.limitUsd ?? 5 },
      mediators: [
        ...(options.spell === false
          ? []
          : [
              {
                kind: "spell-check",
                key: "spell",
                channel: "main",
                model: "spell",
                checks: [
                  "same-words-same-order",
                  { "max-edits": 2 },
                  { protect: "landmarks", distance: 2 },
                ],
              },
            ]),
        ...(options.suggest
          ? [{ kind: "suggested-replies", key: "suggest", channel: "main", list: ["Ok"] }]
          : []),
      ],
      tasks: {
        map: {
          kind: "map",
          sets: {
            one: {
              giver: { ...view, finish: [0.9, 0.1], route: [[0.1, 0.9]] },
              follower: view,
            },
          },
        },
      },
      design: {
        factors: [
          {
            key: "cell",
            // A design needs two levels. Every world here is in x.
            levels: ["x", "y"].map((key) => ({
              key,
              rounds: { "0": { state: "on" }, "1": { map: "one", state: "on" } },
            })),
          },
        ],
      },
      flow: [
        {
          key: "round",
          step: "rounds",
          channel: "main",
          seconds: 600,
          start: "together",
          task: "map",
          practice: { map: "one" },
          count: 1,
          finish: "follower",
        },
        { key: "done", step: "end", blocks: [] },
      ],
    });
    if (!checked.ok) throw new Error(checked.problems.join(" "));
    const version = await importStudy(t.db, checked.study, await testTeam(t.db));
    const made = await createWorld(t.db, version.versionId, {
      cell: { key: "x", levels: { cell: "x" } },
    });
    const seat = (key: string) => made.seats.find((s) => s.key === key)?.seatId ?? "";
    for (const s of made.seats) await enterFlow(t.db, s.seatId);
    return { ...version, worldId: made.worldId, a: seat("a"), b: seat("b") };
  }
  type Pair = Awaited<ReturnType<typeof pair>>;

  const send = (seatId: string, text: string) =>
    acceptMessage(t.db, { seatId, channelKey: "main", clientId: randomUUID(), text });

  const rowOf = async (messageId: string) => {
    const rows = await t.db.select().from(mediations).where(eq(mediations.messageId, messageId));
    expect(rows).toHaveLength(1);
    return rows[0] as NonNullable<(typeof rows)[number]>;
  };

  const copyTo = async (messageId: string, seatId: string) => {
    const [copy] = await t.db
      .select()
      .from(deliveries)
      .where(and(eq(deliveries.messageId, messageId), eq(deliveries.toSeatId, seatId)));
    if (!copy) throw new Error("no copy");
    return copy;
  };

  /** The spell job accepting a message added, as the job loop would take it. */
  async function jobFor(messageId: string): Promise<Job> {
    const [row] = await t.db.select().from(modelJobs).where(eq(modelJobs.messageId, messageId));
    if (!row) throw new Error("no spell job");
    return {
      id: row.id,
      kind: "spell",
      seatId: row.seatId,
      deliveryId: row.deliveryId,
      messageId: row.messageId,
    };
  }

  const spell = async (messageId: string) =>
    checkSpelling(t.db, providers, await jobFor(messageId));

  /** Releases until this copy is out, as the sweep would. Returns what it was released as. */
  async function releaseOf(messageId: string, seatId: string, withinMs = 5000) {
    const until = Date.now() + withinMs;
    for (;;) {
      await releaseDue(t.db);
      const copy = await copyTo(messageId, seatId);
      if (copy.releasedAt) return copy;
      if (Date.now() > until) throw new Error("the copy wasn't released");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const doneEvents = async (messageId: string) => {
    const rows = await t.db.select().from(events).where(eq(events.type, "mediation.done"));
    return rows.filter((e) => (e.payload as { messageId: string }).messageId === messageId);
  };

  test("a correction that passes every check reaches the partner, and the sender sees what they typed", async () => {
    const w = await pair();
    corrects("turn lfet hree", "turn left here", { delayMs: 200 });
    const accepted = await send(w.a, "turn lfet hree");

    // Accepting it asks for a spell-check, due 250 ms before the partner's copy.
    const pending = await rowOf(accepted.messageId);
    const partner = await copyTo(accepted.messageId, w.b);
    expect(pending).toMatchObject({ mediator: "spell", kind: "spell-check", status: "pending" });
    expect(pending.dueBy?.getTime()).toBe(partner.ruleAt.getTime() - 250);
    expect((await jobFor(accepted.messageId)).seatId).toBe(w.a);

    await spell(accepted.messageId);

    const row = await rowOf(accepted.messageId);
    expect(row).toMatchObject({ status: "applied", proposed: "turn left here" });
    expect(row.callId).not.toBeNull();
    expect(row.checks?.every((check) => check.passed)).toBe(true);
    const corrected = await releaseOf(accepted.messageId, w.b);
    expect(corrected.text).toBe("turn left here");
    expect((corrected.steps as DeliveryStep[]).at(-1)).toEqual(step("applied"));
    const own = await copyTo(accepted.messageId, w.a);
    expect(own).toMatchObject({ text: "turn lfet hree", steps: [] });

    // Logged once, by its status and time, never the words.
    const done = await doneEvents(accepted.messageId);
    expect(done).toHaveLength(1);
    expect(done[0]?.payload).toMatchObject({ mediator: "spell", status: "applied" });
    expect(JSON.stringify(done.map((e) => e.payload))).not.toMatch(/lfet|left/);

    // The model was told what to do, and shown only the message.
    const asked = model.requests.at(-1)?.body as { system: unknown; messages: unknown[] };
    expect(JSON.stringify(asked.system)).toContain("spelling");
    expect(asked.messages).toHaveLength(1);
  });

  test("the partner's copy keeps the typed spacing, and the row keeps what the model said", async () => {
    const w = await pair();
    const typed = "turn  lfet\nhree ";
    corrects(typed, "turn left here");
    const accepted = await send(w.a, typed);
    await spell(accepted.messageId);

    expect(await rowOf(accepted.messageId)).toMatchObject({
      status: "applied",
      proposed: "turn left here",
    });
    expect((await releaseOf(accepted.messageId, w.b)).text).toBe("turn  left\nhere ");
  });

  test("a correction the same as what was typed changes nothing, and says so", async () => {
    const w = await pair();
    const accepted = await send(w.a, "go north now");
    await spell(accepted.messageId);
    expect((await rowOf(accepted.messageId)).status).toBe("unchanged");
    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe("go north now");
    expect((copy.steps as DeliveryStep[]).at(-1)).toEqual(step("unchanged"));
  });

  test("a correction that adds a word is rejected, with the check it failed, and the partner sees what was typed", async () => {
    const w = await pair();
    corrects("go past teh barn", "go right past the barn");
    const accepted = await send(w.a, "go past teh barn");
    await spell(accepted.messageId);

    const row = await rowOf(accepted.messageId);
    expect(row.status).toBe("rejected");
    expect(row.proposed).toBe("go right past the barn");
    expect(row.checks?.[0]).toMatchObject({ check: "same-words-same-order", passed: false });
    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe("go past teh barn");
    expect((copy.steps as DeliveryStep[]).at(-1)).toEqual(step("rejected"));
  });

  test("a correction near a landmark is rejected by protect", async () => {
    const w = await pair({ landmarks: ["Fox Den", "Old Mill"] });
    corrects("turn at the mil", "turn at the mill");
    const accepted = await send(w.a, "turn at the mil");
    await spell(accepted.messageId);

    const row = await rowOf(accepted.messageId);
    expect(row.status).toBe("rejected");
    const protect = row.checks?.find((check) => check.check === "protect");
    expect(protect).toMatchObject({ passed: false });
    expect(protect?.detail).toContain("Mill");
    expect((await releaseOf(accepted.messageId, w.b)).text).toBe("turn at the mil");
  });

  test("an answer that comes after the spell-check's time is up is dropped, and the message goes as typed, on time", async () => {
    const w = await pair();
    corrects("turn lfet hree", "turn left here", { delayMs: 1500 });
    const accepted = await send(w.a, "turn lfet hree");
    await spell(accepted.messageId);

    const row = await rowOf(accepted.messageId);
    expect(row.status).toBe("late");
    expect(row.proposed).toBeNull();
    const [call] = await t.db
      .select()
      .from(modelCalls)
      .where(eq(modelCalls.id, row.callId ?? ""));
    expect(call?.status).toBe("late");

    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe("turn lfet hree");
    expect((copy.steps as DeliveryStep[]).filter((s) => s.kind === "spell-check")).toEqual([
      step("late"),
    ]);
    const lateBy = (copy.releasedAt?.getTime() ?? 0) - copy.deliverAt.getTime();
    expect(lateBy).toBeGreaterThanOrEqual(0);
    expect(lateBy).toBeLessThanOrEqual(200);

    // Long after the model would have answered, nothing has changed.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await copyTo(accepted.messageId, w.b)).toEqual(copy);
    expect((await rowOf(accepted.messageId)).status).toBe("late");
  });

  test("a failure after the model answered settles it failed, with its call, and the message goes as typed, on time", async () => {
    const w = await pair();
    const typed = "turn lfet hree";
    corrects(typed, "turn left here");
    const accepted = await send(w.a, typed);

    // Unexpected data: the round the message was sent in loses its map in the cached place, so
    // working out its landmarks throws, after the model has answered.
    const place = await placeOf(t.db, w.a);
    const [sent] = await t.db
      .select({ stageKey: messages.stageKey })
      .from(messages)
      .where(eq(messages.id, accepted.messageId));
    const stage = place.study.flow.find((s) => s.key === sent?.stageKey) as { map?: string };
    const map = stage.map;
    if (map === undefined) throw new Error("the round has no map");
    delete stage.map;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await spell(accepted.messageId);
    } finally {
      stage.map = map;
      errors.mockRestore();
    }

    const row = await rowOf(accepted.messageId);
    expect(row.status).toBe("failed");
    expect(row.callId).not.toBeNull();
    const [call] = await t.db
      .select()
      .from(modelCalls)
      .where(eq(modelCalls.id, row.callId ?? ""));
    expect(call?.status).toBe("ok");
    // Only the kind of error is logged, never the words.
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/lfet|left/);

    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe(typed);
    expect((copy.steps as DeliveryStep[]).filter((s) => s.kind === "spell-check")).toEqual([
      step("failed"),
    ]);
    const lateBy = (copy.releasedAt?.getTime() ?? 0) - copy.deliverAt.getTime();
    expect(lateBy).toBeGreaterThanOrEqual(0);
    expect(lateBy).toBeLessThanOrEqual(200);
    expect(await doneEvents(accepted.messageId)).toHaveLength(1);
  });

  test("a spell-check whose message comes due first is settled late by the release, and its job then does nothing", async () => {
    const w = await pair();
    corrects("turn lfet hree", "turn left here");
    const accepted = await send(w.a, "turn lfet hree");

    // No job runs before the partner's copy is due.
    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe("turn lfet hree");
    expect((copy.steps as DeliveryStep[]).at(-1)).toEqual(step("late"));
    expect((await rowOf(accepted.messageId)).status).toBe("late");
    expect(await doneEvents(accepted.messageId)).toHaveLength(1);

    // The job, when it comes, neither asks the model nor changes anything.
    const asked = model.requests.length;
    await spell(accepted.messageId);
    expect(model.requests.length).toBe(asked);
    expect(await copyTo(accepted.messageId, w.b)).toEqual(copy);
    expect(await doneEvents(accepted.messageId)).toHaveLength(1);
  });

  test("a job that starts after the spell-check's time is up settles it late without asking the model", async () => {
    const w = await pair();
    const accepted = await send(w.a, "turn lfet hree");
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS - 150));
    const asked = model.requests.length;
    await spell(accepted.messageId);
    expect(model.requests.length).toBe(asked);
    expect((await rowOf(accepted.messageId)).status).toBe("late");
    expect((await releaseOf(accepted.messageId, w.b)).text).toBe("turn lfet hree");
  });

  test.each([
    { what: "the model fails", answer: { text: "", status: 500 }, status: "failed" },
    { what: "the model refuses", answer: { text: "", stop: "refusal" }, status: "failed" },
    { what: "the answer isn't JSON", answer: { text: "turn left here" }, status: "failed" },
  ])("when $what, the message goes as typed, marked $status", async ({ answer, status }) => {
    const w = await pair();
    answers.set("turn lfet hree", answer);
    const accepted = await send(w.a, "turn lfet hree");
    await spell(accepted.messageId);

    const row = await rowOf(accepted.messageId);
    expect(row.status).toBe(status);
    expect(row.callId).not.toBeNull();
    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe("turn lfet hree");
    expect((copy.steps as DeliveryStep[]).at(-1)).toEqual(step(status));
  });

  test("a study over its spending limit sends messages as typed, marked over-budget", async () => {
    const w = await pair({ limitUsd: 0.01 });
    await t.db.insert(modelCalls).values({
      purpose: "spell",
      studyId: w.studyId,
      provider: "anthropic",
      modelAsked: "claude-haiku-5-5",
      settings: {},
      input: {},
      status: "ok",
      ms: 1,
      costUsd: "1.000000",
    });
    corrects("turn lfet hree", "turn left here");
    const asked = model.requests.length;
    const accepted = await send(w.a, "turn lfet hree");
    await spell(accepted.messageId);

    expect(model.requests.length).toBe(asked);
    expect((await rowOf(accepted.messageId)).status).toBe("over-budget");
    const copy = await releaseOf(accepted.messageId, w.b);
    expect(copy.text).toBe("turn lfet hree");
    expect((copy.steps as DeliveryStep[]).at(-1)).toEqual(step("over-budget"));
  });

  test("a study without a spell-check makes no rows and no jobs", async () => {
    const w = await pair({ spell: false });
    const accepted = await send(w.a, "turn lfet hree");
    expect(
      await t.db.select().from(mediations).where(eq(mediations.messageId, accepted.messageId)),
    ).toEqual([]);
    expect(
      await t.db.select().from(modelJobs).where(eq(modelJobs.messageId, accepted.messageId)),
    ).toEqual([]);
    expect((await copyTo(accepted.messageId, w.b)).steps).toEqual([
      { kind: "delay", rule: { kind: "fixed", ms: DELAY_MS }, ms: DELAY_MS },
    ]);
  });

  test("a burst of five messages: each gets its own spell-check and its own text, in order", async () => {
    const w = await pair();
    const typed = ["turn lfet", "go noth", "past teh tree", "then rihgt", "stop thier"];
    const fixed = ["turn left", "go north", "past the tree", "then right", "stop their"];
    // Answers come back in the opposite order to the messages.
    for (const [at, text] of typed.entries()) {
      corrects(text, fixed[at] ?? "", { delayMs: 400 - at * 80 });
    }

    const sent = [];
    for (const text of typed) sent.push(await send(w.a, text));
    await Promise.all(sent.map((accepted) => spell(accepted.messageId)));

    for (const accepted of sent) expect((await rowOf(accepted.messageId)).status).toBe("applied");
    const released = [];
    for (const accepted of sent) released.push(await releaseOf(accepted.messageId, w.b));
    expect(released.map((copy) => copy.text)).toEqual(fixed);
    const seqs = released.map((copy) => copy.seq ?? 0);
    expect(seqs).toEqual(seqs.toSorted((x, y) => x - y));
    const own = await Promise.all(sent.map((accepted) => copyTo(accepted.messageId, w.a)));
    expect(own.map((copy) => copy.text)).toEqual(typed);
  });

  /**
   * The model answers within 50 ms either side of the spell-check's time running out, and the
   * partner's copy is due at that same moment, so the job and a release race to settle it. Who
   * wins varies; what's checked is that exactly one did, and the copy matches.
   */
  test("when the answer and the due time come together, exactly one of them settles it", async () => {
    const w: Pair = await pair();
    const seen = new Map<string, string>();
    const outcomes: string[] = [];
    for (let run = 0; run < 20; run++) {
      const typed = `turn lfet hree ${run}`;
      const accepted = await send(w.a, typed);
      const row = await rowOf(accepted.messageId);
      // The partner's copy comes due when the spell-check's time is up.
      await t.db
        .update(deliveries)
        .set({ deliverAt: row.dueBy ?? new Date() })
        .where(and(eq(deliveries.messageId, accepted.messageId), eq(deliveries.toSeatId, w.b)));
      const [left] = await t.db.execute<{ ms: number }>(
        sql`select extract(epoch from (${row.dueBy?.toISOString()}::timestamptz - clock_timestamp())) * 1000 as ms`,
      );
      const budget = Number(left?.ms ?? 0);
      corrects(typed, `turn left here ${run}`, {
        delayMs: Math.max(0, Math.round(budget - 50 + ((run * 37) % 100))),
      });

      const job = spell(accepted.messageId);
      // Released as the sweep would, with what each copy was released as.
      let out = false;
      while (!out) {
        await releaseDue(t.db, async (tx, released) => {
          for (const r of released) {
            const [copy] = await tx
              .select({ text: deliveries.text })
              .from(deliveries)
              .where(eq(deliveries.id, r.deliveryId));
            seen.set(r.deliveryId, copy?.text ?? "");
          }
        });
        out = (await copyTo(accepted.messageId, w.b)).releasedAt !== null;
        if (!out) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await job;

      const settled = await rowOf(accepted.messageId);
      expect(["applied", "late"]).toContain(settled.status);
      outcomes.push(settled.status);
      const copy = await copyTo(accepted.messageId, w.b);
      expect(copy.text).toBe(settled.status === "applied" ? `turn left here ${run}` : typed);
      // Never changed after it was released.
      expect(seen.get(copy.id)).toBe(copy.text);
      expect((copy.steps as DeliveryStep[]).filter((s) => s.kind === "spell-check")).toEqual([
        step(settled.status),
      ]);
      expect(await doneEvents(accepted.messageId)).toHaveLength(1);
      expect((await copyTo(accepted.messageId, w.a)).text).toBe(typed);
    }
    console.info(`The race: ${outcomes.join(", ")}`);
  }, 60_000);

  test("a seat whose suggestions can't be worked out is skipped, and the release still happens", async () => {
    const w = await pair({ suggest: true, spell: false });
    const accepted = await send(w.b, "lunch first?");
    // Unexpected data: a's world has a cell the study doesn't know, so its round has no state.
    const place = await placeOf(t.db, w.a);
    const cell = place.cell;
    place.cell = { key: "gone", levels: { cell: "gone" } };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS + 50));
      await releaseDue(t.db, askForSuggestions);
    } finally {
      place.cell = cell;
      errors.mockRestore();
    }
    expect((await copyTo(accepted.messageId, w.a)).releasedAt).not.toBeNull();
    expect(await t.db.select().from(modelJobs).where(eq(modelJobs.seatId, w.a))).toEqual([]);
  });
});

/** The same, through running servers: a job loop takes the spell job, and the sweep releases. */
describe("through the server", () => {
  let t: TestDb;
  let one: { url: string; close(): Promise<void> };
  let two: { url: string; close(): Promise<void> };
  const open: TestClient[] = [];

  async function startCopy() {
    const server = await startServer({
      port: 0,
      databaseUrl: t.url,
      sweepMs: 100,
      models: { anthropic: anthropicProvider({ apiKey: "test-key", baseUrl: model.url }) },
    });
    return { url: `http://127.0.0.1:${server.port}`, close: server.close };
  }

  beforeAll(async () => {
    t = await withTestDb();
    one = await startCopy();
    two = await startCopy();
  });
  afterEach(() => {
    for (const client of open.splice(0)) client.close();
  });
  afterAll(async () => {
    await one.close();
    await two.close();
    await t.close();
  });

  /** The map-task example in its practice round, with a short delay, and these landmarks. */
  async function mapWorld(landmarks: string[]) {
    const loaded = await loadStudy(path.join(examples, "map-task"));
    if (!loaded.ok) throw new Error(loaded.problems.join(" "));
    const study: StudyDefinition = structuredClone(loaded.study);
    study.name = `map-task-${randomUUID()}`;
    study.delay = { kind: "fixed", ms: DELAY_MS };
    study.flow = study.flow.filter(
      (stage) =>
        !["telling", "check", "questions", "score"].includes(stage.step) &&
        !["partner", "privacy"].includes(stage.key),
    );
    // The questions the study's ending and replacement name are gone, so those settings go too.
    study.dropout.others = "end";
    delete study.reports;
    delete study.replace;
    delete study.bonuses;
    for (const factor of study.design?.factors ?? []) {
      for (const level of factor.levels) delete level.complete;
    }
    const practice = study.tasks.map?.sets.practice;
    if (!practice) throw new Error("expected the practice map");
    const marks = landmarks.map((name, at) => ({ name, at: [0.2 + at * 0.1, 0.5] as const }));
    practice.giver.landmarks = marks.map((mark) => ({ ...mark, at: [...mark.at] }));
    practice.follower.landmarks = marks.map((mark) => ({ ...mark, at: [...mark.at] }));
    const checked = parseStudy(study);
    if (!checked.ok) throw new Error(checked.problems.join(" "));
    const version = await importStudy(t.db, checked.study, await testTeam(t.db));
    const made = await createWorld(t.db, version.versionId, { cell: { key: "a-1", levels: {} } });
    const link = (key: string) => made.seats.find((seat) => seat.key === key)?.token ?? "";
    const a = await connect(one.url, link("a"));
    const b = await connect(two.url, link("b"));
    open.push(a, b);
    for (const client of [a, b]) {
      await client.waitForStage("consent", 5000);
      client.continueFrom("consent");
    }
    for (const client of [a, b]) await client.waitForStage("round-0", 5000);
    return { a, b };
  }

  const shownTo = (client: TestClient, messageId: string) =>
    vi.waitFor(
      () => {
        const found = client.items.find((item) => item.delivery.messageId === messageId);
        if (!found) throw new Error("not yet");
        return found.delivery.text;
      },
      { timeout: 5000 },
    );

  const statusOf = async (messageId: string) => {
    const [row] = await t.db.select().from(mediations).where(eq(mediations.messageId, messageId));
    return row?.status;
  };

  test("the partner is shown the correction, and the sender what they typed", async () => {
    const w = await mapWorld(["Fox Den", "Old Mill"]);
    corrects("turn lfet hree", "turn left here", { delayMs: 200 });
    const { messageId } = await w.a.send("turn lfet hree");
    expect(await shownTo(w.b, messageId)).toBe("turn left here");
    expect(await shownTo(w.a, messageId)).toBe("turn lfet hree");
    expect(await statusOf(messageId)).toBe("applied");
  });

  test("in a round whose maps have Old Mill, mil corrected to mill is rejected", async () => {
    const w = await mapWorld(["Fox Den", "Old Mill"]);
    corrects("turn at the mil", "turn at the mill");
    const { messageId } = await w.a.send("turn at the mil");
    expect(await shownTo(w.b, messageId)).toBe("turn at the mil");
    expect(await statusOf(messageId)).toBe("rejected");
  });
});
