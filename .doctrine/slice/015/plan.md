# SL-015 plan

Design: `design.md`. Decision: DEC-124. Review: RV-035.

Three phases, split by where the change runs.

1. **pi side first.** The batch is the behaviour change, and every pi-side item lands in `pi-bridge/` with its tests: flush, trigger, headers, reply watch, ack guard, environment sentence. They are one phase because the flush test, the watch test and the ack test exercise the same path.
2. **Daemon side.** The unread count shares nothing with the flush, so it stands alone. Docs land here, once both halves exist.
3. **Real pairing.** Only a real pi shows how the model treats a batch. This needs the operator.

`pi-bridge/` is a live bind into pi jails, so PHASE-01 reaches a running pi at its next extension load. PHASE-02 needs a daemon restart. Until both are in, the `sent #` numbers and the header numbers still match, because both are the outbox `seq`.

PHASE-01 starts after SL-014 lands: both slices edit `posture.ts`, `pairing.ts`, `extension.ts` and `docs/internals.md`.

After PHASE-02 the operator can add the unread line to SATAN's prompt.
