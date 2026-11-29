import path from "node:path";
import { migrate as runDrizzleMigrations } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client.ts";

const MIGRATIONS_FOLDER = path.resolve(import.meta.dirname, "../migrations");

/** Brings a database up to date. Each migration runs once, in order. */
export async function migrate(databaseUrl: string): Promise<void> {
  const database = createDb(databaseUrl);
  try {
    await runDrizzleMigrations(database.db, { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await database.close();
  }
}
