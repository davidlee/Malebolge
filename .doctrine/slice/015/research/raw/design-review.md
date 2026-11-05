## Blockers

None.

## Major

None.

## Minor

**1 — Code impact misses a test file its `appendOutbox` change breaks**
Section: *Code impact* (row `src/bridge/pairing.ts`) and *Verification* ("the full test suite pass").
Scenario: `appendOutbox` gains `unread` in its success value; `test/bridge-pairing.test.ts:159-160` asserts `toEqual({ ok: true, seq: 1 })` exactly, so the suite goes red on a file the design says is unchanged. `src/bridge/inbound.ts:235`, `test/bridge-inbound.test.ts:501`, `test/bridge-listener.test.ts:34` ignore the return and are fine; `test/pi-bridge-shell.test.ts:1010` too.
Evidence: `src/bridge/pairing.ts:166-181` (return shape), `test/bridge-pairing.test.ts:156-163` (`toEqual` on the whole object).
Fix: add `test/bridge-pairing.test.ts` to the Code impact table; extend the two assertions with `unread: 0` / `unread: 1`.

**2 — The aborted row leaves the reply watch owed, so pi gets a false "unanswered" hint**
Section: *Flush* (table row "anything, aborted → all / none starts a run") and *Reply watch* ("Unchanged").
Scenario: buffer `[t1]` at an aborted settle. `agentSettled` injects `t1` with `triggerTurn: false` (correct: it starts nothing), but `injectEffect` opens the watch from `delivery.kind`, not from `triggerTurn` (`pi-bridge/shell.ts:363`), leaving `{owed: true, posted: false}`. At the next settle `hintUnanswered(shell, aborted=false)` (`shell.ts:382-395`, called at `:482`) sends pi "the last turn was started by SATAN's bridge turn and no post was accepted during it" (`pi-bridge/notices.ts:80-85`) — for a run no bridge turn started. This is pre-existing, but the design re-affirms the aborted row, and batch makes aborted flushes that end in a turn the common case.
Evidence: `state.ts:557-562` (trigger derived from `aborted`, independent of kind) vs `shell.ts:363`; `reply.ts:33-34` (`unanswered` reads the watch, not the trigger).
Fix: one line — `shell.reply = triggerTurn ? owing(delivery.kind) : NOTHING_OWED;`.

**3 — A batch multiplies acks by ~n²/2, each a daemon commit**
Section: *Flush* ("The idle path, dedupe, ack and redelivery are per message and do not change").
Scenario: a 32-message batch (the outbox cap) is one `agent_settled` step whose state already holds all 32 keys in `injected` (`state.ts:565-570`). `injectEffect` calls `reportPersisted` after each `sendMessage` (`shell.ts:373`), and `reportPersisted` (`shell.ts:445-455`) reports every `injected` key that is on the branch. The queued `persisted` events are only stepped after all 32 injects, so call *k* re-dispatches keys 1..k → 528 `persisted` events, 496 of them already-acked seqs, each an `ack` frame and a `harness.commit` in `ackRow` (`src/bridge/listener.ts:343-347`). Today the same flush yields ~2. Not a correctness bug (a repeat `ackEntry` returns false, `pairing.ts:198-206`) but a 250× write amplification on the pairing document per batch. Accompanying: each call rebuilds all branch keys, so ~1000 full-branch scans per flush on a long session.
Evidence: `shell.ts:361-374`, `shell.ts:445-455`, `state.ts:606-620`, `listener.ts:343`.
Fix: in `injectEffect`, report only the key just injected (`persistedKeys(branch, [{pairing, seq: delivery.seq}])`), leaving the batch-wide scan to `agent_settled`/`turn_end`.

## Checked and sound

Reload and reconnect hold: `session_start` clears `injected`, rebuilds `inSession` from the branch (`state.ts:624-640`), `buffered()` re-sorts, and `bindAndFollow` resets `sent` so unacked entries are redelivered and deduped, while the buffer surviving an outage is not stranded (a non-empty buffer implies `running`, since every flush leaves only trailing notes and any slice with a turn sets it, `state.ts:557-563`). Abort/re-pair: `unpair`/`supersede` drop the old `paired`, so a stale batch's `persisted` key matches no bound conversation and is not acked; the deferred trigger is genuinely started (`agent-session.js:683-706`: `_isEmittingAgentSettled` is false before the deferred loop; `:1865-1870`). Inject/ack ordering: the batch's notes and turns are appended to the session before the trigger's `_startRun`, and `runAgentLoop` appends its start messages after the context snapshot (`pi-agent-core/dist/agent-loop.js:53`), so `seq` order reaches the model; and `state.running` is already true when `ctx.isIdle()` reports true during the settle emit (`agent-session.js:1072`), so a `deliver` in the deferred-trigger window buffers rather than injecting.
