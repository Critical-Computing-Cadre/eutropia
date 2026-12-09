# 32. The participant app's own words come from one table, in the study's language

**Status:** Accepted by Dominic, 2026-12-08.

## Context

The participant app writes about 80 bits of English itself: "Send", "Leave the study", "Your completion code", "Reached the finish", the lobby's waiting lines, the dialogs, and the rest. The study's own content (pages, questions, labels, tellings) already comes from its files, in whatever language they're written in. Three notices can already be set by the study: a partner who left, a chat ended by a report, and the report confirmation (`participantTextsOf` in `packages/core/src/study.ts`, sent in `ready` as `texts`).

The next real study, "Is This True?", runs in English, Hindi in Devanagari, and Hinglish in Latin letters, with the language set by condition. The participant there has to see every button and system line in their language. Every screen built before this is settled is one more place with English typed into it.

## Decision

- **One table of the app's own words.** Every bit of text the participant app writes itself has a key, in one module in `packages/core` (`interfaceTexts`). Its value is the English default. The app never types a word in a component: it reads the table. Words with a number in them ("Step 4 of 6", "2 tries left") are a template with named slots, not strings joined in code, since word order changes between languages.
- **`participantTextsSchema` becomes that table.** The three texts a study can already set are three of its keys. The study settings that set them today (`dropout.others.notice`, `reports.notice`, `reports.confirm`) keep working.
- **A study can give its own words for any key,** in a file per language: `texts/<language>.yaml`, a map from key to text. A key the study leaves out keeps the English default. `study validate` refuses an unknown key, a template with slots the default doesn't have, and a language file the study never uses.
- **The language is a setting like any other.** The study sets `language` (default `en`, a BCP 47 tag such as `hi` or `hi-Latn`). A cell can set it too, as cells set a round's map or state, so language can be a factor of the design.
- **The server picks the words, and the app is sent them.** `ready` carries the resolved table for the seat's language, as it carries `texts` now and features (ADR 10). The app doesn't choose a language or hold a list of them. The page gets `lang` (and `dir`) from the same setting, so the browser picks fonts and breaks lines right.
- **The export says which language each seat saw,** in `people.csv`.

## Alternatives

- **An i18n library** (i18next, FormatJS) with message files in the app. It brings plurals and formatting rules, but it puts the choice of language in the browser, and the study files would need a second format for the same words. A table of keys and templates with slots covers what the app says. A library can sit behind the table later if plurals need it.
- **Translate the app's text with the study's own pages,** leaving the chrome in English. Not acceptable for a study whose participants may not read English.
- **Wait for the Messenger template.** Every screen built before then would be undone, and the Messenger template would be built on top of hard-coded English.

## Consequences

- The first pull request moves every bit of English out of `apps/participant` into the table, with no change on screen. A test fails on any English string literal left in a participant component.
- `map-task` and the other examples are unchanged: they set no language, and get the English defaults.
- Devanagari needs a font that has it, and testing of input and line breaking. That's part of the first study that uses it, not of this.
- The admin app stays in English.

## As built (step 7a)

- The table is `interfaceTexts` in `packages/core/src/interface-texts.ts`, with about 115 keys. The app reads it through `useTexts()`. `apps/participant/src/texts.test.ts` fails on English typed into a component, on a key the app reads that the table doesn't have, and on a key nothing reads.
- `language` and `texts` are left out of a study that doesn't set them, rather than given defaults, so a version frozen before them reads back exactly as it was. Left out means English.
- `texts.<language>` can be the words themselves or a file, `texts/hi-Latn.yaml`.
- A language set by a cell applies once the world is made. `study validate` refuses one in a study with stages before its lobby, which would be shown in the study's language.
- The export's `people.csv` has `language` from a new column, `participants.language`, written each time the app is told the language.
- **Each site is its own study** (Dominic, 2026-12-08). A cell's language is assigned at random with the rest of the cell, so it would put a US participant in a Hindi condition if both samples shared a study. The US and India samples of Is This True? are separate studies, each with its own `language`. A cell's language stays for randomizing languages within one sample.
- **Devanagari uses the phone's own font,** not one the app downloads. The app sets no font family, so the browser uses the system's, and with `lang="hi"` it draws Devanagari from the font the phone has for it (Noto Sans Devanagari on Android, Kohinoor Devanagari on iPhones and Macs). Every Android phone and iPhone sold in India has one. A web font would add about 150 KB on every first load, on the slow connections the India sample may have, for letters the phone already draws. `e2e/tests/group-verdict.spec.ts` checks a Hindi page in Chrome: conjuncts and vowel signs drawn, not boxes, and Devanagari typed a character at a time reaching the export unchanged. A real Android phone's browser hasn't been checked yet.
