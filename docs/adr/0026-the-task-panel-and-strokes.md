# 26. The map task: maps as data, strokes in their own table

**Status:** Accepted, 2026-12-01.

## Context

In the map task one person (the giver) sees a map with a route, and tells the other (the follower), whose map has none, how to draw it. In some rounds the two maps differ, and nobody is told. The follower's drawing is scored against the route. The giver must never see the drawing, or the task is pointless, and the study's data has to say exactly what was drawn and when.

## Decision

- **Maps are data.** A study's `tasks` holds map sets, each in its own file: the giver's view and the follower's (`start`, `finish`, `route`, labelled `landmarks`), as fractions of the map's width and height. The app draws them; there are no pictures. The schemas and the scoring live in `packages/tasks`, which the server, the app and the checks share. A study with a map task has to call its roles `giver` and `follower`, since the views are named for them, and a giver's view needs a `finish` and a `route`.
- **Strokes have their own table.** A `stroke` is a line (its points), an undo or a clear, sent by the follower's app with an id it made up, so sending again is kept once. The server keeps it only from the seat whose role can draw, in that round, while it's open, up to 500 a round, and answers `saved`. The points are in `strokes` and nowhere else: not in events and not in deliveries.
- **The giver is never sent a stroke.** Drawing isn't a message, so it has no deliveries. On connecting, only a seat whose view can draw is sent its own drawing (`strokes`). The giver's view has no strokes in any message, on reconnect or after.
- **A round is scored when it ends,** whichever way: Finish (the follower, after confirming), the timer, or a dropout. `finalPath` applies undo and clear and joins the lines left; `scoreMap` resamples that path and the giver's route to 200 points, takes the average distance from each to the other line, both ways, as a percent of the map's width, and says the finish was reached if the path ends within 5% of it. An empty drawing fails and has no deviation. The score goes on the round's row, and the score stage shows the same numbers to both people.

## Alternatives

- **Strokes as messages on a channel.** They would get deliveries, numbering and reconnect for free, but every rule that keeps them from the giver would be an exception in the message path, and a mistake there would show the giver the drawing.
- **Only the final drawing, sent on Finish.** Simpler, but a timer or a dropout would lose it, and the order of drawing, undo and clear would be gone from the data.
- **Pictures for maps.** Scoring and the spell-check (step 3) need the landmarks' names and places anyway, so pictures would be a second copy to keep in step. Pictures can be added to the data later if a study needs them.
- **Scoring in the app.** The server would have to trust it.

## Consequences

- At 100 pairs, with each follower drawing a ten-point line every two seconds while everyone chats, 95% of messages arrived within 26 ms and nothing was lost, on two copies of the server on a laptop. Every line was kept (`tools/load` with the `load-rounds` example).
- A follower who reconnects is sent their whole drawing for the round in one frame. In the load test, two minutes of a ten-point line every two seconds came to 25 kB, so a 15-minute round drawn that fast would be under 200 kB. A seat's lines in a round are capped at 20,000 points in all (as well as 500 strokes and 2,000 points to a line), so at the limit, with full-precision numbers, the frame is well under 1 MB. If a study's drawing gets near that, the frame should be split or the points rounded.
- Other task kinds (a shared list, a ranking) fit the same shape: a `kind` in `tasks`, a view per role, their own table for what people do, and a scoring function in `packages/tasks`.
