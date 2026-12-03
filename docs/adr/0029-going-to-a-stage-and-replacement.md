# 29. Going to a stage, and replacing incomplete worlds

**Status:** Accepted, 2026-12-03. Partly supersedes [19](0019-dropouts-and-the-study-s-rule.md).

## Context

Decision 19 gave a study two rules for the person left behind when their partner drops out: `end` (they end too) or `continue` (they carry on alone). Study 1 of the map task needs neither. When a partner leaves in round 2, the person who stays has done nothing wrong, should still be paid in full and should still answer the end-of-session questions, but there is no point in sending them through rounds with nobody to play. Their pair's data is also useless for the analysis: the study only counts a world in which both people answered the questions after the rounds where the maps differed, and which rounds those are depends on the cell. The study needs a replacement pair in the same cell, or the design stops being balanced.

## Decision

- **A third dropout rule: go to a named stage.** `dropout.others` is `end`, `continue`, or `{ goTo, notice? }`. The seats left are moved to the stage named, and finish from there in the normal way, so they get the completion code. `reports: { goTo, notice?, confirm? }` does the same when someone reports from a chat, for both people. `moveTo` makes the move under the world's lock and records `seat.moved` with `from`, `to`, `because` (`partner-left` or `reported`) and the stages passed over (`skipped`, those strictly between the two). A stage after the one named, like map-task's debrief, is still shown.
- **A notice, in the study's words.** The seat shows a line while it is on the stage it was moved to. The words (the notice, the report's confirmation, the button) are the study's to set, with defaults. The partner of someone who reports is told "The chat has ended" and never that it was a report.
- **Replacement by declared complete stages.** `replace: { complete }`, and a `complete` on any level of the design, list the questions stages every seat must have answered for a world to count. A world is incomplete, and replaced, once completeness is impossible: a seat that hasn't answered one has ended any way but finishing, or has been moved past it. A world that finishes without the answers for some other reason, such as a skipped question, is not replaced; that is for the analysis.
- **A replacement jumps the queue.** `noteIncomplete` adds a row to `replacements` and records `world.incomplete`. Under the launch's lock, the lobby's world-making takes the oldest waiting replacement for the launch. The new world is made in the stored cell with no `position` and `replaces_world_id` set, and `world.replaced` is recorded. It uses no place in the list made in advance, so that list stays as printed (`study launch --dry-run`, `--seed`). Each world is replaced once; a replacement is taken once. A world made for an AI fallback takes none.
- **Lock order.** `noteIncomplete` runs holding the world's lock, and inserting the `replacements` row takes the launch's key-share lock through its foreign key: a world's lock is held, then the launch's key-share is taken. So nothing may take a launch's lock and then a world's, which is also the order that making a world (the launch, then its seats) needs. It follows that `leaveStudy` takes the launch's lock only while the person has no seat, when there is no world to hold; once they have a seat it takes the world's alone.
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
- Paying for time spent waiting or stranded is left to step 5's rules.
