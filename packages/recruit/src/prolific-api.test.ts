import { PROBLEM_MAX } from "@eutropia/core";
import { expect, test } from "vitest";
import {
  BONUSES_PER_REQUEST,
  createProlificClient,
  PROLIFIC_API_URL,
  ProlificError,
} from "./prolific-api.ts";
import { standInProlificApi } from "./testing.ts";

const TOKEN = "tok-SECRET-1234567890";

function setUp() {
  const api = standInProlificApi({ token: TOKEN });
  const client = createProlificClient({ token: TOKEN, fetch: api.fetch });
  return { api, client };
}

const bonuses = [
  { submissionId: "sub1", cents: 30 },
  { submissionId: "sub2", cents: 20 },
];

/** Every error the tests below see, to search for the token at the end. */
const seen: unknown[] = [];
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    seen.push(error);
    return error;
  }
  throw new Error("It should have failed.");
}

test("a setup sends the study and the CSV, with dollars to two places", async () => {
  const { api, client } = setUp();
  const setup = await client.setUpBonus("study1", bonuses);
  const recorded = api.bonuses.get(setup.id);
  expect(recorded?.studyId).toBe("study1");
  expect(recorded?.lines).toEqual(bonuses);
  expect(recorded?.paid).toBe(0);
  expect(api.csvs.get(setup.id)).toBe("sub1,0.30\nsub2,0.20");
});

test("a setup reports what it will cost, in cents", async () => {
  const { client } = setUp();
  expect(await client.setUpBonus("study1", bonuses)).toEqual({
    id: expect.any(String),
    amountCents: 50,
    feesCents: 10,
    vatCents: 0,
    totalCents: 60,
  });
});

test("an empty setup, or one over Prolific's limit, is refused before any call", async () => {
  const { api, client } = setUp();
  await failure(() => client.setUpBonus("study1", []));
  const many = Array.from({ length: BONUSES_PER_REQUEST + 1 }, (_, i) => ({
    submissionId: `s${i}`,
    cents: 1,
  }));
  await failure(() => client.setUpBonus("study1", many));
  expect(api.bonuses.size).toBe(0);
  // Exactly the limit is allowed.
  await client.setUpBonus("study1", many.slice(0, BONUSES_PER_REQUEST));
  expect(api.bonuses.size).toBe(1);
});

test("a payment posts to that bonus's pay URL, and is counted", async () => {
  const { api, client } = setUp();
  const { id } = await client.setUpBonus("study1", bonuses);
  await client.payBonus(id);
  expect(api.bonuses.get(id)?.paid).toBe(1);
  expect(api.requests.at(-1)).toMatchObject({
    method: "POST",
    path: `/api/v1/bulk-bonus-payments/${id}/pay/`,
  });
});

test("paying a bonus Prolific doesn't know is a 404 ProlificError", async () => {
  const { client } = setUp();
  const error = await failure(() => client.payBonus("nope"));
  expect(error).toBeInstanceOf(ProlificError);
  expect((error as ProlificError).status).toBe(404);
});

test("a wrong token is a 401 ProlificError, and does nothing", async () => {
  const { api } = setUp();
  const client = createProlificClient({ token: "wrong-token-xyz", fetch: api.fetch });
  const error = await failure(() => client.setUpBonus("study1", bonuses));
  expect(error).toBeInstanceOf(ProlificError);
  expect((error as ProlificError).status).toBe(401);
  expect(api.bonuses.size).toBe(0);
});

test("failNext makes the next call fail with that status, then calls work again", async () => {
  for (const status of [400, 401, 500] as const) {
    const { api, client } = setUp();
    api.failNext(status);
    const error = await failure(() => client.setUpBonus("study1", bonuses));
    expect(error).toBeInstanceOf(ProlificError);
    expect((error as ProlificError).status).toBe(status);
    expect(api.bonuses.size).toBe(0);
    await client.setUpBonus("study1", bonuses);
    expect(api.bonuses.size).toBe(1);
  }
});

test("a network failure is a plain Error, not a ProlificError", async () => {
  const { api, client } = setUp();
  const { id } = await client.setUpBonus("study1", bonuses);
  api.failNext("network");
  const error = await failure(() => client.payBonus(id));
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(ProlificError);
  expect(api.bonuses.get(id)?.paid).toBe(0);
});

test("a network failure whose own message holds the token doesn't pass it on", async () => {
  const client = createProlificClient({
    token: TOKEN,
    fetch: async () => {
      throw new Error(`connect failed, sent Token ${TOKEN}`);
    },
  });
  const error = await failure(() => client.payBonus("b-1"));
  expect(String((error as Error).message)).not.toContain(TOKEN);
});

