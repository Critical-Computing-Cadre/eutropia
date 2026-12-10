# 38. A study chooses a template and a theme, and a template sets the default features

**Status:** Accepted by Dominic, 2026-12-09, as call 2 of the step 7b plan.

## Context

Until now there was one look, Plain: a study chat for the lab. "Is This True?" needs its chats to look and work like the group chat apps people use on their phones in India (the Messenger template design). Its people may have their phones set to dark. The Design plan (v2 §6) has a study pick a template, and each template its own features, which the study, a cell, a round and a seat can still change.

## Decision

- **`platform.template` is `plain` or `messenger`.** Plain stays the default, so every study written so far is unchanged.
- **A template is a set of default features,** in `packages/features/src/templates/`. Messenger has typing, read ticks, reactions, replies and forwarding on, and the timer and "online" off. Plain has the four new features off. The layers over the template are unchanged: study, cell, seat, round. The server enforces each feature.
- **`platform.theme` is `light`, `dark` or `device`.** Left out, it's light, so what people see doesn't vary with how their phone is set, unless the study chooses that. A version frozen before themes reads back without one.
- **The look comes with the session:** `/enter` answers with the template and theme beside the accent, since the app draws its first page before its socket connects.
- **The colours are CSS variables.** Every screen's colour in `theme.ts` is `var(--name)`, and the page sets the variables from the template's light or dark palette, with a `prefers-color-scheme` rule for `device`. No screen knows which palette it's in, and a phone switching to dark changes the page with no code running. The participant app is only ever a web page, so this costs nothing.
- **The pages around the chat keep Plain's layout** in every template, with the template's colours (design note §5). Only the chat list and the chat itself are drawn differently.

## Alternatives

- **A theme object passed to every screen** (React context). Every style sheet would have to be made inside its component, about 20 files would change, and a phone switching to dark would need a listener.
- **One template with switches for each difference.** The Messenger look differs in layout, not only colour: grouped bubbles, a header with members, a chat list. Switches for each would make Plain's code harder to follow for every study that doesn't use them.
- **Dark following the device by default.** Real apps do. But a study's look would then vary by something it doesn't record, and the screenshots people saw would differ.

## Consequences

- Every existing study is Plain and light, and looks as before.
- The export's conditions table lists the four new features.
- A third template (the design plan's Workspace) is a palette and a features file, and its own chat screens.
