# Contributing to Eutropia

Thanks for thinking about it. Eutropia is research software. Studies run on it, are published, and are replicated by people who weren't there when it was written. People take part in those studies, and what they write to each other is research data. So a contribution is held to one test above the others: **could a student who joins the lab next year follow it, trust it, and change it?** Everything on this page follows from that.

[CLAUDE.md](CLAUDE.md) has the commands, how we work, and the code rules. [docs/architecture.md](docs/architecture.md) is the map of the code, and [docs/adr](docs/adr) says why things are the way they are.

## Ways to help

- **Tell us what happened when you used it.** A study that didn't fit, a page that confused you, or a number in the export that looked wrong is useful. Open an [issue](https://github.com/Critical-Computing-Cadre/eutropia/issues).
- **Report a security problem privately,** not in an issue. Open an issue that says only that you have one to report, with no details, and a maintainer will give you a private way to send it.
- **Fix or add something,** as below.

## Before you write code

1. **Can a study do it already?** A study is a folder of configuration: `study.yaml`, its pages, and its questions. Look at the examples in [studies/examples](studies/examples), and run `pnpm study validate <folder>` to check one. Much of what a study needs is a setting, not code.
2. **For anything larger than a small fix, open an issue first.** Eutropia is built in planned steps, and the plans aren't in this repository, so the issue is where we agree what fits and when. Say what a study needs, then how you'd add it:
   - what a study file would say to turn it on;
   - what participants would see;
   - what would be recorded.

   We agree on the shape there, before you write the code. A pull request nobody expected is the hardest kind to review, and the most likely to need rewriting.
3. **Read the decisions it touches.** If your change goes against an ADR, say so in the issue. Decisions can change, but on purpose, with a new ADR.

## How a change gets in

