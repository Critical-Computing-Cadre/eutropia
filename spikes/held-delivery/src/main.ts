import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { startServer } from "./server.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL. See .env.example.");

const sql = postgres(databaseUrl, { onnotice: () => {} });
await sql.unsafe(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
await sql.end();

// RULE=blame holds each message 3 seconds plus 30 ms a character, up to 6 seconds, as the blame
// study does. Anything else delivers at once.
const rule =
  process.env.RULE === "blame"
    ? ({ kind: "by-length", baseMs: 3000, perCharMs: 30, capMs: 6000 } as const)
    : ({ kind: "none" } as const);

const server = await startServer({
  port: Number(process.env.PORT ?? 3100),
  databaseUrl,
  rule,
  sweepMs: 200,
});
console.log(`Build 2 is listening on port ${server.port}, with the rule "${rule.kind}".`);
