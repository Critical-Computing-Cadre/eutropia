# Architecture

Nothing here runs a study yet. This page lists the parts the design is built from, so the names mean the same thing everywhere. The full design is `Design plan v2` in the project's vault folder (see `CLAUDE.md`).

## What exists

| Part                   | What it is                                               |
| ---------------------- | -------------------------------------------------------- |
| `packages/core`        | Shared schemas and types. Today: the delivery delay rule |
| `spikes/held-delivery` | Throwaway: held delivery across two server copies        |
| `spikes/chat-and-draw` | Throwaway: chat and a drawing panel on phone and web     |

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
