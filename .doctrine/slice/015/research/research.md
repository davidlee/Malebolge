# SL-015 research

**Producers:** three quotient `research` runs (deepseek-flash, low thinking): governance, code map, runtime. Raw output in `raw/`. Assembled and verified by the orchestrating agent, 2026-11-05. Baseline: `baseline.toml`.

**Legend:** ✓ = verified by the assembler at the cited site. Unmarked = researcher claim, cited but unchecked. Design may lean only on ✓ rows.

**Researcher errors found:** the code map's `src/bridge/pairing.ts` and `src/bridge/extension.ts` line numbers were off, and they moved again in d7c0dbc / cf35175. Its claim that a "dormant paragraph" at `extension.ts:63-69` describes the unread sentence is false (those lines are `Refusal` and `postParameters`); only the tool description mentions unread, as the refusal condition. Treat its other unmarked line numbers with care.

## Thread 1 - governance applicability

**Binding constraints**

- ✓ DEC-090: pi is never handed a bridge message while running. Batching may change what settle flushes, not when.
- DEC-066, DEC-080: one `deliver`, one `seq`, one kind per entry; acks are per entry. Batching is a pi-side flush change only.
- DEC-068: post tools return a short ack, never an echo; "tool-result text is part of the design contract and tested".
- DEC-064: fixed wire table. The count needs no new frame.
- ✓ DEC-106, DEC-123: seqs are never reused and need not be consecutive. A count must be an entry count, never seq arithmetic.
- ASM-004: a `triggerTurn: false` entry is in the session when `sendMessage` returns; a `triggerTurn: true` entry by the consuming `turn_end`.
- DEC-098: environment text is posture-independent fact, so the batching sentence belongs in `PI_BRIDGE_ENVIRONMENT`.
- ✓ DEC-036: harness-wide `followUpMode: "one-at-a-time"` is deliberate, so one generation has one origin.

**Revision candidates** (a new decision refines these)

- DEC-090: "flushes notes up to the first turn then that turn with triggerTurn !aborted and stops".
- DEC-069: "turn = sendMessage triggerTurn true". False for a non-last turn in a batch.
- DEC-079: "Every other turn delivery keeps DEC-069's triggerTurn true".
- DEC-068: "a short ack" gains a second form.
- SL-009 sec-4 and the sec-7 `agent_settled` row: historical; a closed slice's design need not be edited.

**Checked, not applicable**

- DEC-070, DEC-078: budget counts SATAN turns; the pi-side flush spends none.
- DEC-067, DEC-075, DEC-105: pi-to-SATAN direction, out of scope.
- DEC-103: re-pair reset is orthogonal to the flush.
- DEC-120, SL-014: file sharing; a sequencing risk only.
- IDE-009, IDE-013: out of scope by SL-015's non-goals.
- CHR-008, CHR-009: no delivery mechanics.
- DEC-073, DEC-097: no new failure mode.

**Gaps design must settle:** the envelope header has no governing decision; nor do the unread count, the retained policy, or the reply watch (ISS-010 landed it without one). The aborted settle stays as it is and should be stated.

## Thread 2 - code map

**Hotspots**

- ✓ `flushOf`, `pi-bridge/state.ts:541`: cuts at the first turn; `findIndex` becomes a last-turn search.
- ✓ **Trap:** `agentSettled`'s `triggerTurn` predicate, `state.ts:558`, is `!aborted && kind === "turn"`. Changing only `flushOf` marks every turn in a batch as triggering. It must become positional: the last flushed delivery.
- ✓ `contentOf`, `pi-bridge/shell.ts:70`, headers at `:66-67`. `delivery.seq` is already in scope.
- ✓ `appendOutbox`, `src/bridge/pairing.ts:155`: returns `seq`; `doc.outbox.length` read before the push is the count.
- ✓ `bridgePost.execute`, `src/bridge/extension.ts:79`, text at `:95`; description at `:72-75`.

**Batch trace, `[t1, note, t2, trailing note]`** (researcher claim except where marked)

