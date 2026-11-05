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
fresh-as-of: 2026-11-05 · PHASE-01 complete, uncommitted · d7c0dbc

### Produced
- PHASE-01: `allocateShare`, `checkOpen` (`src/bridge/pairing.ts`); `src/bridge/shared-files.ts`; VT-1, VT-2 tests. EX-1..4 met.
- `src/bridge/extension.ts` formatted (whitespace only; clears the cf35175 `fmt-check` failure).
- Uncommitted: all of the above, `plan.toml` fix, this file. Records from before PHASE-01 landed in d7c0dbc.
- minted: IMP-034, DEC-120..123, RV-034; amended DEC-098.

### Learned
- mem.fact.malebolge.pi-env-read-traps — bounded reads of untrusted paths.
- `ConversationId` is a branded number, so a path segment built from it cannot hold a separator.
- A symlink to `/dev/full` gives a real ENOSPC during a write, so a failed-write test needs no mock.
- `doctrine slice verify-vt` is not evidence here: it prints `UNATTRIBUTABLE ... keyword present` for PHASE-02 VT-2 while `clearSharedFiles` has 0 matches in `test/daemon-start.test.ts`, and for PHASE-01 although both test files changed (uncommitted). Cause not investigated.

### Open
- ASM-011: `openBinaryReader` on a FIFO; PHASE-02's test settles it.
- Live visibility of `files/` in the real pi jail; proven with `bwrap` only; PHASE-03 VH-1.
- SL-015 (design) overlaps `src/bridge/pairing.ts` `appendOutbox`, `src/bridge/extension.ts`, `pi-bridge/posture.ts`, `docs/internals.md`. `appendOutbox` now calls `checkOpen`.

## Review passes

| pass | who | profile | cost | outcome |
|---|---|---|---|---|
| confinement probe | pi | implement | $0.0008 | root writable; node, just, biome, git, network present; `tsc` only via npx |
| PHASE-01 tests | pi | implement | $0.0278 | ceiling at 26 requests (limit 25), `final: false`; files complete, red confirmed by orchestrator |
| PHASE-01 code | pi | implement | $0.0085 | green; orchestrator refactored |

What pi got wrong:

- Code run reported `writeSharedFile` used `dirname(path)`; it rebuilt the layout with a second `join`. Fixed.
- Comments misdescribed the code: a `file` parameter that does not exist, a wrong lifetime, the allocator as a caller, and DEC-122's guarantee. Fixed.
- Guard named `openForWork`, as an arrow const; now `checkOpen`, a function like `checkToken`.
- The orchestrator's brief wrongly called `ConversationId` a string; the test run caught it.

Negative controls, each failing the tests as expected: no cleanup after a failed write; clear swallowing errors; `allocateShare` not advancing `nextSeq`.
