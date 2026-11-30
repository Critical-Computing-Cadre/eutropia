# Architecture

A researcher with an account imports a study for their team and launches it. People who open the launch's link are seated in worlds made as they arrive, each world in a cell of the study's design, and go through a whole session: pages, questions, a timed chat, a link out to a survey and back, and the end. That is steps 1 to 3 of Phase 1a. There is no lobby, no Prolific, no admin app, and no AI yet. The full design is `Design plan v2` and `Phase 1a design` in the project's vault folder (see `CLAUDE.md`).

## What exists

| Part                   | What it is                                                              |
| ---------------------- | ----------------------------------------------------------------------- |
| `apps/api`             | The server: a route to get in, a WebSocket, and sign-in for researchers |
| `apps/participant`     | The participant app, in Expo, for phone and web. One screen per stage   |
| `apps/cli`             | `pnpm study` (validate, import, launch, stop, dev-world), `pnpm admin`  |
| `packages/core`        | Shared schemas and types: a study, events, the socket's messages        |
| `packages/features`    | What a seat can see or do, from template, study, cell and seat          |
| `packages/accounts`    | Teams, researchers, roles, and passwords, started from Truman 3's       |
| `packages/db`          | Tables, migrations, and `recordEvent`, the only way to write an event   |
| `packages/study-files` | Reads and checks a study folder: the main file, pages, questions        |
| `e2e`                  | Two real browsers on two copies of the server                           |
| `tools/load`           | Measures delivery time with many pairs at once                          |
| `studies/examples`     | Example studies, used by the tests                                      |

## The path of a message

1. The app sends `send` down its WebSocket, with an id it made up, so sending again is safe.
2. `acceptMessage` stores the message as typed, and one **delivery** for every seat in the world. The sender's own is due at once. Everyone else's is due by the study's delay rule, and no earlier than the sender's previous message to them. Each delivery keeps the steps that got it there.
3. `releaseDue` runs when something comes due, and on a timer. It works a seat at a time: it locks each seat that has something due, gives each due delivery the next number in that seat's sequence, and announces the seat on the Postgres channel `eutropia_seat`. The announcement holds ids, never words.
4. Whichever copy of the server holds that seat's connection reads everything after the last number it sent, and sends it.
5. An app that reconnects says the last number it has, and gets everything after it.
6. Every step is an event, written by `recordEvent`. Message text is never in an event.

Typing and who's online are not numbered and not saved as deliveries. They travel between copies on a second channel, `eutropia_live`. Who's online is kept in the table `seat_connections`, which each copy refreshes for its own connections, so a copy that dies stops counting.

A connection that says nothing for 25 seconds is closed by the server. The app says "still here" every 10.

## The flow

A study's `flow` is a list of stages: `page`, `questions`, `activity`, `link`, `end`. Pages are Markdown, read into blocks of text when the study is imported, so a frozen version holds everything and the app never parses anything.

