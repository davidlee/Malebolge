<!-- doctrine:section sec-1 -->
## Mechanism

DEC-124 makes two independent changes: pi drains its buffer in one run, and `bridge_post` says how much is ahead of a message.

```
SATAN            daemon outbox              pi extension            pi
  | post #10 ---->| unacked: 10 -- deliver ->| idle: inject, run ---->| run(#10)
  | post #11 ---->| unacked: 10 11 --------->| buffer [11]            |
  |<- sent #11, 1 earlier unread             |                        |
  | post #12 ---->| unacked: 10 11 12 ------>| buffer [11 12]         |
  |                                          | agent_settled <--------|
  |                                          | inject 11 (no trigger) |
  |                                          | inject 12 (trigger) -->| run(#11, #12)
```

### Flush

`flushOf(paired, aborted, policy)` chooses what a settle flushes. Under `"batch"` a non-aborted flush cuts after the last buffered turn; under `"one-per-run"` after the first, as today. A buffer with no turn flushes whole. An aborted flush takes the whole buffer under either policy.

`agentSettled` then derives the trigger by position: a delivery triggers when the settle was not aborted, it is the last flushed delivery, and its kind is `turn`. The existing predicate, `!aborted && kind === "turn"`, must go: it marks every turn in a batch as triggering. The positional rule holds under both policies, so `flushOf` alone branches on the policy.

| Buffer at settle | Injected | Starts a run | Left buffered |
|---|---|---|---|
| `t1 t2 t3` | all | `t3` | none |
| `n1 t1 n2 t2 n3` | up to `t2` | `t2` | `n3` |
| `n1 n2` | all | none | none |
| anything, aborted | all | none | none |

Trailing notes wait for the next settle: injecting one before the last turn breaks `seq` order, and after it hands pi a message mid-run (DEC-090).

`FlushPolicy` is `"batch" | "one-per-run"`, and `FLUSH_POLICY = "batch"` sits beside `flushOf`. It has no operator surface. The idle path, dedupe and redelivery are per message and do not change.

### Envelope

Each message stays one injected custom message, so pi's model sees separate user messages in `seq` order. `contentOf` adds the `seq` to the header:

```
[bridge turn #12 from SATAN — an answer goes back with bridge_post]
[bridge note #13 from SATAN — no answer expected]
```

The number is the one SATAN saw in `sent #12`. It identifies a message and is not a position: seqs need not be consecutive (DEC-106).

`PI_BRIDGE_ENVIRONMENT` gains: "Several bridge messages can arrive together, each with its own number: answer them in one bridge_post, and where they conflict the latest wins."

### Unread count

`appendOutbox` returns `unread`, the outbox length before its push: every unacked entry, notes included. `bridge_post` returns `sent #<seq>` at zero and `sent #<seq>, <n> earlier unread` otherwise. The tool description says so. A message pi has taken is acked once persisted, and a turn that starts a run stays unacked until the model's first reply ends, so the figure errs high and can include the message pi is working on.

### Reply watch

A watch opens only for a delivery that triggers a run: `injectEffect` sets `triggerTurn ? owing(delivery.kind) : NOTHING_OWED`. Today it reads the kind alone, so a turn flushed after an abort leaves an answer owed, and pi gets a false hint at the next settle (RV-035 F-2).

One accepted post clears the watch for a batch, so a skipped question raises no hint; SATAN can ask again (DEC-124).

### Acks

`reportPersisted` runs after each inject and reports every injected key on the branch, so a batch would repeat its acks about n²/2 times, each a daemon commit (RV-035 F-3). `persistedEvent` becomes idempotent: a key no longer in `injected` is a no-op, with no ack. Each message is then acked once.
<!-- doctrine:section sec-2 -->
## Code impact

| File | Change |
|---|---|
| `pi-bridge/state.ts` | `FlushPolicy`, `FLUSH_POLICY`; `flushOf` takes a policy and is exported for its test; `agentSettled` derives the trigger by position; `persistedEvent` ignores a key no longer injected |
| `pi-bridge/shell.ts` | `contentOf` renders the `seq` in both headers; `injectEffect` opens the watch only for a triggering delivery |
| `pi-bridge/posture.ts` | The sentence in `PI_BRIDGE_ENVIRONMENT` |
| `src/bridge/pairing.ts` | `appendOutbox` returns `unread` |
| `src/bridge/extension.ts` | `bridge_post` result text and description |
| `test/pi-bridge-state.test.ts` | Flush and trigger behaviour; VT-2 rewritten |
| `test/pi-bridge-shell.test.ts` | Header expectations; reply watch; one ack per message |
| `test/bridge-pairing.test.ts` | `appendOutbox` results carry `unread` |
| `test/bridge-extension.test.ts` | Result text with and without earlier unread entries |
| `docs/internals.md` | Delivery section |

No wire, storage or schema change. SL-009's design is a closed record and stays as written.

SL-014 edits `pairing.ts`, `extension.ts`, `posture.ts` and `docs/internals.md`, so this slice is implemented after it lands. `pi-bridge/` is a live bind into pi jails, so an edit reaches pi on its next extension load, with no deploy.
<!-- doctrine:section sec-3 -->
## Verification

By test:

- Each row of the flush table, through the state machine: assert the `inject` effects and each `triggerTurn`. `fakePi` drains two triggering sends in one turn, so only the effects expose a double trigger.
- A batch sets `running`, and a `deliver` arriving before `agent_start` buffers.
- A trailing note flushes at the next settle and starts nothing.
- `flushOf` under `"one-per-run"` cuts at the first turn, so the retained branch stays alive.
- Redelivery after a reload with a batch partly persisted: persisted messages re-ack, the rest inject once.
- Both headers carry the `seq`.
- A turn flushed after an abort raises no hint at the next settle; a batch's triggering turn still owes an answer.
- A repeated `persisted` for a key no longer injected sends no ack, and a batch sends one ack per message.
- `bridge_post` returns `sent #<seq>` on an empty outbox and the unread form on a seeded one, with notes counted (`openPaired({entries})`).
- Non-consecutive seqs: the count follows entries, not seq arithmetic.

By human, in a real pairing (VH):

- While pi runs, SATAN posts three messages, the last withdrawing the first two. `bridge_post` reports the growing unread count. pi takes all three in its next single run, sees each number, and acts on the withdrawal.

Lint, format and the full test suite pass.
