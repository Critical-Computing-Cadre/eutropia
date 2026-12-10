# 40. A second recruitment source: by link

**Status:** Accepted by Dominic, 2026-12-09, as the step 7c plan. Adds to [15](0015-prolific-by-hand-until-the-ledger.md) and [16](0016-one-participant-for-each-recruitment-id.md).

## Context

The India site of the verdict study can't recruit through Prolific, and its panel isn't chosen yet. Most panels work the same way: a person arrives by a link with the panel's id in it, and leaves through one of the panel's return links, such as one for finishing, one for being screened out and one for a full quota. Waiting for the panel would leave recruitment as the last thing built, close to the study's start.

## Decision

- **A study can say `recruit: { from: link, links: { … } }`.** `links` names a return link for each ending that has one. `finished` must have one; the rest are optional, and only endings the study can have may be named.
- **The return links are in the study's file,** checked by `study check` and frozen with the version: each is an `https` address (or `http` to this computer, for tests), and `{id}` is its only placeholder, filled with the person's id, URL-encoded.
- **The id comes in a parameter called `id`,** always: `…/?study=CODE&id=PANEL_ID`. The app reads it before it knows the study, so it can't be a setting. A panel lets a project's entry link put its own id placeholder anywhere, so `id=` fits any panel we know of.
- **An id from a link is treated as decision 16 treats a Prolific id,** compared within its own source: the same id is the same person from any browser, once per study across launches, and a team's blocklist applies (`pnpm study block --source link`). The same id at Prolific and at a panel is two people. A Prolific id in a link study's address is no id, and the reverse.
- **At the end, a Continue button goes to the return link for the way their part ended.** No code is shown, and nothing redirects by itself, so the debrief is read first. An ending with no link shows only its page. The return link is built in the one place a completion code is: only for the ending the person had, once it has ended.
- **The words about Prolific stay Prolific's.** A link study's people are told to open it "from the link you were sent", are told only "You can't take part in this study" when turned away, and press Continue at the end. The server's `no-id` and `not-eligible` answers name the source so the app can choose.
- **Bonuses stay Prolific's** (decision 31). A study with `bonuses` must recruit from Prolific.
- **The export** adds `recruited_from` and `recruit_id` to `people.csv`. The `prolific_*` columns stay, filled only for Prolific, so nothing written for the map task's exports breaks.

## Alternatives

- **The return links typed in at `study launch`, kept on the launch,** as Prolific's codes are. A pilot and a main run on different panel projects wouldn't need two versions, but the links would be in no file, checked by nothing, and easy to paste wrong. Decision 15 kept codes out of the study file because a code in git works for anyone in every launch. A return link is the panel's own address, the same for everyone, so that reason doesn't apply.
- **Codes per launch, shown on screen,** as with Prolific. This works only for a panel that takes codes, and most send people back by link.
- **The id's parameter as a setting.** The app would have to send every parameter in the address to find it. It can be added if a panel puts its own name on the link.
- **Waiting for the panel.** Recruitment would be built last, against the study's date.

## Consequences

- **Anyone can open a return link by hand,** and tell the panel they finished. Plain panel redirects work this way. Panels guard against it with signed links or by checking against the researchers' data; until then, the study team can check the panel's completes against `people.csv`.
- **A panel that needs more than `{id}`** (a second value echoed back, or a signature) needs an addition here: the app keeping more of the address, or the server signing. It wants the panel's documentation, not a guess.
- A pilot and a main run on different panel projects are two versions of the study.
- Nothing here has run against a real panel. `@eutropia/recruit/testing` has a stand-in for what a participant sees of one.
