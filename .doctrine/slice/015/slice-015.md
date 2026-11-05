# pi drains queued bridge messages into one run, and bridge_post reports what is unread

## Context

ISS-012 holds the report and findings. pi releases one buffered turn per run (`flushOf`, `pi-bridge/state.ts:541`, DEC-090), so a correction behind k queued turns is read after k full runs. SATAN cannot see that queue: `bridge_post` returns only `sent #<seq>`, so "not read yet" looks like "read and ignored".

```
buffer at settle: [t1, t2, t3 "withdraw"]

today:  run(t1) -> settle -> run(t2) -> settle -> run(t3)
this:   inject t1, t2 silently, t3 triggers -> run(t1, t2, t3)
```

Operator, 2026-11-05: A + B together. Batch is "a saner default". Each message keeps its own envelope. Later it may become a delivery option, so deletion of the one-per-run flush is deferred.

## Scope & Objectives

- **Batch delivery (default).** On `agent_settled`, not aborted, pi receives every buffered message up to the last turn; only that last turn starts a run. Trailing notes stay buffered, so pi is never handed a message mid-run (DEC-090).
- **One envelope per message.** Each message in a batch stays a separate injected message, with a header carrying its id (the `seq` SATAN saw in `sent #<seq>`) and kind.
- **One-per-run flush kept.** The current behaviour stays in the code, selectable by `FlushPolicy`, an internal parameter of `flushOf`. No operator-facing option yet.
- **Unread count.** `bridge_post` reports how many earlier messages pi has not taken, e.g. `sent #12, 3 earlier unread`. The source is the unacked outbox.
- **pi's environment text** says several bridge messages can arrive at once, to be answered together, the latest winning where they conflict.
- DEC-124, refining DEC-068, DEC-069, DEC-079 and DEC-090.
- Two fixes from design review RV-035: the reply watch opens only for a triggering delivery, and each message is acked once.

## Non-Goals

- Preempting the run in flight. A correction still waits for it; DEC-090's reasons stand.
- A delivery option exposed to the operator or the agents.
- The pi-to-SATAN direction (`whenBusy: followUp`); see Follow-Ups.
- A note kind for `bridge_post`.
- Any bound on the exchange (IDE-013) or change to the DEC-070 budget.
- A byte cap per batch (DEC-124).
- SATAN's prompt text: the operator adds it directly (ISS-012 fix C).

## Summary

Affected surface: `pi-bridge/state.ts`, `pi-bridge/shell.ts` (`contentOf`), `pi-bridge/posture.ts`, `src/bridge/pairing.ts` (`appendOutbox`), `src/bridge/extension.ts`, `test/pi-bridge-state.test.ts`, `test/pi-bridge-shell.test.ts`, `test/bridge-pairing.test.ts`, `test/bridge-extension.test.ts`, `docs/internals.md`.

Decided in DEC-124: the flush and trigger rule, `FlushPolicy`, the header (seq and kind, no timestamp), and the unread count (all unacked entries, notes included; plain `sent #<seq>` at zero). The reply watch is unchanged: a skipped question raises no hint, and SATAN can ask again.

Assumptions and risks:

- The unacked count approximates unread: ack follows persistence, which is just before pi's model reads the message.
- The injection sequence is not new: notes then a turn already flush as `triggerTurn` false, then true.
- SL-014 is in design on `src/bridge/pairing.ts`, `src/bridge/extension.ts` and `pi-bridge/posture.ts`. Sequence the two so one lands first.
- `pi-bridge/` is a live bind into pi jails: an edit reaches pi on its next extension load, with no deploy step.

Done when: the state tests show a multi-turn buffer draining in one run under the default policy and one-per-run under the retained policy; a `bridge_post` test shows the unread count; and a real pairing shows a late withdrawal read in the next run (VH, human-verified).

## Follow-Ups

- pi-to-SATAN delivery has the same one-per-run shape (research.md). `followUpMode` is harness-wide and DEC-036 relies on it, so a fix would have to coalesce in the bridge.
- Promote the retained policy to a delivery option, or delete it.
