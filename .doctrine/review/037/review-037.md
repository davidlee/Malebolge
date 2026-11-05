# Review RV-037 — reconciliation of SL-015

Adversarial-review ledger. Structured findings live in the sister
ledger toml; this prose companion carries the reviewer's framing.

## Brief

<!-- Pre-reading + lines of attack: what this review is probing, the invariants
     it must hold the subject to, and where the bodies are likely buried. Seeded
     at `review new`; the reviewer fills it before raising findings. -->

## Synthesis

SL-015 does what DEC-124 asked. Conformance: 10 of 10 design targets delivered, none undelivered; the three undeclared paths are the slice's own notes, plan and research baseline. `just check` passes, and `slice verify-vt` passes all four VT rows. Each RV-035 fix and the positional trigger were confirmed by negative control (notes.md). A pi code review found no functional defect. The real pairing showed pi taking a batch in one run, reading each number, and honouring a retraction.

Route through the code: SATAN's `bridge_post` calls `appendOutbox` (`src/bridge/pairing.ts`), which reports the unacked count. The listener delivers each entry; pi's extension buffers while running. At `agent_settled`, `flushOf` (`pi-bridge/state.ts`) cuts after the last turn, and the positional trigger starts one run. Tests: `test/pi-bridge-state.test.ts` holds the flush table.

Standing risks, all accepted: unread errs high for about one model reply (F-1); one post clears the reply watch for a whole batch (DEC-124); no byte cap per batch, and pi's behaviour on overflow in a single run is unchecked (DEC-124); pi-to-SATAN stays one per run; a correction still waits for the run in flight. VH-1 ran with a batch of two (F-2).

Sources: `doctrine show DEC-124` (the decision), `doctrine show RV-035` (the design review behind the reply-watch and ack fixes).

## Reconciliation Brief

### Per-slice (direct edit)
- design.md sec-1 Unread count (F-1): replace "the figure can run high for the short time before the ack lands" with the observed bound: a turn that starts a run stays unacked until the model's first reply ends, so the figure can include the message pi is working on.

### Governance/spec (REV)
- None. DEC-124 does not state the ack timing.

## Reconciliation Outcome

### Direct edits applied
- design.md sec-1 Unread count: states the observed bound on the over-count (finding F-1). docs/internals.md was corrected during the audit.

### REVs completed
- None needed.

### Withdrawn / tolerated
- F-2, F-3, F-4: tolerated; rationale in each disposition.

Reconcile pass complete — handoff to /close.
