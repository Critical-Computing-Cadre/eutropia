import { createDb, type Database } from "@eutropia/db";

/** Opens the database a command works on, and closes it afterwards. */
export async function withDatabase(run: (db: Database) => Promise<number>): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL isn't set. Copy .env.example to .env.");
    return 1;
  }
  const database = createDb(url);
  try {
    return await run(database.db);
  } finally {
    await database.close();
  }
}
