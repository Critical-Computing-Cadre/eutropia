# moshi-next

A research platform for conversations between people and AI, in real time. A researcher sets up a
study as configuration. The platform runs it, and controls and records what AI does to the
conversation: suggesting, rewriting, translating, speaking for someone, or taking part as a member.

It is the next generation of [Moshi](https://github.com/Critical-Computing-Cadre/moshi), rebuilt
from scratch, and a sibling of [Truman 3](https://github.com/Critical-Computing-Cadre/truman3).
The name is a placeholder.

## Where it is

Phase 0: the repository, and two throwaway builds under `spikes/` that test the plan before
anything depends on it. Nothing here can run a study yet.

## Commands

```
docker compose up --detach --wait   # local Postgres, on port 5433
cp .env.example .env
pnpm install
pnpm check              # format and lint (pnpm format to fix)
pnpm typecheck
pnpm test
pnpm test:integration   # tests named *.itest.ts; needs the Docker services
```

You need Node 24 or later, pnpm, and Docker.

## Reading

- `docs/architecture.md`: the parts of the model.
- `docs/adr/`: why things are the way they are.

## License

MIT. See `LICENSE`.
