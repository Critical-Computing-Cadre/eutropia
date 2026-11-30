import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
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
      study.searchParams.set(PROLIFIC_PARAMS.study, "stand-in-study");
      study.searchParams.set(PROLIFIC_PARAMS.session, `stand-in-session-${randomUUID()}`);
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
