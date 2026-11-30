# 12. Accounts come from Truman 3, cut down

**Status:** Accepted.

## Context

A study has to belong to someone, and a researcher has to be able to sign in. Truman 3 already has teams, researchers, roles, sessions, tokens for agents, invites and password resets by email, applying for a hosted team, and a key for each lab. ADR 3 keeps this repository separate from Truman 3's, so its packages can't be installed here. They can be copied.

Phase 1a needs little of that. Everything a researcher does is on the command line until the monitor page in step 7.

## Decision

- **Copied, with the references to studies removed:** the tables for teams, researchers, memberships and researcher sessions; passwords hashed with scrypt from Node's own `node:crypto`; `setUpTeam`, `addResearcherToTeam` and `resetPassword`; the in-memory rate limiter; sign-in, sign-out and "who am I"; and the `pnpm admin` commands. Each copied file says where it came from and keeps its copyright line.
- **Left for later:** tokens for agents (with the MCP server), invites and resets by email (they need a mailer), applying for a hosted team, and lab keys.
- **The three roles are stored, and nothing checks them yet.** The command line goes to the database with `DATABASE_URL` and never signs in, as Truman 3's does. Roles are enforced where the API does something for a signed-in researcher, and the first of those is in step 7.
- **Three small changes from Truman 3.** Making a team and its owner is one transaction, so a slug that's taken leaves no account behind. A session's expiry is set and compared with the database's clock, as every compared time here is. A password longer than 1,000 characters is refused at sign-in before it's hashed.
- **A request that changes something has to be sent as JSON,** which a form on another site can't do. So another site can't sign a researcher's browser in or out.
- **A researcher's cookie** is httpOnly, SameSite=Lax, and Secure unless `NODE_ENV` is `development`. The API allows any origin to call it, without credentials, so another site can't use the cookie.

## Alternatives

- **Install Truman 3's packages.** They aren't published, and they're tied to its one schema (ADR 3).
- **Copy everything now.** Invites, tokens and hosted sign-up are each a few hundred lines with their own tests, and nothing here would use them for months.
- **No accounts until the admin app.** Then studies would have no owner, and adding one later means deciding who owns everything already imported.
- **Have the command line sign in and go through the API.** It's what "the API is the only path that changes study state" points to, and Truman 3 does it only for agents. Worth doing when the command line is used against a server someone else runs.

## Consequences

- Anyone who can run the command line against the database can do anything. That's the person who runs the server, as in Truman 3.
- The sign-in limit counts tries by the address the connection comes from. Behind CloudFront and the load balancer that's one address for everyone, so the forwarded address has to be read before staging (step 7). Until it is, ten wrong tries a minute from anyone would lock a known account out for everyone.
- One login across Truman 3 and Eutropia is still open. The tables match Truman 3's, which keeps it possible.
