import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, request as forward } from "node:http";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { startServer } from "@eutropia/api/server";
import { SPELL_SYSTEM } from "@eutropia/api/spell";
import { withTestDb } from "@eutropia/db/testing";
import { anthropicProvider } from "@eutropia/models";
import { standInServer } from "@eutropia/models/testing";
import { createProlificClient } from "@eutropia/recruit";
import { serveStandInProlificApi, standInPanel, standInProlific } from "@eutropia/recruit/testing";
import {
  ADMIN_PORT,
  API_PORTS,
  APP_PORT,
  PANEL_PORT,
  PROLIFIC_API_PORT,
  PROLIFIC_PORT,
  STAND_IN_PROLIFIC_TOKEN,
  STAND_IN_REPLY,
  STAND_IN_SPELLING,
  STAND_IN_SUGGESTIONS,
  SURVEY_PORT,
} from "./playwright.config.ts";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "apps/participant/dist");
const adminDist = path.join(root, "apps/admin/dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".css": "text/css",
};

/** Serves the built web app, the way a static host would. */
function serveApp(): Promise<() => Promise<void>> {
  const server = createServer(async (request, response) => {
    const requested = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = path.join(dist, path.normalize(requested));
    const inside = file.startsWith(dist) && path.extname(file) !== "";
    try {
      const body = await readFile(inside ? file : path.join(dist, "index.html"));
      const type = TYPES[inside ? path.extname(file) : ".html"] ?? "application/octet-stream";
      response.writeHead(200, { "content-type": type }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(APP_PORT, () => resolve(() => new Promise((done) => server.close(() => done()))));
  });
}

/**
 * The admin app at /monitor/, and the API's /admin/ routes on the same address, as CloudFront
 * puts them on staging. The sign-in cookie only works when they share one.
 */
function serveAdmin(apiPort: number): Promise<() => Promise<void>> {
  const server = createServer(async (request, response) => {
    const requested = new URL(request.url ?? "/", "http://localhost").pathname;
    if (requested.startsWith("/admin/")) {
      const onward = forward(
        {
          host: "127.0.0.1",
          port: apiPort,
          path: request.url,
          method: request.method,
          headers: request.headers,
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      onward.on("error", () => response.writeHead(502).end());
      request.pipe(onward);
      return;
    }
    const inner = requested.replace(/^\/monitor\/?/, "/");
    const file = path.join(adminDist, path.normalize(inner));
    const inside = file.startsWith(adminDist) && path.extname(file) !== "";
    try {
      const body = await readFile(inside ? file : path.join(adminDist, "index.html"));
      const type = TYPES[inside ? path.extname(file) : ".html"] ?? "application/octet-stream";
      response.writeHead(200, { "content-type": type }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(ADMIN_PORT, () =>
      resolve(() => new Promise((done) => server.close(() => done()))),
    );
  });
}

/**
 * The stand-in survey. What a real one does with the ids is its own business. This one shows
 * them, and its button goes to the address it was given as `return`, as a survey's last page
 * would. The page is fixed text: the ids are read and written by the page's own script.
 */
const SURVEY = `<!doctype html><meta charset="utf-8"><title>Survey</title>
<h1>A survey</h1><p>Seat <span id="seat"></span></p><p>World <span id="world"></span></p>
<p>Who <span id="who"></span></p>
<a id="finish">Finish</a>
<script>
  const given = new URLSearchParams(location.search);
  document.getElementById("seat").textContent = given.get("seat");
  document.getElementById("world").textContent = given.get("world");
  document.getElementById("who").textContent = given.get("PROLIFIC_PID") ?? "";
  document.getElementById("finish").href = given.get("return");
</script>`;

function serveSurvey(): Promise<() => Promise<void>> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SURVEY);
  });
  return new Promise((resolve) => {
    server.listen(SURVEY_PORT, () =>
      resolve(() => new Promise((done) => server.close(() => done()))),
    );
  });
}

function serveProlific(): Promise<() => Promise<void>> {
  const server = createServer(standInProlific().handle);
  return new Promise((resolve) => {
    server.listen(PROLIFIC_PORT, () =>
      resolve(() => new Promise((done) => server.close(() => done()))),
    );
  });
}

function servePanel(): Promise<() => Promise<void>> {
  const server = createServer(standInPanel().handle);
  return new Promise((resolve) => {
    server.listen(PANEL_PORT, () =>
      resolve(() => new Promise((done) => server.close(() => done()))),
    );
  });
}

/**
 * Builds the web app, makes a fresh database, and starts two copies of the server on it.
 * The tests reach the database through E2E_DATABASE_URL.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const env = path.join(root, ".env");
  if (existsSync(env)) loadEnvFile(env);

  execFileSync("pnpm", ["--filter", "@eutropia/participant", "export:web"], {
    cwd: root,
    stdio: "inherit",
  });
  execFileSync("pnpm", ["--filter", "@eutropia/admin", "build"], { cwd: root, stdio: "inherit" });

  const database = await withTestDb();
  process.env.E2E_DATABASE_URL = database.url;
  // Never the real models: .env may hold a real key, and a browser test must cost nothing.
  const model = await standInServer();
  model.fallback = (body) => {
    if (body.system === SPELL_SYSTEM) {
      const [turn] = body.messages as { content: string }[];
      const typed = turn?.content ?? "";
      return {
        text: JSON.stringify({
          text: typed.replace(STAND_IN_SPELLING.typo, STAND_IN_SPELLING.fixed),
        }),
      };
    }
    return (body.output_config as { format?: unknown } | undefined)?.format
      ? { text: JSON.stringify({ replies: STAND_IN_SUGGESTIONS }) }
      : { text: STAND_IN_REPLY };
  };
  // Bonuses are paid through the stand-in, whatever token .env holds. Tests read what it was paid
  // at /stand-in/bonuses.
  const bonusApi = await serveStandInProlificApi({
    token: STAND_IN_PROLIFIC_TOKEN,
    port: PROLIFIC_API_PORT,
  });
  const copies = await Promise.all(
    API_PORTS.map((port) =>
      startServer({
        port,
        databaseUrl: database.url,
        // Codes are handed to the stand-in, not to Prolific.
        prolificCompleteUrl: `http://localhost:${PROLIFIC_PORT}/submissions/complete`,
        prolific: createProlificClient({ token: STAND_IN_PROLIFIC_TOKEN, apiUrl: bonusApi.url }),
        models: { anthropic: anthropicProvider({ apiKey: "stand-in", baseUrl: model.url }) },
        agentTiming: { replyAfterMs: 200, msPerChar: 10, minTypingMs: 300, maxTypingMs: 800 },
      }),
    ),
  );
  const stopApp = await serveApp();
  const stopSurvey = await serveSurvey();
  const stopProlific = await serveProlific();
  const stopPanel = await servePanel();
  const stopAdmin = await serveAdmin(API_PORTS[0]);

  return async () => {
    await stopApp();
    await stopSurvey();
    await stopProlific();
    await stopPanel();
    await stopAdmin();
    await model.close();
    for (const copy of copies) await copy.close();
    await bonusApi.close();
    await database.close();
  };
}
