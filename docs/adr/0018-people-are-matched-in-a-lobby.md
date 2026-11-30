# 18. People are matched in a lobby

**Status:** Accepted. Replaces [14](0014-people-are-seated-in-arrival-order-until-the-lobby.md).

## Context

Since step 3, whoever opened a study's link was given the next seat at once (ADR 14). Someone who opened the link and left still held a seat, and the next person sat beside nobody. Consent came after seating, so someone who said no cost someone else a partner. A world was made for its first arrival, so a person who gave up used up a cell of the design.

## Decision

- **A participant exists before they have a seat.** Opening the link makes a participant on the study's first stage, with no seat and no world. They have their own place in the flow (`participants.stageKey`) until they're matched, and then their seat's place is what counts.
- **The lobby is a stage in the flow.** Stages before it are done alone. Stages after it are done in a seat. A study that has no lobby stage is given one as its first stage, so every study has exactly one and nobody is ever seated beside an empty seat.
- **Matching is first come, first matched.** When as many people are waiting as the study has seats, `matchLaunch` makes a world at the launch's next position, in that position's cell, puts the longest-waiting people in its seats in the order the study lists them, and moves every seat to the stage after the lobby.
- **Only people whose page is open are matched.** Waiting means being in the lobby with no seat, no ending, and a fresh connection.
- **A world is made only when it's full,** only by matching, and only under the launch's row lock. So no two copies of the server match the same person, and nobody who gives up in the lobby uses up a cell.
- **The wait has a limit,** the lobby stage's `waitSeconds`. Someone still there when it runs out ends as `no-partner`. Letting them go takes the same lock as matching, so nobody is both matched and let go.
- **Matching is tried the moment someone reaches a lobby or reconnects to one,** and again by each copy's sweep, five times a second, which also ends the waits that have run out.
- **A connection belongs to a person.** It has no seat until they do. When they're matched, the connection takes the seat and the app is sent `ready` again, with everything about the seat at once.
- **A seat's own testing link is unchanged.** It puts someone straight in a seat, and the seat goes through every stage but the lobby.

## Alternatives

- **Keep seating at the door, and free a seat when its holder goes.** People would still be matched before consent, and a first arrival would wait while a second read the instructions. A world would still be made for one person.
- **Make the world when the first person reaches the lobby, and fill it.** It reserves a cell for someone who may leave, which is what makes cells uneven.
- **Match on the server on a timer only.** Simpler, and up to a fifth of a second slower for every pair. The sweep is kept as the net, not the path.
- **Leave studies with no lobby stage seated at the door.** Two ways in, forever, and the old one has the faults above.

## Consequences

- Entering no longer takes the launch's lock to make a world. It takes it only to keep one ID to one participant and to refuse people as a launch closes.
- All matching on one copy of the server waits in one line with arrivals (the queue from step 3), so a burst never holds the copy's database connections.
- A person's view is read by person, not by seat: `personView`. A seat's view by seat alone is still there for worlds made for testing.
- Matching is in arrival order and nothing else. Matching on answers, quotas, or keeping some people apart would go in `waitingIn`, and isn't built.
- In a study of three or more, two people can wait the whole limit for a third who never comes.
- Someone who reaches the lobby, closes the page, and comes back keeps their place in the line. What happens if they stay away is the dropout rule (ADR 19).
- An agent that takes the empty seat when the wait runs out is step 6.
