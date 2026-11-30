# 21. Mediators, and suggested replies

**Status:** Accepted.

## Context

The design plan's centre is the mediator: a part that acts on a channel at a fixed point, with a time budget and a fallback. Phase 1a needs the first one: suggested replies, offered to some seats and not others by condition, from a model or from a list.

## Decision

- **A study lists its mediators** in its file. The first kind is `suggested-replies`: a channel, a model (optional), a list of ready-made replies (optional, and required without a model), how many to offer, and a budget in milliseconds.
- **Which seats get them is a feature,** `suggestions`, set by the template, the study, a cell, or a seat, like the timer and labels. Off in the Plain template.
- **They're asked for when a message from someone else is delivered** to a seat that has them, inside the transaction that releases it, as a job in `model_jobs`. Each copy of the server takes due jobs with a lock that skips rows another copy holds, so two copies never ask twice.
- **The model is shown the conversation as that seat saw it** and asked for that many replies, as JSON. If it's late, fails, declines, answers in the wrong shape, or the study has spent its limit, the list is used. A study with neither gets none that time.
- **A set is stored in `suggestions`**, with its source and the call that made it, and sent to that seat only, again on reconnect.
- **Pressing one fills the box.** The message records which set and which reply it began as; `suggestion.used` records whether it was changed. A suggestion that wasn't offered to the sending seat is ignored.

## Alternatives

- **Ask for suggestions as someone starts typing.** Later than when they'd want them, and one call for every keystroke pause.
- **Send the suggestion as the message when pressed.** Then nobody could change one, which is part of what the old Moshi study measured.
- **Run the model call in the releasing transaction.** It would hold the release's locks for seconds.

## Consequences

- Haiku 5.5 took 1.7 to 2.1 seconds for a set in a live check, so the example's budget is 3 seconds, not 2.
- Every release now also asks whether a seat is owed suggestions or an AI reply. At 200 pairs on a laptop, 95% of deliveries arrived within 25 ms, against 18 before.
- The model isn't told the study's task, only the conversation.
- Other mediators (changing text, holding messages) fit the same shape: a kind in the study file, a point where it runs, a budget and a fallback.
