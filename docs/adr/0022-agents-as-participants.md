# 22. An AI is a participant in a seat

**Status:** Accepted.

## Context

The design plan has agents as members in the same way people are, and Phase 1a needs two uses of one: a study whose seat is always an AI ("runs person-to-agent"), and an AI partner for someone the lobby couldn't match. Someone partnered with an AI is told so by default; hiding it is deception.

## Decision

- **An AI is a participant** with `agent` naming one of the study's agents (a model and a persona). It holds a seat like anyone, never has a connection, and is never matched, away, or dropped.
- **A seat can be an AI's in the study file** (`agent: partner`). The lobby then needs one fewer person for each such seat.
- **A lobby can fall back to an AI** (`fallback: agent`). When someone's wait runs out and the study can afford it, a world is made with them in the first seat and an AI in every other, under the launch's lock, as matching is.
- **The person is told first,** on a page outside the flow, with Start and Leave. Their seat isn't on the chat until they press Start, so a chat that starts together doesn't start without them. The other seats carry an "AI" tag. A study can hide both with `tellings.partnerIsAgent: hidden`, and `study validate` warns that this is deception.
- **An AI's seat moves through the flow by itself:** past pages, questions and links, answering nothing.
- **It replies when a message reaches its seat in a running chat,** as a job. It's given its persona and the conversation as its seat saw it, never the conditions. It waits a moment, shows typing for about as long as a person would take, and sends through `acceptMessage`, so its messages are delayed, mediated and recorded like anyone's. If its model fails, it says nothing that turn.

## Alternatives

- **The AI connects over a WebSocket, as a person's app does.** The purest "same door", and what an agent outside the server will do. Inside the server it would mean a socket to itself, and a way for each copy to decide which AIs it runs. The server's own functions are the same door one step in, and the jobs table already decides who runs what.
- **Tell the person in the chat, as a message.** Easy to miss, and they'd already be in the chat when they read it.
- **Start the chat while they read the page.** Their time would run while they decide whether to stay.

## Consequences

- Any later query over "a launch's people" has to remember that some are AIs: the export, counts, and anything paid.
- An AI seat is always shown online. In a study that hides it's an AI, that's a tell.
- An AI never ends the study by leaving; with `others: end`, a person leaving ends it for the AI too.
- Agents as researchers' simulated participants (`study simulate`) and agents outside the server are Phase 1b.
