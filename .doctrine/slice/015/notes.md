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

## Execution (2026-11-05)

`plan.toml`'s PHASE-01 had lost its `[[phase]]` header to a comment line, so the phase was silently unparsed and had no sheet (fixed at 20ee093). `slice phases` reported "up to date" throughout.

### PHASE-01

Red tests: pi `implement` (deepseek-flash), 41 requests, $0.07, stopped at its 40-request ceiling during lint cleanup with no final report; the tests themselves were complete. It used a dynamic-import scaffold for the missing exports, replaced by a plain import when the code landed. Its 40 requests went mostly on learning `fakePi` and the fake daemon. perl is absent from the jail; biome does not run there.

Code: orchestrator, 15 lines the design already fixed; a brief would have cost more. `just check` green.

Negative controls, each failing the named tests: persisted guard removed (RV-035 F-3 x2); trigger not positional (5, including VT-1 rows); trigger ignoring abort (RV-035 F-2, RV-021 F-1); watch by kind (RV-035 F-2).

RV-035 F-3 confirmed at site: `dispatch` queues nested events (`shell.ts:191`), so `reportPersisted` sees stale `injected` during a batch's drain.

### PHASE-02

Red tests and the docs paragraph: pi `implement`, 22 requests, $0.02, clean report; a tight brief naming the helpers avoided PHASE-01's overrun. Code: orchestrator, 8 lines. `just check` green, 4770 tests; `verify-vt` passes all four rows.

### Code review (pi `review`, 32 requests, $0.08)

Stopped at its 30-request ceiling; one continuation ("answer now") drew the report. No functional defect in the state machine, shell or pairing. Two low findings, both valid and fixed: `bridge_post`'s description still said a post starts a turn, and said "yet to take" where the count is unacknowledged.

Not traced by the reviewer: pi's real persistence timing for `triggerTurn:false` during a settle (VH-1 covers it: acks in a real pairing), and a re-pair resetting the outbox while pi holds a buffer (existing behaviour, unchanged here, checked by RV-035).

No Anthropic subagent used: negative controls on each behaviour plus the review covered the critical section.

The read profile cannot run vitest (read-only filesystem blocks vite's temp config).

`src/bridge/extension.ts:66-69` holds the operator's parked prompt line about the unread count, as a comment outside BRIDGE_ENVIRONMENT. Left for the operator (slice non-goal: SATAN's prompt text).

### PHASE-03 run (2026-11-05, 22:56 AEDT; daemon restarted 22:54)

Operator decision: the unread line stays out of SATAN's prompt for now; the tool result should speak for itself.

Stored record (`session.sqlite` entries 8197-8215; pi session jsonl), not the models' accounts:

- pi was idle at #1, so #1 injected alone at 11:56:04.182 and started a run (the unchanged idle path). #2 and #3 buffered, injected 4 ms apart at 11:56:08.652/.656, and one assistant reply followed: a batch of two, one run.
- Results: `sent #1`, `sent #2, 1 earlier unread`, `sent #3, 1 earlier unread`, `sent #4, 1 earlier unread`. The count did not grow, because #1's ack landed between the second and third posts.
- pi saw both numbers, acted on the retraction, and sent no reply as #3 asked. The hint then fired, accurately. #4 followed; pi answered it and corrected SATAN's "strictly sequential" reading.

Finding: a triggering turn's ack waits for the next `message_end` after its entry reaches the branch, in practice the model's first reply. #4's "1 earlier unread" was #3, already in pi's context for 2.5 s. #1 lagged the same way. So the over-count lasts one model reply, not a brief moment; a long reply extends it. Mechanism inferred from the timings and `shell.ts:492`, not probed.

Deviation from VH-1 as written: two messages batched, not three, and no growing count in a real pairing (the count is covered by test).

VH-1: passed by the operator ("pass", 2026-11-05), with the deviation above accepted.

## Audit (2026-11-05)

RV-037 concluded: four findings, none blocking. F-1's design wording goes to reconcile.

## Close (2026-11-05)

Reconcile: one design sentence (RV-037 F-1); no REV. ISS-014 holds the ack lag, at the operator's request. ISS-012 resolved: A and B shipped here, C went into SATAN's prompt, D is IDE-013.

Harvest: DEC-124 and the design already hold the decisions; the quotient limits memory was updated. No new memory: the ack lag lives in ISS-014, and the `[[phase]]` slip was a one-off of this plan.
