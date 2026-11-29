# 8. The name is Eutropia

**Status:** Accepted

## Context

The repository started as `moshi-next`, a placeholder. "Moshi" couldn't stay: the original was built at Cornell, and a well-known voice model now has the name. The repository became public before a name was chosen, so the placeholder was on show.

## Decision

- The platform is **Eutropia**, after a city in Italo Calvino's _Invisible Cities_: a set of identical cities, where the people, when they tire of their lives, all move to the next one and take up new roles. Worlds, seats, and roles that move between rounds work the same way.
- The repository is `Critical-Computing-Cadre/eutropia`. GitHub redirects the old address.
- Packages are `@eutropia/...`. The local database, the Postgres channels between server copies, and the app's settings use the name too.
- **Paraself** is the platform's word for an AI that speaks or writes for a person, sharing their seat. It is from Ted Chiang's story "Anxiety Is the Dizziness of Freedom", and is credited wherever it's introduced. Nothing is built for it yet.
- "Agent" stays the word for an AI that takes part in its own right.

## Alternatives

- **Ersilia,** another of Calvino's cities, was the first choice. An open-source AI project for drug discovery already has the name, and its packages.
- **Names from The Truman Show,** to sit beside Truman and Seahaven. This platform should stand apart.

## Checked

On 2026-11-29: no software product called Eutropia turned up in a web search, and the name was free on npm and PyPI. Trademarks and domain names weren't checked.

## Changing a local checkout

The local database's name and login changed. On a machine set up before this:

```
docker compose down --volumes   # deletes the local development database
cp .env.example .env
docker compose up --detach --wait
pnpm install
pnpm db:migrate
```
