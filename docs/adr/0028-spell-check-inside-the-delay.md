# 28. The spell-check runs inside the delay

**Status:** Accepted, 2026-12-02.

## Context

Study 1 of the map task tells people that an AI spell-checks every message, and one does. A message from one person is held for a few seconds before their partner sees it (map-task's rule: 3 seconds, plus 30 ms a character, at most 6 seconds). The spell-check has to fit in that time, never hold a message past it, and never change what the message says. Landmark names matter most: whether two maps match is what the pair has to work out, so a "correction" of one name towards another would change the experiment.

## Decision

- **One row per mediation, settled by whoever gets there first.** Accepting a message where a spell-check runs adds a `pending` row in `mediations`, due 250 ms before the partner's copy is due by the delay rule, and a `spell` job. The job asks the model and settles the row. The release settles any row still pending on a message it's about to release as `late`, and the message goes as typed, on time. Both settle through `settleMediation`, which changes a row only while it's `pending`, so exactly one of them decides, and the other finds it settled and does nothing.
- **Every outcome adds a step to the partner's copy.** Applied, unchanged, rejected, late, failed or over budget, the partner's delivery gets a `spell-check` step with that status, so each copy says what happened to it. Only `applied` changes its text.
- **Code checks decide, not a model.** The model returns the whole message corrected, as JSON `{ text }`. The study's checks compare it word by word with what was typed (words are what's between spaces, so punctuation is part of its word), and a correction that fails any of them is `rejected`: the partner sees the message as typed. The checks are in `packages/mediators` (`checkCorrection`), and `judgeCorrection` in `apps/api/src/mediators/spell.ts` applies them. map-task's are:
  - `same-words-same-order`: the same number of words;
  - `max-edits: 2`: each changed word is within two edits of the typed one;
  - `protect: landmarks, distance: 2`: neither the typed nor the corrected form of a changed word is within two edits of a landmark name on either seat's map in that round, or of any word inside one.
- **"Unchanged" is judged by words.** A correction with the same words as what was typed, spaced differently or not, is `unchanged`, and the copy stays exactly as typed.
- **The sender sees their own text.** Only other seats' copies change. Someone is never shown a version of their own message they didn't write.
- **No temperature.** Claude Haiku 5.5 refuses any temperature but its default, and the API version the platform has to move to (2026-10-21) refuses `temperature` on every model. The model is pinned instead (`claude-haiku-5-5`, effort `low`, thinking off), every call's input and output is kept in `model_calls`, and the checks make the guarantee: whatever the model does, the partner sees either the typed message or one that passed them. Dominic agreed this on 2026-12-02, and the Report now says the model and its settings are pinned.
- **The spell job takes the world's `key share` first,** then its one mediation, then that message's deliveries. The `mediation.done` event it writes takes that lock anyway, through its foreign key to the world; taken last, it could wait on a stage change while holding the mediation and deliveries the release wants. The release takes worlds, then seats, then mediations, then deliveries. The two agree on the order, which [`docs/architecture.md`](../architecture.md#the-flow) keeps under "A world, then its seats".
- **A call that's late, fails, is refused, or would go over the study's spending limit** leaves the message as typed. A message a filter withholds reaches nobody else, so it isn't spell-checked.

## Alternatives

- **Hold the message until the model answers.** Every message would wait for the slowest call, and a model outage would stop the chat. The delay is already there for the study's own reasons, so the spell-check uses it and never extends it.
- **Run the model before accepting the message.** The sender would wait, the message wouldn't be stored as typed first, and a slow call would hold the sender's connection. Accepting first keeps what was typed whatever happens next.
- **Check the correction with a second model.** It would cost a second call inside the same few seconds, and a model judging a model is no guarantee. The checks are a few lines of code that do the same thing every time and can be tested.

## Consequences

- **Measured against the real model** (`tools/spell-measure`, 300 made-up giver and follower messages on map-task's maps, 2026-12-02): the model took 1.18 s at the median, 1.31 s at the 95th percentile and 1.84 s at most. Every one of the 300 came in within its message's own delay less 250 ms. 155 were applied, 84 unchanged and 61 rejected (60 by the landmark check, 1 by the edit limit), with no errors, for $0.013 in all.
- **The landmark check rejects some good corrections.** Of 190 messages with a typo in an ordinary word, 27 were rejected, all but at most one because a short word was within two edits of a short landmark word ("Wat" and "Oak", "edeg" and "Den", "from" and "Fox"). Those messages reach the partner as typed. Every typo inside a landmark's name was left alone, as intended: 34 rejected and 15 not corrected by the model. A study whose landmarks are longer, or that doesn't protect single words, would see fewer.
- The measurement times the model alone. On the server, a job also waits to be taken, which the load test below covers.
- **Under load,** `load-rounds` with the spell-check on and a stand-in model answering in 800 ms: 100 pairs on two server copies for 120 seconds, twice, about 12,000 messages each time. 95% were delivered within 30 ms and 46 ms of their due time, nothing was lost, and none settled late. The most spell jobs waiting to be taken at once was 18 and 27. A release pass, with `settleLate` in it, took 8 to 9 ms at the median and 16 to 23 ms at the 95th percentile. Spell jobs share each copy's limit of 50 model jobs running at once, so a slower model, or more pairs, would back them up: watch the share settled `late` on the monitor.
- A study can't use a spell-check without a delay rule of at least a second for every message (`study validate` refuses it).
