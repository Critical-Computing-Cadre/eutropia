# 17. A session ends in a named way

**Status:** Accepted.

## Context

Prolific treats people differently by how their session ended: someone who finished is paid, someone who didn't consent returns the submission, someone who waited for a partner who never came is paid for the wait. So "how did this end" has to be a fact the platform holds, one for each participant. Until now the only end was a seat reaching the flow's `end` stage.

## Decision

- **A participant has an `ending`,** from a fixed list in `packages/core` (`ENDINGS`). It's written once, by `endSession`, with the time, and never changed. `session.ended` is logged once.
- **Two endings exist now.** `finished`: the seat reached the `end` stage. `declined`: the person pressed the second button on a page that has one (`decline:` in the study's file), as on a consent page.
- **The ending belongs to the participant, not the seat.** A seat's stage says where the flow is. Someone who declines stays on the page they declined on, and their seat doesn't move.
- **What an ended person is shown is decided by their ending,** wherever their seat is: the `end` stage's page for `finished`, and for anything else the page the study gives under `endings`, or one built-in line.
- **The end view carries the completion code for that ending,** if the launch has one, and nothing else ever carries a code (ADR 15).
- **Someone whose session has ended can do nothing more:** continuing, answering, declining and sending a message are all refused.
- Step 5 adds the endings that need the lobby (nobody to be paired with, a partner who left, leaving, dropping out) to the same list, each with its page and its code.

## Alternatives

- **An ending as a kind of stage,** which a seat is moved to. A flow is a line of stages, and an ending is a way off the line from anywhere. In step 5 some endings happen before there's a seat at all.
- **The ending on the seat.** Simpler now, since the flow already lives there. But a session belongs to a participant (ADR 14), the code is owed to a person, and the lobby ends people who have no seat.
- **Work the ending out from events when it's needed.** It decides what someone is paid, so it should be one row that says so, not a query.

## Consequences

- **Until the lobby, the partner of someone who declines waits for nobody,** as with anyone who leaves (ADR 14). Nothing tells them.
- Through a seat's testing link several people can hold one seat. Each has their own ending, and when the seat reaches the end stage all of them who hadn't ended are finished.
- Every view now needs to know who it's for, not only which seat. That's one more small read for each view.
- A server copy learns that a connection's person has ended when it sends them their end view, and refuses their messages from then. Behind that, a chat that isn't open to a seat already refuses them.
