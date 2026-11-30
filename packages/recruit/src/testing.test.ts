import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { standInProlific } from "./testing.ts";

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
  expect(sent.searchParams.get("STUDY_ID")).toMatch(/^stand-in-study/);
  expect(sent.searchParams.get("SESSION_ID")).toMatch(/^stand-in-session-/);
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
