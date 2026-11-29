import { migrate } from "./migrate.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error("DATABASE_URL isn't set. Copy .env.example to .env.");
}

await migrate(url);
console.log("Database is up to date.");
