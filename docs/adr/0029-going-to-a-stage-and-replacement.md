# 29. Going to a stage, and replacing incomplete worlds

**Status:** Accepted, 2026-12-03. Partly supersedes [19](0019-dropouts-and-the-study-s-rule.md).

## Context

Decision 19 gave a study two rules for the person left behind when their partner drops out: `end` (they end too) or `continue` (they carry on alone). Study 1 of the map task needs neither. When a partner leaves in round 2, the person who stays has done nothing wrong, should still be paid in full and should still answer the end-of-session questions, but there is no point in sending them through rounds with nobody to play. Their pair's data is also useless for the analysis: the study only counts a world in which both people answered the questions after the rounds where the maps differed, and which rounds those are depends on the cell. The study needs a replacement pair in the same cell, or the design stops being balanced.

## Decision

- **A third dropout rule: go to a named stage.** `dropout.others` is `end`, `continue`, or `{ goTo, notice? }`. The seats left are moved to the stage named, and finish from there in the normal way, so they get the completion code. `reports: { goTo, notice?, confirm? }` does the same when someone reports from a chat, for both people. `moveTo` makes the move under the world's lock and records `seat.moved` with `from`, `to`, `because` (`partner-left` or `reported`) and the stages passed over (`skipped`, those strictly between the two). A stage after the one named, like map-task's debrief, is still shown.
- **A notice, in the study's words.** The seat shows a line while it is on the stage it was moved to. The words (the notice, the report's confirmation, the button) are the study's to set, with defaults. The partner of someone who reports is told "The chat has ended" and never that it was a report.
- **Replacement by declared complete stages.** `replace: { complete }`, and a `complete` on any level of the design, list the questions stages every seat must have answered for a world to count. A world is incomplete, and replaced, once completeness is impossible: a seat that hasn't answered one has ended any way but finishing, or has been moved past it. A world that finishes without the answers for some other reason, such as a skipped question, is not replaced; that is for the analysis.
- **A replacement jumps the queue.** `noteIncomplete` adds a row to `replacements` and records `world.incomplete`. Under the launch's lock, the lobby's world-making takes the oldest waiting replacement for the launch. The new world is made in the stored cell with no `position` and `replaces_world_id` set, and `world.replaced` is recorded. It uses no place in the list made in advance, so that list stays as printed (`study launch --dry-run`, `--seed`). Each world is replaced once; a replacement is taken once. A world made for an AI fallback takes none.
- **Lock order.** This is the one statement of it; other documents and code comments point here.
  - **The rule.**
    - (a) Nothing holds a launch's `for update` while taking a world's `for update`, and nothing holds a world's `for update` while taking a launch's `for update`.
    - (b) Under a world's lock, the only lock on a launch is the key share that `noteIncomplete` takes by inserting the `replacements` row (its foreign key to the launch).
    - (c) Under a launch's lock, the only lock on a world is the key share the lobby takes on the world it replaces, by the new world's `replaces_world_id`.
    - (d) A world before its seats, and a world before its participants' rows. The one exception is `addReport`, below.
  - **Why (b) and (c) can't meet.** The lobby only waits on world X when X's `replacements` row is already committed (`oldestWaiting` sees committed rows only). Then `noteIncomplete` for X hits `on conflict do nothing` and inserts nothing, so it never checks the key to the launch. A key share doesn't conflict with another key share, so the only wait is for a `for update` or a change to X's row that's already under way, and that never waits for the launch.
  - **Path by path.**
    - **The dropout sweep:** locks the world (seated), ends the seat, then `noteIncomplete`, then `applyRule`, which makes the moves (`moveTo` is idempotent by position, so a repeat is harmless). `noteIncomplete` goes first so a world left unfinished is recorded as dropped, not as moved. All run under the one world lock and take the launch only as in (b). A person with no seat is dropped under the launch's lock, which takes no world's.
    - **Report:** `endChatOnReport` runs under the world's lock through `inWorld`: `moveTo` for each seat, then `noteIncomplete`. The same as the sweep.
    - **`leaveStudy`, seated:** takes the world's lock only, ends the seat, then `noteIncomplete`, then `applyRule`. **Unseated:** takes the launch's lock only; there is no world to hold.
    - **Decline:** `inWorld`, so the world's lock, then `noteIncomplete` (b), then `applyRule` with its moves and further `noteIncomplete` calls, all under the same world lock.
    - **Lobby world-making, with replacements:** the launch's lock, then `createWorld`, whose key to the replaced world is the key share in (c). It never takes a world's `for update`. `letGo` and matching take the launch's lock alone.
    - **`addReport`:** locks the participant's row first, then its insert takes key shares on the world and on the launch (`reports.launch_id`). That is participant-before-world, the reverse of (d), and participant-before-launch. It can deadlock in two cases. (1) Against a world-locked path that updates another participant's row (`others: end`, or a `goTo` naming an `end` stage). (2) For someone with no seat who reports just as they are matched or let go: the launch-locked paths (`matchLaunch` and `fillWorld`, `letGo`, the unseated drop, the unseated `leaveOnce`) hold the launch `for update` and then update that participant's row. Postgres detects either deadlock and aborts one side, so nothing is lost, and the reporter can send again. It existed before this step and fixing it is left for later; a fix must cover the unseated case too, for example by taking the launch's lock (or no participant lock) before the insert.
  - **Anyone adding a lock** holds to (a): if a path needs both, it must take them as the paths above do, or it will deadlock with `noteIncomplete`.
