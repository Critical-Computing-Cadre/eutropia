# 34. Withdrawal overwrites what a person wrote, once their bonus is worked out

**Status:** Accepted, 2026-12-06. Dominic agreed the plan for Phase 1b step 6, which carries these calls.

## Context

A participant can ask for what they wrote to be withdrawn: on a page the study offers after the debrief, or later by asking the research team. Phase 1b's design settled what that means (section 6): everything the person wrote goes, for good; that each message existed, when, and its length stay, so the partner's replies still have a timeline; the round's timing and score stand. The export marks the person as withdrawn. The withdrawal itself is an event with who asked and when, and no content.

Three things made it less simple than deleting their rows:

- **Bonuses.** In `map-task` one partner's money split per round is drawn, and pays both people. A split erased before the draw would cost both of them their bonus.
- **Words are in more places than `messages`.** Every copy of a message (`deliveries`), a spell-check's correction of it and the check details that quote it (`mediations`), answers, notes' filter matches, reports, strokes, comprehension tries, suggestions made for the person, and model calls. A suggestion or an AI partner's call is recorded under the _other_ seat, but its input is the whole chat (ADR 20).
- **The partner's own data,** which isn't the withdrawn person's to remove.

## Decision

- **Asking and overwriting are two steps.** `askToWithdraw` (in `packages/db`, used by the participant's page, the admin route and the CLI) records who asked and when, with a `withdrawal.asked` event. `withdrawSweep`, on each beat after the ledger, overwrites the words of everyone who asked, once two things are true:
  - their session is over, so nothing they write later is missed;
  - nothing in their world is still on its way to a model: no unfinished job, and no spell-check still pending. A model's answer would otherwise write the words it was sent after the overwrite;
  - their world can't still be owed a bonus: the study pays none, or the ledger is written, or the world was cut short.

  In `map-task` that's within a minute of the pair finishing. Everyone waiting is looked at on each beat, and only those ready take its places, so people waiting on a partner can't hold up the rest.
- **A report sent after asking keeps that there was one, and no words.** Reports are allowed after the end, and the overwrite happens once.
- **What's overwritten,** in one transaction under the world's lock (ADR 29):
  - their messages' text, and every copy of it;
  - every answer they gave, of every kind, as JSON `null`;
  - their reports;
  - corrections of their messages, the checks' details and the filter's matches;
  - their notes' filter matches;
  - their strokes' points, as `[]`;
  - their tries' options at a comprehension check. These are keys the study wrote, not their words, and the `check.tried` event keeps the key too;
  - the suggestions made for them;
  - the output of the model calls made for their seat;
  - the input of _every_ model call in their world.

  Text becomes empty. Nothing is deleted, so every id the export joins on still joins.
- **What stays:** that each thing existed, and when; each message's length, kept in `messages.chars` before its text goes; a correction's status; a try's right or wrong, and so the world's check flag; rounds, scores and timings; the ledger, draws and payments; their ending and completion code; and their Prolific ID, which is needed to pay them, to keep them from entering again, and to answer Prolific.
- **Their notes aren't shown from the moment they ask,** even before the overwrite.
- **The partner's own words, answers and suggestions stay,** though they may answer or quote the withdrawn person. They're the partner's.
- **Someone who came by a seat's testing link has nothing to withdraw.** They aren't in a launch's data, and they share the seat with every other tester.
- **A researcher can withdraw someone only after their session has ended,** through `pnpm study withdraw <participant id or Prolific ID>` or `POST /admin/participants/:id/withdraw`, for the study team's owners and editors.
- **It can't be undone.** The words are overwritten, not hidden. Database backups keep older copies until they expire (one day on staging; production sets its own). The consent text should say so.
- **In the export,** `people.csv` has `withdrawn_at`, `messages.csv` has `chars`, and the codebook says which fields are empty for someone withdrawn.

## Alternatives

- **Delete their rows.** Simpler, but the partner's replies would lose what they answered, the export's joins would break, and the timing the analysis needs would go.
- **A hidden flag, leaving the words in place.** Easy to undo, which is the problem: the words would still be in the database and in every backup made afterwards, and an export that forgot the flag would show them.
- **Overwrite at once, and keep the bonus from the ledger later.** The draw needs the splits, so either the withdrawn person's split would be dropped from the draw, which changes the partner's chances, or the bonus would have to be worked out early, before the pair finished. Waiting a minute is simpler.
- **Overwrite the partner's quotes too.** Searching the partner's words for the withdrawn person's would remove the partner's own words, and would miss paraphrase anyway.

## Consequences

- A study without a `withdraw` stage behaves as before; researchers can still withdraw people from it.
- A study that adds a table holding participants' words has to add it to `withdrawSweep`. The test searches every text and JSON column of the whole database for a marker the person wrote, so a table left out fails it.
- An AI's seat goes past a withdraw page by itself, as it does other pages.
- Phase 2's admin tools can add a button that calls the same route.
