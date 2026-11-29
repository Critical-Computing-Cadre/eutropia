# 6. Server copies tell each other through Postgres

**Status:** Accepted

## Context

A message is held before it is delivered, and the person it is for may be connected to a different copy of the server from the one that accepted it. The copies need a way to tell each other "this delivery is released."

`spikes/held-delivery` tested doing this with Postgres alone (`LISTEN`/`NOTIFY`). Two copies delivered held messages on time, in order, and once, and a held message survived the copy that accepted it stopping. On one laptop, 200 pairs sending every two seconds saw 95% of messages arrive within 11 ms, against a target of 300 ms. The numbers and their limits are in the Phase 0 build 2 write-up.

## Decision

- Copies tell each other through Postgres `LISTEN`/`NOTIFY`. No message bus.
- One SQL statement releases a delivery and announces it, so two copies can't both release the same one.
- An announcement carries ids, never the message text. The copy holding the connection reads the delivery itself.
- Every copy also looks for due deliveries on a timer. That is what rescues a message when a copy stops, or when an announcement is missed.
- One sender's messages are accepted one after another, so a burst is recorded in the order sent.
- A reconnecting client picks up from a numbered sequence for each recipient, issued by the server. The throwaway used a time, which can skip a message once a conversation has three or more people.

## Alternatives

- **Redis or another message bus.** One more service to run, for hosted and self-hosted alike. Nothing measured so far needs it.
- **Each copy only polls the database.** Simpler, but delivery is then as late as the polling gap.
- **One server copy.** No news to pass, but no way to deploy without dropping every conversation.

## When to look again

- A load test on real hosting, with a network between the copies and the database, misses the target.
- Typing indicators and who's online turn out to be too many small messages for this path. They don't need saving, and may want their own.
- Many copies. Each keeps one extra database connection open to listen.
