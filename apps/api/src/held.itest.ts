import { importStudy, launchStudy } from "@eutropia/db";
import { type TestDb, testTeam, withTestDb } from "@eutropia/db/testing";
import { parseStudy } from "@eutropia/study-files";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";
import {
  connectWithSession,
  type EnteredBody,
  enterByStudy,
  type TestClient,
} from "./test-client.ts";

let t: TestDb;
let server: { url: string; close(): Promise<void> };
const open: TestClient[] = [];

beforeAll(async () => {
  t = await withTestDb();
  const started = await startServer({ port: 0, databaseUrl: t.url });
  server = { url: `http://127.0.0.1:${started.port}`, close: started.close };
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});
afterAll(async () => {
  await server.close();
  await t.close();
});

const text = (words: string) => [{ kind: "paragraph", spans: [{ text: words }] }];

test("a held stage is shown with its words and nothing held yet, and Continue moves on from it", async () => {
  const checked = parseStudy({
    name: `held-${crypto.randomUUID()}`,
    title: "A study with a held stage",
    seats: [{ key: "a" }, { key: "b" }],
    channels: [{ key: "main" }],
    recruit: { from: "prolific" },
    flow: [
      { key: "back", step: "held", title: "From your partner", empty: "Nothing was held." },
      { key: "done", step: "end", blocks: text("Thank you.") },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const version = await importStudy(t.db, checked.study, await testTeam(t.db));
  const launch = await launchStudy(t.db, { ...version, by: "a test" });
  if (launch.status !== "launched") throw new Error("expected a launch");

  // Two people are matched at the door, and the first goes on to the held stage.
  const people = [];
  for (const pid of ["held-1", "held-2"]) {
    const entered = await enterByStudy(server.url, launch.code, undefined, { pid });
    const { session } = entered.body as EnteredBody;
    const connected = await connectWithSession(server.url, session);
    open.push(connected);
    people.push(connected);
  }
  const client = people[0] as TestClient;

  await vi.waitFor(() => expect(client.flow.view.kind).toBe("held"));
  expect(client.flow.view).toMatchObject({
    title: "From your partner",
    empty: "Nothing was held.",
    items: [],
  });
  client.continueFrom("back");
  await vi.waitFor(() => expect(client.flow.view.kind).toBe("end"));
});
