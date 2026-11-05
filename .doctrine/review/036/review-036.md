# Review RV-036 — reconciliation of SL-014

Adversarial-review ledger. Structured findings live in the sister
ledger toml; this prose companion carries the reviewer's framing.

## Brief

Conformance audit of SL-014 in the primary tree at 2a93091.

Lines of attack:
- The six ordered checks and refusals in design sec-1 against `bridgeShare` and its helpers.
- The lifetime rule (DEC-122) and id rule (DEC-123) against code and the live room.
- Design sec-3's test list against the test files.
- `docs/internals.md` against shipped behaviour (VA-1).
- Plan, design and decisions against what the operator changed during PHASE-03.


<!-- Pre-reading + lines of attack: what this review is probing, the invariants
     it must hold the subject to, and where the bodies are likely buried. Seeded
     at `review new`; the reviewer fills it before raising findings. -->

## Synthesis

SL-014 does what it set out to do. SATAN shares a room file, and pi reads it in the real jail.

Evidence:
- Tests: every item in design sec-3 has a test, including ids across a re-pair (`test/bridge-pairing.test.ts:245`) and the exact cap (`test/bridge-extension.test.ts:328`). `just check` passed at 2a93091, 4751 tests.
- Live, VH-1, 2026-11-05: 4096 random bytes hashed the same at SATAN's source, in `files/1/74` and in pi's jail; a 62162-byte document likewise. A 17000000-byte file was refused with no file written and `nextSeq` unmoved. Restart on 5f6f00c removed `files/`.
- EX-1 live: the prompt recorded at entry 8056 holds `bridge_share` in `sections.bridge`.
- VA-1: `docs/internals.md` read against `bridgeShare`, `allocateShare` and `clearSharedFiles`; no divergence.
- Conformance: 7 conformant, 0 undelivered; undeclared are tests and doctrine records.

No code defect was found. Three findings are stale design or decision text (F-1, F-2, F-3). Two are tolerated (F-4, F-5).

Standing risks:
- A turn holding tool calls with `stopReason: stop` is dropped with no error (ISS-013). The gateway cause is fixed; the silence is not.
- `files/` has no total cap, by DEC-121.
- SL-015 edits `BRIDGE_ENVIRONMENT` and `pi-bridge/posture.ts` next, and must build on 2a93091.

## Reconciliation Brief

### Per-slice (direct edit)
- design.md sec-2, "Prompt and contract text" (F-1): state the shipped `BRIDGE_ENVIRONMENT` additions: the path is pi's, a reply arrives after the turn ends, `wake_schedule` replaces "wait", and the spaces.
- design.md sec-2 (F-2): pi's sentence is in `PI_BRIDGE_ENVIRONMENT`; drop "placeholder" and the CHR-008 inheritance.
- design.md sec-3 (F-3): VH wording: `files/` is gone or empty after a restart.

### Governance/spec (REV)
- DEC-122 (F-3): choice reads "removes and recreates"; it removes, and the first share creates the directory.

## Reconciliation Outcome

### Direct edits applied
- design.md sec-2: shipped `BRIDGE_ENVIRONMENT` additions (F-1).
- design.md sec-2: pi's sentence is in `PI_BRIDGE_ENVIRONMENT`; placeholder and CHR-008 inheritance dropped (F-2).
- design.md sec-3: VH wording, `files/` gone after a restart (F-3).

### Decision amended
- DEC-122 (F-3): choice corrected with `doctrine knowledge edit`, with a dated note in its body. The brief said REV, but a REV targets ADRs and requirements, not decisions. DEC-098's earlier amendment took this route too. No REV was needed.

### Tolerated
- F-4: closed in practice. `malebolge-room` restarted 2026-11-05 22:05:22 on 2a93091's source, so the final wording is deployed. It has not been exercised in a live exchange.
- F-5: rationale in the finding's disposition.

Reconcile pass complete; handoff to /close.
