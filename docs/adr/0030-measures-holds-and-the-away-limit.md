# 30. Measures, holds and the away limit

**Status:** Accepted, 2026-12-03. Builds on [11](0011-a-seat-is-sent-its-place-in-the-flow.md) and [29](0029-going-to-a-stage-and-replacement.md).

## Context

The map task's Report asks for things the study file couldn't say. After a round, each person splits points between themselves and their partner (as they expect, or as they decide), and the words depend on whether the pair reached the goal. They can leave a note and a request for the partner, and the partner reads them only after the debrief, so nothing said there can change the rounds. Notes are screened with a word list, and some must never reach the partner. Also, someone who closes the tab after the last chat and before a required stage was never ended (the known gap in decision 29), so their world was never replaced.

## Decision

- **New question kinds.**
  - `split`: rows with keys, a `total`, a `step` (default 1) and a `unit` (`points` or `cents`). An answer must have exactly the question's rows, each a whole number from 0 and a multiple of `step`, adding up to exactly `total`. The server refuses anything else and stores nothing.
  - `number`: a whole number between `min` and `max`.
  - `text` gains `maxLength`, up to 10,000, which is also the default.
  - A question's text may be `{ reached, missed }`, for words that depend on the round's score. With no score, the `missed` wording is used, because it claims no success.
  - A split is stored in `answers.value` as JSON, such as `{"you":40,"partner":10}`, and exported as that.
- **Holds are a setting on a questions stage, and the `held` stage reads at view time.** A hold names a question in the same stage (text, or a choice with the options it applies to, `when`), the `held` stage where it is shown (`until`), and a `label`. When the stage's answers are stored, `makeHolds` writes a `held_items` row for each other seat of the world, in the same transaction, under the world's lock, and records `held.made` with ids and the word list's verdict, never the words. The `held` stage is an ordinary stage that, when it is shown, reads the seat's items from `held_items` and `answers`. Nothing is copied into the flow.
  - **How this fits [11](0011-a-seat-is-sent-its-place-in-the-flow.md).** A seat is sent its place whole, with a version, and doesn't replay what happened. The held page is part of that place, read when it's built, so reloading gives the same page. The one thing that is not a stage change is a partner's item arriving while the reader is already on the held page. That bumps the reader's flow version and announces it, as other changes to a seat's place do, so the new item appears. A withheld note doesn't bump it, so the reader gets nothing that hints at it.
  - **Only a person's seats get items.** An AI seat is given none and passes a `held` stage by itself.
  - Items are ordered by round (those outside the rounds first), then by the source stage's place in the flow, then by the question's place in the stage.
- **A stage is mapped to its round by a key suffix.** `placeRounds` writes each `after` stage out once after every main round N, with the key `<base>-N`, and the frozen flow no longer says where a stage came from. `roundAfter` turns that around. The nearest activity before the stage must be main round N, the key must end in `-N`, and every main round of the same rounds stage must be followed by a stage `<base>-M`. The last rule exists because map-task's `before` stage `channel-2` comes after round 2 and ends in `-2`, but there is no `channel-1` after round 1. **It can still be wrong:** a `before` stage whose key ends in the last round's number, with a same-based key after every other main round, would be put in that round. It is contrived, and nothing in the example studies does it. **The durable fix** is to record the round on each written-out stage in core. That changes the frozen shape, so it waits for a step that needs it.
- **Screening notes.** A filter can set `notes` to `flag` or `withhold`, and uses its word list on text written for holds, whatever its channel. If any `withhold` filter matches, the note is withheld; otherwise any match flags it.
  - A flagged note is shown to the partner anyway, and recorded.
  - A withheld note is stored in `held_items` with `screen = withheld` and the words that matched, listed for the research team on the monitor ("Notes for review"), and never shown. Its writer isn't told, and nothing in their flow changes.
  - The log never has the text: `held.made` carries `screen` only. The export's `held.csv` has no words either; they are in `answers.csv`.
- **The away limit.** `dropout.awaySeconds` (60 to 3600) applies to a seated person on a stage that is not a chat, not a link, and not the end, with no chat ahead. Once they have been away that long, by the database's clock, they end as `dropped` and `noteIncomplete` runs, so their world is replaced if it can no longer be complete. Only `awaySeconds` is checked outside chats, not the grace period. Activity, link and end stages are excluded. **Someone who has answered every stage their cell requires is not dropped** (`answeredEverythingRequired`, in the same re-read under the same locks, with no new lock), and neither is anyone in a study that requires none: the limit exists so a pair that can't become complete is replaced, and dropping them replaces nothing while it costs them the deception debrief, their partner's notes and their completion code. It does **not** run the dropout rule: with no chat ahead the partner has nothing to wait for and carries on where they are, as `leaveOnce` does for someone who leaves then. Only the dropped person's own seat is touched. Lobby people and people with a chat ahead still use `graceSeconds` alone. Link stages are never dropped, because someone at a survey is away by design. This closes the gap noted in decision 29 for seated people. Someone who has no seat yet is still never ended.

## Alternatives

- **A split as several `number` questions.** The server couldn't check that they add up, and a split would be several answers with no one unit. A page would have to be written to keep them together. One question is checked in one place and gives one row in the export.
- **Holds numbered on the seat's sequence.** That is the design [11](0011-a-seat-is-sent-its-place-in-the-flow.md) set aside: a seat would replay numbered releases, and a reload or a missed notice would have to catch up on them. Reading the items when the page is shown has nothing to miss, and the single bump is enough for the one case where the reader is already there.
- **Releasing withheld notes after review.** It would make a researcher's reading a step the study waits on, with no way to say how long. A note that was judged unfit is simply never shown, and the research team sees all of them.
- **One time limit for every stage.** A person at a survey link or in a chat is away for reasons that aren't dropping out, and chats already have their own rules. A limit only for stages with no chat ahead leaves those alone.
- **Running the dropout rule.** With `others: end` it would end the partner for something that happened to nobody in their chat. With `goTo` it could move them backwards, from the end survey. The partner has done nothing wrong and is still answering, so only the person who left is ended.

## Consequences

- A study frozen before this has no holds, no `notes` and no `awaySeconds`, and behaves as before. Migration `0005` only adds the `held_items` table.
- A recipient who has already ended still has an item stored, never seen. The export shows what was held.
- A held choice is shown without its text (a request is displayed by its label alone), so a hold on a choice without `when` would lose which option was picked. Nothing uses that yet.
- A person on an `activity` stage after every chat has ended is not covered by the limit.
- `roundAfter` is a heuristic, as above.
