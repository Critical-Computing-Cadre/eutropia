import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { standInPanel, standInProlific } from "./testing.ts";

const prolific = standInProlific();
const server = createServer(prolific.handle);
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

test("starting sends the browser to the study with Prolific's three ids added", async () => {
  const to = "http://localhost:8190/?study=abc123";
  const response = await fetch(`${base}/start?to=${encodeURIComponent(to)}&pid=p%201`, {
    redirect: "manual",
  });
  expect(response.status).toBe(302);
  const sent = new URL(response.headers.get("location") ?? "");
  expect(`${sent.origin}${sent.pathname}`).toBe("http://localhost:8190/");
  expect(sent.searchParams.get("study")).toBe("abc123");
  expect(sent.searchParams.get("PROLIFIC_PID")).toBe("p 1");
  expect(sent.searchParams.get("STUDY_ID")).toBe("standinstudy");
  // Letters and digits only, so the bonus client takes them.
  expect(sent.searchParams.get("SESSION_ID")).toMatch(/^standin[0-9a-f]{32}$/);
  // It remembers who this browser is, as Prolific does by being signed in.
  expect(response.headers.get("set-cookie")).toContain("stand_in_pid=p%201");
});

test("a start with no study to go to, or nobody to be, is refused", async () => {
  expect((await fetch(`${base}/start?pid=p1`, { redirect: "manual" })).status).toBe(400);
  expect(
    (await fetch(`${base}/start?to=http%3A%2F%2Fx.test%2F`, { redirect: "manual" })).status,
  ).toBe(400);
});

test("coming back with a code records it against whoever the browser is", async () => {
  const done = await fetch(`${base}/submissions/complete?cc=ABC234`, {
    headers: { cookie: "stand_in_pid=p%201" },
  });
  expect(done.status).toBe(200);
  const page = await done.text();
  expect(page).toContain("Recorded");
  expect(page).toContain("ABC234");
  expect(page).toContain('data-testid="recorded-pid">p 1<');
  const unknown = await fetch(`${base}/submissions/complete?cc=XYZ789`);
  expect(unknown.status).toBe(200);
  expect(prolific.completions).toEqual([
    { pid: "p 1", code: "ABC234" },
    { pid: null, code: "XYZ789" },
  ]);
});

test("a code is never written into the page as markup", async () => {
  const done = await fetch(`${base}/submissions/complete?cc=${encodeURIComponent("<b>x</b>")}`);
  expect(await done.text()).not.toContain("<b>x</b>");
  expect((await fetch(`${base}/submissions/complete`)).status).toBe(400);
  expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
});

test("the bonus stand-in, served over HTTP, answers as the in-process one does", async () => {
  const { serveStandInProlificApi } = await import("./testing.ts");
  const { createProlificClient, ProlificError } = await import("./prolific-api.ts");
  const served = await serveStandInProlificApi({ token: "t-1" });
  try {
    const client = createProlificClient({ token: "t-1", apiUrl: served.url });
    const { id } = await client.setUpBonus("study1", [{ submissionId: "sub1", cents: 30 }]);
    await client.payBonus(id);
    expect(served.api.bonuses.get(id)).toEqual({
      studyId: "study1",
      lines: [{ submissionId: "sub1", cents: 30 }],
      paid: 1,
    });
    const wrong = createProlificClient({ token: "nope", apiUrl: served.url });
    await expect(wrong.payBonus(id)).rejects.toBeInstanceOf(ProlificError);
    served.api.failNext("network");
    await expect(client.payBonus(id)).rejects.not.toBeInstanceOf(ProlificError);
    expect(served.api.bonuses.get(id)?.paid).toBe(1);
  } finally {
    await served.close();
  }
});

test("the served stand-in lists its bonuses, for a test in another process, without the token", async () => {
  const { serveStandInProlificApi } = await import("./testing.ts");
  const { createProlificClient } = await import("./prolific-api.ts");
  const served = await serveStandInProlificApi({ token: "t-2" });
  try {
    const client = createProlificClient({ token: "t-2", apiUrl: served.url });
    const { id } = await client.setUpBonus("study1", [
      { submissionId: "sub1", cents: 30 },
      { submissionId: "sub2", cents: 20 },
    ]);
    await client.payBonus(id);
    const listed = await fetch(`${served.url}/stand-in/bonuses`);
    expect(listed.status).toBe(200);
    const text = await listed.text();
    expect(text).not.toContain("t-2");
    expect(JSON.parse(text)).toEqual([
      {
        id,
        studyId: "study1",
        lines: [
          { submissionId: "sub1", cents: 30 },
          { submissionId: "sub2", cents: 20 },
        ],
        paid: 1,
      },
    ]);
    // The list isn't part of Prolific's API: the in-process stand-in doesn't have it.
    expect(served.api.requests.some((request) => request.path.includes("stand-in"))).toBe(false);
  } finally {
    await served.close();
  }
});

describe("the stand-in panel", () => {
  const panel = standInPanel();
  const panelServer = createServer(panel.handle);
  let at: string;
  beforeAll(async () => {
    await new Promise<void>((resolve) => panelServer.listen(0, resolve));
    at = `http://127.0.0.1:${(panelServer.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    panelServer.close();
  });

  test("starting sends the browser to the study with id= set", async () => {
    const to = "http://localhost:8190/?study=abc123";
    const response = await fetch(`${at}/start?to=${encodeURIComponent(to)}&id=a%26b`, {
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    const sent = new URL(response.headers.get("location") ?? "");
    expect(sent.searchParams.get("study")).toBe("abc123");
    expect(sent.searchParams.get("id")).toBe("a&b");
  });

  test("a start with no study to go to, or no id, is refused", async () => {
    expect((await fetch(`${at}/start?id=p1`, { redirect: "manual" })).status).toBe(400);
    expect(
      (await fetch(`${at}/start?to=http%3A%2F%2Fx.test%2F`, { redirect: "manual" })).status,
    ).toBe(400);
  });

  test("a return link is recorded, and the page says which one, as text", async () => {
    const response = await fetch(`${at}/return/complete?uid=%3Cb%3E`);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('data-testid="returned"');
    expect(page).toContain("/return/complete?uid=%3Cb%3E");
    expect(page).not.toContain("<b>");
    expect(panel.returns).toEqual(["/return/complete?uid=%3Cb%3E"]);
  });
});
