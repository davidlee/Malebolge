# Implementation Plan SL-013: Emacs topic management and CLI capability gaps

## Overview

The work crosses a long-lived daemon, a separately launched attach executable,
Emacs, and two repositories' cwd decisions. The plan first reconciles the
accepted governing records, then establishes an opt-in wire contract before
any feature depends on it. The task runner and host execution policy remain
separate from the room-daemon cwd change. ISS-008 remains open.

## Sequencing and rationale

Governance reconciliation precedes room-cwd implementation: the operator has
accepted the new direction, but the existing accepted records still state the
old contract. The first phase must inspect their downstream consumers and stop
if the cross-repository work cannot be completed; a note that reconciliation
is needed does not satisfy it.

The capability, input and request-identity contract comes next, so old clients
never receive new frames and new clients cannot silently lose context or
steering. Room cwd and prompt alignment are then isolated from submission
mechanics. The durable note and admission phase precedes queue projection and
withdrawal recovery; both require tests against the actual pi-durable harness,
not just mock event streams. Emacs topic operations and its queue UI build on
those boundaries. Help, documentation, the repository gate, and a live room
workflow close the sequence.

Each implementation phase follows the project's red/green/refactor practice.
Keep the accepted weaker note ordering explicit: queued writes can outlive
or precede their initiating input. Acknowledgement reports the authoritative
submission state at a point in time, not completion. Retained pending snapshots
are scoped to the original profile and conversation and are only in memory;
process termination is not durable recovery.

## Notes

RV-032's severe findings are routed to design review, with no instrument-routed
findings to transcribe. Its verification is source and design evidence only.
The phase criteria call for tests that exercise the real harness and the
separate Emacs-to-attach boundary. If a running room daemon or cross-repository
governance operation is unavailable, report the precise limitation and do not
claim that the relevant gate passed. The existing large-message refusal is
tracked separately as ISS-009; do not claim it fixed merely by changing the
admission protocol.
