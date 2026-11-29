# 10. Features belong to a seat, and the server enforces them

**Status:** Accepted

## Context

A study chooses what its participants can see and do: a typing indicator, who's online, a timer, labels on messages, and later reactions, threads and the rest. Truman 3 added this after its first build and paid for it with a rework (its ADR 18). Here it goes in before the second screen is built.

Studies on this platform vary things inside one world. One seat with a timer and one without is a design.

## Decision

- A **feature** is one thing a member can see or do. Each is on or off for a seat.
- A **template** is a named set of features. Plain is the only one so far, with all four of its features on.
- A seat's features are worked out in order, each level overriding the one before: the template, the study (`platform.features`), then the seat (`seats[].features`). Conditions and rounds will sit between the study and the seat. `resolveFeatures` in `packages/features` is the only place that does this.
- **A feature is about the seat it's set for.** The typing indicator off for a seat means that seat isn't shown who's typing. Its own typing is still sent to others.
- **The server enforces every feature.** A seat with a feature off is never sent what the feature covers: no `typing`, no `presence`, no end time for a timer, no label. Hiding something in the app is never the only control, because what a participant's browser received is part of what they could have seen.
- A delivery stores what was shown. A seat with message labels off gets a delivery with no label, and none is stored for it.
- The app is told its seat's features in `ready`, so it can leave out the empty space.
- What a feature draws stays in `apps/participant` for now. It moves to a shared package when the admin app needs to show a seat's view.

## Consequences

- A new feature is a key in `FEATURE_KEYS`, a default in each template, and its enforcement on the server. Its six parts, as in the design plan, are filled in as each is needed.
- Unknown feature names in a study's files are refused by `study validate`.
