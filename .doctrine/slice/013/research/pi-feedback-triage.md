# Informal pi feedback triage

Source: `raw/pi-informal-review.md`, Quotient run 4881396eaef33ab4ce2fafa94ee0e44e.
This is an informal early pass, not a concluded review ledger. Source-level
checks below do not establish runtime behavior.

1. **F1 — verified risk, already partly in draft.** `src/threads/admission.ts:69`
   recognises only UserEntry, ResetEntry, wake, bridge turn and post; an unknown
   custom human entry is skipped. Require origin-equivalent human semantics and
   tests for first input, stale older origin, steering and reaping.
2. **F2 — verified gap, remedy pending.** Current stream projects inbox IDs
   and modes, and renderer silences them (`src/render.ts:398`). Public
   `Conversation.watch` exposes an atomic starting `ConversationView` including
   full `pi.inbox`, followed by serialized revision updates (pi-durable
   `harness/view.ts:108`). A single view stream is a candidate; do not combine
   stale independent reads with agent events without a consistency proof. Bounds,
   safety and provenance remain design work. Pi's tombstone proposal is one
   possible strategy, not shown necessary with a single authoritative stream.
3. **F3 — verified design gap; proposed repair insufficient.**
   `src/daemon.ts:76` reads no admission predecessor and calls
   `conversation.submit` separately. A scan before submit does not by itself
   prove ordering against other clients. The provisional draft has no atomic
   comparison mechanism. User accepts redundant notes in uncertainty; define
   a correct serialization or conservative algorithm before implementation.
4. **F4 — verified absence, remedy unproven.** Emacs sends no request ID or
   acknowledgement (`emacs/malebolge.el:505`, `src/daemon.ts:76`). Request IDs
   can support deduplication, but only with explicit retry/ack semantics and
   same-payload checks; a request ID alone is not a complete solution.
5. **F5 — verified omission.** Active-range/compaction invalidation lacks a
   concrete algorithm. Scanning prior custom entries might help but does not
   alone solve context cuts, concurrency and note/message pairing.
6. **F6 — partially correct.** Steers can be placed at post-tools boundaries
   or a final boundary (`inbox.js:35`), one at a time by default. They cannot
   interrupt a running model request or tool call; a tool-free run reaches its
   final boundary. Do not state they are placed only at post-tools.
7. **F7 — sound inference.** Name host namespace in any model-visible note;
   never describe it as room cwd or as a path usable by room tools.
8. **F8 — partially verified; proposed test is inconsistent.** `render.ts:283`
   reads model message content, so a prefixed note changes that content; other
   consumers were not checked. Requiring the *stored model-facing message* to
   equal the draft would conflict with the proposed note. Instead preserve and
   test exact original draft in structured data and enumerate all projections.
9. **F9 — verified gap.** Current input parser has no three-way context field.
   Specify absent/null/string, JSON encoding, bounded size and control-character
   treatment, then test; do not assume Emacs encoding until exercised.
10. **F10 — partly applicable.** Host context and CLI topic directory have
    distinct namespaces. Room design must keep them distinct; there is no
    approved room-topic-directory picker in the current Emacs design.

Follow-up: draft contains provisional answers rather than a proven admission
algorithm; no implementation readiness is claimed. Preserve existing thread and
bridge policies and the user preference for human steering and queue visibility.
