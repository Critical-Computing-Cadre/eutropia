# 16. One participant for each recruitment ID

**Status:** Accepted. Decision [40](0040-recruiting-by-link.md) applies the same rules to an id from a panel's link, compared within its own source.

## Context

Since step 3, a participant is whoever holds the session a browser kept (ADR 14). That made two people on one computer one person, let one person in two browsers be paired with themselves, and made a new person of anyone whose browser kept nothing. A study that recruits from Prolific is told who each person is: Prolific puts their ID in the address.

## Decision

In a study with a `recruit` section:

- **Someone is their Prolific ID.** The link works only with one in it. A study without `recruit` works as before, and takes no notice of an ID.
- **The same ID in the same launch is the same participant, in the same seat,** from any browser. They get a new session each time they arrive without one, and their earlier sessions stay good.
- **A session the browser kept counts only if it belongs to the ID in the address.** So two people on one computer are two people.
- **The ID stays in the address,** and in the address a survey uses to send someone back. A reload is the same person even where the browser keeps nothing.
- **An ID can take part once in a study, across its launches.** Someone from an earlier launch is turned away from a later one.
- **A team can keep IDs out,** of one study or of all its studies (`pnpm study block`). The list is looked at only when someone new arrives: blocking someone who is already in doesn't remove them.
- **Someone turned away is told one thing, whatever the reason.** The reason and the ID are in the event `entry.refused`.
- **An ID is stored as it was given,** on the participant, with Prolific's names for its study and submission. The export needs it. It is never written to the server's log. It has to be 1 to 64 visible characters with no spaces. Nothing more is checked, so made-up IDs work in tests.
- The launch's row lock, which already seats people one at a time, is what stops one ID becoming two people. A unique index is behind it.

## Alternatives

- **Refuse a second arrival of the same ID.** Then a reload in a browser that keeps nothing, or a switch from phone to laptop, locks a real participant out of a study they're half way through.
- **Once per launch, not once per study.** Then a pilot's participants could take the main run. A researcher who wants them back can say so, and it would be a setting.
- **A signed token in place of the bare ID.** Prolific gives nothing to sign with. The ID is all there is.
- **Hash the ID.** It has to be joined to Prolific's own records, and to a survey's, as it is.

## Consequences

- **Anyone who knows someone's Prolific ID and the study's link can open that person's session.** Truman 3 accepts the same. A participant's ID is known to them, to Prolific, and to the researchers.
- One person can be connected from two browsers at once. Both see the same seat.
- A session is never ended by a newer one, and sessions don't expire yet.
- IDs are personal data in the database and in the event log. Withdrawal and export have to treat them so.
- A study's own testers need a made-up ID in the link (`&PROLIFIC_PID=me-1`), a new one for each go.
