# 2. Our own real-time core

**Status:** Accepted (Dominic, 2026-11-29)

## Context

The studies this platform runs change what happens between a message being sent and being seen. One person's message may be shown differently to each recipient, held by a rule, checked, or replaced. Both what was typed and what was shown have to be recorded.

## Decision

Every message goes through our own server: receive, run mediators, deliver a version to each person, record. We build the chat basics ourselves.

## Alternatives

- **Matrix,** the open chat protocol. Rooms, threads, reactions, clients, and calls exist already. It is built so everyone in a room gets the same message, which is the opposite of what the studies need.
- **Forking an open-source Slack-like** (Mattermost, Zulip, Rocket.Chat). The workspace screens come free, but the codebases are very large, in other languages, and the research parts would be plugins on someone else's design.
- **A hosted chat service.** It can't be self-hosted, and it sends participants' messages to a third party.
