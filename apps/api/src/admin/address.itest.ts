import { setUpTeam } from "@eutropia/accounts";
import { type TestDb, withTestDb } from "@eutropia/db/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer } from "../server.ts";

// Behind CloudFront every request comes from CloudFront. The sign-in limit has to count the
// visitor CloudFront saw, or ten wrong tries from anyone would lock a known account out.

let t: TestDb;
let behind: { url: string; close(): Promise<void> };
let direct: { url: string; close(): Promise<void> };

async function startCopy(behindCloudFront: boolean) {
  const server = await startServer({
    port: 0,
    databaseUrl: t.url,
    behindCloudFront,
    secureCookies: false,
  });
  return { url: `http://127.0.0.1:${server.port}`, close: server.close };
}

beforeAll(async () => {
  t = await withTestDb();
  await setUpTeam(t.db, { teamName: "Lab", slug: "lab", email: "ada@example.org", name: "Ada" });
  behind = await startCopy(true);
  direct = await startCopy(false);
});
afterAll(async () => {
  await behind.close();
  await direct.close();
  await t.close();
});

function tryAs(
  server: { url: string },
  viewer: string,
  email: string,
  more: Record<string, string> = {},
) {
  return fetch(`${server.url}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "cloudfront-viewer-address": viewer, ...more },
    body: JSON.stringify({ email, password: "wrong" }),
  }).then((response) => response.status);
}

test("behind CloudFront, each visitor gets their own tries", async () => {
  for (let i = 0; i < 10; i++)
    expect(await tryAs(behind, "198.51.100.1:5000", "one@example.org")).toBe(401);
  expect(await tryAs(behind, "198.51.100.1:5000", "one@example.org")).toBe(429);
  // Someone else, at another address, isn't locked out of the same account.
  expect(await tryAs(behind, "203.0.113.9:6000", "one@example.org")).toBe(401);
});

test("a made-up forwarded address changes nothing", async () => {
  for (let i = 0; i < 10; i++) {
    const status = await tryAs(behind, "198.51.100.2:5000", "two@example.org", {
      "x-forwarded-for": `192.0.2.${i}`,
    });
    expect(status).toBe(401);
  }
  expect(
    await tryAs(behind, "198.51.100.2:5000", "two@example.org", {
      "x-forwarded-for": "192.0.2.99",
    }),
  ).toBe(429);
});

test("not behind CloudFront, the header is ignored and the connection counts", async () => {
  for (let i = 0; i < 10; i++) {
    expect(await tryAs(direct, `198.51.100.${i}:5000`, "three@example.org")).toBe(401);
  }
  expect(await tryAs(direct, "198.51.100.200:5000", "three@example.org")).toBe(429);
});