- **What this changes in [19](0019-dropouts-and-the-study-s-rule.md).** Only the dropout rule, which was `end` or `continue` and is now also a stage to go to. ADR 19's line that dropping someone takes the lock every change to their world takes (or the launch's, in the lobby) still stands. Leaving before a seat taking the launch's lock refines it, and doesn't contradict it.
- **The export** says which world replaced which (`replaces_world_id`, `replaced`), whether each world is `complete`, and lists every move in `moves.csv`.

## Alternatives

- **End everyone, as now.** The person who stays would lose the rest of their pay or sit through a screen that says it's over, and a partner who had done nothing wrong would get no end-of-session questions. The rule is only safe for a study with nothing to ask afterwards.
- **Replace on any ending.** A pair that has already answered everything the analysis needs would be run again for nothing, and a world that finishes with a skipped question would be replaced for a reason the analysis may want to see. Naming the stages a cell needs keeps the count to what is analyzed.
- **A fixed stage for every cell.** In map-task the rounds with mismatched maps differ by cell (1 and 4 in a and c, 2 and 3 in b and d), so a single list would call some usable worlds incomplete and some unusable ones complete. A `complete` on the level lets each cell say.
- **Reserve places in the list for replacements.** It would change the list for a seed after launch, or leave gaps that make the printed list wrong. A replacement that takes the cell of the world it replaces, outside the list, leaves the list as printed and makes the balance come out right.

## Consequences

- A study frozen before this has `others: end` or `continue`, no `reports` and no `replace`, and behaves exactly as before: nothing is moved or replaced.
- A world is also replaced when someone drops before the first round or during the practice: the person who stays goes to the end-of-session questions, not into a round alone.
- With three or more seats a dropout can still stop the others' chat before they can move; that deadlock is left for a later step, and `moveTo` doesn't make it worse.
- **A known gap:** someone who closes the tab after the last chat, before a required stage, is never ended, so their world isn't replaced and the cell counts can fall short. It needs an away time limit outside chats (step 5), which must end the person through the same path so `noteIncomplete` runs. Step 5a's `dropout.awaySeconds` closes this for seated people: past it, someone away outside a chat is ended as `dropped` and their world is replaced if it can't be complete, while their partner carries on where they are.
- A world made for an AI fallback creates no replacement, as it takes none: it was never part of the list.
- Paying for time spent waiting or stranded is left to step 5's rules.