1. **Set up** with the commands in the [README](README.md#commands). You need Node 24 or later, pnpm, and Docker. Copy `.env.example` to `.env`. You don't need an Anthropic key or a Prolific token: tests use stand-ins for both.
2. **Make a branch.** A pull request is one change that makes sense on its own: a feature with its tests and docs, or a fix. Unrelated fixes go in their own pull request. Smaller is better: two pull requests of 400 lines are easier to review than one of 800.
3. **Write tests for the behavior first,** as below.
4. **Record the decision.** A choice someone might later question gets a short record in [docs/adr](docs/adr): the context, the decision, the alternatives you considered, and the consequences. Copy the shape of a recent one, and take the next number.
5. **Update what readers see:** `docs/architecture.md` when a part changes, an example study when a study can do something new, and `.env.example` for a new setting.
6. **Run the checks** before you open the pull request:

   ```
   docker compose up --detach --wait   # local Postgres, on port 5433
   pnpm check              # format and lint (pnpm format to fix)
   pnpm typecheck
   pnpm test
   pnpm test:integration   # tests named *.itest.ts, against the real database
   pnpm test:e2e           # two real browsers on two copies of the server
   ```

   `pnpm test:live` makes real model calls and costs a few cents. Run it only if your change is about calling models, and say so.
7. **Open a pull request** with the description below.
8. **CI has to pass.** It runs all of the above except `test:live`, and builds the participant app for the web.
9. **A maintainer reviews it,** as below, and merges it. Deploying to staging, and anything that touches real money or real participants, is the maintainer's.

## What a pull request says

The description is written for someone who wasn't there, in plain language, with these three parts:

```markdown
## What changed and why

What a study can do now that it couldn't, or what was wrong and is now right. Why it's needed:
the study or issue it's for. The decisions you made, and the ADR if there is one.

## How it was tested

The tests you added and what each shows. What you ran by hand, and what you saw: a pair in two
browsers, the monitor, the export. Screenshots for anything people see.

## Not tested

Anything you didn't or couldn't check, and why. "Nothing" is a fine answer when it's true.
```

The last part matters most. A reviewer can trust a pull request that says what it didn't check. One that claims everything was tested, when it wasn't, costs a study later.

## Tests

- **A test says what should happen, in words a researcher would recognize.** Write "a partner who leaves in round 2 is replaced, and the pair is told", not "returns 409".
- **At least one test fails without your change.** Check it: undo the change, see the test fail, then put it back. Say in the pull request that you did.
- **Test through the real thing.** Integration tests run the server against a real Postgres, often as two copies of the server at once, because that's how it runs. A test that mocks the database, or the code it's testing, doesn't show much. Outside services are the exception: Anthropic's and Prolific's APIs have stand-ins, and no test calls the real ones.
- **Timing is part of the behavior.** Messages are held and released on a schedule, and people come and go. Test the order things happen in, a restart in the middle, and two copies of the server doing the same thing at once.
- **When a test can't cover it, run it.** Open two browsers and play the study as a pair. Read the monitor and the export. Say what you saw.
- **Don't weaken a test to make it pass,** and don't skip one. If a test is wrong, say why in the pull request and fix it.

## Working with AI agents

Much of Eutropia was written with an AI coding assistant, Claude Code, under the maintainer's review, and you're welcome to work the same way. Agents write a lot of plausible code quickly, which is why these rules exist:

- **You're the author.** What you submit is yours, whoever or whatever typed it. Read every line before you open the pull request, and be ready to explain any of it in review.
- **Give your agent the project's rules.** Most agents read [CLAUDE.md](CLAUDE.md) or [AGENTS.md](AGENTS.md) by themselves. Point yours at this page too. CLAUDE.md mentions design notes in the maintainer's private notes. You and your agent can't read them, and don't need to: the issue is your spec.
- **Agree on the shape before the agent writes code.** Open the issue first. Then have the agent plan, read the plan, and only then have it build. It's much cheaper to fix a plan than a thousand generated lines.
- **Keep it to the change you agreed.** Agents tend to tidy up nearby code, rename things, add packages, and add code for cases nobody asked about. Take those out, or put them in their own pull request.
- **Check the tests yourself.** An agent's tests often repeat what the code does rather than what should happen, so they pass whatever the code does. Make sure one fails without the change.
- **Run it yourself.** Play the study as a pair, open the monitor, read the export. Don't take an agent's word that it works.
- **Never let an agent:**
  - edit a migration that's been merged, or write one that drops or renames anything (ADR 23);
  - turn off or loosen a check or a test to get CI green;
  - put a secret in a file, or a key or token in a test, a log line, or an event;
  - put message text into an event, a log line, or a notification between server copies.
- **Keep private things out of prompts.** No participant data, exports, credentials, or study materials your ethics approval keeps private, in anything you send to a model you don't run.
- **Say so.** Add the agent's `Co-Authored-By` line to commits, as Claude Code does. In the pull request, say what the agent wrote and what you checked by hand.
- **Answer review yourself.** Having the agent make the changes a reviewer asks for is fine. The replies, and the judgement about them, are yours.

## How a pull request is reviewed

CI checks formatting, types, and every test suite. A maintainer then reads the change for what CI can't check:

- **Does it keep the record trustworthy?**
  - Study state changes only through the API, and the CLI uses the same functions.
  - Events are written only through `recordEvent` and `recordEvents`.
  - Migrations only add.
  - Times come from Postgres, never from a client's clock.
  - A launched study's frozen version means the same thing next year.
- **Does it keep participants safe?** Message text never goes in an event, a log, or a notification between server copies. Their data reaches only what their study says it does.
- **Does it hold with two copies of the server, and through a restart?** Anything that happens once, such as paying a bonus or ending a session, has to happen once when two copies race or one stops halfway.
- **Do the tests show the behavior,** and does one fail without the change?
- **Can people use it?** On a phone and a desktop, with a keyboard.
- **Is it written down?** An ADR for each choice someone might question, and the docs a researcher reads.
- **Is it plain?**
  - Boring, explicit code a newcomer can follow.
  - Shared types are defined once with Zod, in `packages/core`.
  - Relative imports include `.ts`.
  - No TypeScript feature that needs compiling, such as `enum`.
  - No dependency or abstraction before something needs it.
- **Is the description honest** about what was and wasn't tested?

Expect questions and requests for changes. They're about the code, not you, and most pull requests go through a round or two.

## Why we work this way

- **Studies have to be replicable.** A launch runs a frozen version of its study, and the export says what each person saw and when. Another lab has to be able to tell exactly what happened.
- **The record is the data.** Researchers publish from the event log and the tables, so they're only ever added to, and each event type is defined once.
- **Conversations are private.** People write to each other in these studies. What they wrote stays in the tables built for it, and goes nowhere else.
- **People come and go.** Students graduate, and labs change. The decision records and pull request descriptions are how the reasons outlast the people.
- **Eutropia works the way Truman 3 does** (ADR 1), so the lab has one way of working, and the people who know one can review the other.

## Credit, and code from elsewhere

- Eutropia is MIT-licensed, and contributions are accepted under the same license.
- If you bring in code from Truman 3, the original Moshi, or anywhere else, keep its copyright notices and say where it came from in the pull request.
- Moshi was created by Dominic DiFranzo.
