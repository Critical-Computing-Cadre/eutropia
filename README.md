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

Phase 1a, step 6 of seven. A researcher with an account imports a study for their team and launches
it. People who open the launch's link do the first stages alone, are matched in a lobby, and go
through the rest in a world of their own, in a cell of the study's design. A study can give some
seats suggested replies, from a model or from its own list, and can put an AI in a seat, or give an
AI partner to someone nobody came for, who is told so. Every model call is recorded with its cost,
and a study stops calling models at its spending limit. A partner whose connection drops is waited
for, and then the study's rule is applied. Anyone can leave or report a problem. A study can take
its people from Prolific. It hasn't run on real hosting yet. `docs/architecture.md` says how to run
a pair on your machine.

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
pnpm test:live          # four real model calls, about 2 cents; needs ANTHROPIC_API_KEY
pnpm study validate studies/examples/day-out
pnpm admin               # make a team and accounts; with no arguments, lists its commands
pnpm study               # import, launch, stop, block; with no arguments, lists its commands
```

You need Node 24 or later, pnpm, and Docker.

## Reading

- `docs/architecture.md`: the parts of the model.
- `docs/adr/`: why things are the way they are.
- `CONTRIBUTING.md`: how to contribute, including with AI agents. `AGENTS.md` is a short version
  for agents.

## License

MIT. See `LICENSE`.
