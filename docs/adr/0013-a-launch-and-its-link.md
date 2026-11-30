# 13. A launch is a row, with a public code and a seed

**Status:** Accepted.

## Context

Until now a world was made by hand, with `study dev-world`, and each seat had its own secret link. A real study has one link for everyone, posted where participants are recruited. Worlds have to be made as people arrive, and each world has to get its cell from the study's design in a way that can be checked afterwards.

## Decision

- **A launch** is one opening of a study to participants. It names one frozen version, so what participants got can always be read back.
- **Its code** is twelve lowercase letters and digits, made at random, and stored as it is. The study's link is `/?study=<code>`. The code is public. Knowing it lets someone take part, which is the point.
- **Its seed** is a random whole number. A world's cell is `cellAt(study, seed, position)`, so the whole sequence of cells can be worked out again from the launch. The cell is also written on the world, once, so reading it never depends on the code that computes it staying the same.
- **Its counter,** `next_position`, is changed only while the launch's row is locked. That lock is also what seats people one at a time (ADR 14).
- **A study has one launch open at a time,** kept by a partial unique index. `study launch` on an open study says which link is open and changes nothing. `study stop` closes it: new people get "This study isn't taking new people right now", and people already in carry on, and can still come back with their session.
- **Cells are filled** in shuffled blocks that hold every cell equally often (Truman 3's `blockedArm`), or at random with a generator seeded from the seed and the position. `study launch` prints the cells and the first positions.

## Alternatives

- **Truman 3's way: a "live version" pointer on the study,** and a log of launches and stops. Simpler, but there'd be nowhere to keep the seed and the counter for one run, and a second run of the same version would share the first one's sequence.
- **The study's name in the link.** Readable, but it's guessable, it changes meaning when the study is launched again, and two teams can have studies with the same name.
- **Store a table of cells made in advance.** That's the blame study's "list made in advance, in permuted blocks", with the table shown and signed off before launch and a dropped world replaced in its cell. It comes in Phase 1b. The seed does the same job for now with nothing to store.
- **A random pick with no seed.** Then the sequence couldn't be checked against what the design says.

## Consequences

- Recruiting more people later with a new launch gives a new link and a new sequence. One launch can't be paused and reopened yet.
- A world made by `dev-world` has no launch and no position. It still has a cell.
- A world that drops out isn't replaced: its position is used up. Phase 1b adds that.
