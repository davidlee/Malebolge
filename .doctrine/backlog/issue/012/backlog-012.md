# ISS-012: Bridge posts queue one per pi run, so a correction reaches pi last and neither side sees the queue

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

Source: SATAN's report, satan-corpus proposal `20261105T180748` (run `20261105T175653-interactive-df5a60`), relayed by the operator 2026-11-05. Sibling of IMP-034 / SL-014, which fix the file-transfer half of the same session.

## Report (claims, not verified against the transcript)

- 22 SATAN posts in one session; at least six restated an earlier instruction, four of them a withdrawal ("stop sending chunks").
- pi's replies tracked an older state of the thread: posts N+1 to N+4 after a withdrawal drew chunk reports.
- SATAN sent five more "read this path" instructions after pi replied `CANNOT READ`; the path was never in pi's jail.
- The operator interrupted twice and called stopping the two agents impossible.
- SATAN could not tell "not read yet" from "read and ignored".

## Findings from the code

```
SATAN post -> outbox (unacked, cap 32) -> pi buffer while running
                                            | agent_settled
                                            v
                              notes up to the FIRST turn, then that turn
                              -> one run; the rest stay buffered
```

1. **The lag grows with the queue.** `flushOf` (`pi-bridge/state.ts:541`, DEC-090) releases one turn per run. With k turns buffered, a withdrawal posted last is read after k full runs. The report's "second-most-recent" understates this; it holds at queue depth one.
2. **Every SATAN post is a turn.** `bridge_post` hardcodes kind `turn` (`src/bridge/extension.ts`), so each restatement adds a run.
3. **No preemption, by decision.** DEC-090 keeps bridge messages out of pi's queues during a run, for abort, retry and reload safety. An operator abort in pi does drain the buffer, as notes.
4. **The receipt exists but is not surfaced.** pi acks after persistence, and a buffered message is not acked until flushed, so the unacked outbox count is close to pi's unread count. `bridge_post` returns only `sent #<seq>`.
5. **A budget exists, on the other direction.** DEC-070 counts bridge-started SATAN turns. It does not count SATAN's posts or pi's runs, so 22 posts can fit inside it.
6. **Operator input refills the budget (DEC-070).** That includes input meant to stop the exchange: a human "stop" on either side grants 10 more turns. Whether this contributed here is inference; the transcript was not checked.
7. **SATAN is not told pi cannot read its files.** `BRIDGE_ENVIRONMENT` says SATAN cannot see pi's files. Neither environment text says pi cannot see SATAN's. Bears on the `CANNOT READ` loop.

Not checked: whether the pi-to-SATAN direction (`whenBusy: followUp`, pi-durable) has the same one-per-run behaviour.

## Candidate fixes (none agreed)

| | Change | Cost | Addresses |
|---|---|---|---|
| A | Flush the whole buffer at settle; only the last turn triggers a run | Small, removes code; amends DEC-090, VT-2 in `test/pi-bridge-state.test.ts` | 1, 2 |
| B | `bridge_post` returns the unread count: `sent #12, 3 earlier unread` | Small | 4 |
| C | SATAN posture and environment text: check before restating, repeat only idempotent instructions, ask for an unambiguous reply shape, pi cannot read your files | Prose; CHR-008 | 7, SATAN's habits |
| D | Bound the exchange in both directions, with a stop that does not refill | Design needed; overlaps IDE-009, IDE-010 | 5, 6 |

The report's general lesson is D: a pair needs a stopping condition both ends can evaluate, or a human in the loop by construction.
