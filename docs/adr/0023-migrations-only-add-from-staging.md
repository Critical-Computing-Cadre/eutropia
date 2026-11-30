# 23. From staging on, migrations only add

**Status:** Accepted.

## Context

Until step 7 the database could be thrown away and made again, and the one migration was regenerated whenever a table changed (Phase 1a design, section 7). Step 7 puts a database on staging. From then on, data in it has to survive a deploy, and the same will be true of production.

## Decision

- **The first migration, `0000`, is frozen.** It's never regenerated or edited.
- **Every change to the tables is a new migration,** made by `pnpm --filter @eutropia/db db:generate` from the change to `schema.ts`, and checked by a person before it's merged.
- **A migration only adds:** tables, columns (nullable, or with a default), indexes, and checks that every existing row already meets. It never drops or renames a table or a column, and never narrows a type. Something no longer used stays, and is marked so in `schema.ts`.
- **A deploy runs the migrations before the new API starts,** as a one-off task, as in Truman 3.

## Alternatives

- **Keep regenerating until production.** Staging would lose its data on every change, and nobody could rehearse a real migration before it mattered.
- **Allow drops with a two-step deploy.** Right for a long-lived product, and more than Phase 1b needs. It can come with production.

## Consequences

- Old columns pile up. Each is marked in `schema.ts`, and can be removed once nothing has written to it for a whole study, by a decision of its own.
- A local database made before step 7 has to be made again once. After that, `pnpm db:migrate` keeps it up to date.
