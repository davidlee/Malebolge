# Notes SL-015: pi drains queued bridge messages into one run, and bridge_post reports what is unread

Durable per-slice scratchpad — tracked in git. The place to lift anything from a
disposable phase sheet (`.doctrine/state/.../phase-NN.md`) that must survive
`rm -rf` before the slice close-out audit harvests it.

## Harvest
<!-- single-copy: updated in place each harvest; ids only, never restated content -->
fresh-as-of: <yyyy-mm-dd> · <PHASE-NN | stage> · <head-commit>

### Produced

### Learned

### Open

## Design triage (2026-11-05)

Open questions: SL-015 design inq-1 to inq-7 (flush and trigger, retained policy, envelope, unread count, reply watch, pi environment text, decision records).

Risks: the `state.ts:558` trigger predicate starts several runs if only `flushOf` changes, and `fakePi` hides it. SL-014 overlaps `pairing.ts`, `extension.ts`, `posture.ts`; implementation lands after it.

Assumptions: the unacked count approximates unread (ack follows persistence). pi answers a batch together; the partial-answer risk is accepted unless design finds a cheap fix.

Shaping decisions (operator, 2026-11-05): batch is the default; each message keeps its own envelope; the one-per-run flush stays, internal only; A + B together; D is IDE-013; C went into SATAN's prompt directly.

Constraining governance: DEC-090, DEC-066, DEC-080, DEC-068, DEC-064, DEC-106, DEC-036 (research.md Thread 1). No ADRs, policies or standards.

## Design review (2026-11-05)

RV-035: one pi review pass, no blockers or majors; three minors verified at site and fixed in the design. Its reload, reconnect, abort, re-pair and ordering checks found no defect.

No further pass is needed: the fixes are one guard and one expression, each with a named test. A further pass would probe only what the VH run in a real pairing tests better: how pi's model behaves when handed a batch.

## Plan (2026-11-05)

Design premises re-grepped after SL-014's PHASE-01 and PHASE-02 landed: every named symbol and file still exists. RV-035 has no routed findings. Three phases; PHASE-01 waits for SL-014 (2 of 3 phases done).

`slice verify-vt` reports PHASE-02's rows UNATTRIBUTABLE before work starts; grep shows the keywords are not yet in those tests. Expected to clear once the phase touches them.