- **A seat has a place.** `seats.stage_key` is the stage it's on, and it's null until someone first opens the seat. Only the API changes it, with the world's row locked, so two seats of a world never change its flow at once.
- **The app is sent the seat's place whole** (`flow`): what to show now, and a version number that goes up with each change. It's sent on every connection and whenever it changes, so an app that was away needs no history. The app draws it and decides nothing. Deliveries are numbered; a place is not (ADR 11).
- **A timed activity is a row** in `activity_runs`, with its end time. It starts when the first seat arrives, or when all have (`start: together`). Every copy of the server looks for runs that are due, five times a second, and the first to see one ends it and moves everyone on. No connection has to be open for that.
- **A message is taken only while the chat is open** to its sender. Anything else gets `closed`, and the app shows "Not sent".
- **Answers** live in the `answers` table and nowhere else. The log says which questions were answered, never what was said.
- **A link out** carries the seat's and world's ids, and the address that brings the browser back. Coming back moves the seat on. It doesn't prove the survey was done; joining on the ids does.
- **Features** are worked out per seat (template, then study, then the world's cell, then seat) and enforced by the server (ADR 10).

## Accounts and teams

Copied from Truman 3 and cut down (ADR 12). A **team** owns studies. A **researcher** signs in with an email and a password, and has a role in each team they're on: owner, editor, or viewer. Accounts are made from the command line, with `pnpm admin`, which prints a generated password once.

The API has `POST /admin/login`, `POST /admin/logout`, and `GET /admin/me`. A session is a random token in an httpOnly cookie, and only its hash is stored. Sign-in gives the same answer for a wrong password and an unknown email, and is limited to ten tries a minute for one account from one address.

**Nothing checks a role yet.** The command line talks to the database directly, as Truman 3's does, so anyone who can run it can do anything. Roles start to matter when the admin app can launch a study or show data.

## The design, a launch, and getting in

- **A design** is factors with levels, in the study's file. Every combination of one level from each factor is a **cell**, named by its level keys joined with dots. A level can change features for the whole world or for one seat. `cells(study)` lists them.
- **A launch** opens one frozen version to participants (ADR 13). It has a public code, which the study's link carries (`/?study=<code>`), a seed, and a counter. A study has one launch open at a time. `study stop` closes it to new people, and those already in carry on.
- **A world's cell** comes from `cellAt(study, seed, position)`: in shuffled blocks that hold every cell equally often, or at random. The same seed and position always give the same cell, and a world's cell is written once, when the world is made.
- **Getting in.** `POST /enter` with the study's code takes the launch's row lock, so people entering are taken one at a time. Each is given the next free seat of the newest world, or the first seat of a new world at the next position. A world is made whole, with all its seats, and people are put into the seats. This is seating in arrival order, a stand-in until the lobby exists (ADR 14).
- **Coming back.** The browser keeps the session for that study and sends it with the code. A session of that launch gets the same seat back, even after the launch is closed. So a reload, or the trip back from a survey, is the same person, and the address a survey is given has no secret in it.
- **A session belongs to a participant,** and the participant holds the seat.
- **A seat's own link** (`/?link=<token>`, from `study dev-world`) is a door for testing. It carries a secret, can be used many times, and each use is a new participant.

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

Open the link in two browsers that don't share storage: two different browsers, or one normal window and one private window. Two tabs of one browser are one person. `pnpm study stop day-out` closes it to new people.

To open one seat directly, `pnpm study dev-world day-out --cell hidden.one` makes one world in that cell and prints a link for each seat. `studies/examples/pair-chat` is the smallest study: one chat that stays open.

Until the first staging deploy the one migration is regenerated when tables change, so a local database made before a change has to be made again: `docker compose down --volumes`, then the first two commands above.

## The model

- **Study.** What a researcher builds, saved as frozen versions.
- **Design.** The conditions, declared once. The platform produces the full assignment table from it.
- **World.** One running copy of a study: one pair's session, or one copy of a workspace. It can last minutes or weeks.
- **Seat.** A place in a world, with a fixed key (`a`, `b`). Filled by a participant, an agent, or a researcher. Roles, which can move between seats from round to round, come with rounds.
- **Flow.** The stages a seat moves through: pages, questions, a lobby, an activity, the end. Stages can repeat as rounds.
- **Channel.** Where conversation happens inside a world. Text first.
- **Message and delivery.** A message is stored as typed. Each person who should see it gets a delivery: the text they're shown, its label, and when it arrives.
- **Mediator.** A part that acts on a channel at a fixed point: while composing, between sending and delivery, or on a timer. It has a time budget, checks, and a fallback.
- **Telling.** What each seat is told about the channel, set apart from what the mediators do.
- **Task.** An optional panel beside the conversation, with content per seat and a scoring function.

A **feature** is one thing a member can do or see, such as reactions or read receipts. A **template** is a named set of features with a layout and a look.
