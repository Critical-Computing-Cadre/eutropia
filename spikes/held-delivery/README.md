# Throwaway build 2: held delivery

**Throwaway** (ADR 4). It answers one question from Phase 0: can two copies of the server deliver held messages on time, in order, once, and survive a restart, with Postgres as the only moving part?

## How it works

- A message is stored as typed. Everyone else in the world gets a **delivery**, due by the delay rule in `packages/core`.
- When a delivery is due, one SQL statement marks it released and sends a Postgres notification. Because it's one statement, two copies can't release the same delivery.
- Every copy listens for those notifications. The copy holding that person's connection reads the message and sends it.
- Each copy also looks for due deliveries every 200 ms, which is how a message survives the copy that accepted it stopping.
- Someone who reconnects passes the time of the last message they saw, and gets what came due since.

## Run it

```
docker compose up --detach --wait
cp .env.example .env
PORT=3100 RULE=blame pnpm --filter @moshi/spike-held-delivery start   # one copy
PORT=3101 RULE=blame pnpm --filter @moshi/spike-held-delivery start   # a second, in another terminal
```

`RULE=blame` holds each message 3 seconds plus 30 ms a character, up to 6 seconds. Leave it out to deliver at once.

Connect to `ws://localhost:3100/ws?world=<any>&seat=<any>`. Send `{"type":"send","clientId":"<unique>","text":"hello"}`.

## Test and measure

```
pnpm test:integration
pnpm --filter @moshi/spike-held-delivery load -- --pairs 200 --seconds 60
```

Results are in the vault note `Phase 0 build 2 write-up`.
