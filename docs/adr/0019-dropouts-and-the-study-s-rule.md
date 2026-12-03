# 19. Dropouts, and the study's rule

**Status:** Accepted. Partly superseded by [29](0029-going-to-a-stage-and-replacement.md): the rule also has a third form, going to a named stage.

## Context

In a study of pairs, one person closing their laptop ends the study for two. The old Moshi never noticed: the partner waited for someone who had gone. The design asks for four things: notice it, give the person a grace period to reconnect, tell the partner, and apply the study's rule.

## Decision

- **Someone is away when they have no open connection.** A closed tab is noticed at once. A dead connection is noticed by the heartbeat within about 25 seconds. A copy of the server that dies can't say its people have gone, so whichever copy clears its stale rows says so for it.
- **`participants.awaySince` is the one record of it,** set from the database's clock when the last connection goes and cleared when one arrives. Nothing is timed in a server's memory, so a restart or another copy gets the same answer.
- **The grace period is the study's,** `dropout.graceSeconds`, 60 unless it says. Each copy's sweep ends, as `dropped`, anyone away longer than that while they were being waited for.
- **Someone is waited for in two places only:** in the lobby, and in a world that still has a chat ahead of it or under way. Not on a `link` stage, where they're away at a survey on purpose. Not once the last chat has ended, when they can come back and finish their questions and nobody loses anything.
- **The study's rule for the others is `dropout.others`:** `end` (the default: each ends as `partner-left`, and a chat under way is stopped, with the reason `dropout`) or `continue` (they carry on alone).
- **The others are told, always,** whatever the study shows about who's online: `partner` on their place in the flow is `here`, `away` with the time by which the person has to be back, or `gone`. It never says why.
- **Dropping someone takes the lock every change to their world takes** (or the launch's, in the lobby), and reads them again under it. Coming back clears `awaySince` on the same row. So someone is dropped or they carry on, never both.
- **The chat's timer keeps running while someone is away.** If it runs out during the grace period, the chat is over, nobody is waited for, and nobody is dropped.

## Alternatives

- **Pause the chat's clock while a partner is away.** Fairer to the pair, but the end time is one fact in the database that every seat counts down to. Pausing it makes it a history, and gives someone a way to stretch a timed task.
- **Drop people everywhere, for the whole session.** Then someone filling in a survey in another tab for ten minutes is dropped, and so is someone who finished the chat and shut the lid before the last page.
- **Let each study write its own rule as code.** Phase 1a has pairs and two sensible rules. More can be added to the list.
- **Show "away" only where the study shows who's online.** Then a study that hides presence leaves someone staring at a silent chat. The notice is about whether the study can go on, not about the partner.

## Consequences

- A participant who loses their connection for longer than the grace period, in the chat, loses their place and ends as `dropped`. What that's worth is the researcher's to set in Prolific.
- With `others: end`, the one who stayed is let go with the `partner-left` code as soon as the grace period ends, and does none of the study's later stages.
- With `others: continue`, they chat alone until the timer ends.
- In a group of three or more, `end` ends it for everyone when one person drops. A rule that carries on while enough people remain isn't built.
- A world that lost someone isn't replaced in its cell. That's Phase 1b.
- Every seat's view now reads who else is in its world, which is two more small queries each time a view is built.
