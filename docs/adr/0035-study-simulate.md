# 35. `study simulate` runs simulated people through the API, in a launch of their own

**Status:** Accepted, 2026-12-06. Dominic agreed the plan for Phase 1b step 6, which carries these calls.

## Context

Before a study goes to Prolific, the team needs to know that every cell of its design runs: that each seat reaches each stage, every round ends and is scored, each check and withdrawal works, and the export has what the analysis needs. Two people clicking through one world cover one cell. `map-task` has eight.

## Decision

- **`pnpm study simulate <name> [version] [--worlds n] [--seed n] [--live] [--out folder]`** runs one world for each cell by default, all at once, and prints a report for each cell. The report is also written as `simulate-report.md`. It ends with "All cells passed." or says which failed, and the exit status says the same, so it can run in CI.
- **Players go through the same API as people** (`apps/api/src/simulate`). Each enters by the launch's link, gets a session, and plays over the WebSocket protocol the app uses (`TestClient`). No player writes to the database.
  - **Pages, checks and questions:** a player presses Continue on pages, gives a valid answer to every question (`answerFor`, drawn from the seed), and keeps or withdraws on a withdraw page.
  - **The map task:** the giver names the landmarks along its route. The follower draws through those it can see and presses Finish. The giver also says where the finish is from the last landmark, in a form only another player reads. So a round reaches the finish when the follower's map has that landmark, and misses it when it doesn't.
  - **Checks:** players answer them as an attentive person would. The simulator reads the right option from the study and the world's cell (`stateAhead`), as a person would from the page before.
  - **Planned failures:** the first player misses every check, so one world is flagged. If the study has a withdraw stage, the second player withdraws. A cell passes only if its flag is exactly where the missing player is: a flag on an attentive pair means the check disagrees with the page before it.
- **The report reads the server's own record**, through the launch's export, not what the players think happened:
  - the stages each seat entered (`stage.entered`); a check the server passed for a seat (`check.skipped`) doesn't count as missed;
  - how each round ended, whether it reached the finish, and how far it strayed;
  - every person's ending;
  - the check flag, and any withdrawal;
  - anything the server refused;
  - cells no world was in, and anyone never given a seat.
- **A launch of its own, marked `simulated`** (task 4):
  - People enter it with no Prolific ID, as source `simulated`.
  - The ledger writes what they'd be owed, but the payer never pays a simulated launch, so Prolific is never called and nothing counts against the cap.
  - The export leaves it out unless it's named with `--launch`.
  - The monitor marks it.
  - Its launch is closed at the end, by its id, even when the run fails partway or is stopped with Ctrl-C (or staging stops the task). A real launch someone opened meanwhile is never touched. Model jobs it left undone are closed too, since no other copy will take them.
- **One launch open at a time still holds.** A study with a real launch open isn't simulated. While a simulation runs, the study can't be launched for real. Simulate first, then launch.
- **A stand-in model by default.** The command starts its own copy of the server, with a stand-in for Anthropic's API:
  - a spell-check gets its message back unchanged;
  - suggestions get three replies;
  - anything else gets a line of text.

  Its answers count no tokens, so they cost nothing against the study's limit, and it's quick. `--live` uses the study's real models instead, and what they cost counts against the study's limit.
- **A simulation's copy keeps to its own launch's model work.** Model jobs are taken by whichever copy of the server gets to them first (`takeJobs`). So the simulation's copy takes only its own launch's jobs (`onlyLaunch`), and every other copy leaves simulated launches' jobs alone, even ones that look abandoned. Otherwise, wherever a simulation shares a database with a running server, as on staging, real participants' spell-checks could be answered by the stand-in, and the simulation's by the paid model. Everything else on the beat (releasing messages, ending rounds, the ledger, withdrawal) is the same whichever copy does it, so it isn't split. Two things a copy does as it starts are left to the real copies: forgetting a refused Prolific token, and giving everyone who's away a fresh grace period.
- **On staging:** `pnpm staging study simulate <name>` runs it as a one-off command, like any other `study` command. The report is in the task's log.

## What a seed repeats, and what it doesn't

A seed fixes everything the players choose: answers, splits, the jitter on drawn lines, and the launch's seed, and so its cells. It doesn't fix timing. Which two people are paired, and so which player sits in which cell, depends on when each reaches the lobby. Two runs with one seed cover the same cells with the same answers. Their worlds can differ in which player is where.

## Alternatives

- **In-server agents (ADR 22) as the players.** They already sit in seats, but they only chat. They pass pages and questions without answering, and are refused in studies with rounds. They'd also test a different path from the one people take: the server talking to itself, not a client.
- **Players that write to the database directly.** Faster, and no socket. But the point is to show the study works as people will meet it. A player that skips the API skips the checks the API makes.
- **A test-link world for each cell (`study dev-world`).** Test links share seats between testers, and aren't part of a launch's data. So the ledger, the export and withdrawal wouldn't be tested.
- **Let simulated and real launches be open together.** That needs the one-open-launch rule (and the entry link, which names the launch) to change, for little gain: a simulation takes minutes.
- **A `--fast` option that shortens the study's timings.** The plan had one. It would mean simulating something other than the study as frozen, or a server option that changes timing for one launch. The tests import a shortened copy instead. At real timing, `map-task` takes a few minutes.
- **A `packages/simulate` package, with `TestClient` moved into it.** The plan had one too. But a run needs `startServer`, which is in `apps/api`, so the players live beside it in `apps/api/src/simulate`. The CLI imports `@eutropia/api/simulate`, as the load tool imports `@eutropia/api/test-client`.

## Consequences

- A new kind of stage needs the player taught to pass it. Until then, a simulation of a study that uses it fails at that stage, which is the right answer.
- A new question kind needs a case in `answerFor`. TypeScript asks for it, since the switch covers every kind.
- Task 7 adds `REQUIRED_FIELDS` to the report: the export's fields the analysis needs, each filled for every cell.
