# Architecture

A researcher with an account imports a study for their team and launches it. People who open the launch's link do the first stages alone, are matched in a lobby into worlds, each world in a cell of the study's design, and go through a whole session: pages, questions, a timed chat, a link out to a survey and back, and the end. A study can take its people from Prolific: each is known by their Prolific ID, and leaves with the completion code for the way their session ended. Or it can take them from a panel's link, with the panel's id, and send them back through the panel's return link for the way their part ended (ADR 40). People are matched in a lobby, a partner who goes away is waited for and then the study's rule is applied, and anyone can leave or report a problem. A study can offer suggested replies and put an AI in a seat. That is Phase 1a, whole: the admin app's monitor and the export are in. Phase 1b has begun. Its first step: a study can run rounds, seats can take roles that change from round to round, and the first task is a map task, where one person describes a route and the other draws it. Its second: a channel can be in a different state from round to round, with a label on each message, a page telling people about it, and a check that they understood. Its third: an AI spell-check corrects messages while they wait out their delay, and a word list flags or withholds messages. The full design is `Design plan v2` and `Phase 1a design` in the project's vault folder (see `CLAUDE.md`).

## What exists

| Part                    | What it is                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `apps/api`              | The server: a route to get in, a WebSocket, sign-in, monitor and export                                            |
| `apps/participant`      | The participant app, in Expo, for phone and web. One screen per stage                                              |
| `apps/admin`            | The researchers' app at `/monitor/`: sign-in and a launch's monitor page                                           |
| `apps/cli`              | `pnpm study` (validate, import, launch, stop, block, reports, export), `pnpm admin`                                |
| `packages/core`         | Shared schemas and types: a study, events, the socket's messages                                                   |
| `packages/features`     | What a seat can see or do, from template, study, cell and seat                                                     |
| `packages/accounts`     | Teams, researchers, roles, and passwords, started from Truman 3's                                                  |
| `packages/models`       | The one way to call a model: Anthropic's SDK, OpenAI-style servers, cost                                           |
| `packages/recruit`      | Prolific and panels' links: completion codes, return links, the links to give out, the bonus client, and stand-ins |
| `packages/db`           | Tables, migrations, and `recordEvent`, the only way to write an event                                              |
| `packages/study-export` | A study's data as CSV files that join on ids, with a codebook                                                      |
| `packages/study-files`  | Reads and checks a study folder: the main file, pages, questions                                                   |
| `packages/tasks`        | Tasks beside the chat: the map task's maps, strokes, and scoring                                                   |
| `packages/mediators`    | The spell-check's checks and the filter's word matching, as plain functions                                        |
| `e2e`                   | Two real browsers on two copies of the server                                                                      |
| `tools/load`            | Measures delivery time with many pairs at once                                                                     |
| `tools/spell-measure`   | Measures the spell-check against the real model, with made-up messages                                             |
| `studies/examples`      | Example studies, used by the tests                                                                                 |

## The path of a message

1. The app sends `send` down its WebSocket, with an id it made up, so sending again is safe.
2. `acceptMessage` stores the message as typed, and one **delivery** for every seat in the world. The sender's own is due at once. Everyone else's is due by the study's delay rule, and no earlier than the sender's previous message to them. Each delivery keeps the steps that got it there.
3. **Filters** that run in the channel's state read what was typed, in the same transaction, and each match is a row in `mediations`. `flag` delivers the message and lists it on the monitor; `withhold` delivers it only to the sender, who isn't told.
4. **A spell-check** that runs there, on a message not withheld, is a `pending` row in `mediations`, due 250 ms before the partner's copy, and a `spell` job (ADR 28). The job asks the model for the message corrected, inside the time left, and the study's checks decide. It settles the row and, only if the correction is applied, changes the words of the partner's copy, keeping the spacing as typed. The sender's copy is never changed.
5. `releaseDue` runs when something comes due, and on a timer. It works a seat at a time: it locks each world with something due, then each seat that has something due. It settles as `late` any spell-check still pending on a message it's about to release, so a message is never held for one. Then it gives each due delivery the next number in that seat's sequence, and announces the seat on the Postgres channel `eutropia_seat`. The announcement holds ids, never words.
6. Whichever copy of the server holds that seat's connection reads everything after the last number it sent, and sends it.
7. An app that reconnects says the last number it has, and gets everything after it.
8. Every step is an event, written by `recordEvent`. Message text, typed or corrected, is never in an event.

