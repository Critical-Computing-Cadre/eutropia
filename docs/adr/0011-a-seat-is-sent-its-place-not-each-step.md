# 11. A seat is sent its place in the flow, not each step

**Status:** Accepted. Changes one line of the Phase 1a design note (section 6).

## Context

The Phase 1a design said everything a seat must not miss gets the next number in that seat's sequence: a delivery, and also a stage change or a timer starting or ending. A reconnecting app would say the last number it has and replay what it missed.

That's right for messages. A message missed is a message lost, and each one matters on its own. A stage change is different. An app that was away for three stage changes doesn't need to walk through them. It needs to know where the seat is now.

## Decision

- A seat's place in the flow is sent **whole**: what to show now, the end time of a running activity, and a version number. It goes out on every connection (inside `ready`) and whenever it changes (`flow`).
- The version goes up with every change to what the seat should be shown. An app ignores a place older than the one it has.
- Copies of the server tell each other "this seat's place changed" on `eutropia_live`, with ids only. A copy that misses it catches up within two seconds by comparing versions.
- Deliveries stay numbered, as before.
- The event log records every stage a seat enters, and every activity starting and ending, with the database's time. The history is there. It just isn't replayed to the app.

## Consequences

- Reloading the page, or reconnecting after a deploy, puts someone exactly where they are, with one message.
- Nothing about the flow is lost if a notification is.
- Something that happens _between_ stages and must be seen once, like an announcement, has to be a stage of its own, or a delivery. It can't be a side effect of a change.
