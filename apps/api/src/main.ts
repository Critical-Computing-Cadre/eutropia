import { startServer } from "./server.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL isn't set. Copy .env.example to .env.");
}

const server = await startServer({
  port: Number(process.env.PORT ?? 3000),
  databaseUrl,
  loginAttemptsPerMinute: Number(process.env.LOGIN_ATTEMPTS_PER_MINUTE ?? 10),
  behindCloudFront: process.env.BEHIND_CLOUDFRONT === "true",
  ...(process.env.PROLIFIC_COMPLETE_URL
    ? { prolificCompleteUrl: process.env.PROLIFIC_COMPLETE_URL }
    : {}),
});
console.log(`The API is listening on port ${server.port}.`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
