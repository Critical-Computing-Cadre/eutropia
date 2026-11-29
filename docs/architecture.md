# Architecture

Two people can go through a whole session from a study folder: pages, questions, a timed chat, a link out to a survey and back, and the end. That is steps 1 and 2 of Phase 1a. There is no lobby, no researcher accounts, and no AI yet. The full design is `Design plan v2` and `Phase 1a design` in the project's vault folder (see `CLAUDE.md`).

## What exists

| Part                   | What it is                                                             |
| ---------------------- | ---------------------------------------------------------------------- |
| `apps/api`             | The server: one HTTP route to get in, and one WebSocket for everything |
| `apps/participant`     | The participant app, in Expo, for phone and web. One screen per stage  |
| `apps/cli`             | `pnpm study validate`, `import`, and `dev-world`                       |
| `packages/core`        | Shared schemas and types: a study, events, the socket's messages       |
| `packages/features`    | What a seat can see or do, worked out from template, study and seat    |
| `packages/db`          | Tables, migrations, and `recordEvent`, the only way to write an event  |
| `packages/study-files` | Reads and checks a study folder: the main file, pages, questions       |
| `e2e`                  | Two real browsers on two copies of the server                          |
| `tools/load`           | Measures delivery time with many pairs at once                         |
| `studies/examples`     | Example studies, used by the tests                                     |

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
- **Features** are worked out per seat (template, then study, then seat) and enforced by the server (ADR 10).

## Running a pair on your machine

```
docker compose up --detach --wait
pnpm db:migrate
pnpm study import studies/examples/day-out
pnpm dev:api                                   # the server, on port 3000
pnpm --filter @eutropia/participant web           # the app, on port 8081
pnpm study dev-world day-out                   # prints a link for each seat
```

Open each link in its own browser window. `studies/examples/pair-chat` is the smallest study: one chat that stays open.

## The model

- **Study.** What a researcher builds, saved as frozen versions.
- **Design.** The conditions, declared once. The platform produces the full assignment table from it.
- **World.** One running copy of a study: one pair's session, or one copy of a workspace. It can last minutes or weeks.
- **Seat.** A place in a world, with a role. Filled by a participant, an agent, or a researcher.
- **Flow.** The stages a seat moves through: pages, questions, a lobby, an activity, the end. Stages can repeat as rounds.
- **Channel.** Where conversation happens inside a world. Text first.
- **Message and delivery.** A message is stored as typed. Each person who should see it gets a delivery: the text they're shown, its label, and when it arrives.
- **Mediator.** A part that acts on a channel at a fixed point: while composing, between sending and delivery, or on a timer. It has a time budget, checks, and a fallback.
- **Telling.** What each seat is told about the channel, set apart from what the mediators do.
- **Task.** An optional panel beside the conversation, with content per seat and a scoring function.

A **feature** is one thing a member can do or see, such as reactions or read receipts. A **template** is a named set of features with a layout and a look.
