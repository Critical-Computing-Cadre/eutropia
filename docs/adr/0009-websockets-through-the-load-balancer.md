# 9. WebSockets go through CloudFront and the load balancer as they are

**Status:** Accepted

## Context

The whole design rests on one WebSocket per participant. Truman 3 is hosted behind CloudFront and a private load balancer, and has never carried a WebSocket. Before building more on it, we put the smallest copy of that hosting in Truman 3's staging account, with two copies of the API and one database, and talked to it from outside (`infra/alb-check`, removed from the repository in step 7, when `infra/staging` took its place). It was deleted the same day.

What it showed, on 2026-11-29:

- **It works with no special settings.** Two seats chatted through CloudFront and the load balancer, across the two copies.
- **A connection stays open.** One that said "still here" every 10 seconds stayed open for 30 minutes, until the test ended.
- **Coming back works.** A seat that dropped its connection every minute and came back 26 times got every message it missed, once: 360 sent, none missing, none repeated.
- **A deploy drops each connection once.** Replacing both copies closed the connection of whoever was on the old copy, about three and a half minutes into the deploy. The app's reconnect picked up with nothing lost.
- **Our own silence rule fires first.** A connection that says nothing is closed by the API at 25 seconds. The load balancer's default idle limit is 60 seconds.

## Decision

- Hosting follows Truman 3: CloudFront, then a private load balancer, then the API. No separate address or service for WebSockets.
- The load balancer's idle limit stays at its default of 60 seconds. `PING_EVERY_MS` (10 seconds) and `SILENT_AFTER_MS` (25 seconds) stand.
- A deploy is allowed to drop connections. The app must always be able to reconnect and pick up from its last number, and that stays covered by tests. A study's timers must not depend on a connection staying open.
- The database address the API is given ends in `?sslmode=require`, as Amazon's Postgres needs.

## Not tested

- Load. This was two seats, not two hundred pairs.
- A deploy while a timed activity is running. Step 2 has to make the timer survive it.
- Phones on mobile networks, and corporate networks that block WebSockets.
- Whether both copies were hit by reconnects. The load balancer shares connections between them, and 26 reconnects make it near certain, but the probe couldn't see which copy answered.

## Alternatives

- **A separate WebSocket service** (API Gateway's, or a managed one). More parts and a second way of deploying, to solve a problem we don't have.
- **Sticky sessions at the load balancer.** Not needed: any copy can serve any seat.
