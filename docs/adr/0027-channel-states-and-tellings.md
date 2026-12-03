# 27. Channel states and tellings

**Status:** Accepted, 2026-12-03.

## Context

Study 1 of the map task tells each pair that an AI rewriter is on for half the rounds and off for the rest. It never runs. Which half comes first depends on the pair's cell. Every message carries a line saying what it went through, people read a page about the channel before the first block and are told when it changes, and a question checks that they understood. A pair that gets the question wrong after every try is flagged, so the analysis can leave it out. Later steps add a spell-check and a filter that do run, and other studies will want a mediator that runs in some rounds and not others.

## Decision

- **A channel can have states.** A state carries its `label` (shown under every message written in it), its `telling` (a page about the channel), an optional `announcement` (the page for a change to it), its `claims` (the mediators people are told run) and its `mediators` (the ones that do). A mediator on a channel with states runs only in a state that lists it (`mediatorRuns` in `packages/core/src/channels.ts`).
- **The cell picks the state per round.** A level gives a round its state by number, beside its map (`rounds: { "1": { map: match-1, state: rewriter } }`), and the later factor wins, as with maps (`stateFor`). A round's row in `rounds` keeps the state it was played in. Both people see the same label on the same message. The app is sent the label and the page text, never the state's key, its claims or its mediators.
- **Tellings and checks are stages.** A `telling` stage shows the telling of the state of the next round on its channel, or its announcement with `announce: true`. A `check` stage asks one question with options, and its `answers` give the right option for each state (`stateAhead` says which state that is). It has a number of `tries`. After a wrong try the person is told so and how many tries are left; after the last, they're shown the answer and go on. Every try is kept in `check_tries`, with the state that decided it, and a world where someone used up their tries without getting it right is flagged, in the monitor and in `worlds.csv`.
- **A check is skipped in states its `answers` leaves out.** Every seat goes past it unseen, and the log says so (`check.skipped`). In the map task, pairs who were never told about a rewriter aren't asked about one before the practice. Dominic decided this on 2026-12-03. A study that wants the question asked either way lists both states in `answers`. The study's Report still says both questions are asked, so it describes the study as the `map-task` example doesn't yet run it.
- **Each try carries its try number.** The app sends the number of the try it was showing, and the server keeps a try only if it's the next one. A double tap, or a try sent again after a reconnect, can't spend two tries.
- **Claims that don't run are deception, and need a named debrief.** A state that claims a mediator its `mediators` leave out is deception (`deceptionOf`). `study validate` lists each one as a warning, and refuses the study unless `tellings.debrief` names a page stage after the last activity to explain it.
- **A check moves a seat on as any stage does,** with the world's row locked. Building the checks found a deadlock between releasing messages and a stage change; the order in which a world and its seats are locked is now a rule, in [`docs/architecture.md`](../architecture.md#the-flow) under "A world, then its seats".

## Alternatives

- **Labels and tellings set directly per round in the levels, with no states.** Each level would repeat the label, the page and the claims for every round, and nothing would tie the label people see to what runs. A state names that bundle once, and the level only picks it.
- **The comprehension question as an ordinary `questions` stage with a right answer.** Questions have no idea of a right answer that depends on the cell, of tries, or of showing the answer at the end, and the flag would have to be worked out from the answers afterwards. Adding all that to every question would complicate the common case for one kind of question.
- **Deception marked only by hand,** in the study's Report or an IRB note. It would be easy to add a claim and forget the debrief. Working it out from claims and mediators means the study file can't say one thing and do another without `study validate` noticing.

## Consequences

- A study that never uses states behaves as before: a channel without states has its own label, and all its mediators run.
- A check depends on the state of the next round on its channel, so a check with no round after it on that channel is refused by `study validate`.
- When the spell-check and the filter arrive (step 3), they're mediators a state lists. The `map-task` example's `plain` state still claims the spell-check until then, so for now it counts as deception too, and the debrief covers it.
- The export has the state of each round (`rounds.csv`), every try at a check (`checks.csv`) and the flag (`worlds.csv`).
