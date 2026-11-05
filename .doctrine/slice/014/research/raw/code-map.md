Now I have everything needed.

## Thread 2 — code map (`bridge_share {path}`)

**1. ExecutionEnv: reads, byte-exactness, limits**
- `ExecutionEnv extends FileSystem, Shell` (`pi-durable/dist/env/index.d.ts:302`); `api.env: ExecutionEnv | undefined` (`pi-durable/dist/harness/types.d.ts:166`), built per call by `HarnessOptions.env` (`types.d.ts:166`; room: `src/daemon-env.ts:169-176`).
- Read methods: `readTextFile` (`env/index.d.ts:173`), `readTextLines` (`:175`), `openTextLineReader` (`:174`), `readBinaryFile` (`:178`), `openBinaryReader` (`:184`).
- Byte-exact: `readBinaryFile` → `Uint8Array` (`:178`); Node impl `node:fs` readFile, no decode (`pi-durable/dist/env/node.js:884-897`). Remote impl streams raw preads, no decode (`pi-env/dist/remote-env.js:415-424`, `:465-467`).
- Text-only: everything named `text`, decoded UTF-8 with `StringDecoder` (`remote-env.js:396-410`) — lossy for binary.
- Size limits: only Node/daemon caps — `READ_FILE_MAX = 2**31-1` with error "File size (…) is greater than 2 GiB" (`remote-env.js:23`, `:390-392`); no smaller cap, no byte budget for tool output.
- Missing file → `FileError("not_found")` (`node.js:84`; `pi-env/dist/errors.js:19`). Directory → `FileError("is_directory")` (`node.js:90-91`, `:922`; `errors.js:25-26`); `openBinaryReader` on a directory fails `is_directory`, FIFO/device `invalid` (`env/index.d.ts:180-183`).
- Remote read does **not** go through `exec`: it is a pi-env daemon frame (`remote-env.js:383-389`), so no `ShellExecOptions.window`/spill limits (`env/index.d.ts:265-276`); the only wire bound is `MAX_FRAME = 16 MiB` per frame (`pi-env/dist/connection.js:10,285`), and the file is chunked at 512 KiB (`remote-env.js:20`).
- Stat/size exists: `fileInfo` → `FileInfo { size }` (`env/index.d.ts:29-35,194`), and `BinaryReader.info()` reports the opened file's size (`:57-58`). So a cap can be checked before transfer, with a TOCTOU gap unless you `openBinaryReader` + `info()` (`:184-186`).
- Precedent for a read-only tool using `api.env` and `replay: "safe"`: `src/grep.ts:371-380` (`git`-free, exec-based, bounded).

**2. replay safe/unsafe, interruption, commit after a side effect**
- Policy is recorded as durable intent before execution: `{ phase: "execute", arguments, replay: tool.replay ?? "unsafe" }` (`pi-durable/dist/harness/tool.js:99`); default `unsafe` (`harness/types.d.ts:243-244`).
- `safe` → rerun after restart, after clearing published progress (`tool.js:109-118`). `unsafe` → **no rerun**; it settles failed with diagnostic code `interrupted`, text "Tool X was interrupted and may have partially run" (`tool.js:119-122`), and `abort` labels a restart-abandoned execute `interrupted` (`tool.js:128-133`). An interrupted `bridge_post` is thus never replayed — it is a visible failure (`src/bridge/extension.ts:66`).
- `api.commit` is an ordinary harness commit (`types.d.ts:192`); nothing ties it to a side effect, and every operation rejects only after the invocation ends (`types.d.ts:152-154`). So: write-then-commit and commit-then-write are both legal, and neither is atomic.
- Consistency options, given `appendOutbox` is a pure doc mutation inside a commit (`src/bridge/pairing.ts:155-173`): (a) write the file first under a fresh random name, then commit an outbox entry naming it — a crash leaves an unreferenced file (garbage), never a dangling path; (b) two commits — reserve the path, then mark ready — but `deliver` pushes any new outbox entry immediately (`src/bridge/listener.ts:195-205`), so a reserved entry would reach pi before the bytes; (c) derive the name deterministically from `seq` (`pairing.ts:167-170`) so a retry is idempotent, which only `replay: "safe"` would ever do (`tool.js:109`).

