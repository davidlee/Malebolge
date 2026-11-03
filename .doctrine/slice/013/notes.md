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
fresh-as-of: 2026-11-03 · reconcile (RV-033) · 95d8f96

### Produced

- PHASE-06 done — topic-first Emacs workflow, steer and follow-up, attachment
  scoped host context; host-verified after three host-found fixture and script
  defects (`2e20e9c`, `6dad956`, `a08cab7`; boundary `d339773..a08cab7`).
- PHASE-07 done — the attach `--help` guide with a parser-drift guard, the
  Emacs key list guarded by a map walk, README brought to the client; host
  verified (`d2a6cf5`..`e55ee6c`, notes `23ec8f8`; boundary
  `d2a6cf5..e55ee6c`).
- audit done — RV-033: conformance pass over all seven phases, 13 terminal
  findings, no blocker, reconciliation brief written; slice moved
  `audit → reconcile`.
- reconcile done — RV-033's brief landed on both surfaces (`95d8f96`): four
  over-declared selectors removed and the slice's own entry-kind footprint
  declared, the SATAN half of the cwd reconciliation recorded as evidence, §
  PHASE-06's attribution corrected, the vitest artefact untracked. conformance
  13: undelivered 0, undeclared 23. `just check` re-run at the reconcile tip:
  same result as the audit's.
- `src/daemon.ts` — an operator's `mode` reaches the submission's `whenBusy`,
  so a steer is a steer in the durable queue (`4a74109`).
- `src/attach-invocation.ts` — owns `USAGE`, `HELP` and `helpRequested`; the
  grammar's prose sits with the grammar.
- gate — `biome format`, `eslint --max-warnings 0`, `tsc --noEmit` clean;
  `vitest` 4716 tests with 8 known jail-only failures; on the host `just ert`
  208/208 and `just smoke` pass at `e55ee6c`. `doctrine check gate` not run
  (CHR-001); the audit re-ran `just check` at `447188c` with the same result.
