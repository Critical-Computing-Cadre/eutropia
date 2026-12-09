import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { LINK_ID_PARAM } from "./link.ts";
import { PROLIFIC_PARAMS } from "./prolific.ts";

const COOKIE = "stand_in_pid";

/** Written into the page as text, never as markup. */
function escaped(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/**
 * A stand-in for the two things a participant sees of Prolific: being sent to a study with their
 * ids in the address, and landing back with a completion code. It's built from how Truman 3's
 * Prolific code reads, which was written from Prolific's documentation. That shows the app agrees
 * with the documentation, which is not the same as working against the real thing.
 *
 *   GET /start?to=<the study's link>&pid=<an id>   sends the browser to the study, as Prolific does
 *   GET /submissions/complete?cc=<code>            records the code, and says so
 */
export function standInProlific(): {
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** Every code handed back, in order, with whose browser handed it. */
  completions: { pid: string | null; code: string }[];
} {
  const completions: { pid: string | null; code: string }[] = [];

  function handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? "/", "http://stand-in.invalid");
    const plain = (status: number, text: string) =>
      response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);

    if (url.pathname === "/start") {
      const to = url.searchParams.get("to");
      const pid = url.searchParams.get("pid");
      if (!to || !pid || !URL.canParse(to)) return void plain(400, "Needs `to` and `pid`.");
      const study = new URL(to);
      study.searchParams.set(PROLIFIC_PARAMS.pid, pid);
      // Letters and digits only, as Prolific's own ids are: the bonus client refuses anything else.
      study.searchParams.set(PROLIFIC_PARAMS.study, "standinstudy");
      study.searchParams.set(PROLIFIC_PARAMS.session, `standin${randomUUID().replaceAll("-", "")}`);
      response
        .writeHead(302, {
          location: study.toString(),
          // Prolific knows who comes back because they're signed in. This remembers instead.
          "set-cookie": `${COOKIE}=${encodeURIComponent(pid)}; Path=/; HttpOnly; SameSite=Lax`,
        })
        .end();
      return;
    }

    if (url.pathname === "/submissions/complete") {
      const code = url.searchParams.get("cc");
      if (!code) return void plain(400, "Needs `cc`.");
      const cookie = (request.headers.cookie ?? "")
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${COOKIE}=`));
      const pid = cookie ? decodeURIComponent(cookie.slice(COOKIE.length + 1)) : null;
      completions.push({ pid, code });
      response
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(
          `<!doctype html><meta charset="utf-8"><title>Prolific (stand-in)</title>` +
            `<h1 data-testid="recorded">Recorded</h1><p data-testid="recorded-code">${escaped(code)}</p>` +
            `<p data-testid="recorded-pid">${escaped(pid ?? "")}</p>`,
        );
      return;
    }

    plain(404, "The stand-in has only /start and /submissions/complete.");
  }

  return { handle, completions };
}

/**
 * A stand-in for what a participant sees of a panel that sends people by link (ADR 40): being sent
 * to a study with `id=` in the address, and landing on one of the panel's return links. Like the
 * stand-in Prolific, it shows the app does what the plan says, not that any real panel accepts it.
 *
 *   GET /start?to=<the study's link>&id=<an id>   sends the browser to the study
 *   GET /return/<anything>                       records the address, and says which it was
 */
export function standInPanel(): {
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** Every return link reached, as its path and query, in order. */
  returns: string[];
} {
  const returns: string[] = [];

  function handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? "/", "http://stand-in.invalid");
    const plain = (status: number, text: string) =>
      response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);

    if (url.pathname === "/start") {
      const to = url.searchParams.get("to");
      const id = url.searchParams.get("id");
      if (!to || !id || !URL.canParse(to)) return void plain(400, "Needs `to` and `id`.");
      const study = new URL(to);
      study.searchParams.set(LINK_ID_PARAM, id);
      response.writeHead(302, { location: study.toString() }).end();
      return;
    }

    if (url.pathname.startsWith("/return/")) {
      const reached = `${url.pathname}${url.search}`;
      returns.push(reached);
      response
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(
          `<!doctype html><meta charset="utf-8"><title>Panel (stand-in)</title>` +
            `<h1>Returned</h1><p data-testid="returned">${escaped(reached)}</p>`,
        );
      return;
    }

    plain(404, "The stand-in panel has only /start and /return/….");
  }

  return { handle, returns };
}

export type StandInFailure = 400 | 401 | 500 | "network";

/**
 * A stand-in for the two bonus calls of Prolific's API, adapted from Truman 3's fake. It checks
 * the token, and records each setup and how many times it was paid. Fees are a fixed 10 cents.
 */
export function standInProlificApi({ token }: { token: string }) {
  const bonuses = new Map<
    string,
    { studyId: string; lines: { submissionId: string; cents: number }[]; paid: number }
  >();
  /** The CSV each setup was sent with, as text. */
  const csvs = new Map<string, string>();
  const requests: { method: string; path: string }[] = [];
  const failures: StandInFailure[] = [];

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const problem = (status: number, detail: string) =>
    json({ error: { status, title: "Error", detail } }, status);

  const handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, path: url.pathname });
    const failure = failures.shift();
    if (failure === "network") throw new TypeError("fetch failed");
    if (failure !== undefined) return problem(failure, "Failed on purpose.");

    const authorization = new Headers(init?.headers).get("authorization");
    if (authorization !== `Token ${token}`) return problem(401, "Invalid token.");

    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const route = url.pathname.replace(/^\/api\/v1/, "");

    if (method === "POST" && route === "/submissions/bonus-payments/") {
      const csv = String(body.csv_bonuses);
      const lines = csv.split("\n").map((line) => {
        const [submissionId = "", dollars = "0"] = line.split(",");
        return { submissionId, cents: Math.round(Number(dollars) * 100) };
      });
      const total = lines.reduce((sum, line) => sum + line.cents, 0);
      // Unique across stand-ins, as Prolific's ids are, since a database may outlive one.
      const id = `bonus${randomUUID().replaceAll("-", "")}`;
      bonuses.set(id, { studyId: String(body.study_id), lines, paid: 0 });
      csvs.set(id, csv);
      return json({ id, amount: total, fees: 10, vat: 0, total_amount: total + 10 }, 201);
    }
    const pay = route.match(/^\/bulk-bonus-payments\/([^/]+)\/pay\/$/);
    if (method === "POST" && pay) {
      const bonus = bonuses.get(pay[1] ?? "");
      if (!bonus) return problem(404, "Not found.");
      bonus.paid += 1;
      return new Response("Scheduled.", { status: 202 });
    }
    return problem(404, `The stand-in has no ${method} ${route}.`);
  };

  return {
    fetch: handle as typeof fetch,
    bonuses,
    csvs,
    requests,
    /** Makes the next call fail this way. "network" throws, as fetch does when nothing answers. */
    failNext(kind: StandInFailure): void {
      failures.push(kind);
    },
  };
}

/** The same stand-in, over HTTP, for a server that has to reach it by an address. */
export async function serveStandInProlificApi({
  token,
  port = 0,
}: {
  token: string;
  port?: number;
}) {
  const api = standInProlificApi({ token });
  const server = createServer((request, response) => {
    // Not Prolific's: what the stand-in has set up and paid, for a test in another process, such
    // as a browser test whose servers were started by its global setup.
    if (request.method === "GET" && request.url === "/stand-in/bonuses") {
      const listed = [...api.bonuses.entries()].map(([id, bonus]) => ({ id, ...bonus }));
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(listed));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      const method = request.method ?? "GET";
      const hasBody = method !== "GET" && method !== "HEAD";
      api
        .fetch(`http://stand-in.invalid${request.url ?? "/"}`, {
          method,
          headers,
          ...(hasBody ? { body: Buffer.concat(chunks).toString("utf8") } : {}),
        })
        .then(async (answer) => {
          response
            .writeHead(answer.status, {
              "content-type": answer.headers.get("content-type") ?? "text/plain",
            })
            .end(await answer.text());
        })
        // A network failure: hang up without answering.
        .catch(() => request.socket.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    api,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
