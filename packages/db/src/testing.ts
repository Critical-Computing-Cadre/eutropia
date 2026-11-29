import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { createDb, type Database } from "./client.ts";
import { migrate } from "./migrate.ts";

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