**3. How a tool learns the bridge directory**
- Rule: `bridgeSocketPath(env)` → `$MALEBOLGE_BRIDGE_SOCKET` else `$XDG_RUNTIME_DIR/satan/durable/room/bridge/bridge.sock` (`pi-bridge/wire.ts:352-367`).
- Callers: `src/config.ts:229` (validated to sit in `bridge/` inside a `room` dir, `config.ts:207-233`) → `config.bridgeSocket` (`config.ts:393`); pi side `pi-bridge/shell.ts:272,656`; CLI `pi-bridge/command.ts:73`.
- Listener receives it as an option: `BridgeListenerOptions.path` (`src/bridge/listener.ts:58-61`), passed at `src/daemon-start.ts:390`, and it goes straight to `servePrivateUnix(options.path, …)` (`listener.ts:571-575`). Directory = `dirname(config.bridgeSocket)`; nothing exposes it further.
- Not reachable from `execute(args, api, ctx)`: `api` carries `taskId/conversationId/registry/agent/models/env/now/…` and no config (`harness/types.d.ts:155-192`); `ctx` is chord's `Context` — abort signal, telemetry, `value(key)` only (`chord/dist/context/index.d.ts:9-14`).
- Precedent for injecting: extension factories built with deps — `threadsExtension(deps)` with `threadPost(deps, task)` (`src/threads/extension.ts:65-69`), `wake/extension.ts:51-55`, `mailExtension(deps)` (`src/mail/extension.ts:61-65`), `cwdExtension(fixed?)` (`src/cwd.ts:7-9`), all wired through the builder map `src/daemon-extensions.ts:43-59` and `daemonRegistry(config, …)` (`src/daemon-start.ts:222,360`). `bridgeExtension` is today a constant with no part (`src/bridge/extension.ts:88`), the one extension needing a new `DaemonParts` field (or `parts.bridgeDir`).

**4. Where a pairing ends or is replaced**
- New pair supersedes the old connection: `bind` closes the previous with `SUPERSEDED_BY_PAIRING` (`listener.ts:143-153,136`), chosen by `pairRow` (`:294,313`).
- Newer connection for the same pairing: `SUPERSEDED_BY_CONNECTION` (`:137`, `resumeRow` `:321,337`).
- Re-pair (token change) detected on the next bound line: `doc?.tokenHash !== state.tokenHash` → finish (`:489-491`); `openPairing` overwrites hash/posture/outbox and keeps `nextSeq` (`src/bridge/pairing.ts:119-133`).
- Explicit end: `endRow` commits `endPairing` (`listener.ts:400-405`; `pairing.ts:200-202`), then closes; afterwards every bound row but `end` is refused (`listener.ts:493-496`).
- Client disconnect: socket `close` → `watch.stop()` + `unbind` (`listener.ts:548-551,155-161`).
- Fork: `fork: "initial"` means a forked conversation inherits no pairing (`pairing.ts:6,64`).
- Daemon start/stop: `bindings`/`watches` are in-memory only (`listener.ts:66-77`), so a restart drops every binding; the socket is re-claimed, stale socket unlinked (`src/unix-socket.ts:91-107`); stop closes the server after the daemon socket (`daemon-start.ts:304-320,414`). A pi-side "forked pairing"/"ended" notice is separate (`pi-bridge/state.ts:124,128-130`).
- Conversation deletion: **not found** — pi-durable exposes no conversation-delete verb, and reaping only tombstones thread origins (`src/threads/reap.ts:35-55`).
- Best cleanup hook for `files/`: the connection-close path (`listener.ts:548-551`) plus `endRow` (`:400`) cover a pairing's life, but files outlive connections; the only pairing-scoped, once-per-transition hooks are `bind`/`unbind` (`:143,155`) and the daemon stop (`daemon-start.ts:316`). Prefer `unbind`/`watch.stop` for in-memory state and treat `/bridge/files` as unbounded (see 5).

