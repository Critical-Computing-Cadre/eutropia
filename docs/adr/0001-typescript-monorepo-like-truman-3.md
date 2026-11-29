# 1. The same language, tools, and versions as Truman 3

**Status:** Accepted

## Context

The lab already maintains Truman 3: TypeScript run directly by Node 24, a pnpm workspace, Hono, Postgres with Drizzle, Zod, Biome, and Vitest. Students who work on one platform will work on the other.

## Decision

Use the same stack, the same versions where a package is shared, and the same conventions: relative imports with extensions, no TypeScript that needs compiling, tests named `*.test.ts` and `*.itest.ts`, and a decision record for each choice someone might question. Setup files are copied from Truman 3 and changed only where they have to be.

## Alternatives

- **Elixir and Phoenix,** which are built for real-time messaging. A second language for the lab, and nobody here knows it.
- **A newer or different TypeScript stack.** No gain large enough to justify two ways of working.
