# 39. Reactions, replies and forwards are kept in tables, not as events

**Status:** Accepted by Dominic, 2026-12-09, as call 5 of the step 7b plan.

## Context

The Messenger template (ADR 38) lets the person react to a message, reply to one with a quote, and forward one. Scripted members react and reply from their script. Forwarding is the study's behavioral measure: whether someone passes a rumor on. ADR 33 left open whether these are events or rows of their own.

Events (`recordEvent`) are the record of what happened, in order, for every study. But a reaction is also state the chat shows: the badge on a bubble, which has to be the same after a reload, and which the server reads every time it tells an app. A reply's quote is part of its message, shown every time the message is.

## Decision

- **`reactions` is a table:** one row each time a seat reacts, changes its reaction, or takes it back (an empty emoji). Nothing is updated or deleted, so the table is the whole history. A seat's reaction now is its latest row. The person has six emoji to choose from (`REACTIONS` in `packages/core`); a member's script can use any.
- **A reply is `messages.reply_to`,** the message it quotes. The quote an app is shown is the quoted message as that seat was shown it, read with each delivery, so it's the same after a reconnect.
- **`forwards` is a table:** one row each time a seat forwards a message, with the chats picked (up to five, by their keys in the study). Nothing is sent anywhere. Opening the sheet, and closing it without sending, are events (`forward.opened`, `forward.cancelled`), as is the send (`forward.sent`), since they say what happened but aren't shown again.
- **`article_views` is a table:** one row each time a seat opens a card's article page, with when it opened and closed, by the server's clock, and the furthest down it was read (0 to 1, clamped by the server, since only the app can see it). The article itself is sent inside the card's content, in the seat's language, so the app is never told the card's key.
- **The server enforces each:** a reaction is only to a message of the round the person is in, in their world, with `reactions` on. A quote is kept only with `replies` on, to a message of the same round, and is otherwise dropped, while the message still goes.
- **Between copies of the server,** a change of reactions is announced with the world's id and the message's, and each copy reads the reactions itself. No emoji or words travel in the notice.
- **A member's reaction to the person's answer** (`react: { to: answer }`) is skipped when they gave none. The line's outcome is `skipped`, and a `script.skipped` event records it.
- **The export** has `reactions.csv`, `forwards.csv` and `articles.csv`, and `reply_to` in `messages.csv`.

## Alternatives

- **Events only.** The badge would have to be rebuilt from the event log for every app that connects, and the event log would become something the chat reads, which it isn't now.
- **One row per seat and message, updated in place.** Simpler to read, but a change of mind (a 😂 changed to 😮) would be lost, and that's the kind of thing a study of how people react to rumors may want.
- **The quote copied into the replying message.** It would survive the quoted message being withdrawn, which is the wrong way round: a withdrawn message's words have to go everywhere.

## Consequences

- Withdrawal empties nothing new: none of these tables holds words a person typed. A reply's quote is read from the quoted message, so it goes when that message's words do.
- Reactions and replies are only in the Messenger template's chat for now. Plain studies send none, and their apps ignore them.
