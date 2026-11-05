# Notes SL-014: SATAN shares a room file with pi through the bridge directory

Durable per-slice scratchpad — tracked in git. The place to lift anything from a
disposable phase sheet (`.doctrine/state/.../phase-NN.md`) that must survive
`rm -rf` before the slice close-out audit harvests it.

## Harvest
<!-- single-copy: updated in place each harvest; ids only, never restated content -->
fresh-as-of: <yyyy-mm-dd> · <PHASE-NN | stage> · <head-commit>

### Produced

### Learned

### Open

## Harvest
<!-- single-copy: updated in place each harvest; ids only, never restated content -->
fresh-as-of: 2026-11-05 · closed · 2a93091

### Produced
- PHASE-01: `allocateShare`, `checkOpen` (`src/bridge/pairing.ts`); `src/bridge/shared-files.ts`; VT-1, VT-2 tests. EX-1..4 met.
- `src/bridge/extension.ts` formatted (whitespace only; clears the cf35175 `fmt-check` failure).
- PHASE-01 landed in 288f00d.
- PHASE-02: `bridgeExtension(filesDir)` with `bridge_share`, `DaemonParts.bridgeFiles`, the start's clear; `test/room-parts-fixture.ts`. EX-1..6 met. ASM-011 validated by probe.
- minted: IMP-034, DEC-120..123, RV-034; amended DEC-098.
- PHASE-03: the sentences in `BRIDGE_ENVIRONMENT` and `PI_BRIDGE_ENVIRONMENT`; `docs/internals.md` Shared files paragraph and contract note. Done directly, not through pi: a brief would cost more than two sentences. `just check` green, 4751 tests.
- pi's sentence sits in `PI_BRIDGE_ENVIRONMENT`, not `PI_POSTURE_TEXT`: it holds for both postures, and DEC-098 puts what crosses there.

### Learned
- mem.pattern.malebolge.diagnose-silent-room-turn — reading a silent turn from the session store.
- mem.fact.malebolge.pi-env-read-traps — bounded reads of untrusted paths.
- `ConversationId` is a branded number, so a path segment built from it cannot hold a separator.
- Plan PHASE-02 EX-5 names `test/pi-bridge-shell.test.ts`, but its `bridgeExtension` is `pi-bridge/shell.ts`: no change was needed there.
- Making `bridge` conditional meant every hand-built room `DaemonParts` needs `bridgeFiles`; `roomOnlyParts` now holds that in one place.
- A symlink to `/dev/full` gives a real ENOSPC during a write, so a failed-write test needs no mock.
- `doctrine slice verify-vt` is not evidence here: it prints `UNATTRIBUTABLE ... keyword present` for PHASE-02 VT-2 while `clearSharedFiles` has 0 matches in `test/daemon-start.test.ts`, and for PHASE-01 although both test files changed (uncommitted). Cause not investigated.

