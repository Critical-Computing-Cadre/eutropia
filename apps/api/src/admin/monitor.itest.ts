import { addResearcherToTeam, setUpTeam } from "@eutropia/accounts";
import {
  channels,
  createWorld,
  importStudy,
  launches,
  launchStudy,
  mediations,
  messages,
  participants,
  replacements,
  reports,
  rounds,
  seats,
} from "@eutropia/db";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { eq, isNotNull } from "drizzle-orm";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "../server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "../test-client.ts";
import { monitor } from "./monitor.ts";

let t: TestDb;
let url: string;
let close: () => Promise<void>;
const open: TestClient[] = [];
const cookies: Record<string, string> = {};
let labLaunch: { launchId: string; code: string };
let otherLaunch: { launchId: string };

async function signIn(email: string, password: string | null): Promise<string> {
  const response = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function launchFor(teamId: string, name: string) {
  const checked = parseStudy({
    name,
    title: `The ${name} study`,
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    flow: [
      { key: "lobby", step: "lobby" },
      { key: "chat", step: "activity", channel: "main", seconds: 600, start: "together" },
      { key: "done", step: "end", blocks: [] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, teamId);
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");
  return launch;
}

async function arrive(code: string, pid: string) {
  const entered = await enterByStudy(url, code, undefined, { pid });
  const client = await connectWithSession(url, (entered.body as EnteredBody).session);
  open.push(client);
  return client;
}

beforeAll(async () => {
  t = await withTestDb();
  const server = await startServer({ port: 0, databaseUrl: t.url, secureCookies: false });
  url = `http://127.0.0.1:${server.port}`;
  close = server.close;
  const lab = await setUpTeam(t.db, {
    teamName: "Lab",
    slug: "lab",
    email: "ada@example.org",
    name: "Ada",
  });
  const editor = await addResearcherToTeam(t.db, {
    teamSlug: "lab",
    email: "eve@example.org",
    name: "Eve",
    role: "editor",
  });
  const viewer = await addResearcherToTeam(t.db, {
    teamSlug: "lab",
    email: "vic@example.org",
    name: "Vic",
    role: "viewer",
  });
  const other = await setUpTeam(t.db, {
    teamName: "Other",
    slug: "other",
    email: "oz@example.org",
    name: "Oz",
  });
  if (editor.status !== "added" || viewer.status !== "added") throw new Error("expected members");
  cookies.ada = await signIn("ada@example.org", lab.password);
  cookies.eve = await signIn("eve@example.org", editor.password);
  cookies.vic = await signIn("vic@example.org", viewer.password);
  cookies.oz = await signIn("oz@example.org", other.password);

  labLaunch = await launchFor(lab.teamId, "day-out");
  otherLaunch = await launchFor(other.teamId, "secret");

  // Two people matched into a world, one waiting in the lobby, and one of the pair has left.
  await arrive(labLaunch.code, "pid-1");
  await arrive(labLaunch.code, "pid-2");
  await vi.waitFor(async () =>
    expect(await t.db.$count(participants, isNotNull(participants.seatId))).toBe(2),
  );
  await arrive(labLaunch.code, "pid-3");
  await t.db
    .update(participants)
    .set({ ending: "left", endedAt: new Date() })
    .where(eq(participants.externalId, "pid-2"));
  const [reporter] = await t.db
    .select()
    .from(participants)
    .where(eq(participants.externalId, "pid-1"));
  await t.db.insert(reports).values({
    participantId: reporter?.id ?? "",
    launchId: labLaunch.launchId,
    worldId: null,
    seatId: reporter?.seatId ?? null,
    stageKey: "chat",
    text: "My partner's messages stopped arriving.",
  });
});
afterAll(async () => {
  for (const client of open) client.close();
  await close();
  await t.close();
});

const get = (path: string, who?: string) =>
  fetch(`${url}${path}`, { headers: who ? { cookie: cookies[who] ?? "" } : {} });

test("someone signed out sees nothing", async () => {
  for (const path of [
    "/admin/launches",
    `/admin/launches/${labLaunch.launchId}/monitor`,
    `/admin/launches/${labLaunch.launchId}/export`,
  ]) {
    expect((await get(path)).status, path).toBe(401);
  }
});

test("each team sees only its own launches", async () => {
  const ada = (await (await get("/admin/launches", "ada")).json()) as {
    launches: { id: string; study: string }[];
  };
  expect(ada.launches.map((launch) => launch.study)).toEqual(["day-out"]);
  const oz = (await (await get("/admin/launches", "oz")).json()) as { launches: { id: string }[] };
  expect(oz.launches.map((launch) => launch.id)).toEqual([otherLaunch.launchId]);
  expect((await get(`/admin/launches/${otherLaunch.launchId}/monitor`, "ada")).status).toBe(404);
  expect((await get(`/admin/launches/${otherLaunch.launchId}/export`, "ada")).status).toBe(404);
  expect((await get("/admin/launches/not-an-id/monitor", "ada")).status).toBe(404);
});

test("the monitor counts people by where they are, and lists worlds and reports", async () => {
  const response = await get(`/admin/launches/${labLaunch.launchId}/monitor`, "vic");
  expect(response.status).toBe(200);
  const monitor = (await response.json()) as {
    launch: { code: string; open: boolean; title: string };
    counts: { starting: number; lobby: number; inWorlds: number; done: number; ais: number };
    endings: Record<string, number>;
    spending: { spentUsd: number; limitUsd: number | null };
    worlds: {
      cell: string;
      flagged: boolean;
      seats: { key: string; prolificId: string | null; ending: string | null; ai: boolean }[];
    }[];
    reports: { prolificId: string; text: string; stage: string | null }[];
  };
  expect(monitor.launch).toMatchObject({
    code: labLaunch.code,
    open: true,
    title: "The day-out study",
  });
  expect(monitor.counts).toEqual({ starting: 0, lobby: 1, inWorlds: 1, done: 1, ais: 0 });
  expect(monitor.endings).toEqual({ left: 1 });
  expect(monitor.spending).toEqual({ spentUsd: 0, limitUsd: null });
  expect(monitor.worlds).toHaveLength(1);
  // Nobody failed a check: this study has none.
  expect(monitor.worlds[0]?.flagged).toBe(false);
  expect(monitor.worlds[0]?.seats.map((seat) => [seat.prolificId, seat.ending]).toSorted()).toEqual(
    [
      ["pid-1", null],
      ["pid-2", "left"],
    ],
  );
  expect(monitor.reports).toEqual([
    expect.objectContaining({
      prolificId: "pid-1",
      text: "My partner's messages stopped arriving.",
      stage: "chat",
    }),
  ]);
});

test("an owner or editor downloads the export as a zip; a viewer can't", async () => {
  for (const who of ["ada", "eve"]) {
    const response = await get(`/admin/launches/${labLaunch.launchId}/export`, who);
    expect(response.status, who).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toMatch(
      /attachment; filename="day-out-launch-1-.*\.zip"/,
    );
    // Streamed as it's made: its size isn't known before the first byte goes.
    expect(response.headers.get("content-length")).toBeNull();
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files)).toContain("codebook.md");
    expect(new TextDecoder().decode(files["people.csv"])).toContain("pid-3");
  }
  expect((await get(`/admin/launches/${labLaunch.launchId}/export`, "vic")).status).toBe(403);
});

test("the monitor shows the spell-check's health in each state of the channel", async () => {
  const [launch] = await t.db.select().from(launches).where(eq(launches.id, labLaunch.launchId));
  const [seat] = await t.db.select().from(seats).where(eq(seats.key, "a"));
  const [channel] = await t.db.select().from(channels);
  if (!launch || !seat || !channel) throw new Error("expected a launch with a seat and a channel");
  // Two rounds in the same world, in two states of the channel.
  for (const [stageKey, state, number] of [
    ["round-open", "open", 1],
    ["round-closed", "closed", 2],
  ] as const) {
    await t.db
      .insert(rounds)
      .values({ worldId: seat.worldId, stageKey, number, map: "m", state, roles: {} });
  }
  let n = 0;
  async function mediated(stageKey: string, status: string, kind = "spell-check") {
    const [message] = await t.db
      .insert(messages)
      .values({
        channelId: channel?.id ?? "",
        fromSeatId: seat?.id ?? "",
        clientId: `health-${n++}`,
        text: "typed",
        stageKey,
      })
      .returning();
    await t.db
      .insert(mediations)
      .values({ messageId: message?.id ?? "", mediator: "m", kind, status });
  }
  for (const status of ["applied", "applied", "applied", "late", "rejected"]) {
    await mediated("round-open", status);
  }
  await mediated("round-open", "pending");
  await mediated("round-open", "flagged", "filter");
  await mediated("round-closed", "applied");
  await mediated("round-closed", "unchanged");

  const now = await monitor(t.db, launch, "day-out");
  expect(now.spellCheck).toEqual([
    {
      state: "closed",
      applied: 1,
      unchanged: 1,
      rejected: 0,
      late: 0,
      failed: 0,
      overBudget: 0,
      badPercent: 0,
    },
    {
      state: "open",
      applied: 3,
      unchanged: 0,
      rejected: 1,
      late: 1,
      failed: 0,
      overBudget: 0,
      badPercent: 40,
    },
  ]);
});

test("the monitor shows a replaced world as replaced, and its replacement as replacing its place", async () => {
  const [launch] = await t.db.select().from(launches).where(eq(launches.id, labLaunch.launchId));
  if (!launch) throw new Error("expected the launch");
  const cell = { key: "all", levels: {} };
  const at = { launchId: launch.id, cell };
  const listed = await createWorld(t.db, launch.versionId, { ...at, position: 7 });
  // The world that took its place was itself replaced: both stand for place 7.
  const first = await createWorld(t.db, launch.versionId, {
    ...at,
    position: null,
    replacesWorldId: listed.worldId,
  });
  const second = await createWorld(t.db, launch.versionId, {
    ...at,
    position: null,
    replacesWorldId: first.worldId,
  });
  for (const [replaced, by] of [
    [listed.worldId, first.worldId],
    [first.worldId, second.worldId],
  ] as const) {
    await t.db.insert(replacements).values({
      launchId: launch.id,
      replacedWorldId: replaced,
      cellKey: "all",
      cell: {},
      takenByWorldId: by,
      takenAt: new Date(),
    });
  }

  const now = await monitor(t.db, launch, "day-out");
  const shown = new Map(now.worlds.map((world) => [world.id, world]));
  expect(shown.get(listed.worldId)).toMatchObject({ position: 7, replaced: true, replaces: null });
  expect(shown.get(first.worldId)).toMatchObject({ position: null, replaced: true, replaces: 7 });
  expect(shown.get(second.worldId)).toMatchObject({
    position: null,
    replaced: false,
    replaces: 7,
  });
  // Newest first, wherever each sits in the list.
  expect(now.worlds.slice(0, 3).map((world) => world.id)).toEqual([
    second.worldId,
    first.worldId,
    listed.worldId,
  ]);
});
