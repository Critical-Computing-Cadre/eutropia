# 25. Rounds are stages written out, and roles move from a first seat

**Status:** Accepted, 2026-12-01.

## Context

Study 1 of the map task has a practice round and four main rounds. Each has the same chat and map panel, but a different map, and the two people swap roles every round. Some rounds have stages around them: a privacy page before round 1, and after each main round a question, the score, and another question. The map a world gets in a round depends on its cell. Everything else in the flow (places, timed runs, the sweep, dropouts, the export) already works for ordinary stages.

## Decision

- **A `rounds` stage is written out into ordinary stages** when the study is checked (`expandRounds` in `packages/core/src/rounds.ts`). It becomes `round-0` (the practice, if there is one), then for each round its `before` stages, the round as an `activity` stage (`round-1` and on), and its `after` stages with the round's number added to their keys (`change-1`, `score-1`, `judge-1`). Each written-out activity carries `round` (number, practice, how many), its `task`, the practice's `map`, and the role that can `finish`. A `score` stage carries the round it scores. A frozen version holds the written-out flow, so the server only ever sees ordinary stages, and parsing it again changes nothing.
- **Roles move one place each round, from a first seat drawn for each world.** `createWorld` draws `worlds.first_seat` at random. `roleOf` gives that seat the first role in round 0, and every seat moves one role on each round after. In the map task the first seat gives in the practice and in rounds 2 and 4, and draws in rounds 1 and 3. A round's row in `rounds` keeps the roles it was played with.
- **What changes by round comes from the level.** A level of a factor can give each round a map (`rounds: { "1": { map: match-1 } }`). `mapFor` takes the last factor that gives one, as features do, and otherwise the stage's own (only the practice has one). The round's row keeps the map too, so it's worked out once.
- **`study validate` checks the written-out flow,** but reports a mistake where the researcher wrote it, once.

## Alternatives

- **A round engine:** a stage kind the server runs itself, looping through rounds and their stages. It would need its own idea of a place, its own timers and its own handling of dropouts and reconnects, all of which ordinary stages already have and are tested for.
- **One activity that repeats:** a single chat stage that restarts with a new map. The questions and score between rounds would have to be part of it, a seat's place would need a round counter beside its stage, and the export couldn't tell rounds apart by stage.

## Consequences

- A round is an activity like any other. A message records its stage, so the export splits the chat by round, and each round starts with an empty chat.
- Keys such as `round-2` and `score-2` come from the study's keys, so a study can't use them for something else. `study validate` says so if it does.
- A study has one `rounds` stage for now, since a level names rounds by number.
- Something that changes by round besides the map (features, labels, tellings) is added to the level's `rounds` the same way.
