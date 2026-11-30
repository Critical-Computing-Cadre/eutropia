import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { createDb, type Database } from "./client.ts";
import { migrate } from "./migrate.ts";
import { teams } from "./schema.ts";

export interface TestDb {
  db: Database;
  url: string;
  close(): Promise<void>;
}

/**
 * Creates an empty, migrated database for one test file, so tests can't affect each other or
 * your development data. Needs DATABASE_URL to point at a running Postgres.
 */
export async function withTestDb(): Promise<TestDb> {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) {
    throw new Error("Integration tests need DATABASE_URL. Copy .env.example to .env.");
  }

  const name = `eutropia_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(baseUrl, { onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);

  const testUrl = new URL(baseUrl);
  testUrl.pathname = `/${name}`;
  const url = testUrl.toString();
  await migrate(url);
  const database = createDb(url);

  return {
    db: database.db,
    url,
    close: async () => {
      await database.close();
      // Anything still connected, such as a server a test forgot to stop, would block the drop.
      await admin.unsafe(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}

const madeTeams = new WeakMap<Database, Promise<string>>();

/**
 * A team to own the studies a test or a tool imports. One is made the first time it's asked for
 * on a connection, and the same one is given after that.
 */
export function testTeam(db: Database): Promise<string> {
  let made = madeTeams.get(db);
  if (!made) {
    const slug = `test-${randomBytes(6).toString("hex")}`;
    made = db
      .insert(teams)
      .values({ name: "A team for tests", slug })
      .returning({ id: teams.id })
      .then(([team]) => {
        if (!team) throw new Error("The test team wasn't saved.");
        return team.id;
      });
    madeTeams.set(db, made);
  }
  return made;
}
