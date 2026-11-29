# 3. Its own repository

**Status:** Accepted (Dominic, 2026-11-29)

## Context

Truman 3 already has teams, logins, hosted sign-up, Prolific, and model calls. An audit on 2026-11-28 looked at what this platform could use as it is.

It found that little can be shared as packages. Truman 3's account tables sit in one schema file with about 60 study tables and one migration stream. Login, tokens, approval, and lab keys live inside its API app. Its packages are private and unpublished. Its live updates and event log are built around feeds, so the core here is new work either way.

## Decision

A separate repository. Copy the small generic pieces from Truman 3 when a phase needs them (the storage wrapper, the Prolific client, secret encryption, the mailer, the account code as a starting point), keeping its copyright notice. Copy its patterns for the rest.

## Alternatives

- **Inside Truman 3's repository.** One login for free, but tied to Truman's schema, migrations, database role, CI, and release.
- **Installing Truman 3's packages.** They would first have to be split, built, and published.

One login across both platforms is still wanted. It needs Truman 3's accounts split into a published package, which is a Truman 3 change for later.
