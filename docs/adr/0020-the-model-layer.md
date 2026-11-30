# 20. One way to call a model

**Status:** Accepted.

## Context

Step 6 brings models in: suggested replies, and an AI that can sit in a seat. The design plan asks for any model, cloud or local, with the model, version and settings recorded on every call, and a spending limit per study. An IRB has to be able to ask which model handled participants' words.

## Decision

- **`packages/models` is the only way to call a model.** Anthropic's models go through Anthropic's own SDK (`@anthropic-ai/sdk`). Any server that speaks the OpenAI-style chat API goes through a small provider of our own, which is what a local model would use.
- **A study pins its models** in its file: provider, model, effort, `maxTokens`, and for some models whether thinking is off. Changing one is a new version of the study.
- **`callModel` is the one entry point.** It checks the study's spending, calls inside a time budget enforced by an abort signal, and records the call whatever happens: `model_calls` holds the purpose, model asked for and model that answered, settings, what went in and came out, status (`ok`, `late`, `failed`, `refused`, `over-budget`), the reason, time taken, tokens and cost. The event log holds only `model.called` with the id, purpose, status and time.
- **Cost is worked out from the tokens each call reports and a dated price table in the code.** A model with no price is recorded with no cost, not as free.
- **The spending limit is in dollars, per study, across its launches.** At the limit no call is made.
- **Sonnet and Opus calls ask Anthropic to fall back** to another model if they decline a request, so a refusal mid-chat still gets an answer. The record says which model answered. Haiku has no such fallback.
- **The key is the server's own** (`ANTHROPIC_API_KEY`), read from the environment, never logged or stored. Every automated test runs against a stand-in server that speaks both APIs; `pnpm test:live` makes four real calls, by hand only.

## Alternatives

- **Call the HTTP APIs directly.** Fewer dependencies, but every change to Anthropic's API would be ours to track, and the SDK's handling of structured output, retries and fallbacks would be ours to rewrite.
- **A general LLM library over every provider.** One more layer between the study and the record of exactly what was sent. The OpenAI-style API already covers most providers.
- **Record calls only in the event log.** The log is read by more people than participants' words should reach.
- **A limit per launch, or per day.** A study's budget is what a grant pays for, across its pilots and its main run.

## Consequences

- Participants' words are in `model_calls`. Withdrawal, in Phase 1b, has to remove them there too.
- The limit is checked before each call, so calls already under way can take a study a few cents over it.
- The price table has to be kept up to date by hand.
- A structured-output answer that doesn't fit its schema is recorded as `failed` with reason `malformed`. The SDK refuses such output itself, so that call's tokens and cost aren't known.
- Lab keys per team, and saying whose key handled a study's words, are Phase 1b.