**5. servePrivateUnix vs the bridge directory**
- Start: `preparePrivateDirectory(dirname(path))` → `mkdir(recursive, mode 0o700)`, `stat`, then refuse unless uid is ours and `mode & 0o077 === 0` (`src/unix-socket.ts:157-166,176`); then `chmod(path, 0o600)` with rollback (`:177-183`).
- Nothing inspects contents, requires emptiness, or deletes anything: the only `rm` is the stale-socket unlink of `path` itself (`:105`), guarded by `probeUnix` (`:79-88`). Siblings are never touched.
- A `files/` subdirectory therefore breaks nothing. Caveats: its own mode is never checked (only `dirname` is, `:159`), and `mkdir` mode only applies when creating; `close()` only destroys sockets and stops listening, never unlinks (`:142-152`), so files are never reclaimed by the daemon.

**6. Outbox kinds and delivery**
- Kinds: `MessageKind = "turn" | "note"` (`pi-bridge/wire.ts:20-21`), closed vocabulary `KINDS` (`:147`) used in `post`/`post-once`/`deliver` rows (`:183,194`).
- Entry: `{ seq, kind, text }`, text capped head-and-tail at 32 KiB (`src/bridge/pairing.ts:32,166,171`; `wire.ts:9,333`); cap of 32 unacked (`pairing.ts:25,164-166`).
- Delivery: doc watch → one `deliver` frame per unseen seq (`listener.ts:195-205`).
- pi side: kind selects a header — turn asks for an answer, note does not (`pi-bridge/shell.ts:62-71`); `triggerTurn` only for `turn` (`pi-bridge/state.ts:558,591`), buffered while busy with turns preferred (`:545`); nothing owed for a note (`pi-bridge/reply.ts:24`).
- A path message needs **no** wire change if it is a `note` whose text carries the path (like the withdrawal notice, `src/bridge/inbound.ts:58-61,214-222`) — the path is already escaped/capped as text. A distinct kind would change `MessageKind` + `KINDS` (`wire.ts:21,147`), both vocabularies (`:183,194`), `OutboxEntry` (`pairing.ts:32`), the pi header map (`shell.ts:69-71`) and `triggerTurn` (`state.ts:591`). A *new field* is more invasive: the parser rejects any undeclared key (`wire.ts:246-259`), so `path` would have to be declared in every row that carries it (`:192-197`) and mirrored in `DeliverFrame` (`:105-110`), `OutboxEntry` (`pairing.ts:32`) and `Delivery` (`state.ts:37-38`).

**7. Hotspots**
- Likely to change: `src/bridge/extension.ts:57-99` (tool), `src/bridge/pairing.ts:32,155` (entry/append), `src/bridge/listener.ts:195-205` (deliver), `pi-bridge/wire.ts:21,105,147,183,194` (kinds), `pi-bridge/shell.ts:62-71` (header), `pi-bridge/state.ts:558,591` (trigger), `src/daemon-extensions.ts:43-59` + `src/daemon-start.ts:222-260` (injecting the dir), `src/config.ts:227-233` (path rule).
- Tests/helpers to reuse: `test/bridge-fixture.ts:76-131` (`bridgeHost()` with fake `satan`/`log`/`attached`), `:214-236` (`bridgeWorld()` serving a real socket at `<tmp>/room/bridge/bridge.sock`), `test/harness-fixture.ts:70-73,135-143` (`nodeEnv` default env, so `api.env` exists), `:230-236` (`openIndexedHarness`), `test/bridge-extension.test.ts:36-46` (toolset-level call via `callThenAnswer`), `test/bridge-listener.test.ts`, `test/bridge-pairing.test.ts`, `test/pi-bridge-wire.test.ts:294-315` (path rule), `test/bridge-inbound.test.ts`.
- Order assertions that will break: `test/toolsets.test.ts:189-228` ("bridge_post last"); `test/daemon-sections.test.ts` (bridge section text); `test/daemon-start.test.ts:452` (bridgeSocket).
- Naming precedents: snake_case `<domain>_<verb>` — `bridge_post` (`src/bridge/extension.ts:58`), `thread_post` (`src/threads/tools.ts:480`), `wake_schedule` (`src/wake/tools.ts:123`), `mail_read` (`src/mail/tools.ts:936`); refusals via `refusal()` (`src/tool-results.ts:13-16`), JSON answers via `answer()` (`:7-10`).
