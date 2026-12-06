# 36. A model call records a fingerprint of its key, and the address it went to

**Status:** Accepted, 2026-12-06. It closes the last item of the logging list that the export couldn't hold (Phase 1b step 6, task 7).

## Context

The IRB asked which AI provider the Blame study used, and under whose account. The Report (Section 3.3) says the model is reached through an API Lehigh provides. `model_calls` recorded the provider (`anthropic`) and the model, but not which key or which address a call used, so a run couldn't show that its calls went through Lehigh's key rather than someone's own.

## Decision

- **Every call that's made records `key_id` and `endpoint`.** `key_id` is `sha256:` and the first 12 hex digits of the key's SHA-256. `endpoint` is the API's address, Anthropic's own when none is set. A call that's never made (over the study's limit, or no provider) records neither.
- **Each provider says it,** through `whose(spec)`, so an OpenAI-style server named by the study is recorded at its own address.
- **The export has both,** in `model_calls.csv`, and `REQUIRED_FIELDS` requires them.
- To show which key it was, hash the key you have and compare. The key itself is never stored; a test searches the table for it.

## Alternatives

- **A name for the key, set beside it in `.env`** (say `lehigh`). Easy to read, but it's whatever someone typed, and a key swapped without changing the name would go unnoticed. A fingerprint can't drift from the key.
- **The whole hash.** Twelve hex digits are enough to tell a lab's few keys apart, and the rest adds nothing. Either way, an API key is long and random, so its hash can't be turned back into it.
- **Record it once per launch, not per call.** A key can change while a launch is open, when a copy restarts with a new one. Per call is exact and costs two short columns.
