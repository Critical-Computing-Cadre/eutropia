# Eutropia

A research platform for conversations between people and AI, in real time. A researcher sets up a
study as configuration. The platform runs it, and controls and records what AI does to the
conversation: suggesting, rewriting, translating, speaking for someone, or taking part as a member.

It is the next generation of [Moshi](https://github.com/Critical-Computing-Cadre/moshi), rebuilt
from scratch, and a sibling of [Truman 3](https://github.com/Critical-Computing-Cadre/truman3).
Until November 2026 this repository was called `moshi-next`.

The name is a city in Italo Calvino's _Invisible Cities_: a set of identical cities, where the
people, when they tire of their lives, all move to the next one and take up new roles.

## Where it is

Phase 1a, step 2 of seven: two people can go through a whole session from a study folder. A page,
questions, a timed chat that starts for both at once, more questions, a link out to a survey and
back, and an end page. There is no lobby, no researcher accounts, and no AI yet, so it can't run a
study. `docs/architecture.md` says how to run a pair on your machine.

## Commands

```
docker compose up --detach --wait   # local Postgres, on port 5433
cp .env.example .env
pnpm install
pnpm check              # format and lint (pnpm format to fix)
pnpm typecheck
pnpm test
pnpm test:integration   # tests named *.itest.ts; needs the Docker services
pnpm test:e2e           # two real browsers; needs the Docker services
pnpm study validate studies/examples/day-out
```

You need Node 24 or later, pnpm, and Docker.

## Reading

- `docs/architecture.md`: the parts of the model.
- `docs/adr/`: why things are the way they are.

## License

MIT. See `LICENSE`.
