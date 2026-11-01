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
fresh-as-of: 2026-11-01 · PHASE-02 · 6f561af

### Produced

- SL-013 — topic-first Emacs and CLI help design in progress.
- IDE-011 — human-readable conversation labels.
- IDE-012 — pi-durable capability audit.

### Learned

- DEC-118 — operator direction for room workflows and host context.

### Open

- QUE-001 — correct host-context note admission and ordering.
- ISS-008 — daemon jail and mail isolation audit.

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
