import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { startServer } from "@eutropia/api/server";
import { withTestDb } from "@eutropia/db/testing";
import { API_PORTS, APP_PORT } from "./playwright.config.ts";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "apps/participant/dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".png": "image/png",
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

  const database = await withTestDb();
  process.env.E2E_DATABASE_URL = database.url;
  const copies = await Promise.all(
    API_PORTS.map((port) => startServer({ port, databaseUrl: database.url })),
  );
  const stopApp = await serveApp();

  return async () => {
    await stopApp();
    for (const copy of copies) await copy.close();
    await database.close();
  };
}
