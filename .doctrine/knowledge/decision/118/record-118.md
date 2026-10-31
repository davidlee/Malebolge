# DEC-118: Room topic selection and mutable host project context

<!-- Knowledge record body — context, detail, links. The structured, queried
     fields live in the sister `record-NNN.toml`; this prose is free-form and is
     never structurally parsed (the storage rule). -->

Room topic selection may offer the existing `interactive` and `mail` toolsets
while ISS-008 remains open. This is not an isolation assurance or audit close.
The 50-item conversation limit must be made visible when results truncate.
Human-readable labels are deferred to IDE-011.

The host context must not be silently substituted for SATAN_CWD or used as a
memory origin identity without a separately established design. Per-turn
propagation, queued and background work, remote Emacs directories, existing
stored cwd values and compatibility with DEC-017 / DEC-020 / DEC-021 and satan
DEC-107 are implementation and design questions; this decision records the
operator intent, not proof that the current harness supports it.

Operator refinement under investigation: instead of passing host context in an
environment field per submission, present it as model-visible context notes
when it changes. This changes the earlier per-turn transport direction; queue
ordering, persistence and interaction with steering remain open design work.