test("the token goes in the authorization header, and the default address is Prolific's", async () => {
  let seenUrl = "";
  let seenAuthorization: string | null = null;
  const client = createProlificClient({
    token: TOKEN,
    fetch: async (input, init) => {
      seenUrl = String(input);
      seenAuthorization = new Headers(init?.headers).get("authorization");
      return new Response("Scheduled.", { status: 202 });
    },
  });
  await client.payBonus("b-1");
  expect(PROLIFIC_API_URL).toBe("https://api.prolific.com");
  expect(seenUrl).toBe("https://api.prolific.com/api/v1/bulk-bonus-payments/b-1/pay/");
  expect(seenAuthorization).toBe(`Token ${TOKEN}`);
});

test("an error body that echoes the token, at length, is censored and capped", async () => {
  const client = createProlificClient({
    token: TOKEN,
    fetch: async () =>
      new Response(
        JSON.stringify({ error: { detail: `Bad token ${TOKEN}. ${"x".repeat(2000)}` } }),
        { status: 403 },
      ),
  });
  const error = (await failure(() => client.payBonus("b-1"))) as ProlificError;
  expect(error.status).toBe(403);
  expect(error.message).toContain("[token]");
  expect(error.message).not.toContain(TOKEN);
  expect(error.message.length).toBeLessThanOrEqual(PROBLEM_MAX);
});

test("a plain-text error body is used as the message", async () => {
  const client = createProlificClient({
    token: TOKEN,
    fetch: async () => new Response("Gateway trouble", { status: 502 }),
  });
  const error = (await failure(() => client.payBonus("b-1"))) as ProlificError;
  expect(error.status).toBe(502);
  expect(error.message).toBe("Gateway trouble");
});

test("an id that could change the CSV is refused, and nothing is sent", async () => {
  const { api, client } = setUp();
  for (const submissionId of ["sub1,99.00", "sub1\n", "", "sub_1", "a".repeat(65)]) {
    const error = await failure(() => client.setUpBonus("study1", [{ submissionId, cents: 30 }]));
    expect(error).not.toBeInstanceOf(ProlificError);
    expect((error as Error).message).not.toContain("99.00");
  }
  await failure(() => client.setUpBonus("study,1", bonuses));
  await failure(() => client.setUpBonus("", bonuses));
  expect(api.requests).toEqual([]);
});

test("cents that aren't a positive whole number are refused, and nothing is sent", async () => {
  const { api, client } = setUp();
  for (const cents of [0, -30, 30.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    await failure(() => client.setUpBonus("study1", [{ submissionId: "sub1", cents }]));
  }
  expect(api.requests).toEqual([]);
});

test("an answer missing a field is a failed setup, not zeros", async () => {
  const answers: object[] = [
    { amount: 50, fees: 10, vat: 0, total_amount: 60 },
    { id: "b-1", fees: 10, vat: 0, total_amount: 60 },
    { id: "b-1", amount: 50, vat: 0, total_amount: 60 },
    { id: "b-1", amount: 50, fees: 10, total_amount: 60 },
    { id: "b-1", amount: 50, fees: 10, vat: 0 },
    { id: "b-1", amount: 50.5, fees: 10, vat: 0, total_amount: 60 },
    { id: "b-1", amount: -1, fees: 10, vat: 0, total_amount: 60 },
  ];
  for (const answer of answers) {
    const client = createProlificClient({
      token: TOKEN,
      fetch: async () => new Response(JSON.stringify(answer), { status: 201 }),
    });
    const error = (await failure(() => client.setUpBonus("study1", bonuses))) as ProlificError;
    expect(error).toBeInstanceOf(ProlificError);
    expect(error.status).toBe(502);
    expect(error.message).toContain("Prolific's answer was missing");
  }
});

test("an HTML or long plain-text error body isn't used as the message", async () => {
  for (const text of ["<html><body>Bad gateway</body></html>", "x".repeat(201)]) {
    const client = createProlificClient({
      token: TOKEN,
      fetch: async () => new Response(text, { status: 502 }),
    });
    const error = (await failure(() => client.payBonus("b-1"))) as ProlificError;
    expect(error.message).toBe("Prolific answered with an error (502).");
  }
});

test("a body that can't be read is a plain Error with no cause and no token", async () => {
  const client = createProlificClient({
    token: TOKEN,
    fetch: async () =>
      ({
        ok: true,
        status: 200,
        text: async () => {
          throw new Error(`socket reset, Token ${TOKEN}`);
        },
      }) as unknown as Response,
  });
  const error = (await failure(() => client.payBonus("b-1"))) as Error;
  expect(error).not.toBeInstanceOf(ProlificError);
  expect(error.cause).toBeUndefined();
  expect(error.message).not.toContain(TOKEN);
});

test("no error these tests produced holds the token", () => {
  expect(seen.length).toBeGreaterThan(5);
  for (const error of seen) {
    const text = `${String((error as Error).message)} ${String((error as Error).stack)}`;
    expect(text).not.toContain(TOKEN);
  }
});
