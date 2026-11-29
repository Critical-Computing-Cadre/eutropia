# 4. Throwaway builds live in `spikes/`

**Status:** Accepted

## Context

Phase 0 tests two risky choices with small builds before anything depends on them: one participant app for phone and web, and held delivery across several server copies using only Postgres.

## Decision

- Throwaway builds live under `spikes/`. Nothing in `apps/` or `packages/` imports from them.
- `spikes/held-delivery` is in the pnpm workspace, so it can use `packages/core`.
- `spikes/chat-and-draw` is its own Expo project, with npm, outside the workspace. React Native's dependencies stay out of the rest, as with Truman 3's phone app.
- Each build ends with a one-page write-up and a decision record. Once the real server and app exist, `spikes/` is deleted in its own pull request.

## Alternatives

- **Building the real thing first and finding out later.** Both choices shape everything after them.
- **A separate repository for throwaway code.** More to keep track of, for code that lives a few weeks.