- minted — RSK-005 (q attribution after the room cwd change), IMP-031 (bound
  the Emacs client's tracked submissions), IMP-032 (empty-topic prompt is a
  dead end), IMP-033 (ask the daemon for a topic's allowed toolsets).

### Learned

- `mem.pattern.malebolge.biome-from-the-flake` — format with the flake binary.
- `mem.pattern.test.vitest-each-single-array-arg` — rows spread, and a stub
  that binds a generic name captures its caller.
- `mem.pattern.doctrine.review-raise-not-atomic` — two raises issued together
  read the same next id and one overwrites the other; raise serially.
- `mem.fact.malebolge.jail-local-id-reservation` — id allocation needs
  `[reservation] reach = "local"` here, and the counter is checkout-local.
- A completed phase's own test can enshrine a defect: the queue projection
  recorded an operator steer as a follow-up, with a comment rationalising it.
- The SL013/1 digest's ERT vectors, recomputed from the TypeScript encoder in
  Node, match byte for byte including multibyte — the encoders agree.
- `mem.fact.malebolge.satan-room-cwd-amendment` — the peer half of a two-repo
  reconciliation is a commit in the peer repo; a stale `updated` header there
  (`DEC-104`) hides nothing if `decided_by` and the commit are read.

### Open

- QUE-001 — host-context note admission and ordering.
- ISS-008 — daemon jail and mail isolation audit; the docs must keep it open.
- RSK-005 — q attribution after the room cwd change is unverified.
- IMP-031, IMP-032, IMP-033 — the client-side submission bound, the empty-topic
  dead end, and the duplicated toolset list.
- CHR-001 — `doctrine check gate` has no `just gate` recipe to run.
- IMP-008 — HELP's page limit, waits and truncation text are literals copied
  from the constants they describe.
- VH-1 — the live-daemon Emacs workflow has never been run; the procedure is in
  the phase sheet.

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

## Implementation run

2026-11-01: operator requested super-orchestrator for SL-013 with Quotient
workers, then explicitly selected Terra sub-orchestrators. This authorizes the
planned implementation run; do not begin audit. Use the main worktree, fresh
Terra charters of one or two phases, and Quotient pi workers for phase work.
The user-land copies are `~/.codex/skills/super-orchestrator`,
`~/.codex/skills/pi-orchestrate`; the former includes
`references/sub-orchestrator.md`. Claude-specific spawn/model names are
superseded by the operator's Terra instruction and Codex collaboration tools.

- PHASE-04 (2026-11-01): core landed at `bdba731` by a charter that ended at
  the tool timeout; this continuation closed its named invalidation gap at
  `045a905` and completed the phase. Detail, gates and residual risks:
  `### PHASE-04 landed` under `## Autonomy log`.

- PHASE-06 (half A, defect repair): `3d33001` grants `sl013-v1` in the four
  framed smoke fixtures; `220ca67` starts the framed client with pipes and a
  separate stderr pipe instead of a pty. PHASE-06 stays `in_progress` (half B
  not started, host `just ert`/`just smoke` outstanding). Detail:
  `### PHASE-06 half A: the two follow-up defects repaired` under
  `## Autonomy log`.

Preflight baseline at HEAD a2cdbad:

- Design locked at revision 112; RV-032 concluded/current; seven phase sheets
  materialised; research baseline current. PHASE-01 must reconcile DEC-022
  and SATAN DEC-104/107 before implementation while preserving CON-005 and
  leaving ISS-008 open. No phase completed yet.
- Host gate: `nix develop -c just check`; also run `nix develop -c just ert`
  and `nix develop -c just smoke`. The inherited host PATH lacks biome.
- Read and write Quotient forms run Node 24.21.0, npm/npx, just, biome,
  Emacs 31.1, guarded git, timeout; network HEAD to example.com succeeds.
  Read form is read-only as intended; write form create/remove probe passed.
- Worker `fmt-check`, lint, typecheck, smoke passed. Worker `test` revealed
  missing flock in test/room-behind.test.ts. A minimal flake.nix proposal adds
  util-linux to both forms; operator approval of rebuilt forms is pending.
  SSH is also absent; no gate dependency on it has yet been established.
- Host format, lint, typecheck and smoke passed. Host full tests failed
  3/4463: two project-context no-parent-git assertions see sandbox /tmp/.git;
  runner/env listFiles ignores assertion also fails. Record as baseline
  failures, do not weaken guards or repair unrelated code.
- Both full ERT runs: 107/141 passed; 34 mail tests fail on APIs absent from
  clean mail source but expected by pre-existing dirty mail test additions.
  Leave test/malebolge-mail-ert.el and emacs/malebolge-mail.el untouched.
- Initial host and worker test runs shared coverage/.tmp and collided; the
  worker coverage ENOENT is invalid evidence of an independent defect. Run
  coverage-producing gates serially. Host serial rerun still exits 1.
- Baseline logs: `.doctrine/state/sl013-preflight-host/` (including serial
  host test rerun), `.doctrine/state/sl013-preflight-*.log` (worker).
- CLAUDE_CODE_DISABLE_BACKGROUND_TASKS and MAX_SUBAGENT_SPAWN_DEPTH unset;
  these Claude controls do not govern Codex collaboration. Codex agents run
  asynchronously; root retains the user channel. Managed approvals remain
  in force, including .git and writes outside the workspace.
- Pre-existing dirty paths: .codex/config.toml; test/malebolge-mail-ert.el;
  untracked IDE-011/012 and ISS-009 records/aliases;
  .doctrine/memory/items/mem_01a1917efa3e79e082e152d539fd84aa/;
  .doctrine/slice/013/research/. Preserve all; commit explicit owned paths only.

### Quotient passes

- Read preflight run-20261101T055641893Z-2-ca8b8d8c32a1: complete,
  $0.001414. Incorrectly treated expected read-only form as a write blocker;
  write probe corrected that.
- Write preflight run-20261101T055646436Z-3-b961879f9deb: complete,
  $0.008695. Ran each gate; identified missing flock and existing mail ERT
  failures. Coverage error must be assessed against simultaneous host run.
- Form edit run-20261101T055851830Z-7-abe89561010a: complete, $0.003681.
  Only flake.nix changed; build/approval/reprobe remain seat responsibilities.

## Autonomy log

- Preflight — decided: install verbatim orchestration skill copies plus the
  sub-orchestrator reference in Codex user-land; use Terra per user direction.
- Preflight — escalated: approve rebuilt read/write forms adding util-linux
  for flock, as required by the super-orchestrator skill's form gate.

### Host baseline clarification

A serial `nix develop -c just test` outside the Codex filesystem sandbox passed
all 4463 tests (119 files), with statements 97.27%, branches 93.5%, functions
98.64%, lines 97.31%. Log:
`.doctrine/state/sl013-preflight-host/test-unsandboxed.log`. Thus the three
failures above are Codex sandbox effects, not host baseline failures. Use
escalated host checks when these synthetic /tmp/.git effects recur; never
weaken the tests. The separate 34 mail ERT failures remain baseline failures.

Both proposed forms built successfully via `nix develop -c just quotient-forms`
and their project symlinks now point at the rebuilt store outputs. No
`quotient allow` approval has been recorded and no implementation charter has
started. Explicit operator approval was requested for this form expansion.

### Approved form activation

Operator replied `yes` to activating the rebuilt read/write forms and continuing
SL-013 with Terra sub-orchestrators. Recorded only the exact form identities:
read 67acb3cd4a8f28fc2093af0edd44bd7ac430bd6ac43329076544d1c8710436be;
write 21f576d2f4f949ade77d26061941c0066a21f8a04d9e65461f8f252797208a76.
No server restart was needed to launch reprobes. Both reprobes launched; the
write reprobe repeats every gate subrecipe serially. Source and contract tests
remain owned by the relevant phase, with the known mail ERT baseline excluded
from scope. Do not run two Vitest coverage gates simultaneously.

- Preflight — decided: activate exactly the approved read/write identities
  after the operator's `yes`; re-probe immediately, retain confinement.

### Form reprobe complete

Approved read reprobe run-20261101T060646283Z-10-d3e570f18359 completed
($0.000953), flock available and root read-only. Approved write reprobe
run-20261101T060644652Z-9-f3021f194de1 completed ($0.007803): write probe
passed; format, lint, typecheck, full 4463-test Vitest gate and smoke passed.
ERT has exactly the known 34 mail failures. Logs are
`.doctrine/state/sl013-approved-*.log`. Preflight form blocker is resolved.
No operator-supplied private fixtures are required by the authored plan.

### PHASE-01 governance and q attribution

Malebolge DEC-022 and SATAN DEC-104/107 were amended to reflect the
operator-confirmed room-only direction in the locked SL-013 design: room
daemon environments use room home; stored cwd remains inspectable; host
fallback/override and the separate runner remain unchanged. SATAN CON-005 is
unchanged and ISS-008 remains open. These are governing contracts, not proof
that implementation or deployment has changed.

The room `~/db/q` source is not available on the host. SL-004 design § The
variables records the operator-pasted consumer: `q spawn` reads six SATAN
variables and stores empty values as NULL in `mem.origin`; SL-004 notes record
one operator-reported room-root `q who` row with `/home/satan`. SL-013 research
records the operator's report that cwd participates in the origin key; actual
current q/SQL and downstream retrieval behavior were not directly inspected.
Therefore changed stored-cwd conversations may produce different future origin
attribution; any historical fragmentation or retrieval impact is unverified.
A current room-side q/SQL inspection and changed-cwd end-to-end attribution
check remain a concrete evidence gap for integration, not a claim of safety or
of a required q code change. PHASE-03 must align room tool cwd, prompt and
SATAN_CWD; PHASE-07 documents and checks the running workflow. Host context is
not substituted into attribution.

- PHASE-01 — decided: apply scoped record amendments based on the explicit
  operator confirmation recorded in the locked design; preserve all other
  profile and stored-metadata contracts.
- PHASE-01 — decided: record the inaccessible room q source and attribution
  effects as an unverified integration gap; do not infer a downstream fix.
- PHASE-01 — pi research `run-20261101T060851446Z-2-65ab97bfecaf` hit its
  request ceiling ($0.0296): omitted cwd caused launch in SATAN instead of
  Malebolge, so it did not answer. Corrected explicit-root research
  `run-20261101T061018794Z-5-2c4c95aee328` completed ($0.00333); its claims
  about retrieval impact and de-fragmentation are hypotheses, not verified.


### PHASE-02 checkpoint

PHASE-02 remains in progress at 6f561af, with uncommitted source and test
edits. Independent contract writer run `run-20261101T061249036Z-2-a4c439fcc579`
($0.1171) observed 53 red failures. Implementation run
`run-20261101T062000715Z-12-2435562ab842` hit its request ceiling ($0.1005);
continuation `run-20261101T063026686Z-26-623028458d99` ($0.0042) reported
455 targeted passes. Subsequent inspection found missing id refusal, exact
grant validation, and typed stdout framing. Fix run
`run-20261101T063100350Z-28-aac537325b30` hit its ceiling ($0.0523) after
adding a negative test, before fixes. Host targeted run now reports 457 passed,
1 failed (id-less input refusal times out). Full host gates have not been run
since these changes; test lint and format remain outstanding. No phase commit
or completion is claimed. See disposable handover for continuation.

- PHASE-02 — decided: stop at the operator-requested checkpoint with all edits
  uncommitted; preserve the failing negative control and outstanding gates.

### PHASE-02 pi continuation preflight

2026-11-01: operator directed continuation of SL-013 with native pi workers via
the `super-orchestrator` skill, PHASE-02 onward, stopping before audit. The
running session is already inside the jail: the seat and its children share one
cwd (`/workspace/malebolge`) and one toolchain. Quotient run handles below are
history, not live children; the handover's `/home/david/dev/malebolge` root is
not visible here.

- Lifecycle: PHASE-02 `in_progress`; PHASE-01 completed at `6f561af`/SATAN
  `76ea94f`. No phase completed since then.
- Toolchain available in this jail: node 24.21.0, npm/npx, just 1.58.0,
  biome 2.5.15, eslint 10.13.0, tsc, vitest 5.0.5. **`nix` is absent and
  `emacs` is absent.** So `nix develop -c just check` cannot be reproduced
  literally; run the same recipes it names (`biome format .`,
  `npx eslint . --max-warnings 0`, `npx tsc --noEmit`, `npx vitest run`) and
  record them as the equivalent local gate. `just ert` and `just smoke` are
  host-only: leave them pending with that reason, which matters for PHASE-06
  and PHASE-07 rather than PHASE-02.
- Measured baseline before this continuation, PHASE-02 dirty files only:
  `biome format .` reports 3 errors, 6 warnings; `npx eslint . --max-warnings 0`
  reports 17 errors in `src/attach.ts`, `test/attach-invocation.test.ts`,
  `test/daemon.test.ts` and `test/protocol.test.ts`. Neither is a pre-existing
  baseline: both are PHASE-02's own debt.
- Targeted vitest `test/protocol.test.ts test/attach-invocation.test.ts
  test/daemon.test.ts`: 457 passed, 1 failed — "refuses a granted connection's
  input without a requestId, even with no mode or context" times out because
  `verifiedInput` returns early for a granted connection that omits the id.
- Dirty-path ownership unchanged: PHASE-02 owns `src/protocol.ts`,
  `src/daemon.ts`, `src/attach.ts`, `src/attach-main.ts`,
  `src/attach-invocation.ts`, `src/render.ts`, `src/request.ts`,
  `test/protocol.test.ts`, `test/attach-invocation.test.ts`,
  `test/daemon.test.ts`. Pre-existing and untouched by this phase:
  `.codex/config.toml`, `test/malebolge-mail-ert.el`, the untracked IDE-011,
  IDE-012, ISS-009 and memory records, and `.doctrine/slice/013/research/`.
- Autonomy ceiling inherited: complete the planned phases through PHASE-07,
  then stop before audit. No runtime or deployed-daemon claims.

- PHASE-02 — decided: treat the recipe-level commands as the gate in this jail
  and record `nix`/`emacs` absence as an environment limitation, not a pass.

### PHASE-02 landed

Landed at `daeaa73` (`feat(sl-013): negotiate sl013-v1 and bind operator input
to its payload`). The inherited partial diff was adopted rather than reset; the
three gaps the checkpoint named are closed, plus the phase's own lint and format
debt. Working tree after the commit holds only the pre-existing foreign paths
(`.codex/config.toml`, `test/malebolge-mail-ert.el`, untracked IDE-011/012,
ISS-009, `mem_01a1917e…`, `.doctrine/slice/013/research/`).

Gates, in this jail, run serially and by the seat:

- `biome format .` → exit 0, 0 errors. The 6 warnings are pre-existing broken
  symlinks (`.quotient/forms/{read,write}`, `.quotient/result-*`,
  `.doctrine/state/slice/012/scratch/sym/...`), not this slice's files.
- `npx eslint . --max-warnings 0` → clean, 0 errors, after clearing 17.
- `npx tsc --noEmit` → exit 0.
- `npx vitest run` (targeted trio) → 468 passed, 0 failed.
- `npx vitest run` (full suite) → 4544 passed, 8 failed, 119 files. The 8 are
  pre-existing jail-only failures: `test/room-behind.test.ts` (6 fake-git
  timeout cases) and `test/runner/project-context-probe.test.ts` (2). Proven
  pre-existing by running the same two files from a pristine `git archive HEAD`
  export in this jail: identical 8 failures, 28 passed. Host baseline for the
  same suite was 4463/4463 with 97.31% lines (PHASE-01 preflight), so these are
  environment effects, not regressions. Nothing was disabled to obtain either.
- Coverage threshold (`lines >= 85`, DEC-053) is **not evaluable in this jail**:
  vitest emits no coverage table while the suite exits non-zero, and the eight
  failures above are out of this slice's scope. Recorded as unrun, not passed.
- `just ert` and `just smoke` need `emacs`, absent here: host-only, unrun.
  PHASE-02 does not claim them; PHASE-06 and PHASE-07 will need a host run.

Verification map: VT-1 `test/protocol.test.ts` (grant parsing, malformed and
absent grants, three-way context, 4096-byte bound, canonical digest vectors);
VT-2 `test/attach-invocation.test.ts` (option exclusivity, bounded hello,
exact-grant refusal for a wider/empty/string/unasked grant, capability wait,
typed `text` records, stderr diagnostics, legacy `--emacs` bytes preserved,
skew guidance); VT-3 `test/daemon.test.ts` (root and non-root grant, withheld
frames to unnegotiated peers, id-less refusal, opaque legacy id refusal under a
grant, digest mismatch, refusal before submission).

Implementation notes worth keeping: the daemon asks identity only on the
operator-input path in `act`, so its own `orient` text — never a client frame —
still submits; the client's framing happens at the attach stdout write
boundary, not in the renderer, so `--emacs` text stays byte-identical and
notices rendered for stderr remain human text.

Run accounting: one native pi sub-orchestrator charter
(`b42e06df-9287-4f03-8989-f6c53ea9d381`, deepseek-flash) hit the 30-minute tool
timeout at $0.0863 after landing all five work items and re-running the gates,
but before committing or transitioning. Its three nested writer passes
(`SL013-P02-A` daemon id gate + exact grant, `SL013-P02-B` typed framing +
stdout audit, `SL013-P02-C` hygiene) completed; its own reviewer was aborted by
the timeout. The seat then re-ran every gate above independently, reviewed the
security-relevant diff (no test weakened — the only test deletion was an unused
import), confirmed the baseline by fresh export, committed, and transitioned.

- PHASE-02 — decided: keep the identity check on the operator-input path rather
  than inside `submitInput`, so the daemon's own orientation submission needs no
  client id.
- PHASE-02 — decided: frame at the stdout write boundary (`writeText`) instead
  of inside the renderer; `queue`, `admission` and `settlement` records belong
  to PHASE-05 and were not built.
- PHASE-02 — decided: treat the eight fake-git failures as a jail baseline after
  reproducing them from `git archive HEAD`; do not weaken or skip the tests.
- PHASE-02 — deferred: the DEC-053 coverage threshold cannot be evaluated while
  the suite fails on out-of-scope jail artifacts; record as unrun for audit.

### PHASE-03 pi continuation preflight

2026-11-01: same jail, same seat shape as PHASE-02 — native pi workers, one
cwd (`/workspace/malebolge`), no worktrees, no `nix`, no `emacs`. PHASE-01 and
PHASE-02 are landed (`daeaa73`, `8e508f3`); PHASE-03 was `planned` and is now
in progress. Time-boxed charter because the PHASE-02 charter burned its whole
budget before committing: commit each green increment instead of holding one
large diff.

Read before coding: design `sec-room-cwd` (whole) and the
`src/conversation-context.ts` / `src/cwd.ts` / `src/daemon-env.ts` /
`src/daemon-extensions.ts` / `src/daemon-start.ts` bullets in `sec-code-impact`;
plan PHASE-03 EN-1/2, EX-1/2, VT-1/2; the runtime sheet
`.doctrine/state/slice/013/phases/phase-03.md` refreshed by hand from
`/phase-plan`.

The one pre-existing foreign set is unchanged and untouchable:
`.codex/config.toml`, `test/malebolge-mail-ert.el`, untracked IDE-011, IDE-012,
ISS-009, `mem_01a1917e…`, `.doctrine/slice/013/research/`.

### PHASE-03 landed

Landed at `da67de5` (`feat(sl-013): room tools and prompt state the room home
cwd`), six files: `src/cwd.ts`, `src/daemon-extensions.ts`, `src/daemon-env.ts`,
`src/daemon-start.ts`, `test/daemon-env.test.ts`, `test/daemon-sections.test.ts`.

Shape: `cwdExtension` became a factory `(fixed?: string)` whose section renders
`fixed ?? agent.cwd`; `DaemonParts` gained the optional `fixedCwd`, set by
`daemonRegistry` only when the profile is `room`; `conversationEnv` now takes an
already-resolved effective cwd, so the host call site keeps
`target.cwd ?? execution.cwd` and the room call site passes the home, and
`SATAN_CWD` follows that same value. `src/conversations.ts` was not touched —
stored topic and conversation cwds keep being written and stay inspectable.

Gates, in this jail, run serially by the seat:

- `biome format .` → exit 0, 0 errors, the same 6 pre-existing broken-symlink
  warnings as PHASE-02 (`.quotient/forms/{read,write}`, `.quotient/result-*`,
  `.doctrine/state/slice/012/scratch/sym/...`). `npx biome` cannot run here
  (its platform binary is missing from `node_modules`); use the PATH `biome`.
- `npx eslint . --max-warnings 0` → clean, 0 errors.
- `npx tsc --noEmit` → exit 0.
- `npx vitest run test/daemon-env.test.ts test/daemon-sections.test.ts` →
  57 passed (was 49 passed + 8 red before the implementation).
- `npx vitest run test/conversation-context.test.ts test/conversations.test.ts
  test/daemon-start.test.ts` → 97 passed, the neighbours untouched.
- `npx vitest run` (full) → 4551 passed, 8 failed, 119 files. The 8 are the
  established jail baseline: `test/room-behind.test.ts` (1) and
  `test/runner/project-context-probe.test.ts` (7) fake-git timeout cases. The
  two files alone reproduce exactly 8 failed / 28 passed, the same counts the
  PHASE-02 pristine `git archive HEAD` export produced. Note the split: the
  PHASE-02 prose said 6 room-behind + 2 probe; the actual set is 1 + 7. Same
  eight tests, same two files, so the baseline conclusion stands and only the
  prose was wrong.
- Coverage threshold (`lines >= 85`, DEC-053): **unrun, not passed** — vitest
  emits no table while the suite exits non-zero on the out-of-scope failures.
- `just ert` / `just smoke`: host-only (`emacs` absent), unrun. PHASE-06/07 owe
  them.

Verification map:

- VT-1 `test/daemon-env.test.ts` (keywords `SATAN_CWD`, `room`, `cwd`):
  the superseded "room: the agent's cwd wins over the room user's home" became
  "the room user's home is the cwd and SATAN_CWD, though the conversation
  stores another" (env.cwd, `printenv SATAN_CWD`, a real `pwd` in the room);
  a real turn in a topic conversation whose stored cwd differs, asserting the
  printed cwd/`SATAN_CWD`, then the agent record and the index topic record
  still hold the stored directory (EX-2 metadata preservation); a real
  `startThread` child configured with a differing cwd running at the home; the
  one-hook case over targets with no cwd, a stored cwd and an index topic with
  another directory; the room index-read failure with a stored cwd; and the
  host undefined-cwd → launch-dir fallback with `SATAN_CWD`. The existing host
  override test and `expectOwnConversations` for both profiles still pass
  unchanged.
- VT-2 `test/daemon-sections.test.ts` (keywords `cwd`, `room`): the factory
  renders an injected cwd over the agent's, the agent's cwd when none is
  injected, and no section when neither exists; the room parts render
  `Current working directory: /room/home` for a conversation storing `/work`
  with `cwd` still before `conversation` in the room's order, while the host
  parts with the same stored cwd render `/work`.

Turn-kind note for EX-1, recorded rather than claimed: interactive and thread
turns are driven as real turns above. Wake and bridge turns were *not* driven
separately; both submit into an existing conversation and reach the same single
`SessionOptions["env"]` hook, whose room arm now ignores `target.cwd` entirely,
so they inherit the tested behaviour. The test carries that statement in a
comment so no future reader mistakes it for coverage.

Run accounting: one native pi test worker (wrote VT-1/VT-2, observed 8 red,
`npx tsc` errors from the not-yet-existing factory) and one implementation
worker (four `src/` files, one pass, tests green). The seat re-ran every gate,
read both diffs, kept the room env construction and the cwd section in its own
hands for review, committed the single green increment, and transitioned the
phase.

- PHASE-03 — decided: replace the one room assertion the design supersedes
  ("the agent's cwd wins") rather than layering a second test beside it; every
  other existing guard and matcher stayed intact.
- PHASE-03 — decided: `fixedCwd` is a `DaemonParts` field set only for the room,
  because the cwd section must be injected at daemon construction and must not
  read `agent.cwd` in room mode; the host passes nothing and keeps rendering
  the conversation agent cwd.
- PHASE-03 — decided: `conversationEnv` takes the resolved cwd instead of
  resolving it, so each profile's rule is visible at its own call site and the
  host path reads exactly as before.
- PHASE-03 — accepted, not tested separately: wake and bridge turns inherit the
  tested room hook; see the turn-kind note above. Revisit only if a future
  phase changes how those turns build their env target.
- PHASE-03 — corrected: the jail baseline split is 1 room-behind + 7
  project-context-probe, not 6 + 2 as PHASE-02's prose recorded.

### PHASE-04 continuation preflight

2026-11-01: the charter that produced `bdba731` was killed by the 30-minute
tool timeout. Its commit landed; its verification, transition and the one named
design gap did not. This seat adopted the commit as inherited work, re-ran its
gates, and closed only the gap from design `sec-host-context`: the committed
core invalidated the comparison on a failed note, a failed submit and an
unprovable status, but not on a reconnect, cancellation, compaction, observed
external note or daemon restart.

### PHASE-04 landed

Two commits: `bdba731` (`feat(sl-013): host-context notes and durable
admission records` — the inherited core: ledger, note kind/encoding, admission
statuses and frames, render handling, PHASE-04 tests) and `045a905`
(`fix(sl-013): invalidate host context on bind, abort, compact and observed
notes` — this continuation's gap closure).

Shape of the gap closure (design `sec-host-context`):

- `bind` invalidates the conversation's entry once its watch succeeded and the
  connection is bound; a failed watch binds nothing and does not invalidate.
- `abort` and `compact` invalidate inside `serialized(chains, id, …)`, so an
  invalidation cannot land between another connection's note and its input; the
  invalidation happens when the request is made, not only when it succeeds.
- The bound conversation's event stream is observed: an appended model-visible
  `malebolge.host-context` entry records that entry's own path (read only from
  its structured `data`; its model text is never parsed), an unreadable value
  invalidates, an overflow `snapshot` invalidates as a lost observation, and a
  display-only same-kind write (no `model`) is ignored because it never reached
  the model. Authorship is not observable (`byTaskId` is absent for operator
  notes, as it would be for another writer's) and is not needed: the appended
  entry's path is the context the conversation actually received.
- A fresh daemon starts unknown; a restart therefore re-notes an unchanged path.

Six real-harness tests were added (reconnect, abort, compact, observed external
note, unreadable observed entry, restart), each also proving the one-shot
direction: the next identical submission on that live connection sends no note.
Red first: 5 failed / 19 passed in the PHASE-04 block for the missing
invalidations (the restart test was already green because a fresh ledger is
unknown by construction); green after implementation: 24/24, stable over five
consecutive runs.

Decisions:

- PHASE-04 — decided: authorship of an observed note is not needed to use it;
  the appended, model-visible entry states what the conversation received. Only
  an unreadable value or a lost observation invalidates instead.
- PHASE-04 — decided: abort/compact invalidate on request, inside the
  per-conversation chain. A context cut we cannot disprove is unproven context;
  a redundant note is the design's accepted cost.
- PHASE-04 — decided: `hostContextOfEntry` reads `entry.data` only, so a string
  that only looks like a note in model text can never become a believed value.
- PHASE-04 — superseded: the dead charter's sheet recorded observed external
  notes as deferred to PHASE-05; the bound event stream observes them today, so
  the runtime sheet was refreshed and the deferral withdrawn.

Gates, in this jail, run serially by the seat after the worker's run:

- `biome format .` → exit 0, 0 errors, the same 6 pre-existing broken-symlink
  warnings (`.quotient/forms/{read,write}`, `.quotient/result-*`,
  `.doctrine/state/slice/012/scratch/sym/...`).
- `npx eslint . --max-warnings 0` → clean, 0 errors.
- `npx tsc --noEmit` → exit 0.
- `npx vitest run test/daemon.test.ts test/protocol.test.ts test/render.test.ts`
  → 399 passed. VT keywords present: `requestId`, `hostContext` and
  `unanswered` in `test/daemon.test.ts`; `requestId` and `hostContext` in
  `test/protocol.test.ts`.
- `npx vitest run` → 4599 passed, 8 failed, 119 files. The 8 are the
  established jail baseline: `test/room-behind.test.ts` (1) and
  `test/runner/project-context-probe.test.ts` (7) fake-git timeout cases, the
  same two files and tests reproduced from a pristine `git archive HEAD` export
  in PHASE-02. Not a regression; nothing disabled or skipped.
- Coverage threshold (DEC-053, lines ≥ 85): **unrun, not passed** — vitest emits
  no table while the suite exits non-zero on out-of-scope jail failures.
- `just ert` / `just smoke`: host-only (`emacs` absent), unrun; PHASE-06/07 owe
  them.

Residual risks handed to audit (not expanded here):

- EX-2 "retries bind to the original profile and conversation": same-conversation
  retry evidence exists (`done` and both `unanswered-*` same-id tests; the
  admission frame names the bound conversation and the daemon's profile). The
  daemon passes the id to the conversation it is bound to, and pi-durable
  deduplicates per conversation (README), so a reused id on another
  conversation is an independent submission — but no test in this slice proves
  that cross-conversation case. Recorded, not added.
- The no-adjacency / no-atomic-withdrawal limitation lives in the design, in
  `src/daemon.ts` comments and in the render label (`[context] host context:
  …`), but nothing operator-facing says a note is not atomic with the message
  that followed it; a terminal transcript can still visually suggest adjacency.
  PHASE-06/07 documentation owes that caveat.
- A stream that closes without a later binding does not itself invalidate the
  ledger; any later context-bearing submission must arrive over a new binding,
  which does. Reasoned, not directly tested.
- Overflow-snapshot invalidation has no dedicated test (forcing an overflow in
  this harness is not cheap); the initial-snapshot path is exercised by every
  attach and its binding invalidation.
- A queued note withdrawn by a path other than this daemon's abort/compact (for
  example another writer's reset) is not observed as a withdrawal; PHASE-05's
  settlement/status observation may widen this.
- `biome check` (not the project gate) still reports two pre-existing
  `noControlCharactersInRegex` diagnostics at `test/daemon.test.ts` (the PHASE-04
  core's control-character assertion) and a FIXABLE organize-imports assist on
  the test file; `biome format .` is clean, and bracket access is required by
  `noPropertyAccessFromIndexSignature`.

Run accounting: one native pi worker (`ed9e24f9-20fc-4c7f-9edb-80e42cb7026c`,
configured model inherited, no Quotient, no worktree), US$0.1131, roughly eight
minutes, TDD red→green in one pass with two self-caught lint/type regressions
(dot versus bracket index access, switch exhaustiveness) fixed before handback.
The seat re-ran every gate, read both source diffs and all six tests, confirmed
no test was deleted or weakened (`test/daemon.test.ts` is +242/−0), committed
explicit paths, and transitioned the phase.

### PHASE-05 landed

Landed across `875bc66` (queue projection), `bb85815` (settlements and
reconciliation) and `d339773` (the boundary fix below). PHASE-05's charter was
killed by the 30-minute tool timeout after committing the queue half; the seat
landed the settlement half after verifying it, then repaired a real regression
the full suite caught.

- `875bc66` — one watch per granted attachment on the bound conversation;
  `docs["pi.inbox"].items` projected into a complete replacement `queue` frame
  on each serialized view revision; rows carry stable submission id, mode, an
  actor read only from the entry kind (`unknown` otherwise), an escaped preview
  cut to 1024 code points with a per-row truncation flag, the first 50 inputs
  with a list truncation flag, and a whole-frame 128 KiB bound that drops
  trailing rows rather than the bound. Queued writes and host-context notes are
  omitted from the human list. An absent `pi.inbox` is empty only because the
  installed harness's `InboxDoc` starts `{items: []}` and every creation commit
  writes it; anything present but unreadable is `unavailable`, never empty.
- `bb85815` — settlement frames on the same connection-wide revision sequence,
  carrying the status the durable record holds, the entry id only when the
  record supplies one, and a reason escaped and cut at a code-point boundary to
  1024 bytes inside the 8192-byte frame. The daemon follows an admitted
  submission with the public status/wait interfaces, re-reads status when a
  queue row leaves rather than reading that as an outcome, answers `unknown`
  where it cannot prove one, bounds tracked submissions at 64 and reports the
  limit instead of dropping one silently. Reconnect reconciles by request id
  against the record; an unnegotiated connection is refused reconciliation and
  receives no settlement. The attach client parses the three control record
  types through their own parsers, keeps one revision per attachment, ignores a
  stale frame and stops the attachment on a frame it cannot accept.
- `d339773` — a real regression, caught only by the full suite: reading
  `POST_KIND` in `src/daemon.ts` crossed SL-027's threads seam, because
  `daemon.ts` is not among the modules allowed to read `threads/`. Rather than
  widen that allowlist, the three entry-kind spellings now live in
  `src/entry-kinds.ts`, `threads/`, `wake/` and `conversation-context.ts`
  re-export the one each owns, and the daemon and renderer read the shared
  vocabulary without reaching into a tier. `test/structure.test.ts` 19/19.

Gates, seat-run and serial after the fix:

- `biome format .` → 0 errors (6 pre-existing broken-symlink warnings).
- `npx eslint . --max-warnings 0` → clean.
- `npx tsc --noEmit` → exit 0.
- `npx vitest run test/daemon.test.ts test/attach.test.ts test/protocol.test.ts
  test/render.test.ts test/conversation-context.test.ts` → 497 passed.
- `npx vitest run` (full) → 4638 passed, 8 failed, 119 files: the known jail
  baseline (1 `test/room-behind.test.ts` + 7
  `test/runner/project-context-probe.test.ts` fake-git timeouts). The first full
  run after the settlement half reported 9, the ninth being the structure
  regression above; after `d339773` the count is the baseline 8 again.
- Coverage threshold unrun (the suite exits non-zero on out-of-scope jail
  artifacts); `just ert` and `just smoke` host-only and unrun.

- PHASE-05 — decided: fix the seam violation by centralising the entry-kind
  vocabulary in a root module instead of widening the threads allowlist; the
  allowlist's own comment says "entry kind and data shape only", and widening a
  structural list is a governance change, not a worker's convenience.
- PHASE-05 — decided: the seat landed and verified the settlement half after the
  charter's timeout; the same discipline as PHASE-02, recorded so audit knows
  which work was seat-verified rather than sub-orchestrator-verified.
- PHASE-05 — deferred: `test/structure.test.ts` now has an unlisted root module
  (`entry-kinds.ts`) that is nonetheless root-tier and imports nothing; no
  allowlist entry is needed because root modules are admitted by tier, but audit
  should confirm §4.1 reads it that way.

### PHASE-06 half A landed (transport only)

Operator split PHASE-06 into two charters: **half A** is the negotiated Emacs
transport, **half B** (topic-first completion, `--set-topic` create/edit,
`C-c C-c` steer / `C-c C-f` follow-up, per-mode headers, host-context selection
and its dynamic header) is not started. Half A therefore cannot complete
PHASE-06: EX-1 and the key-binding half of EX-2 are untouched. Status stays
`in_progress`.

Committed as `0c56fdd` (client) and `32578a6` (tests):

- `emacs/malebolge.el` launches `malebolge-attach --emacs-v1`. Until the bounded
  `hello` record validates, all output is buffered as startup diagnostics and
  never shown or parsed; a missing/invalid hello, a usage-printing legacy
  executable, an over-limit startup stream or `malebolge-startup-timeout`
  expiry stops the process, shows the diagnostics behind an explicit
  "did not start the framed protocol" message and keeps the draft. After hello
  the process filter frames lines into `text` (through `comint-output-filter`,
  unchanged), `queue` (replacement of `*malebolge-queue*`), `admission` and
  `settlement` (submission tracking). Records are bounded at 131073 bytes; an
  invalid or over-limit record, and an incomplete final record at EOF, stop the
  attachment, mark the queue unavailable and every unresolved tracked
  submission `unknown`, and retain their recoverable copies.
- Request identity: `malebolge--request-id` is a 32-hex nonce, `.`, and
  `secure-hash 'sha256` over `SL013/1` plus the three length-prefixed fields,
  with mode normalised to `followUp` and context `absent` — the exact encoding
  PHASE-02 pinned. Half A sends no `mode`/`hostContext`; half B must hash its
  new fields through the same helper or the daemon will refuse the digest.
- Tracked submissions bind profile, conversation id, request id, digest tuple
  and the exact snapshot. The draft is kept at send time and cleared only by a
  matching `queued`/`placed`/`done` acknowledgement while it still equals the
  snapshot; a changed draft keeps every character and reports the earlier
  admission; refused/unanswered/unknown keep everything, say whether it was
  placed, and never resubmit. An identical resend reuses its request id; a
  changed payload mints a fresh one; a resend whose binding is another profile
  or conversation, or is unconfirmed after a reattachment, is refused with the
  text kept. `M-x malebolge-recover` puts a retained copy back in the draft
  without sending it.
- Queue view: one `revision` per attachment, reset on begin; stale revisions and
  records for another `(profile . conversation)` are ignored; `state:
  "unavailable"` renders as `Queue unavailable`, never as an empty queue; the
  buffer is replaced on each newer record and cleared on reattach, failure and
  detach; a disappearing row is never described as delivered or cancelled, and
  a steer row reads `steer (waits for a boundary)`. Controls are escaped
  (`\n`, `\t`, `\xNN`), envelopes are shown as data, and the per-row
  `[text truncated]` and list truncation notice are displayed.

**Not executed.** This jail has no `emacs`, so `just ert` and `just smoke`
cannot run and neither VT-1 nor VT-2 is claimed. Both test files were authored
against the contracts above and checked only for Lisp structure (balanced
parens/brackets per top-level form with strings, comments and `?c` literals
stripped; throwaway `/tmp` script, never committed). `test/malebolge-ert.el`
gains 23 deftests and updates the three submit deftests to the retention
contract, the argv expectations to `--emacs-v1`, and the `with-session` fixture
to deliver the hello record. Exact host commands and the assertions they must
prove are in `.doctrine/state/slice/013/phases/phase-06.md`.

Runnable gates, seat-run, serial: `biome format .` 0 errors (6 pre-existing
broken-symlink warnings); `npx eslint . --max-warnings 0` clean after the smoke
worker's additions landed; `npx tsc --noEmit` exit 0; `npx vitest run` 4638
passed / 8 failed, exactly the known jail baseline (1 `test/room-behind.test.ts`
+ 7 `test/runner/project-context-probe.test.ts` fake-git timeouts).

- PHASE-06 (half A) — decided: keep the queue and the tracked submissions in
  attachment state, so both die with the attachment; that matches the design's
  "in-memory only, not durable draft storage" limitation instead of implying
  durability the client cannot provide.
- PHASE-06 (half A) — decided: no new key bindings. Resend is re-submitting
  identical text, recovery is `M-x malebolge-recover`, and the queue is
  `M-x malebolge-queue`; keys and headers belong to half B.
- PHASE-06 (half A) — decided: refuse a second submission only while an earlier
  one awaits its first acknowledgement, so "one pending operator submission from
  that draft" does not block the next message after a queued/placed outcome.
- PHASE-06 (half A) — escalated to the record: no Emacs exists in this jail, so
  the phase cannot be completed here; a host `just ert` and `just smoke` are the
  outstanding evidence.

PHASE-06 half A, later commits in the same charter:

- `bf0dbcc` — a clean attach exit adds no transcript line. Removing comint's own
  sentinel meant the client's sentinel decided what a dead process says; a
  status line on a clean end would have contradicted two existing deftests that
  require an empty transcript after a detach or a failed re-attach. A clean end
  now writes nothing, marks the queue unavailable, marks unresolved submissions
  unknown and reports by message only; malformed records, an incomplete final
  record and every startup failure still write an explicit `[status]` line.
- `cc421b2` — `test/emacs-attach-smoke.ts` gained checks 6–9 through a bounded
  worker in this jail (same cwd, no worktree, no model switch): framed output
  with no record envelope in the transcript, admission-gated draft clearing with
  the negotiated request-id grammar on the wire, a queue frame filling
  `*malebolge-queue*` with controls escaped, and executable skew reported with
  the draft preserved. The seat raised the whole-run bound to six times one
  check's budget because there are now nine Emacs sessions. Gates on that file:
  `npx tsc --noEmit` exit 0, `npx eslint test/emacs-attach-smoke.ts` clean,
  `biome format` clean. Still unrun: the script itself needs `emacs`.

### PHASE-06 half A: the two follow-up defects repaired

Two host-observed defects, fixed in the half-A charter before half B starts.
Status stays `in_progress`: `just ert` and `just smoke` still need a host.

- `3d33001` — **the smoke's first four framed fixtures grant `sl013-v1`.**
  Checks 1, 2, 4 and 5 drive the real `malebolge-attach` through Emacs, and
  the Emacs client now always launches `--emacs-v1`, so it asks for
  `sl013-v1` and fails closed when the reply is the pre-capability
  `{type:"attached",conversation:1}`. Their fixtures now carry
  `capabilities: CAPABILITIES`, as a current daemon's reply does.
  **Deliberately not changed: check 3.** That check is the *terminal* line
  client, which negotiates nothing; its fixture keeps the unnegotiated
  `attached` shape, so the smoke still contains a client that never
  negotiated a capability (the "no new frame shape for unnegotiated peers"
  coverage lives in the vitest protocol/daemon suites; nothing was deleted
  here). The charter said "first five fixtures"; the fifth is the terminal
  check, and granting it would have destroyed exactly that control.
- `220ca67` — **the framed client keeps stdout and stderr apart.**
  `malebolge--start-transcript` used `make-comint-in-buffer`, which gives
  the child a pty, so the client's `[status]` notices and grant/skew
  explanations on stderr entered `malebolge--receive`'s record parser; one
  such line stopped the attachment with "a record was not a JSON object".
  The launch now goes through `malebolge--start-client`, which uses
  `make-process` with `:connection-type 'pipe` and an explicit `:stderr`
  pipe; stdout alone is the record channel. Standard error is collected by
  `malebolge--collect-stderr` into the hidden
  `" *malebolge-attach-stderr*"` buffer and is never parsed. It is shown as
  diagnostics in the two cases the design names: a startup failure (no
  hello, invalid first record, usage-printing executable — the text is
  appended after the bounded startup stdout diagnostics) and a stop, where
  the lines are prefixed "the client said:" so they are attributed to the
  client and cannot read as daemon text. A clean detach that wrote nothing
  to stderr still adds no transcript line (`bf0dbcc` retained); a malformed-
  record stop also shows any stderr under that attribution. The transcript
  buffer stays a comint buffer: `malebolge--begin` now sets the process mark
  `comint-exec` used to set, and `malebolge--apply-text` still delivers text
  records through `comint-output-filter`, so the scroll/follow/refusal
  deftests are untouched.
- **Plumbing only, in `test/malebolge-ert.el`:** the seven `cl-letf` stubs
  of `make-comint-in-buffer` became stubs of `malebolge--start-client`
  (same fake process, same captured argv). No behavioural assertion was
  weakened or removed. `malebolge-test--reset` now also deletes the stderr
  pipe and kills its buffer.
- **Three new deftests, end-to-end with real `sh` children** (authored, not
  executed here): `malebolge-stderr-is-captured-apart-from-the-record-channel`
  (a record-shaped line on stderr leaves the channel ready and the
  transcript empty), `malebolge-startup-failure-shows-the-clients-stderr`
  (usage output, startup-failure line, draft kept) and
  `malebolge-a-stop-shows-stderr-as-the-clients-words` (post-hello refusal
  attributed to the client).
- Static checks used in place of Emacs (throwaway `/tmp`, never committed):
  `node /tmp/elcheck.mjs` (balanced parens/brackets per file),
  `node /tmp/elvars.mjs` (every `malebolge*` identifier used as a value is
  defined) and a new `node /tmp/elstubs.mjs` (every `(symbol-function 'X)`
  stub and `#'malebolge…` reference targets a defined symbol — the class
  that would catch a stub bound to a renamed seam). All three pass.
- Gates, seat-run, serial: `biome format .` 0 errors (6 pre-existing
  broken-symlink warnings); `npx eslint . --max-warnings 0` clean;
  `npx tsc --noEmit` exit 0; `npx vitest run` 4638 passed / 8 failed
  (2 files: 1 `test/room-behind.test.ts` + 7
  `test/runner/project-context-probe.test.ts` fake-git timeouts) — exactly
  the known jail baseline. `just ert` and `just smoke` remain host-only.

- PHASE-06 (half A, defect 1) — decided: a clean exit keeps writing no
  `[status]` line, but any stderr the client left is shown under "the client
  said:" even then. This satisfies the design's "buffer stdout and stderr as
  startup diagnostics" and gives a post-hello daemon-skew refusal a visible,
  correctly attributed explanation without reintroducing daemon-looking text
  into the transcript.
- PHASE-06 (half A, defect 1) — decided: keep the transcript buffer on
  comint and replace only the launch (`make-process` + stderr pipe). Bypassing
  comint's buffer entirely would have changed marker/scroll/follow behaviour
  the existing deftests assert; a shell wrapper redirecting stderr was
  rejected as a quoting hazard and a runtime dependency.
- PHASE-06 (half A, defect 2) — decided: leave smoke check 3 (terminal line
  client) unnegotiated rather than granting `sl013-v1` to all five fixtures
  the charter named; it is the smoke's only non-negotiating client.

### PHASE-06 half A verified on the host

PHASE-06 remains `in_progress`: half A (the negotiated transport) is now
verified by the operator's own gates, half B (topic workflows, steer/follow-up,
host-context header) is not started.

- `just smoke` → nine `ok -` lines, `smoke passed` at `7eb5258`.
- `just ert` → 169 tests, 34 unexpected, **all `(mail)`** — the recorded
  107/141 baseline, i.e. `test/malebolge-ert.el` clean. Measured at `a45c634`;
  `ce03c2c` then touched `malebolge--stderr-text`/`--diagnostic-lines`, so one
  more ERT run at the half-A tip is owed before half B builds on it.

Seven defects were found and fixed by standing the host gates up, and none of
them was reachable from this jail — worth keeping, because the same classes will
bite again:

- `9518f0a` — `(require 'special-mode)` aborts every load: `special-mode` is a
  major mode in preloaded `simple.el` with no feature of its own.
- `e8ff468` — the hello timer read `malebolge--startup-timeout`; the defcustom
  is `malebolge-startup-timeout`. One void variable failed 96 deftests and the
  smoke, because every attach arms that timer.
- `a45c634` — the request id minted a fresh nonce per call, so an identical
  retained snapshot got a new id each send: the tracked entry never matched, an
  explicit resend was refused as "still awaiting its acknowledgement", and the
  cross-target guard never ran. The id now takes an optional nonce and a tracked
  entry reuses the nonce it was minted with.
- `220ca67` (the charter's fix) + `ce03c2c` (the seat's correction) — the framed
  client shared a pty with the record channel, so `[status] connected` on stderr
  was parsed as a record. The streams are separate now; notices travel as `text`
  records so the transcript matches `--emacs`, and genuine diagnostics stay on
  stderr, shown at a startup failure or a stop and escaped line by line.
- `3d33001`, `4145a67`, `7eb5258` — three stale smoke fixtures: the client now
  negotiates on every attach, so the fake daemons must grant `sl013-v1`, an
  input frame on a granted connection carries a request id, and an attach frame
  carries `capabilities`. Check 3 stays the deliberate unnegotiated control.

Static checks that paid for themselves and stay useful until emacs is available
in a jail: a paren/bracket balance checker and a "every `malebolge*` identifier
used as a value is defined" checker over `emacs/malebolge.el` (both throwaway,
`/tmp`). The first caught nothing; the second would have caught the void
variable. Neither can catch arity or behaviour — only the host can, so every
Emacs change still owes a host run.

- PHASE-06 — decided: notices are transcript text (`text` records) and
  diagnostics are stderr, rather than moving every client message to stderr;
  transcript parity with `--emacs` is an EX-3 requirement, and a stop-diagnostics
  dump on every detach was the visible symptom of getting it wrong.
- PHASE-06 — decided: the seat made the `a45c634`, `ce03c2c`, `4145a67` and
  `7eb5258` corrections directly rather than chartering; each was localised by
  reading the failing assertion, and a 20-minute charter to change four lines is
  worse for the tree than the edit.

### PHASE-06 half A verified at the tip

Operator re-ran `just ert` at `b6823b7`: 172 tests, 138 as expected, 34
unexpected — all `(mail)`. So the diagnostics escaping change in `ce03c2c` cost
nothing, and half A is verified green at the current tip: ERT 138/172 non-mail
clean, `just smoke` nine-for-nine at `7eb5258`. Half B is not started.

### Disclosed: a stray stage at 9518f0a

`9518f0a` ("drop the require for a mode simple.el preloads") was intended to
carry one file, `emacs/malebolge.el`. It also swept in 21 paths that this slice
must never stage, so the working tree is now clean and they are tracked:

- `.codex/config.toml` (pre-existing modification, content unchanged on disk)
- `test/malebolge-mail-ert.el` (pre-existing modification — the 34 mail ERT
  failures are now backed by committed test code rather than dirty work)
- the untracked doctrine records: backlog IDE-011, IDE-012, ISS-009 (alias +
  item files), `mem_01a1917e…`, and `.doctrine/slice/013/research/**`
- `.vitest/json/output.json` (a test artifact, not this slice's)

The command that created it staged only `emacs/malebolge.el`, and no hook or
shim config in this repo adds paths; the mechanism is unverified. No commit
before or after `9518f0a` carries a foreign path (checked commit by commit).

Nothing was lost: every file's content on disk is what it was. What changed is
tracking status, and the mail-baseline story above. Recovery was **not**
attempted, because both remaining options touch another writer's work or
rewrite history:

- forward correction: `git rm --cached` the doctrine records and
  `.vitest/json/output.json` (restores them to untracked, content intact);
  `.codex/config.toml` and `test/malebolge-mail-ert.el` would stay committed,
  since reverting them would discard their newer content;
- history rewrite of `9518f0a` (10 commits to rebase) — destructive, the
  operator's call.

- PHASE-06 — escalated: which recovery, if any, is the operator's decision; the
  slice continues either way, and audit must know the mail baseline moved from
  "dirty test additions" to "committed at 9518f0a".

### PHASE-06 half B landed (topic-first, steer/follow-up, host context)

Landed at `2e20e9c`, in the operator's direction through two native pi workers
disjointly chartered (Lisp: `emacs/malebolge.el` + `test/malebolge-ert.el`;
smoke: `test/emacs-attach-smoke.ts`), neither committing — the orchestrator owns
the index. PHASE-06 stays `in_progress`: this jail has no `emacs`, so nothing
Lisp-side has been executed, and VT-1/VT-2 are authored, not claimed.

What landed:

- Topic-first chooser. `C-u M-x malebolge-attach` asks the topic, each name
  annotated with its model and toolset through completion metadata (the
  candidates stay the plain names), plus one create action; a second prompt
  offers open latest, choose a conversation, create a conversation, edit the
  model, edit the toolset. `default` offers conversation actions only.
- One topic write path: `malebolge--set-topic` takes `nil` (leave absent),
  `none` (clear) or a value per field, so a create sends one `--set-topic` and
  an edit sends one field with the other absent. `malebolge-set-topic-model` is
  now a thin wrapper over the edit-model action.
- `C-c C-c` submits a steer, `C-c C-f` a follow-up, in both maps; the frame
  carries `mode` and the attachment's three-way `hostContext` (`absent` key
  omitted, `null` for a cleared context, a string otherwise) through the same
  nonce-and-digest request id, so a mode-only or context-only change mints a
  fresh id.
- Host context is attachment state (`:context`), seeded from the invoking
  buffer's `default-directory` when it is absolute, existing and local; a remote
  or missing origin starts `absent`. `C-c C-d` chooses a local directory and
  `C-u C-c C-d` clears it; the draft header is `(:eval ...)` over that state, so
  attach, change and clear all refresh it. Nothing is sent by navigation. A
  path over 4096 UTF-8 bytes is refused before anything reaches the wire.
- Per-mode headers: the draft no longer advertises `C-c C-e`; both name
  `C-c C-c` steer and `C-c C-f` follow-up, and `malebolge-help` matches.

Deliberate test updates (the design supersedes the interim shape; no bound or
negative control was weakened): the smoke's checks 4 and 5 drove the
conversation-first prompt order and are rewritten for topic-first (checks 4 and
5 now assert two listing frames and one, respectively); the ERT picker tests
renamed with them; `C-c C-d` left the transplant's comint-remap list because it
is the context command now.

Gates run here, all green: `biome format .` (only pre-existing FIFO
`internalError`s under `.doctrine/state/slice/012` and `.quotient/`),
`eslint . --max-warnings 0`, `tsc --noEmit`, `vitest run` (**4646 tests, 4638
passed — the eight known jail-only failures**: 1 `room-behind`, 7
`project-context-probe`), `/tmp/elcheck.mjs` and `/tmp/elvars.mjs` over both
Lisp files. Coverage remains unrun (the suite exits non-zero on those eight).

Owed to the host, at `2e20e9c`:

- `just ert` → 111 deftests in `test/malebolge-ert.el` passing with the 34
  `(mail)` baseline unchanged, and `batch-byte-compile` of `emacs/malebolge.el`
  silent under `byte-compile-error-on-warn t`.
- What only a host can prove: the `(:eval ...)` draft header through redisplay;
  `json-serialize` emitting `null` for `:null` and the `mode`/`hostContext`
  keys; the real `completing-read` honouring `completion-extra-properties`;
  `C-c C-f` and `C-u C-c C-d` reaching their commands through
  `execute-kbd-macro`; and a real daemon accepting the steer/follow-up digest
  and the `--topic NAME`, `--topic NAME --new`, `--list --topic NAME` and
  one-write `--set-topic` argv.
- `just smoke` → nine existing `ok -` lines plus 10-12 (steer mode and origin
  context, follow-up mode with the same context, a cleared context as JSON
  `null`).

Read as settled, not silent: "a failed or cancelled switch retains the prior
attachment and context" is implemented as the draft guard and the prompt
cancellation both refusing **before** detach — the chooser runs before
`malebolge--detach-waiting`. A failure of the new client *after* detach is a
different case and still loses the old attachment, as it did in half A.

### Open (recorded, not filed — backlog writes fail in this jail)

`doctrine backlog new` cannot run here: reserving an id fetches
`refs/doctrine/reservation/*` and the store's `git-ssh-disabled` wrapper is
absent. These three were found during half B and await filing outside the jail:

- IMP: bound the Emacs client's `:pending` list and clean entries up after a
  known placement (design sec-compatibility). Today it is unbounded, and an
  identical resend after a terminal outcome appends a second entry with the same
  request id, so one id maps to two tracked entries.
- IMP: a topic with no conversations drops the operator into an unmatchable
  conversation prompt; the action prompt's create is the way out, but the dead
  end should refuse with a way forward instead.
- IMP: ask the daemon which toolsets a topic write may use rather than keeping
  `malebolge--toolsets` in the Lisp. The room set is duplicated there today; the
  daemon's refusal stays the authority, and the drift is recorded in the source.

### PHASE-06 closed, host-verified at `a08cab7`

`just ert` — 204 tests, 170 as expected, 34 unexpected, every one of them in
the pre-existing `(mail)` baseline; `batch-byte-compile` silent under
`byte-compile-error-on-warn t`. `just smoke` — twelve `ok -` lines, the last
two being a cleared host context arriving as JSON `null` and a follow-up
carrying the same origin.

Three defects no reading of the source found; the host found all three:

- `malebolge-test--with-client-choice` bound its internal reply table as
  `answers`, capturing any caller variable of that name. The two topic-create
  tests passed their prompt answers through `answers`, so their *prompts*
  received the client argv alist (`wrong-type-argument stringp ("--topics")`
  from `string-prefix-p`) and `--choose-topic` never saw a topic chosen. Both
  stub tables now bind as `malebolge-test--client-replies` and
  `malebolge-test--prompt-answers`; the create tests are the regression.
- `malebolge-set-context-takes-a-local-directory-and-sends-nothing` stubbed the
  prompt with `/tmp/chosen/`, which is not a local directory, so the correct
  refusal fired. The test now makes a real temporary directory and removes it.
- Smoke 12: `execute-kbd-macro` redisplays after each command, and a redisplay
  can leave the selected window's buffer current — the read-only transcript —
  so the `insert` that followed the context clear hit `*malebolge*` and the
  script exited 255. The clear is a block of its own now, with the insert and
  the submit re-entered in the draft. Checks 10 and 11 never showed it because
  their macro is the last form in the block.

Boundary row: `doctrine slice phase ... completed` auto-binds a `solo` span
from the phase's start marker to HEAD, which here swept in ISS-010's
`a3d6a58`/`c68aff9`. Re-recorded deliberately as `d339773..a08cab7`.
`doctrine slice conformance 13` now exits 0. Its 26 undeclared paths are mostly
this slice's own footprint, not other slices' work riding earlier spans —
attributed with `git log -1 -- <path>`:

- this slice's undeclared edits: `src/entry-kinds.ts` and the
  `src/threads/task.ts` / `src/wake/task.ts` re-exports (`d339773`), DEC-022
  (`6f561af`);
- the stray stage at `9518f0a`: `.codex/config.toml`, `.vitest/json/output.json`,
  backlog IDE-011/IDE-012/ISS-009, `mem_01a1917e…`, `research/**`;
- one peer slice: `test/malebolge-mail-ert.el`, latest at `cdd05a2` (SL-012
  PHASE-09);
- deliberately not selectors: `notes.md` and `research/**`.

Only the peer path is another slice's work. F-3 and F-4's registry work at
reconcile removes the first group.

### PHASE-07 landed: the CLI explains itself, and the docs match

- `src/attach-invocation.ts` now owns the grammar's prose: `USAGE` moved here
  from the entry script, and `HELP` is the guide `--help` prints —
  WHERE IT CONNECTS, TALKING IN A CONVERSATION, LOOKING AROUND, WRITING A TOPIC,
  THE TWO EMACS MODES, WHAT YOU TYPE, COMBINATIONS IT REFUSES, LIMITS.
  `helpRequested` is pure (`args.includes("--help")`); `src/attach-main.ts`
  prints and exits 0 before config, profile or socket work, so the guide is
  answered in an environment no client could resolve and over a combination the
  parser would otherwise refuse.
- `test/attach-invocation.test.ts` grew the drift guard: every example line the
  guide shows must parse, every option the parser reads must be demonstrated,
  and each refusal the grammar implements is pinned with its one-line reason and
  must have its flags named in the guide. An option or a rule added later fails
  the suite until the guide says so.
- `emacs/malebolge.el`: the mode's docstring is the operator's key list, and the
  Commentary's second copy of that list is gone (D3). The ERT test
  `malebolge-mode-docstring-names-every-bound-key` walks both live mode maps
  (`map-keymap`, recursing into prefixes, skipping `remap`), fixes a floor so a
  vacuous walk cannot pass, tells the two maps apart, and also pins the
  header-line summaries.
- `README.md`: steer versus follow-up, host context, the queue's semantics and
  bounds, the rewritten chooser paragraph (create and edit end the chooser
  without switching; unsent drafts block a switch), and the attach grammar
  pointing at `--help` instead of repeating it. ISS-008 is named as open where
  a toolset is described; no sentence claims isolation.

Two things the net caught:

- The EX-10 door guard (`test/runner/room.test.ts`) failed on the first draft of
  the help: it named the door file and restated the socket path, which are
  `config.ts`'s and the door's knowledge, not the parser's. The guide now names
  the variables and the profile semantics and leaves the path arithmetic where
  it lives.
- The TS worker's run died to a transport reset mid-verification, leaving one
  `describe` broken: `it.each` rows were arrays of strings, so each case was
  spread into several arguments (`args` arrived as `"--new"`, or `undefined`),
  and one expectation asserted help for a command line with no `--help`. Rows
  are single-element now and that expectation is `false` with a name that says
  why.

### Open: a steer is only a steer on the wire

`src/daemon.ts`'s `submitInput` builds its submission from `content` and
`requestId` alone -- it never carries `message.mode` into the submission's
`whenBusy` -- so pi-durable records every operator input as a follow-up and the
queue row says follow-up even when the Emacs client sent `mode: "steer"`. The
client-side half is real and proven (`C-c C-c` frames carry steer, and the mode
is in the request-id digest), and PHASE-06's VT-1/VT-2 proved exactly that
frame, so nothing claimed there is wrong -- but EX-2's "C-c C-c steers" is
true of the client and the transport only, not of the daemon's durable record.
The README and help were written to claim the mode's place in submission
identity and never a behavioural difference at the daemon.

Fix is small and local -- `whenBusy` from `mode` in `submitInput`, `"steer"`
being a value the durable submission already accepts (`src/runner/warning.ts`
sends one) -- but it is daemon behaviour in a phase chartered for help and
evidence, so it waits on the operator rather than riding this commit.

### Resolved: the steer now reaches the durable queue

The "steer only on the wire" item above is fixed at `4a74109`. `submitInput`
carries `message.mode` into the submission's `whenBusy`, which is the value
`src/runner/warning.ts` already sends; an input that names no mode is passed
through untouched, so the ungranted path and the store's own follow-up default
are exactly as they were.

The queue projection test had recorded the old behaviour as intended — its
first row expected a follow-up for an operator steer, with a comment explaining
that "the daemon's own submission carries no queue mode". That expectation now
says steer, and a new test pins the three cases (steer, follow-up, and an input
naming no mode) against the rows the daemon reports.

Evidence here: `test/daemon.test.ts` 149/149, full suite 4716 tests with 4708
passing and the same 8 jail-only failures; `tsc`, `eslint` and the flake's
`biome format` clean. The flip is deliberate and disclosed, not a weakened
assertion.

### PHASE-07 host pass and evidence

Host run at `e55ee6c` (tree clean, nothing uncommitted):

- `just ert` — **208 tests, 208 as expected, 0 unexpected**, 5.8 s. The 34
  `(mail)` failures that were the baseline through PHASE-06 are gone: other work
  in this tree touched `test/malebolge-mail-ert.el` (the conformance view lists
  it as undeclared), and the count is three higher than the 205 this phase
  expected to see, so the mail suite grew as well. Nothing here depended on
  those three.
- `just smoke` — pass, the same twelve `ok -` lines. `test/emacs-attach-smoke.ts`
  was not touched by this phase.

The two things a real Emacs had to settle both settled: `key-description`
renders the walked sequences as the docstring spells them (so the map guard is
not vacuous), and the docstring is byte-compile clean under
`byte-compile-error-on-warn t` after the Commentary's key list was removed.

Evidence for the phase's criteria:

- **VT-1** — `doctrine slice verify-vt 13` reports PASS for PHASE-07 VT-1 (it
  had been failing while `--help` was absent from the invocation tests).
- **VT-2** — `test/emacs-attach-smoke.ts` unchanged and green on the host.
- **VA-1** — the repository gate: `biome format` (flake 2.5.15) clean apart from
  the known FIFO `internalError/fs` entries under gitignored state,
  `eslint --max-warnings 0` clean, `tsc --noEmit` clean, `vitest` 4716 tests
  with 4708 passing and the same 8 jail-only failures (7
  `project-context-probe`, 1 `room-behind`); documentation read against the
  client's real keys and the parser's real refusals, which is how the drift
  guards and the EX-10 door failure were found.
- **VH-1** — **not run, and not claimed.** The jail has no Emacs and no running
  daemon; every daemon in the smoke path is a fake. The procedure for a live
  session is written in the phase sheet (host evidence procedure: identify the
  binaries actually in play, `just daemon`, `just attach`, then the Emacs
  workflow through the chooser, `C-c C-c`, `C-c C-f`, `C-u C-c C-d` and a queue
  withdrawal). It is handed over, not asserted.

### Audit (RV-033) — the conformance pass

Run at `447188c`, in the primary checkout, over the locked design (revision 112)
and `plan.toml`'s thirteen verification criteria. Thirteen terminal findings and
one withdrawn duplicate; no blocker, so `audit → reconcile` is open. The ledger,
the Synthesis and the Reconciliation Brief are RV-033's
(`doctrine review show RV-033 --full`); this section is what survives in the
slice's own record.

Dispositions, by what reconcile must do:

- **fix-now** — F-1 (append the SATAN DEC-104/107 amendment trail, or say who
  holds it), F-5 (correct § PHASE-06's "other slices' artefacts" sentence), F-6
  (untrack `.vitest/json/output.json`, ignore `.vitest/`).
- **design-wrong** — F-3 (four over-declared `design-target` selectors), F-4
  (`src/entry-kinds.ts` and the threads/wake re-exports undeclared).
- **follow-up** — F-7 → CHR-001, F-10 → IMP-008, F-13 → IMP-031.
- **tolerated** — F-14 (q attribution unverified, RSK-005), F-8 (VH-1 never run),
  F-9 (wake and bridge turns not driven).
- **aligned** — F-11 (the steer defect, fixed at `4a74109`), F-12 (RV-032's
  staleness is the primed path-set, not design drift).

Two things the audit verified that no phase had proved:

- The SL013/1 digest's seven ERT vectors were recomputed from the TypeScript
  encoding in Node — `canonicalInput` in `src/protocol.ts` — and match the Lisp
  literals byte for byte, multibyte included. `malebolge--digest` and
  `canonicalInput` agree, rather than each agreeing with itself.
- Nothing the slice wrote claims isolation. README's toolset sentence, the HELP
  guide, both mode docstrings and the key summaries describe what is selected,
  never what is enforced, and ISS-008 is named as open exactly where a toolset is
  described.

What the audit could not do: read SATAN's own decision records (`~/dev/satan` is
an empty mount in this jail), inspect the room's q source, or run any live
Emacs-to-daemon workflow (no `emacs`, no `nix`, no daemon). `doctrine check gate`
also refuses here — the justfile has `check`, not `gate` — so the gate was run by
hand: fmt-check clean apart from the six pre-existing broken-symlink warnings,
eslint and tsc clean, vitest 4716 with the documented 8 jail-only failures.

- audit — decided: treat every PHASE-04/05 projection and admission expectation as
  a claim to be re-read, after PHASE-06's suite was found enshrining a defect; the
  re-read found that one and no other, and the human-origin, admission-status and
  queue-race tests all hold.
- audit — decided: record the one duplicate finding (F-2, withdrawn) with its
  cause in the ledger rather than renumbering; the race that made it is
  `mem.pattern.doctrine.review-raise-not-atomic`.
- audit — tolerated: the client's unbounded tracked-submission list is a design
  requirement the daemon half met and the Lisp half did not; filed as IMP-031
  rather than fixed in reconcile, which writes reconciled truth and not client
  code.

### SATAN half of the cwd reconciliation — the trail (RV-033 F-1)

PHASE-01's cwd reconciliation had two halves. The Malebolge half is inspectable
here: `doctrine show DEC-022` carries the room-only amendment (`6f561af`), and
DEC-118 records the operator direction.

The SATAN half is one commit, `76ea94f` "docs(sl-013): reconcile room cwd
decisions" — David Lee <dav@davlee.com>, Sun 2026-11-01 17:11:33 +1100 — amending
two accepted decisions in place:

- **SATAN DEC-104** (the model is a creation-time default): `choice` now says a
  client-supplied cwd overrides the *stored default*, and that room-daemon tool
  environments use configured room home as their effective starting directory —
  existing conversations included — with host-profile cwd unchanged;
  `consequences` gained the matching pair, and `decided_by` now records
  "room-only amendment confirmed in malebolge SL-013 design, 2026-10-31". Its
  `updated` field still reads 2026-10-20: the amendment's date lives in the
  commit and in `decided_by`, not in the record header.
- **SATAN DEC-107** (was "a client-supplied cwd is an opaque string passed to pi
  unchanged"): retitled "client cwd remains opaque metadata; room tools start at
  room home", `updated = 2026-11-01`, status still `accepted`,
  `choice`/`rationale`/`consequences` rewritten to separate room-profile
  execution from host-profile stored-cwd behaviour.

**SATAN CON-005 is unchanged**: `updated` stays 2026-10-19 and its last commit is
`ecac297` (2026-10-19), before the amendment. Confinement and RFC-019 D1
narrowing remain the jail's, and both decisions restate that rather than weaken
it.

No REV was minted on either side — knowledge records are amended by direct edit,
and `76ea94f` touches no other record.
