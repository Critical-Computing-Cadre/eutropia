# Eutropia

A research platform for real-time conversation between people and AI. Start with `docs/architecture.md` for the map and `docs/adr/` for why things are the way they are.

The design lives outside this repository, in Dominic's Obsidian vault at `~/Documents/Lain/Projects/Moshi Next/`. (The vault folder and the local checkout, `~/Code/moshi-next`, still carry the working name.) `Notes/Design plan v2.md` there is the spec. Read it, and the project's own `CLAUDE.md`, before designing anything.

## Commands

```
docker compose up --detach --wait   # local Postgres, on port 5433
pnpm check       # format and lint (pnpm format to fix)
pnpm typecheck
pnpm test
pnpm test:integration   # tests named *.itest.ts; needs the Docker services
```

## How we work

People have to be able to follow and extend everything here, including students who join later and didn't see it being built.

- **Small pull requests.** Each one has a plain-language summary of what changed and why, and says how it was tested, including anything that wasn't.
- **Record decisions.** A choice someone might later question gets a short ADR in `docs/adr/`, with the alternatives considered.
- **Tests show intended behavior.** New behavior comes with tests, written first. Run the real thing as well when a test can't cover it.
- **Prefer boring, explicit code** over clever abstractions. Add a package or dependency when something needs it, not in advance.
- **Follow Truman 3** (`~/Code/truman3`) for tools, versions, and conventions, so the lab has one way of working (ADR 1).

## Code rules

- The API is the only path that changes study state. Participants, agents, and admin tools all go through it. The CLI uses the same functions the API does.
- Shared types and schemas live in `packages/core`, defined once with Zod.
- Events are written through `recordEvent` and `recordEvents` only. Message text never goes in an event.
- Migrations only add things, and are never edited once merged (ADR 23). The first migration, `0000`, is frozen from step 7: a change to the tables is a new migration made by `pnpm --filter @eutropia/db db:generate`, and it never drops or renames a column or a table.
- Relative imports include the `.ts` or `.tsx` extension. Node runs TypeScript directly, so TypeScript features that need compiling, like `enum`, are not allowed.
- Secrets go in `.env`, which is not committed. New settings get added to `.env.example`.
- A client never sends its own clock for anything recorded or compared. Times come from Postgres.
- Between copies of the server, a notification carries ids, never message text.

## Credit

Moshi was created by Dominic DiFranzo. Code copied from Truman 3 keeps its copyright notice.
