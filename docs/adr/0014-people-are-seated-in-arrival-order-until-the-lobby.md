# 14. Until the lobby, people are seated in the order they arrive

**Status:** Replaced by [18](0018-people-are-matched-in-a-lobby.md) in step 5. Kept as the record of what stood in for the lobby.

## Context

Step 3 makes worlds as people arrive. The design has a lobby for that: consent first, then matching on the server, a wait limit, and a paid exit when nobody comes. The lobby is step 5, because its paid exit needs Prolific's completion codes from step 4. Something has to put people in seats before then, so that a launch can be tested end to end.

## Decision

- Whoever opens a study's link is given a seat at once: the next free seat of the newest world, or the first seat of a new world. Seats are given in the order the study's file lists them.
- Entering takes the launch's row lock, so people are seated one at a time, whichever copy of the server they reach. A partial unique index also stops two people of a launch holding one seat.
- A world is made whole, with all its seats and channels, and people are put into it. So what a seat's world looks like never changes after it's made, and the server can go on remembering it.
- **A session belongs to a participant, and the participant holds the seat.** That part is the lobby's shape already: in step 5 a participant will exist before they have a seat.
- The browser keeps the session for the study, and sends it back with the study's code. A session of that launch gets its seat back.

## Alternatives

- **Build the lobby now.** It can't pay anyone who waits, and that's the part that makes it usable with real people.
- **Keep fixed worlds with a link per seat.** Then nothing would exercise the launch, the cells, or one link for everyone until step 5.
- **Seat people only once a whole world's worth has arrived.** That's matching, and it needs somewhere for people to wait: the lobby.

## Consequences, all known and accepted until step 5

- Someone who opens the link and leaves still holds a seat. The next person is seated beside nobody, and waits. There's no wait limit.
- Two people on one browser are one person, since the session is kept per browser. Prolific's ID tells them apart in step 4.
- Nothing stops one person opening the link in two browsers and being paired with themselves.
- On a phone in Expo Go there's no browser storage, so a session lasts only while the app is open.
- Where the browser won't keep anything (a private window with storage off), a reload makes a new person, who is usually given the other seat of the world they just left.
- Arrivals are seated one at a time on each copy of the server, about 7 ms each on a laptop. A hundred people arriving in the same second wait under a second.
- A seat that's freed later, by a dropout, isn't offered again. Only the newest world is looked at.
- The pages a participant should see before being matched (consent, instructions) come after seating for now, because every stage of a flow is still a stage in a seat.
