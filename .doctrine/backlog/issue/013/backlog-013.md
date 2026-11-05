# ISS-013: Room tool calls silently dropped: gateway returns finish_reason stop for chatgpt/gpt-6.1-terra tool calls

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

## Report

Found 2026-11-05 during SL-014 VH-1: SATAN went silent after the operator asked it to share a file.

## Evidence

Read from the room's `session.sqlite`, all assistant entries holding a tool call:

| model | stopReason / finish_reason | calls | first | last |
|---|---|---|---|---|
| chatgpt/gpt-6.1-terra | toolUse / tool_calls | 193 | 2026-10-29 22:12 | 2026-11-01 23:24 |
| chatgpt/gpt-6.1-terra | stop / stop | 8 | 2026-11-05 16:00 | 2026-11-05 19:49 |
| deepseek-flash | toolUse / tool_calls | 1127 | 2026-10-20 12:53 | 2026-11-05 19:03 |

- pi-ai maps `finish_reason: stop` to `stopReason: stop` (`dist/api/openai-completions.js:1201`).
- pi-durable runs tools only for `stopReason === "toolUse"` (`dist/harness/generation.js:397`), so the generation ends `completed` with the call unexecuted and no error shown.
- Examples: entry 8026 (conversation 3197), 8002 and 8009 (conversation 5982).
- `~/flakes/agents/gateway.nix` last changed 2026-10-30, before the last good call.

## Inference

The fault is in LiteLLM's chat-to-Responses bridge or the ChatGPT backend (`gateway.nix:81`): a changed package or upstream response. Not confirmed; no direct gateway request was made.

Independent of the fault, a tool call dropped with no error is a poor failure: a turn holding tool calls and `stopReason: stop` should be visible to the operator.

## Workaround

Use `deepseek-flash` in the conversation.

## Update 2026-11-05

Operator reports the gateway fixed. After the fix, 3 of 3 terra tool calls have `stopReason: toolUse` and ran. Root cause not recorded here. Still open: a turn holding tool calls and `stopReason: stop` is dropped without an error.
