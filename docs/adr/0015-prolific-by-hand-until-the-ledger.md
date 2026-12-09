# 15. Prolific is set up by hand until the ledger

**Status:** Accepted. Partly superseded by [31](0031-the-platform-pays-bonuses.md): the platform calls Prolific's API to pay bonuses. The rest of the setup is still by hand. A second source, a panel's link with return links in the study's file, is [40](0040-recruiting-by-link.md).

## Context

Step 4 of Phase 1a is Prolific: completion codes for each way a session can end, one session for each Prolific ID, and a blocklist. Truman 3 has a client for Prolific's API that makes a draft study, approves submissions and pays bonuses. Phase 1a pays nobody a bonus, and the ledger that decides who is owed what is Phase 1b.

## Decision

- **Nothing calls Prolific's API yet.** A researcher makes the Prolific study by hand, and pastes in two things `study launch` prints: the study's link with Prolific's three placeholders on it, and the completion codes.
- **A study says where its people come from** in a `recruit` section of its file: `from: prolific`, and `codes: each` (a code for every way a session can end, the default) or `codes: one` (a single code, for people who finish; everyone else is asked to return the submission).
- **Codes are made by `study launch`, new for each launch,** and stored on the launch. They are printed once. They aren't in the study's file, the event log, or the server's log.
- **A code leaves the server in one place:** the end view of someone whose session has ended that way. Nothing sent before that holds any code.
- **Where a code is handed back is a setting,** `PROLIFIC_COMPLETE_URL`, which only tests change. They point it at a stand-in.
- **The stand-in** (`@eutropia/recruit/testing`) plays the two things a participant sees of Prolific: being sent to the study with ids in the address, and landing back with a code. It's written from Truman 3's Prolific code, which was written from Prolific's documentation. Nothing here has run against the real Prolific.

## Alternatives

- **Copy Truman 3's client now, and have `study launch` make the Prolific draft.** It needs a Prolific token stored encrypted, a project to put drafts in, and review rules, none of which Phase 1a uses. It comes with the ledger.
- **Codes written in the study's file.** They'd be in git, and the same for every launch, so a code from a pilot would still work in the main run.
- **Codes pasted in from Prolific.** Prolific can make codes itself. Then the researcher makes the Prolific study first and gives the codes to `study launch`. It's one more thing to type and get wrong. It can be added as an option without changing anything else.

## Consequences

- A researcher has to copy the codes when they launch. If they lose them, they're in the `launches` table.
- A mistake in the hand set-up (a code pasted against the wrong action) isn't caught by anything here.
- The first run against the real Prolific is on staging, in step 7. Until then the entry link and the completion address are as the documentation reads.
- Each ending added later (step 5 adds four) needs a line saying what to choose for it in Prolific.
