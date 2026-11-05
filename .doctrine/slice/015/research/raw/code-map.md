## 1. Hotspots

**(a) batch flush, policy-gated**
- `flushOf` — `pi-bridge/state.ts:541-547`: the only selector; `turn < 0 ? paired.buffer : slice(0, turn + 1)` (:545-546). Batch needs "index of the *last* turn"; abort branch (:542-544) unchanged.
- `agentSettled` — `state.ts:550-578`. **The one real trap**: `triggerTurn` is `!aborted && delivery.kind === "turn"` (:558), so a batch `[t1, note, t2]` emits **two** `triggerTurn: true` injects (:569-576) and starts two runs, not one. Must become positional (last element of `flushed`). `running: flushed.some(triggerTurn)` (:563) stays correct once that is fixed; buffer slice (:562) and `injected` append (:564-567) are already per-message, no length assumption.
- Policy plumbing: `flushOf` is module-private (`state.ts:541`), so the value must live beside it or be exported/threaded; nothing else reads it.
- Test mirror of the same predicate: `inject(message, triggerTurn)` `test/pi-bridge-state.test.ts:129-134`.

**(b) seq in header**
- `contentOf` `pi-bridge/shell.ts:70-71`; header constants `shell.ts:66-67`. `injectEffect` `shell.ts:361-372` already has `delivery.seq` in scope (`content:` :367, `details:` :369), so no plumbing needed.

**(c) unread count**
- `appendOutbox` `src/bridge/pairing.ts:140-158`: `doc.outbox.length` at entry is the count; it must be captured before `push` (:155) and returned with `seq` (:157).
- `bridgePost.execute` `src/bridge/extension.ts:85-99`, text at `:98` (`sent #${seq}`) inside the commit at `:88-96`.
- Text that promises the format: tool description `extension.ts:74-82`; dormant paragraph `extension.ts:63-69` already describes the unread sentence.

## 2. Batch trace: `[turn1, note, turn2, trailing note]`, not aborted

`agent_settled` → `agentSettled` (`state.ts:550`): `flushed = [turn1, note, turn2]` (drain-to-last-turn), buffer becomes `[trailing note]` (:562), `running = true` (:563), `injected += seq1,seq2,seq3` (:564-567), three `inject` effects in seq order (:569-576) with `triggerTurn` = false,false,true after the (a) fix.

`dispatch`/`drain` (`shell.ts:190-215`) performs them in order. Each `injectEffect` (`shell.ts:361-372`): sets `shell.reply = owing(kind)` **per message** (:363) — so the watch ends up owed by `turn2`, as today; sends; then `reportPersisted` (:372).

`reportPersisted` (`shell.ts:445-455`) reads `ctx.sessionManager.getBranch()` and intersects with `shell.state.injected` (`:450`, `persistedKeys` :774-779) — state was already updated for the whole batch, so it is not limited to the message just sent, but only messages already on the branch match. `turn1` and `note` are appended synchronously (`triggerTurn:false`), so their acks go out during `turn1`'s own effect; `turn2` is held until its run (`triggerTurn:true`) and is reported by the later `turn_end`/`message_end` handlers (`shell.ts:429-437`). Each `persisted` event acks its own seq (`state.ts:621-634`), filtering only that key.

Assumptions to check:
- **`running`**: fine (one boolean, set from "some trigger").
- **`injected` keys**: per-message (`MessageKey{pairing,seq}` `state.ts:31-34`), no assumption; `knownDelivery` (`state.ts:585-586`) checks one key.
- **`shell.reply`**: one field overwritten per inject (`shell.ts:363`); correct only because a non-aborted flush ends on a turn. `answered`/`completeEffect` (:354) is per post, unchanged. `hintUnanswered` (`shell.ts:382-394`) runs *before* the flush (`shell.ts:424-425`), so a batch cannot erase the previous run's verdict; its text is singular ("the last turn", `pi-bridge/notices.ts:60-67`) and stays true under a batch whose last message is the turn.
- **dedupe**: fine.
- **redelivery, partly persisted**: reconnect in-process — persisted keys are in `inSession` and re-acked (`state.ts:577-582`), injected-not-persisted keys are silently skipped by `knownDelivery` (`state.ts:610`) and *not* acked; buffered ones are skipped too. Reload — `sessionStart` rebuilds `inSession` from the branch, clears `injected` and resets `running` (`state.ts:641-649`), so persisted messages re-ack and never re-inject; the unpersisted rest is redelivered on resume bind (`src/bridge/listener.ts:172-173`, `deliver` :202-214) and injected individually. The ack window can reorder relative to seq but cannot duplicate.

## 3. Trailing notes

