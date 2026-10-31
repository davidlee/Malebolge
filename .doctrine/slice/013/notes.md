# Notes SL-013: Emacs topic management and CLI capability gaps

Durable per-slice scratchpad — tracked in git. The place to lift anything from a
disposable phase sheet (`.doctrine/state/.../phase-NN.md`) that must survive
`rm -rf` before the slice close-out audit harvests it.

## Informal pi review

Quotient pi run `4881396eaef33ab4ce2fafa94ee0e44e` returned ten early
findings. Its raw pass is in `research/raw/pi-informal-review.md`, and the
point-by-point source-checked triage is `research/pi-feedback-triage.md`;
both are disposable research. The durable design reflects the checks below.

- Confirmed risks: custom human input must participate in thread-origin
  recognition; queue text needs a consistent projection; context comparison
  cannot race separate submission; input status and retry need a defined
  acknowledgement; reset/compaction handling is unspecified. QUE-001 tracks
  context ordering. Proposed use of a single pi-durable conversation view is
  promising, not yet proven for the required bounded projection.
- The review overstated that steers place only after tool rounds: the final
  boundary also selects them. A steer does not interrupt an in-flight call.
- Host and room paths must be distinguished. A prefix note in model content
  cannot simultaneously make that content byte-identical to the draft; preserve
  the exact draft separately and check all consumers. Verify three-way field
  encoding and validation instead of assuming Emacs JSON behavior.

The design is partial: no implementation, plan or runtime proof. The original
worktree modification `test/malebolge-mail-ert.el` predates this work; leave it
alone. `.codex/config.toml` was changed at the user's request to repair the
project override of Quotient; fresh Codex discovered all five Quotient tools.
Doctrine records and the config fix are uncommitted. No project gate was run.

## Harvest
<!-- single-copy: updated in place each harvest; ids only, never restated content -->
fresh-as-of: 2026-10-31 · drafting · 15da467

### Produced

- SL-013 — topic-first Emacs and CLI help design in progress.
- IDE-011 — human-readable conversation labels.
- IDE-012 — pi-durable capability audit.

### Learned

- DEC-118 — operator direction for room workflows and host context.

### Open

- QUE-001 — correct host-context note admission and ordering.
- ISS-008 — daemon jail and mail isolation audit.

## Further review after RV-032

A further pass should attack the newly specified capability handshake and Emacs
record framing, request-id payload binding and explicit retry, and queue-watch
recovery under skew, cancellation and reconnect. RV-032's verification checked
the design text, not executable behavior. Review the room-cwd governance
reconciliation against DEC-022, SATAN DEC-104/107 and CON-005 before execution;
ISS-008 remains open. No runtime or integration proof is claimed.

## RV-032 follow-up passes

Pi reviewed the revised protocol and cwd contracts, then separately probed
retry, cancellation and withdrawal. F-20 through F-29 were dispositioned and
rechecked; F-24 was withdrawn because the proposed context note is a write.
The review is design/source evidence only. Implementation still needs a real
harness and Emacs test of negotiation, loss of acknowledgement, same-id retry,
withdrawal recovery and process shutdown; cwd governance reconciliation is
still required before implementation. Doctrine continued to mark RV-032 stale
after the changed design and selector set, even after `review prime`.