**The lock order for a message,** from the paragraph "A world, then its seats" below: the release takes worlds (`key share`), then seats, then mediations, then deliveries. The spell job takes the world (`key share`), then its one mediation, then that message's deliveries, and takes no seat. Whichever settles a mediation first decides the partner's copy; the other finds it settled and leaves the copy alone. `acceptMessage` only inserts mediations, so it holds no lock on one anyone else is waiting for.

Typing and who's online are not numbered and not saved as deliveries. They travel between copies on a second channel, `eutropia_live`. Who's online is kept in the table `seat_connections`, which each copy refreshes for its own connections, so a copy that dies stops counting.

A connection that says nothing for 25 seconds is closed by the server. The app says "still here" every 10.

## The flow

A study's `flow` is a list of stages: `page`, `questions`, `activity`, `link`, `end`. Pages are Markdown, read into blocks of text when the study is imported, so a frozen version holds everything and the app never parses anything.

- **A seat has a place.** `seats.stage_key` is the stage it's on, and it's null until someone first opens the seat. Only the API changes it, with the world's row locked, so two seats of a world never change its flow at once.
- **A world, then its seats.** Any transaction that locks both a world's row and some of its seats' rows locks the world first. A change to the flow takes `worlds … for update` and then updates seats. `releaseDue` takes `for key share` on each world with something due, which waits for any change to that world's flow, before it locks the seats, and locks only seats in worlds it holds. It has to lock the world anyway: the `delivery.released` events it writes have a foreign key to the world, and checking that takes `key share` on the world's row. Taken after the seats, that lock deadlocked with a stage change that held the world and wanted a seat. A new transaction that touches both follows the same order. After its seats, `releaseDue` locks the pending spell-checks (`mediations`) of the messages it's about to release, to settle them as late, and only then their deliveries. The spell job takes the world (`key share`), then its one mediation, then that message's deliveries, so the two agree: whichever settles the mediation first decides the partner's copy, and the other finds it settled. `acceptMessage` is the one exception: the foreign keys on what it writes take `key share` on the sender's and receivers' seats and then on the world, so it takes the world's lock after its seats. That's safe because `key share` doesn't conflict with an update to a seat that leaves its key alone, which is the only kind a stage change makes. So the rule depends on seats only ever being updated without touching their keys, and on nothing taking `for update` on a seat or deleting one; a change that does either has to look at `acceptMessage` again. Two other ways were considered. `skip locked` on worlds in `releaseDue` would leave a world's deliveries waiting whenever its flow was changing, and release them late for no reason. Locking seats first in the flow paths would mean knowing which seats a change will touch before locking the world that decides it, and every flow path would have to change.
- **The app is sent the seat's place whole** (`flow`): what to show now, and a version number that goes up with each change. It's sent on every connection and whenever it changes, so an app that was away needs no history. The app draws it and decides nothing. Deliveries are numbered; a place is not (ADR 11).
- **A timed activity is a row** in `activity_runs`, with its end time. It starts when the first seat arrives, or when all have (`start: together`). Every copy of the server looks for runs that are due, five times a second, and the first to see one ends it and moves everyone on. No connection has to be open for that.
- **A message is taken only while the chat is open** to its sender. Anything else gets `closed`, and the app shows "Not sent".
- **Answers** live in the `answers` table and nowhere else. The log says which questions were answered, never what was said.
- **A link out** carries the seat's and world's ids, and the address that brings the browser back. Coming back moves the seat on. It doesn't prove the survey was done; joining on the ids does.
- **Features** are worked out per seat (template, then study, then the world's cell, then seat) and enforced by the server (ADR 10).

## Rounds, roles, and the map task

- **A `rounds` stage is written out into ordinary stages** when a study is checked (ADR 25): `round-0` for the practice, then each round's `before` stages, the round (`round-1` and on), and its `after` stages with the round's number added (`change-1`, `score-1`). Each round is an `activity` that carries its number, its task and the role that can finish it. A frozen version holds the written-out flow, so the server only sees ordinary stages.
- **Roles** are listed in the study (`roles: [giver, follower]`). Each world draws a first seat (`worlds.first_seat`), which holds the first role in round 0; every seat moves one role on each round (`roleOf`).
- **A round's map comes from the world's cell** (`mapFor`): a level gives rounds their maps by number, and the practice has its own. When a round starts, its row in `rounds` keeps the map and each seat's role.
- **The task panel** shows each role its own view of the map, from data in `tasks` (ADR 26). Only the follower draws: each `stroke` (a line, undo or clear) is kept in `strokes`, and only that seat is ever sent its drawing. The giver is never sent one.
- **A round ends** by the follower's Finish, the timer, or a dropout, through the same path as any timed activity. It's scored then, by `scoreMap` in `packages/tasks`, and a `score` stage shows the same result to both people.
- `studies/examples/map-task` is the example; `load-rounds` is the load test with drawing, and with the spell-check on (`tools/load --example load-rounds`).

## Channel states, tellings, and checks

- **A channel can have states** (ADR 27): each has a label shown under every message written in it, a telling (a page about the channel), an announcement for a change to it, the mediators people are told run (`claims`) and the ones that do (`mediators`). The world's cell picks a state for each round, beside its map (`stateFor`), and the round's row in `rounds` keeps it. Both people see the same label on a message; the app is sent the label and page text, never the state's key, claims or mediators.
- **A `telling` stage** shows the telling of the state of the next round on its channel (`stateAhead`), or with `announce: true` its announcement.
- **A `check` stage** asks one question whose right answer depends on that state, with a few tries. Each try is kept in `check_tries` with its number, so a try sent twice counts once. A world where someone ran out of tries without the right answer is flagged in the monitor and the export. **A check is skipped in states its `answers` leaves out:** every seat goes past it unseen, and the log has `check.skipped`.
- **A claim that doesn't run is deception.** `study validate` lists it, and the study has to name a debrief page after the last activity in `tellings.debrief`.

## Accounts and teams

Copied from Truman 3 and cut down (ADR 12). A **team** owns studies. A **researcher** signs in with an email and a password, and has a role in each team they're on: owner, editor, or viewer. Accounts are made from the command line, with `pnpm admin`, which prints a generated password once.

The API has `POST /admin/login`, `POST /admin/logout`, and `GET /admin/me`. A session is a random token in an httpOnly cookie, and only its hash is stored. Sign-in gives the same answer for a wrong password and an unknown email, and is limited to ten tries a minute for one account from one address.

**Nothing checks a role yet.** The command line talks to the database directly, as Truman 3's does, so anyone who can run it can do anything. Roles start to matter when the admin app can launch a study or show data.

## The design, a launch, and getting in

- **A design** is factors with levels, in the study's file. Every combination of one level from each factor is a **cell**, named by its level keys joined with dots. A level can change features for the whole world or for one seat. `cells(study)` lists them.
- **A launch** opens one frozen version to participants (ADR 13). It has a public code, which the study's link carries (`/?study=<code>`), a seed, and a counter. A study has one launch open at a time. `study stop` closes it to new people, and those already in carry on.
- **A world's cell** comes from `cellAt(study, seed, position)`: in shuffled blocks that hold every cell equally often, or at random. The same seed and position always give the same cell, and a world's cell is written once, when the world is made.
- **Getting in.** `POST /enter` with the study's code makes a participant on the study's first stage, with no seat and no world. Seats come from the lobby (below).
- **Coming back.** The browser keeps the session for that study and sends it with the code. A session of that launch gets the same seat back, even after the launch is closed. So a reload, or the trip back from a survey, is the same person, and the address a survey is given has no secret in it.
- **A session belongs to a participant,** and the participant holds the seat.
- **A seat's own link** (`/?link=<token>`, from `study dev-world`) is a door for testing. It carries a secret, can be used many times, and each use is a new participant.

## The lobby, dropouts, leaving and reporting

- **A participant before a seat** has their own place in the flow (`participants.stageKey`). The stages before the lobby are done alone. `personView` is the view every connection is sent: the person's own place, or their seat's once they have one.
- **The lobby** is a stage (`step: lobby`). A study that doesn't write one is given one first. When as many people are waiting, with their page open, as the study has seats, `matchLaunch` makes a world at the launch's next position, in its cell, seats the longest-waiting people in the study's order, and moves every seat to the stage after the lobby (ADR 18). It runs under the launch's row lock, and nothing else makes a launch's worlds.
- **A connection belongs to a person.** It has no seat until they do. When they're matched it takes the seat, and the app is sent `ready` again with everything about the seat.
- **The wait limit** is the lobby's `waitSeconds`. Someone still there when it runs out ends as `no-partner`.
- **Away** is having no open connection, kept as `participants.awaySince` from the database's clock. Someone away longer than `dropout.graceSeconds` while they're being waited for (in the lobby, or in a world that still has a chat ahead) ends as `dropped`. Then `dropout.others` says what happens to the rest: `end` (they end as `partner-left`) or `continue` (ADR 19). Nobody is dropped at a survey link, or once the chat is over.
- **What the others are told** is `partner` on their place in the flow: `here`, `away` with the time by which the person has to be back, or `gone`.
- **Leave the study** ends someone as `left` from anywhere, and applies the same rule to the others at once. It isn't withdrawal: nothing is removed.
- **Withdrawal (ADR 34)** overwrites everything a person wrote. They ask on a study's `withdraw` page, or a researcher asks for them after their session (`pnpm study withdraw`, or `POST /admin/participants/:id/withdraw`); `askToWithdraw` (`packages/db`) records it. `withdrawSweep` (`apps/api/src/withdraw.ts`), on each beat after the ledger, overwrites their words once their session is over and their world can't still be owed a bonus. Rows are kept and their words emptied, so the export still joins; `people.csv` has `withdrawn_at`. A new table that holds people's words has to be added to the sweep: its test searches the whole database for a marker the person wrote.
- **Simulation (ADR 35).** `pnpm study simulate <name>` opens a launch marked `simulated`, starts its own copy of the server with a stand-in model (`--live` for the real ones), and runs simulated players (`apps/api/src/simulate`) through every cell over the same WebSocket protocol as the app. People in a simulated launch need no Prolific ID; the payer never pays one, the export leaves it out unless it's named, and the monitor marks it. The copy takes only its own launch's model jobs, and other copies never take a simulated launch's (`takeJobs`), so a simulation can share a database with a running study. The report is built from the launch's export: the stages each seat entered, how rounds ended and scored, endings, check flags and withdrawals, by cell. In a scripted study, players open each group and tap a quick reply or type when a member asks them something; the player who misses every check also stays silent, so a missed window is in the report. In the Messenger look, players also react, quote the question, forward and open articles, each by their seed, and the report says how often, from the export.
- **The fields the analysis needs.** `REQUIRED_FIELDS` (`packages/study-export/src/required.ts`) lists each item of the Report's logging lists and the Blame case study, with the export's file and column and when it may be empty. `study simulate` checks every run against the part a study has (`requiredFor`), and that everyone answered each question they reached (`unanswered`); the codebook prints the list. A model call records its key's fingerprint and the address it went to (ADR 36).
- **Report a problem** stores the person's words with where they were (`reports`). It ends nothing. `pnpm study reports <name>` lists them.
- **Going to a stage, and replacement (ADR 29).** `dropout.others` can name a stage (`{ goTo, notice? }`), and a study can set `reports: { goTo }`. `moveTo` (`apps/api/src/flow/advance.ts`) then moves a seat to that stage under its world's lock, records `seat.moved` with the stages passed over (`skipped`), and the seat shows `flow.notice` while it stays there. A report from a chat moves both seats, and the partner is never told it was a report. A study that sets `replace` names, per cell, the questions stages every seat must answer for a world to count (`completeStages`, `isComplete` in `packages/core`). When a seat ends early or is moved past them, `noteIncomplete` adds a `replacements` row and records `world.incomplete`. The lobby's world-making takes the oldest waiting replacement for the launch, under the launch's lock, and the new world gets the stored cell, no position and `replaces_world_id`, so the list made in advance is unchanged. A world is replaced once, and a world made for an AI fallback takes none. **The lock order** is set out once, in ADR 29 ("Lock order"); read it before taking a lock in a new place. The export has `moves.csv`, and `worlds.csv` says what replaced what and whether each world is complete.
- **Holds and the away limit (ADR 30).** A questions stage can hold an answer for the partner (`holds`: a question, optionally only for some options, and the `held` stage that shows it). When the answers are stored, `makeHolds` (`apps/api/src/flow/holds.ts`) writes a `held_items` row for each of the world's other seats that a person holds (an AI seat gets none and passes a `held` stage by itself), in the same transaction, and records `held.made` with ids and the word list's verdict, never the words. A seat already on the `held` stage has its flow version bumped so the item appears. The `held` stage reads its items when it's shown, by `heldFor`, and never lists a note the filter's `notes: withhold` kept back; the writer is told nothing, and the monitor lists such notes. The round an answer belongs to is found from its stage key by `roundAfter`, a heuristic (ADR 30). `dropout.awaySeconds` ends someone who is seated and away longer than that (only that limit, not the grace period) on a stage with no chat ahead, other than an activity, link or end stage, as `dropped`, and runs `noteIncomplete`. Someone who has answered every stage their cell requires, or whose study requires none, is not dropped. It doesn't run the dropout rule, since the partner carries on. The export has `held.csv`, with no words, and a split answer in `answers.csv` is JSON.
- **The sweep.** Each copy of the server, five times a second, ends chats that are due, lets go of people whose wait has run out, matches whoever is waiting, and drops whoever has been away too long. Every one of those times is in the database, so a restart loses nothing.

## Models, suggestions, and AI partners

- **`packages/models`** is the only way to call a model (ADR 20). `callModel` checks the study's spending limit, calls inside a time budget, and records the call in `model_calls`: settings, what went in and out, status, time, tokens and cost. The event log says only that a call happened. Prices are a dated table in `prices.ts`.
- **Model work is a job** in `model_jobs`, taken by one copy of the server at a time.
- **Suggested replies** are a mediator (ADR 21): a message from someone else delivered to a seat with the `suggestions` feature asks for a set, from the study's model inside its budget, or from its list. The set is stored in `suggestions` and sent to that seat. A message records which suggestion it began as.
- **An AI is a participant in a seat** (ADR 22): a seat the study gives to an AI, or the other seats when someone's wait runs out and the lobby falls back to one. The person is told first, unless the study hides it. The AI replies through `acceptMessage`, after typing, and moves through the flow by itself.
- **The key** is `ANTHROPIC_API_KEY` in `.env`. Tests never use it: they run against a stand-in that speaks both APIs. `pnpm test:live` makes four real calls, and `tools/spell-measure` sends 300 made-up messages through the spell-check, for about a cent and a half.
- `studies/examples/smart-replies` is the example: suggestions for one seat or both, by condition, and an AI partner for anyone nobody comes for.

## Languages, message kinds, and scripted members

- **The app's own words** come from one table, `interfaceTexts` in `packages/core`, with English defaults (ADR 32). A study sets `language` (a tag such as `en`, `hi` or `hi-Latn`) and can give its own words for any key in `texts/<language>.yaml`. The server sends the seat's resolved table in `ready`, sets the page's `lang` and `dir` from it, and `people.csv` records each person's language. Each site of a study in two languages is its own study. Devanagari is drawn in Noto Sans Devanagari, which the app carries and a page downloads only when it shows Devanagari.
- **A study chooses a template and a theme** (ADR 38): `plain` or `messenger`, light, dark or the device's. The template sets the default features, under the study's, cells', seats' and rounds'. Every colour in `apps/participant/src/theme.ts` is a CSS variable that the page sets from the template's light or dark palette, so no screen knows which it's in.
- **A message has a kind** (ADR 33): `text`, `image` or `card`, in `messages.kind`, with anything beyond text in `messages.content` and each seat's copy. Images and cards are the study's own files, never uploaded: `study import` stores images in `media`, beside their version, served at `/media/<version>/<key>`. `forwarded` is a mark, not a kind. People send only text.
- **A scripted seat** (ADR 37) only ever posts its round's script. A script is a file chosen by the world's cell, as a map is: a group, its cast, and lines timed from the round's start. A round with a script waits on a chat list (`chats`) until the person opens the group, which starts its clock: `openChat` (`apps/api/src/scripts.ts`) writes its lines to `script_lines` with due times from Postgres, and `playLines`, on each beat, takes the due ones (`skip locked`), shows typing, and posts each through `acceptMessage`, outside the delay rule and the mediators. A study with one person's seat and the rest scripted matches at once in the lobby, and needs a debrief.
- **A response window** (ADR 37, `apps/api/src/windows.ts`) is opened by a line with `window:`, in the same transaction as the line, and closes at the line's time plus its length, whatever the person does. The first tap of a quick reply (the client sends only its key) or typed message answers it, in `acceptMessage`'s transaction; `closeWindows`, on each beat before `playLines`, closes the rest as `missed`. The export has `windows.csv`, and the events say how, never what.
- **The Messenger look** (step 7b, `apps/participant/src/messenger`) draws a scripted round and its chat list as a phone's group chat app: `ChatList`, `GroupChat` and `Bubble`, with the action menu, the forward sheet and the article page. The rest of a study keeps the Plain layout in the Messenger colours. Only the web app runs it, so its scrolling uses the page's own events. Everything it draws comes from the server's view and deliveries, so a reload shows the same chat:
  - **Read ticks:** the person's own message carries `ticks: { deliveredAt, readAt }`, known when it's accepted, since the members are scripted (`read:` in the script). The app turns them over by the server's clock. `deliveries.read_at` is in `shown.csv`.
  - **Reactions, replies and forwards are tables** (ADR 39): `reactions` (a row for each change, the latest standing), `messages.reply_to`, and `forwards` (the chats picked, one row for each client id). Members react and reply from their scripts (`react:`, `reply:`). The server allows each only on a message of the round the seat is in now (`roundMessage`, `apps/api/src/round-message.ts`), and a change of reactions is announced between copies with ids only.
  - **A card opens its article** (`platform.links: article`, the default), which the study writes as `articles/<key>.md`, one for each language its cells use. It travels inside the card's content, so the app never learns a card's key. `article_views` keeps when it opened and closed, by the server's clock, and how far down it was read. With `links: notice`, a card says links don't open in this study.
  - The export adds `reactions.csv`, `forwards.csv` and `articles.csv`, and `requiredFor` asks for them in a Messenger study.
- `studies/examples/group-verdict` (English) and `group-verdict-in` (Hinglish) are the example: five scripted group chats in the Messenger look, a Latin square of rumors crossed with the verdict's source. The members react to the verdict and to the person's answer, and quote it, the same way in both credits.

## Prolific, and how a session ends

- **A study says it recruits** with a `recruit` section: `from: prolific`, and `codes: each` or `codes: one` (ADR 15). Without it, anyone with the link gets in and there are no codes.
- **Someone is their Prolific ID** (ADR 16). Prolific puts `PROLIFIC_PID`, `STUDY_ID` and `SESSION_ID` in the address, the app sends them with the study's code, and the server keeps them on the participant. The same ID gets the same seat back from any browser. The link with no ID lets nobody in.
- **The door.** An ID on the team's blocklist, or one that took part in an earlier launch of the same study, is turned away with one sentence that doesn't say why. The reason is in the event `entry.refused`. `pnpm study block --file ids.txt` adds IDs, for the team or with `--study` for one study.
- **An ending** is how someone's part in the study was over: `finished`, `declined`, `no-partner`, `partner-left`, `left` or `dropped`. It's on the participant, written once (ADR 17). A study can give a page for each under `endings`, and there's a built-in line for any it doesn't.
- **Completion codes** are made by `study launch`, one for each ending the study can have, and printed once with the link to paste into Prolific. A code reaches someone only in their end view, after their session ended that way. The end page shows it, with a button that hands it to Prolific.
- **Only bonuses call Prolific's API** (below). A researcher sets the Prolific study up by hand. `@eutropia/recruit/testing` is a stand-in for the two things a participant sees of Prolific, and for the two bonus calls of its API, and the browser tests use both.

- **A panel's link** (ADR 40): `recruit: { from: link, links: { finished: "https://…{id}…", … } }`. The app sends `id` from the address. The id follows the rules above, within its own source, and the end page's Continue button goes to the return link for the way their part ended, with `{id}` filled in. `study launch` prints the link to give the panel (ending `id=`) and the return links to set up there.

To set a study up on Prolific: add `recruit` to its file, import and launch it with `--base` set to where the app is served, paste the printed link in as the study's URL, add each printed code with the action printed beside it, and set the device filter to desktop.

## Bonuses

A study with `bonuses` pays each pair one partner's split of the money from each round, through Prolific (ADR 31).

- **The ledger.** On each beat, `oweBonuses` (`apps/api/src/bonuses/ledger.ts`) finds worlds where everyone finished, nobody was moved and the world wasn't noted incomplete. For each paid stage it draws a seat once (`draws`), and writes what each person is owed, one row a reason (`ledger`).
- **The payer.** `payBonuses` (`apps/api/src/bonuses/pay.ts`) turns a world's unpaid rows into one Prolific bonus. It sets the bonus up under the study's advisory lock and inside the cap (fees included), claims it, and pays it. Anything after the claim but success makes it `uncertain`, for a person to settle with `pnpm study payment <id> --paid` or `--not-paid`.
- **The token** is `PROLIFIC_TOKEN`, a server secret. Outside production the client goes only to `PROLIFIC_API_URL`, a stand-in; with neither, payments are off.
- **The monitor** shows owed, paid and waiting, the cap, and the payments that need someone. Owners and editors can pause a launch's payments there, or with `pnpm study payments pause <launch>`.
- **The export** has `ledger.csv`, `draws.csv` and `payments.csv`.
- **Locks** are in ADR 29's statement: the ledger takes the world's lock, and the payer takes none.

## Running a pair on your machine

```
docker compose up --detach --wait
pnpm db:migrate
pnpm admin setup "My Lab" my-lab me@example.org "My Name"   # once: a team, and its owner
pnpm study import studies/examples/day-out
pnpm dev:api                                   # the server, on port 3000
pnpm --filter @eutropia/participant web           # the app, on port 8081
pnpm study launch day-out                      # prints the study's link, and its cells
```

Open the link in two browsers that don't share storage: two different browsers, or one normal window and one private window. Two tabs of one browser are one person. Each goes through the welcome page and two questions alone, and then waits in the lobby until the other gets there. `pnpm study stop day-out` closes it to new people.

To try a study that recruits, take the `#` off the `recruit` lines at the end of `day-out`'s `study.yaml`, import and launch it again, and add `&PROLIFIC_PID=me-1` to the link, with a different made-up ID in each browser. The same ID is the same person, so use a new one for each go.

To open one seat directly, `pnpm study dev-world day-out --cell hidden.one` makes one world in that cell and prints a link for each seat. `studies/examples/pair-chat` is the smallest study: one chat that stays open.

From step 7 the first migration is frozen and every change to the tables is a migration that only adds (ADR 23), so a local database is updated by `pnpm db:migrate`, not made again.

## The model

- **Study.** What a researcher builds, saved as frozen versions.
- **Design.** The conditions, declared once. The platform produces the full assignment table from it.
- **World.** One running copy of a study: one pair's session, or one copy of a workspace. It can last minutes or weeks.
- **Seat.** A place in a world, with a fixed key (`a`, `b`). Filled by a participant, an agent, or a researcher. A **role** (giver, follower) can move between seats from round to round.
- **Flow.** The stages a seat moves through: pages, questions, a lobby, an activity, the end. A `rounds` stage repeats an activity, with stages around each round, and is written out as ordinary stages.
- **Channel.** Where conversation happens inside a world. Text first.
- **Message and delivery.** A message is stored as typed. Each person who should see it gets a delivery: the text they're shown, its label, and when it arrives.
- **Mediator.** A part that acts on a channel at a fixed point: while composing, between sending and delivery, or on a timer. It has a time budget, checks, and a fallback.
- **Telling.** What each seat is told about the channel, set apart from what the mediators do.
- **Task.** An optional panel beside the conversation, with a view per role and a scoring function. The map task is the first.

A **feature** is one thing a member can do or see, such as reactions or read receipts. A **template** is a named set of features with a layout and a look.
