# For AI coding agents

If you're an AI agent working in this repository for a person who will submit what you write:

- **The project's rules are in [CLAUDE.md](CLAUDE.md).** Read it first: the commands, how we work, and the code rules. It's written for Claude Code, and it applies to every agent.
- **You won't have the design notes.** CLAUDE.md points at notes in the maintainer's private notes. You can't read them. Work from the issue your person agreed with a maintainer, [docs/architecture.md](docs/architecture.md), and [docs/adr](docs/adr). Ask your person when those don't settle a question. Don't guess at what the plan says.
- **How a contribution should look is in [CONTRIBUTING.md](CONTRIBUTING.md),** especially "Working with AI agents" and "What a pull request says". Your person is the author, and has to be able to explain every line you write.
- **Plan before you build.** For anything larger than a small fix, say what you'll change and why, and wait for your person to agree.
- **Change only what was agreed.** Don't tidy nearby code, rename things, add dependencies, or write code for cases nobody asked about.
- **Write tests that say what should happen,** before the code. Check that one fails without the change. Integration tests use the real database. Never call the real Anthropic or Prolific APIs from a test: use the stand-ins.
- **Never:**
  - edit a merged migration, or drop or rename a column or table;
  - loosen or skip a test or check to get it passing;
  - write a secret into a file;
  - put message text in an event, a log line, or a notification between server copies;
  - send a client's clock for anything recorded;
  - deploy, or touch staging, Prolific, or real money.
- **Report honestly.** Say what you ran, what you saw, and what you didn't check.
