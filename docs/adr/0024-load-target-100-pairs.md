# 24. One small server's target is 100 pairs, not 200

**Status:** Accepted, 2026-12-01.

## Context

The design plan proposed checking, at the end of Phase 1a, that a message reaches the partner within 300 ms 95% of the time, on one small server. Step 7 tested this on staging (one API container with 1 CPU, and `db.t4g.small` Postgres with 2 GB), from a laptop, through the study's link and the lobby:

| Pairs | Half arrived within | 95% within | Lost |
| ----- | ------------------- | ---------- | ---- |
| 100   | 61 ms               | 156 ms     | none |
| 200   | 80 ms               | 593 ms     | none |

At 200 pairs the database's CPU was at about 78%, and that's what made messages wait. On the smallest database (`db.t4g.micro`, 1 GB), 200 pairs made it swap, and messages fell minutes behind.

## Decision

The target for one small server is **100 pairs at once**, 95% of messages within 300 ms, with nothing lost. Staging stays at its current size.

## Alternatives

- **A bigger database again (`db.t4g.medium`),** about $0.80 a day more on staging. It would likely reach 200 pairs. But it pays for capacity no planned study needs.
- **Fewer database round trips per message.** Each message is several queries in a transaction that locks its seat, plus an event for each step. This is the lasting fix, and it's Phase 1b or later work, done when a study needs it.

## Consequences

- No study in sight puts 200 pairs in chats at once. A study that will needs one of the two alternatives first, and a load test at its size.
- The load tool (`tools/load`) reruns this test against staging. Run it again after any change to how messages are accepted or delivered.
