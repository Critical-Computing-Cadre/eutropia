import { PROLIFIC_API_URL } from "@eutropia/recruit";
import { expect, test } from "vitest";
import { prolificFromEnv } from "./prolific-env.ts";

/** A fetch that never leaves this process: it records where it was sent, and answers. */
function recorder() {
  const sent: string[] = [];
  const send = (async (input: string | URL | Request) => {
    sent.push(String(input));
    return new Response(
      JSON.stringify({ id: "b1", amount: 100, fees: 10, vat: 0, total_amount: 110 }),
      { status: 201 },
    );
  }) as typeof fetch;
  return { sent, send };
}

test("no token: no payments", () => {
  const { client, says } = prolificFromEnv({ NODE_ENV: "production" });
  expect(client).toBeNull();
  expect(says).toBe("Prolific payments: off");
});

test("a token outside production, with no address, pays nothing", () => {
  for (const NODE_ENV of ["development", "test", undefined]) {
    const { client, says } = prolificFromEnv({ PROLIFIC_TOKEN: "t", NODE_ENV });
    expect(client).toBeNull();
    expect(says).toBe(
      "Prolific payments: off (only in production, or with PROLIFIC_API_URL for a stand-in)",
    );
  }
});

test("a token with an address pays there, in any environment", async () => {
  const { sent, send } = recorder();
  const { client, says } = prolificFromEnv(
    { PROLIFIC_TOKEN: "t", PROLIFIC_API_URL: "http://stand-in.test", NODE_ENV: "development" },
    send,
  );
  expect(says).toBe("Prolific payments: on");
  await client?.setUpBonus("study1", [{ submissionId: "s1", cents: 100 }]);
  expect(sent).toEqual(["http://stand-in.test/api/v1/submissions/bonus-payments/"]);
});

test("a token in production, with no address, pays through Prolific itself", async () => {
  const { sent, send } = recorder();
  const { client, says } = prolificFromEnv({ PROLIFIC_TOKEN: "t", NODE_ENV: "production" }, send);
  expect(says).toBe("Prolific payments: on");
  await client?.setUpBonus("study1", [{ submissionId: "s1", cents: 100 }]);
  expect(sent).toEqual([`${PROLIFIC_API_URL}/api/v1/submissions/bonus-payments/`]);
});

test("what it says never holds the token", () => {
  const token = "secret-token-5d1e";
  for (const env of [
    { PROLIFIC_TOKEN: token },
    { PROLIFIC_TOKEN: token, NODE_ENV: "production" },
    { PROLIFIC_TOKEN: token, PROLIFIC_API_URL: "http://x.test" },
  ]) {
    expect(prolificFromEnv(env).says).not.toContain(token);
  }
});
