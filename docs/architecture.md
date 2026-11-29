# Architecture

Two people can chat through the real server, from a study folder, with every step in the log. That is the first step of Phase 1a. There is no lobby, no researcher accounts, and no AI yet. The full design is `Design plan v2` and `Phase 1a design` in the project's vault folder (see `CLAUDE.md`).

## What exists

| Part                   | What it is                                                              |
| ---------------------- | ----------------------------------------------------------------------- |
| `apps/api`             | The server: one HTTP route to get in, and one WebSocket for everything  |
| `apps/participant`     | The participant app, in Expo, for phone and web. A plain chat screen    |
| `apps/cli`             | `pnpm study validate`, `import`, and `dev-world`                        |
| `packages/core`        | Shared schemas and types: the delay rule, events, the socket's messages |
| `packages/db`          | Tables, migrations, and `recordEvent`, the only way to write an event   |
| `packages/study-files` | Reads and checks a study folder                                         |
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

## Running a pair on your machine

```
docker compose up --detach --wait
pnpm db:migrate
pnpm study import studies/examples/pair-chat
pnpm dev:api                                   # the server, on port 3000
pnpm --filter @eutropia/participant web           # the app, on port 8081
pnpm study dev-world pair-chat                 # prints a link for each seat
```

Open each link in its own browser window.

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