Left in `buffer` after the flush (:562), then flushed on the **next** settle. With no turn in the buffer, today's `flushOf` returns the whole buffer (`state.ts:546`); the new rule must say the same, or notes starve. That settle emits `triggerTurn:false` injects and `running:false` — i.e. pi gets them but starts nothing.

A `deliver` between the flush and `agent_start`: `state.running` is already `true` (set synchronously at :563), so it buffers regardless of `isIdle` (`state.ts:615-618`). It is never handed to pi mid-run; if the run aborts, the next settle flushes it as a note (`state.ts:542-544`).

## 4. Unread count

At `appendOutbox` (`pairing.ts:140-158`) `doc.outbox` holds every entry appended since `openPairing` cleared it (`pairing.ts:126-131`) and not yet acked by `ackEntry` (`pairing.ts:164-171`): turns, inbound notes, and **withdrawal notices** (`src/bridge/inbound.ts:235`), each already-injected-but-unacked (ack follows persistence: `state.ts:621-634`), each delivered-but-buffered, each never delivered.

So `outbox.length` before the push ≈ messages pi has not taken. Where it is not:
- over-counts entries whose `persisted` has fired but whose ack commit has not landed (`shell.ts:451`, `listener.ts` ackRow) — the window the slice already assumes away;
- over-counts a message pi holds but never acked (dropped connection between persist and ack) — it is re-acked/re-injected on rebind, never dropped;
- **under-counts** entries a re-pair discarded: `openPairing` empties `outbox` (`pairing.ts:129`) while `nextSeq` continues (`pairing.ts:120-131`, DEC-106), so messages pi never took vanish from the count;
- under-counts a concurrent `bridge_post` whose commit has not landed — commits serialise, so its entry is not in the doc read by this one;
- at the cap it is not reported at all: `appendOutbox` refuses at `BRIDGE_OUTBOX_CAP` (`pairing.ts:151-153`), so the count never reaches `32` as a success.

## 5. Tests

Pinning one-per-run: `test/pi-bridge-state.test.ts:977-997` (VT-2, exact buffer `[note1,note2,turn3,note4,turn5]`), `:999-1015` (aborted), `:1017-1023`, `:1302-1310`, `:1312-1327`, `:1330-1376` and `:1348-1352` (reload expects exactly one inject), `:1411`. Header text: `test/pi-bridge-shell.test.ts:61-62`, `:757`, `:815`, `:1020`, `:1027`. `sent #`: `test/bridge-extension.test.ts:86-91`, `:129`; plain `sent` from the shell's own `postText` (`shell.ts:686-694`): `test/pi-bridge-shell.test.ts:386-387`, `:420`, `:974`.

Reuse: state-test fixtures `PAIRING`/`initial`/`bound`/`delivery`/`keyOf`/`inject` (`:42-149`); `fakePi` (`test/pi-bridge-fake-pi.ts:190`, `sendMessage` :294-306, `runTurn` :~380) with `settle` (`pi-bridge-shell.test.ts:846`), `injected` (:824), `e2eWorld` (:947), `bindWorld` (:961), `world.updatePairing`/`pairingOf` (`test/bridge-fixture.ts:186-191`); `openPaired({entries:N})`/`outboxOf`/`postFromModel` (`test/bridge-extension.test.ts:45-83`) — `entries` already seeds the outbox exactly for the count test.

## 6. Naming precedents

Named constants beside the rule they govern: `BRIDGE_OUTBOX_CAP`, `BRIDGE_TURN_BUDGET` (`src/bridge/pairing.ts:25,28`); `BRIDGE_BODY_MAX_BYTES`, `BRIDGE_LINE_MAX_BYTES`, `BRIDGE_POST_WAIT_MS` (`pi-bridge/wire.ts:10,14,16`). Closed string unions for behaviour: `Posture` (`wire.ts:19`), `MessageKind` (`wire.ts:22`). Local named sets: `TERMINAL_REASONS`, `SUPERSEDED` (`state.ts:197-198`). Option objects for injections: `ShellOptions` (`shell.ts:79-87`), `BridgeListenerOptions` (`listener.ts:41-48`). No `policy`/`mode` identifier exists anywhere in `pi-bridge/` or `src/bridge/`.

## Could not determine

- Whether `pi.sendMessage(..., {triggerTurn:true})` issued twice within one settle starts two runs or coalesces — the fake holds both (`test/pi-bridge-fake-pi.ts:294-306`) and `runTurn` (:~380) drains them in one turn, so the harness cannot distinguish; if real pi coalesces, the double-`triggerTurn` at `state.ts:558` is harmless, and I cannot tell from this repo.
- Whether a re-pair mid-batch re-delivers entries pi's listener had already sent (`listener.ts:172-173` resets `sent = 0`) — covered by the cleared outbox, but not tested.
- Whether pi's `isIdle()` is ever true while `state.running` is stale after an abort path not seen in the tests.
