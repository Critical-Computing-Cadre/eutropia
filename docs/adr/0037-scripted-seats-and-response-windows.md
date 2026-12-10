# 37. Scripted seats, the response window, and lines outside the delay rule

**Status:** Accepted by Dominic, 2026-12-08, as calls 3 to 9 of the step 7a plan.

## Context

"Is This True?" puts one person in a series of small group chats. The other members are scripted: they post set lines at set times (a forwarded rumor, someone's verdict on it, a question) and never answer. Every person in a condition has to see the same chat, to the second, so the verdict's source is the only thing that varies.

Until now a seat was a person or an AI. An AI answers what it's sent, so it can't give everyone the same chat, and a person can't either. The study also needs to know what the person did when a member asked them something: tapped a reply, typed one, or said nothing.

## Decision

- **A scripted seat is a third kind of seat,** beside a person and an AI: `seats: [{ key: m1, scripted: true }]`. It's filled when the world is made, passes pages and questions by itself, as an AI seat does, and only ever posts its script's lines. `people.csv` gives every row a `kind`: `person`, `agent` or `scripted`.
- **A round's script is a file,** chosen by the cell, as a map is: the group's name, its cast, and its lines, each with a time in seconds from the round's start. A level names a script with `{factor}` filled from the cell (`r1-{source}`), so one script can depend on several factors at once.
- **The lines are written down when the round starts,** in `script_lines`, with their due times from Postgres's clock. On each beat, a copy of the server takes the due ones (`for update skip locked`, as with model jobs), shows typing, and posts each through `acceptMessage`, the path an AI's message takes. A line survives a restart and is never sent twice.
- **A scripted line arrives on time, outside the delay rule,** and skips filters and spell-checks. The delay rule exists to time people's messages equally, and a line's time is already set by the study, so a delay would only shift it. People's messages in the same chat still follow the rule.
- **A line can open a window for the person to answer.** The window opens when the line is posted and closes at the line's time in the script plus its length (45 seconds by default), whatever the person does, so every round takes the same time and the lines after it (`after: window`) always come after it.
  - Its quick replies show beside the text box. The app sends only a key, and the server writes the words from the script, so what's logged is what the study wrote.
  - The first tap or typed message answers it; a window nobody answers closes as `missed`. A message before the window is just a message.
  - It's a row in `windows` and three events (`window.opened`, `window.answered` with how, and `window.closed` with the outcome), with no message text in them. The export has `windows.csv`.
- **No lobby when one seat is a person.** A study whose other seats are all scripted or AI matches at once in the lobby every person passes through at the door.
- **Scripted members presented as people are deception.** `study validate` refuses a study with scripted seats and no `tellings.debrief`.

## Alternatives

- **An AI seat told to say set lines.** It would drift, cost money for every line, and couldn't be relied on to say the same thing to the second for everyone.
- **Scripted lines held by the delay rule like everyone's.** The study already set each line's time; the rule would add a delay that depends on the line's length, and the members would no longer post when the script says.
- **A window that closes when the person answers.** Rounds would end at different times for different people, and a line after the window would come sooner for someone who answered quickly, which changes what they saw.
- **Quick replies sent as text by the app.** The server couldn't tell a tap from a typed copy of the same words, and a changed client could log words the study never offered.
- **Lines timed by the server copy's own timers, not a table.** A restart or a second copy would lose or repeat lines.

## Consequences

- `map-task` and the other examples have no scripted seats and are unchanged.
- `pnpm study simulate` plays scripted studies: its players open each group, and tap, type, or (one of them) stay silent, and its report says how each round's question was met.
- Reactions, read ticks and forwarding, which the members and the person can do in the Messenger look, are step 7b, each with its own decision (ADR 33).