- `injected` keys, dedupe and buffer slicing are per message, with no one-turn assumption.
- ✓ `shell.reply` is overwritten per inject (`shell.ts:363`); it ends owed by the last turn because a non-aborted flush ends on a turn.
- ✓ `hintUnanswered` runs before the flush (`shell.ts:482-483`), so a batch cannot erase the previous run's verdict.
- Partly persisted batch: persisted keys re-ack, unpersisted ones redeliver; order can change, duplication cannot.
- Trailing notes wait for the next settle. With no turn in the buffer, the whole buffer must still flush, or notes starve.
- A `deliver` between the flush and `agent_start` buffers, because `running` is set synchronously.

**Unread count.** Outbox length before the push counts turns, notes and withdrawal notices not yet acked. Over-counts only in the short window between persistence and the ack commit. ✓ `reportPersisted` also runs on `message_end` (`shell.ts:490-492`), so a triggering message should ack early in its run (inference; not traced). ✓ A re-pair empties the outbox (`pairing.ts:129`), so discarded messages leave the count, correctly: pi will not get them. The count can reach at most 31 on success; at 32 the post is refused.

**Tests pinning current behaviour** (researcher line numbers): `test/pi-bridge-state.test.ts:977-997` (VT-2), `:1302-1376`; headers `test/pi-bridge-shell.test.ts:61-62`; `sent #` `test/bridge-extension.test.ts:86-91, :129`. Reuse: `delivery`/`inject`/`bound` fixtures, `fakePi`, `openPaired({entries: N})`.

**Test-double gap:** `fakePi` drains two `triggerTurn: true` sends in one turn, so it cannot expose the `state.ts:558` trap; assert on the effects in the state test.

**Naming precedents:** closed string unions (`Posture`, `MessageKind`, `wire.ts`), named constants beside their rule (`BRIDGE_OUTBOX_CAP`). No `policy` or `mode` identifier exists in the bridge.

## Thread 3 - runtime behaviour

- ✓ `sendCustomMessage`, `pi-coding-agent/dist/core/agent-session.js:1844`: `triggerTurn: false` on an idle agent appends at once.
- ✓ During `agent_settled` emission a `triggerTurn: true` send is deferred; a `triggerTurn: false` send is not. The flush runs inside that emission, so earlier messages land first and the trigger runs afterwards. Order holds.
- The run sees each custom message as a separate `role: "user"` message, verbatim; `display` only gates the UI; `details` never reaches the model. No count or size cap beyond the context window.
- `agent_settled` fires once per run, in `_startRun`'s `finally`. It cannot fire between injects of one flush.
- ✓ **pi-to-SATAN has the same queue shape.** `pick` in `pi-durable/dist/harness/inbox.js:40-43` takes one follow-up per final boundary unless `followUpMode` is `"all"`.
- ✓ `src/session.ts:190-193` pins `one-at-a-time` harness-wide for DEC-036. Notes differ: writes place at every boundary and start nothing.

## Cross-thread findings

1. **The change is smaller than the risk suggested.** The sequence (false, false, true) already exists for notes then a turn, and runtime ordering holds inside the settle emission. The one code trap is the `state.ts:558` predicate.
2. **SATAN's side stays one-per-run, and can't be flipped cheaply.** `followUpMode: "all"` is harness-wide and DEC-036 relies on one origin per generation, so operator input and thread posts would change too. pi's replies queue behind SATAN's run the same way. A fix would need the bridge to coalesce on its own side; this is a follow-up, not SL-015.
3. **pi's own queue remains.** pi posts as turns, so SATAN's lag on pi's messages is untouched. SATAN sees it as stale replies arriving late, not as an unread count.

## Design-input deltas

- `flushOf` and the trigger must change together; return the flush with its trigger, or derive the trigger from position.
- Header: `seq` is enough to identify a message. No timestamp exists; adding one means a stored field, which needs a reason.
- Count: all unacked entries, notes included. It answers "how much is ahead of this message".
- Reply watch: no change needed for correctness; the partial-answer risk stays accepted, covered by pi's environment text.
- Decision: one new DEC refining DEC-068, DEC-069, DEC-079, DEC-090.
- SL-015's Follow-Ups entry can now state the answer for pi-to-SATAN.
