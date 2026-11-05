# SL-014 research

**Producers:** Thread 1 and Thread 2 ran as quotient pi agents (`research` profile, deepseek-flash), output in `raw/`. Synthesis and ✓ checks by the orchestrating agent, 2026-11-05. Baseline: `baseline.toml`.

**Legend:** ✓ = checked by the consuming agent by reading the cited site or by experiment. Unmarked = researcher claim, cited, unchecked.

## Thread 1 — governance applicability

Binding:

- DEC-100: ✓(via staged record) always installed in room interactive conversations, refuses when unbridged; never on the host.
- DEC-065, DEC-073: target comes from the conversation's pairing doc, never an argument; caps are daemon-side.
- DEC-064, `src/config.ts:207-233`: the directory derives from the checked socket path.
- DEC-074 clause 1: names the directory only; `files/` and its lifetime are contract text to add.
- DEC-069, DEC-066: telling pi is one outbox entry; the tool chooses `turn` or `note`.
- DEC-090: pi is handed nothing while running, so the result must not claim pi has the file.
- DEC-064, DEC-065: every jail is the same uid; the tool must not imply per-pairing confidentiality.

Checked, not applicable: DEC-067, DEC-107, DEC-102 (pi→SATAN framing); DEC-075 (no one-shot frame needed); DEC-007 (no new wire frame); DEC-061, RSK-002 (mail text entering SATAN; caveat: no control on mail-derived content leaving through a room file); DEC-055 (bookmark scope).

Revision candidates: DEC-098 (what crosses), DEC-074 clause 1, DEC-065 rationale; `src/bridge/extension.ts:39`, `docs/internals.md:383`, `pi-bridge/posture.ts:24`. CHR-008 owns the posture texts.

No record exists for a size cap, a cleanup trigger, or pi-side "shared file is untrusted" framing.

## Thread 2 — code map

- ✓ `readBinaryFile` and `openBinaryReader` are byte-exact (`pi-durable/dist/env/index.d.ts:178,184`; `pi-env/dist/remote-env.js:465`). ✓ `fileInfo` gives size first (`index.d.ts:194`).
- Remote reads are pi-env frames, not `exec`; only a 2 GiB bound (✓ `remote-env.js:21`).
- ✓ `replay` unset or `unsafe` never reruns: it settles failed with "was interrupted and may have partially run" (`harness/tool.js:119-122`).
- The tool cannot reach config from `execute`; the precedent is an extension factory through `DaemonParts` (✓ `src/daemon-extensions.ts:17,43-59`). `bridgeExtension` is a constant today (✓ `:55`).
- ✓ `servePrivateUnix` only removes the socket path (`src/unix-socket.ts:105`) and checks only the directory (`:157-166`). A `files/` subdirectory is safe.
- ✓ `appendOutbox` refuses unbridged, ended and full, and caps text (`src/bridge/pairing.ts:155-173`). A path fits an ordinary entry: no wire change (`pi-bridge/wire.ts` untouched).
- Pairing end is explicit only: ✓ `endRow` (`src/bridge/listener.ts:400`). A pi that vanishes never ends the pairing. No conversation deletion exists. Bindings are in memory, so nothing survives a daemon restart.
- Tests: `test/bridge-fixture.ts`, `test/harness-fixture.ts` (`nodeEnv`), `test/bridge-extension.test.ts`; `test/toolsets.test.ts:189-228` asserts `bridge_post` last.

## Cross-thread findings

- ✓ Experiment (bwrap, 2026-11-05): with a read-only bind of a directory, a subdirectory and file created outside after the jail starts are visible and readable inside, and writing inside fails with "Read-only file system". This retires the slice's bind assumption.
- Write the file first under a fresh random name, then commit the outbox entry. A crash leaves an unreferenced file, never a path to a missing one. The reverse order lets the listener deliver before the bytes exist (`listener.ts:195-205`).
- Pairing end alone cannot bound tmpfs, because a vanished pi never ends a pairing. Cleanup needs a trigger independent of it.

## Design-input deltas

Refreshed after RV-034 (design review).

- No wire, kind or field change; `src/bridge/listener.ts` does not change.
- New surface: `src/bridge/shared-files.ts`, `src/daemon-extensions.ts`, `src/daemon-start.ts`.
- `bridgeExtension` becomes a factory; its builder is added only when the directory is present, as `mail`.
- ✓ `fileInfo` is an `lstat` and `readBinaryFile` reads non-regular files without bound (`pi-env/dist/remote-env.js:401-416,596`). The design uses `openBinaryReader`, `info()` and a bounded `read`. `openBinaryReader` opens with `O_NONBLOCK` and refuses non-regular files (reviewer claim, `env/node.js:907-925`; a test will confirm).