### Open
- `BRIDGE_ENVIRONMENT` has three strings without a trailing space ("...assumed state.", "...stop.", "...need it."), not two. Operator's text; unfixed, awaiting the operator.
- PHASE-03 order: operator agreed on 2026-11-05 to waive EN-2's ordering. Text and docs first, one `malebolge-room` restart after them, then VH-1. EN-2's restart happens, but late.
- `malebolge-room` restarted 2026-11-05 19:33:56 on 1646fe8, operator's go; bridge socket re-created. VH-1 outstanding. Its log's socat `bind 127.0.0.1:4000: Address already in use` is not new: 14 of 28 starts in 7 days, including 16:17 today, and another socat holds the port.
- VH-1 blocked 2026-11-05 by ISS-013: conversation 3197 (paired, deck_of_dwarf) runs chatgpt/gpt-6.1-terra, whose tool calls never run. Its failure predates PHASE-03 and is not SL-014's. `bridge_share` was not called. Operator restarted the room at 19:40:33.
- VH-1 unblocked: gateway fixed by the operator. First live share 2026-11-05 21:29: files/3197/1, 42 bytes, sha256 31ac7985..., read by pi in the real jail (transcript toolResult holds the exact line; pi's own "45 characters" is a miscount). Closes the `files/` jail visibility question. Outstanding: a checksum compared on both sides, the cap refusal, `files/` empty after restart.
- VH-1 checksum passed 2026-11-05 21:47, conversation 1: 4096 random bytes, `b3215f2f...8a81` from SATAN's source, the room's files/1/74 and pi's `sha256sum` in the jail. id 74 is that pairing's next seq. SATAN gave pi the prefix first; pi's tool result stands on its own. Operator's 21:35:57 restart removed files/3197. Outstanding: cap refusal, a restart with a share present and a direct check of `files/`.
- VH-1 cap refusal passed 2026-11-05 21:54: 17000000 bytes refused, no new file, `nextSeq` unmoved. A real 62162-byte share (files/1/77) also matched by hash. EX-1 seen live: `sections.bridge` of entry 8056 holds `bridge_share`, despite SATAN's denial at 8167. Outstanding: restart with shares present, then check `files/`.
- Operator, 2026-11-05: beyond design sec-2's one sentence, `BRIDGE_ENVIRONMENT` also takes IMP-035's two sentences and the three missing spaces. Fold into design at /reconcile. The operator's "Use wait" meant the wake tool; now names `wake_schedule`, which room conversations have. Live since the 22:05:22 restart.
- VH-1 complete 2026-11-05 21:59: restart on 5f6f00c with files/1/74 and 77 present; `files/` absent afterwards. All three VH-1 parts passed.
- ASM-011's probe ran the daemon on the host, not in the room VM; VH-1 is the first run in the room.
- Live visibility of `files/` in the real pi jail; proven with `bwrap` only; PHASE-03 VH-1.
- SL-015 (design) overlaps `src/bridge/pairing.ts` `appendOutbox`, `src/bridge/extension.ts`, `pi-bridge/posture.ts`, `docs/internals.md`. `appendOutbox` now calls `checkOpen`.

## Review passes

| pass | who | profile | cost | outcome |
|---|---|---|---|---|
| confinement probe | pi | implement | $0.0008 | root writable; node, just, biome, git, network present; `tsc` only via npx |
| PHASE-01 tests | pi | implement | $0.0278 | ceiling at 26 requests (limit 25), `final: false`; files complete, red confirmed by orchestrator |
| PHASE-01 code | pi | implement | $0.0085 | green; orchestrator refactored |
| PHASE-02 tests | pi | implement | $0.0682 | ceiling at 41 requests, almost all reading; only helpers written |
| PHASE-02 tests, continued | pi | implement | $0.0477 | finished in 19 requests after "stop exploring"; red confirmed |
| PHASE-02 code | pi | implement | $0.0343 | ceiling at 26 requests, no answer; code done, fixtures and one lint error left to the orchestrator |

What pi got wrong:

- Code run reported `writeSharedFile` used `dirname(path)`; it rebuilt the layout with a second `join`. Fixed.
- Comments misdescribed the code: a `file` parameter that does not exist, a wrong lifetime, the allocator as a caller, and DEC-122's guarantee. Fixed.
- Guard named `openForWork`, as an arrow const; now `checkOpen`, a function like `checkToken`.
- The orchestrator's brief wrongly called `ConversationId` a string; the test run caught it.

- PHASE-02 test run missed the hand-built room parts at `test/daemon-start.test.ts:569` and `test/threads-tools.test.ts`; nothing tested the reader's close. Orchestrator added both.

Brief lesson: pi spends its budget reading. Tell it which lines are enough, and give the edit order up front.

Negative controls, each failing the tests as expected. PHASE-01: no cleanup after a failed write; clear swallowing errors; `allocateShare` not advancing `nextSeq`. PHASE-02: reader never closed; abort turned into a refusal; cap off by one; short read accepted; start skipping the clear.
