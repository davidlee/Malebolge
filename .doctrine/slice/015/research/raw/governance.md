THREAD 1 — GOVERNANCE APPLICABILITY

## 1. Binding constraints

**DEC-066** (refined by DEC-080) — the outbox is `{seq, kind, text}`, "seq allocated in the appending commit"; the daemon sends `deliver` "for every unacked entry, then each new entry once as it is appended"; "acks are per entry, not a cursor, because a note and a turn can reach pi's session out of order"; dedupe is `details.seq` plus the extension's buffer, and "ack follows persistence". Consequence for this slice: batching is a pi-side flush change only — one `deliver` per entry, one `details.seq` per message, and the unread count must be an entry count, never a cursor arithmetic (DEC-066).

**DEC-090** — "The pi extension never hands pi a bridge message while pi is running"; deliveries buffer in seq order and flush only at `agent_settled {aborted}`; "Idle ... it injects at once"; "ack follows persistence" (DEC-090). Batching may change *what* the settle flushes, not *when* or *whether* a run is in flight.

**DEC-069** — "Into pi: turn = sendMessage triggerTurn true ... note = sendMessage triggerTurn false". Batching narrows this to "only the last turn of a batch triggers"; every earlier turn is injected as `triggerTurn: false`.

**DEC-080** — "an outbox entry is {seq, kind, text} ... and the daemon sends deliver {seq, kind, text}. The extension applies DEC-069's options by the delivered kind." Kinds arrive one per message and must not be merged into a single envelope.

**DEC-068** — "Post tools on both sides return a short ack ("sent #n" for SATAN's outbox seq ...), never an echo of the text", and "tool-result text is part of the design contract and tested." The new count text and its zero-case must be pinned by tests.

**DEC-064** — the wire is a fixed table: `deliver` from the daemon, `ack` from the client, and "ack names one outbox entry". The unread count needs no new frame; it is computed in `bridge_post`'s own commit, which is exactly where the `seq` is allocated (DEC-066).

**DEC-106 / DEC-123** — "a seq is never reused within a conversation, across pairings"; "Delivery does not assume consecutive seqs". So a header `seq` and any "N earlier unread" figure must not assume density.

**ASM-004** (validated against real pi) — with `triggerTurn: false` while idle the entry, with `details`, "is in `ctx.sessionManager.getEntries()` synchronously when sendMessage returns"; with `triggerTurn: true` it is "present, with `details`, at the consuming `turn_end`." This fixes when a batched message becomes "taken" and therefore the accuracy boundary of the count.

**DEC-098** — env text is "posture-independent": `PI_BRIDGE_ENVIRONMENT` carries facts, "CHR-008 authors posture prose on top of these facts". The sentence that several messages may arrive at once belongs to that fact text.

## 2. Revision candidates

**DEC-090** — "On agent_settled {aborted} the extension flushes notes up to the first turn then that turn with triggerTurn !aborted and stops". Under batch delivery the flush takes every buffered message "up to the last turn", and it is the *last* turn, not "the first", that triggers; nothing stops early.

**DEC-069** — "Into pi: turn = sendMessage triggerTurn true, deliverAs followUp when busy". A batched turn that is not last carries `triggerTurn: false`, so the sentence is no longer true of every turn.

**DEC-079** — "Every other turn delivery keeps DEC-069's triggerTurn true." Already vacuous in part (DEC-090 removed the handed set: "There is no handed set and no settle-time reconciliation"), and now false for non-last batched turns.

**DEC-068** — "Post tools on both sides return a short ack ("sent #n" for SATAN's outbox seq; "sent" for pi), never an echo of the text." The ack gains a fact (`sent #12, 3 earlier unread`); "never an echo of the text" survives, "a short ack" acquires a second form.

**DEC-098** — "Each states where the other runs, that it cannot see the other's files, and what crosses". That enumerates the text's content; a batching sentence extends it.

**SL-009 sec-4** — "On `agent_settled` it flushes in seq order. Not aborted: every buffered note up to the first buffered turn, then that turn with `triggerTurn: true`, and stops; the rest waits for the next settle." Fully superseded by the batch rule.

**SL-009 sec-7** — the table row `any | agent_settled, not aborted | ... | clear running; flush notes up to the first buffered turn, then that turn as a turn (DEC-090)`, and sec-9's pin `a turn and note each way take DEC-069's path` (SL-009 sec-9).

## 3. Checked, not applicable

- **DEC-070 / DEC-078** — the budget counts "bridge-started SATAN turns"; pi-side batching spends none (SL-015 Non-Goals: "change to the DEC-070 budget" excluded).
- **DEC-067 / DEC-075** — the pi→SATAN direction; SL-015 excludes it ("Its behaviour is unchecked").
- **DEC-105** — origins for `satan.bridge` inputs, i.e. pi's posts into SATAN; a pi-side flush creates no `satan.bridge` input.
- **DEC-103** — re-pair resets outbox, seq and budget; orthogonal to how the buffer is flushed.
- **DEC-120 / SL-014** — file sharing; a sequencing risk only (SL-015 "Sequence the two so one lands first"), not a constraint on delivery.
- **IDE-013, IDE-009** — explicitly out of scope (SL-015 Non-Goals; IDE-013 says "Revisit if ISS-012's batch delivery ... do not settle the pairing").
- **CHR-008, CHR-009** — posture prose and the flake's `bridgeOptions`; neither states delivery mechanics.
- **DEC-073 / DEC-097** — loud failure and the powerbar status; no new failure mode is introduced.

## 4. Conflicts or gaps

- **The envelope header is ungoverned.** No record in `.doctrine/knowledge` mentions ISS-010 or ISS-012 (grep), and no decision states what pi reads as the header. `contentOf` renders kind only (`pi-bridge/shell.ts:66-71`) — adding "its id (the `seq` SATAN saw in `sent #<seq>`)" is new, unrecorded text.
- **The unread count has no decision behind it.** DEC-068 is the only authority on ack text and predates it. Whether notes count "earlier unread" is an SL-015 open question ("Whether the unread count includes notes"), with no governing record to settle it. The accuracy claim ("The unacked count approximates unread") is an SL-015 assumption, not a decision.
- **The retained policy value is ungoverned.** No decision says a refined mechanism may persist as a code-selectable variant, or that it must have no operator surface; DEC-090's only recorded alternative concerns the handed set. Even its shape is open (SL-015: "parameter of `flushOf` or a named constant").
- **The reply watch is ungoverned.** No decision in `.doctrine/knowledge` mentions the reply watch/hint; ISS-010 landed it without a slice or a DEC, and SL-009 sec-7 still has no hint row. "One `bridge_post` clears `shell.reply` for a whole batch" is a real behaviour change with no authority to lean on.
- **Aborted settle is unspecified for batching.** SL-015 scopes to "not aborted"; DEC-090's aborted clause ("the whole buffer, turns included, with triggerTurn: false") already drains everything, so design must state explicitly that batching leaves it unchanged.
- **SL-014/SL-015 ordering is unrecorded**; only SL-015's prose risk note exists, no decision.
