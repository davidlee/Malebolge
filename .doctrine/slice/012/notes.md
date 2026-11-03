# Notes SL-012: Mail action plans: the mail agent proposes, the operator executes in Gnus

Durable per-slice scratchpad — tracked in git. The place to lift anything from a
disposable phase sheet (`.doctrine/state/.../phase-NN.md`) that must survive
`rm -rf` before the slice close-out audit harvests it.

## Harvest
<!-- single-copy: updated in place each harvest; ids only, never restated content -->
fresh-as-of: 2026-11-03 · PHASE-07 · f328445

### Produced
- DEC-108..DEC-117, DEC-119 (supersedes DEC-111: act log outside the jail-bound plans dir, dismiss as an act record); research/research.md, research/live-probe.md
- PHASE-02..05 — pure plan functions, plan store + MALEBOLGE_MAIL_PLANS, mail_propose, Emacs reader/renderer/plan mode (bf32125, 3d8e57e, 913a409, 561c975)
- PHASE-06 — Gnus staging and act capture (e704737); reopened after VH-1 for live-summary reuse and label-last (2d6d9e8)
- PHASE-09 — act-log directory (cdd05a2)
- PHASE-07 — cross-repo jail bind (satan 82e57bb, ~ 683ca044), docs (f328445); VH-1 passed (operator, 2026-11-03)
- minted: ISS-011 — `stringp, nil` error near first open, unreproduced; CHR-010 — report the Gnus set-mark hook bug upstream
- gate: `just check` and `just ert` green at f328445; `.doctrine` changes committed with or beside each phase

### Learned
- mem.fact.malebolge.gnus-set-mark-hook-broken — advise gnus-request-set-mark instead of the hook
- mem.fact.malebolge.gnus-search-raw-imap-query — emit raw IMAP from code
- mem.fact.malebolge.gnus-mark-positions-fixed-prefix — labels go after the marks
- mem.fact.emacs.funcall-interactively-error-prefix — that prefix means a compiled command
- concurrent slices in one main worktree: commit by path (SL-013's 9518f0a swept PHASE-06's uncommitted tests)

### Open
- PHASE-08 — tuning items in § Autonomy log (per-message status in a line, meow motion line, B M on unstaged marks, window after quit, wording, global `gnus-user-format-function-M`)
- ISS-011 — needs a backtrace (toggle-debug-on-error)
- Audit candidates: tools.ts size/split; unused `malebolge-mail--plan-file`; PHASE-06 delta spans foreign SL-013 commits (record-delta not run); possibly flaky `malebolge-client-keeps-stdout-and-stderr-apart`
- Reconcile: design sec-7 query form and sec-8 hook (now advice), sec-4/6/8 layout vs DEC-119, sec-5 gnus-search cite, sec-9 docs list, DEC-110 exposure text; plan.md § Notes

## Design review (2026-10-30)

Informal arbiter review on RV-030's pass: pi first pass (F-1..F-8), GPT
gpt-6.1-sol adversarial pass (G-1..G-3), Opus disposer and author, pi
verify-only pass. Findings narrowed from missing mechanism (Message-ID
validation, forged plan ids, duplicate Message-IDs, marks pushed by moves) to
wording slips. Accepted bounded risks: no daemon-side mailbox path check
(operator's own names; one plan refused loudly); marks a move pushes are not
logged (the move is).

A further pass would probe only what review cannot settle and PHASE-01's live
probe and red/green tests will: Gnus behaviour on Fastmail (multi-way `or`,
UID MOVE, INBOX children, the `malebolge-mail--pushing` binding,
`gnus-activate-group` on a missing group, set-mark hook ordering on `q`).
No further design review pass is needed before lock; the plan gets its own.

## Implementation run

Orchestration plan for PHASE-02..06 under /super-orchestrator, agreed with
the operator 2026-10-31. PHASE-07 (cross-repo edits, operator go-ahead, live
VH) and PHASE-08 (VH tuning) need the operator: the run halts after PHASE-06.

```
PHASE-01 ✓ ─► C1: 02+03 ─► C2: 04 ─► C3: 05 ─► C4: 06 ─► halt (07, 08 with operator)
                         (05 needs only 02; may run before 04 if C2 parks)
```

| charter | phases | default worker | Claude spend, with reason |
|---|---|---|---|
| C1 | 02 + 03 | pi | Sonnet: text-rules.json and the golden basic.json (exact bytes, Unicode categories, negative cases) |
| C2 | 04 | pi | Sonnet: refusal tests transcribed from sec-2/sec-11 (many classes, "repeats no agent value") |
| C3 | 05 | pi (emacs is in the form) | Opus: review of renderer + link control (untrusted text reaches the operator's screen) |
| C4 | 06 | Sonnet (Gnus stubs must track Gnus internals) | Opus: only if a hook/advice failure survives two attempts |

Preflight state (2026-10-31):
- quotient forms for this root carry node, just, biome, emacs-nox 31.1;
  read and write approved; a pi run found emacs/just/node on PATH. The full
  gate in the write form is not yet probed: preflight still owes it.
- Host gates: `just check` (vitest coverage ≥ 85% lines, src/**) and
  `just ert` (not in `check`). emacs 31.1 on the host PATH.
- pi runs see only the repo: Gnus sources, screwtape, satan:RFC-020 and the
  operator's dl-gnus.el / dl-gnus-test.el are staged (gitignored) under
  `.doctrine/state/slice/012/stage/`.
- No operator-supplied fixtures needed: fixtures are synthetic (design sec-11).
- Background tasks enabled and spawn depth unset in this environment: the
  seat warns per its preflight.
- Runtime phase sheets were materialised before the 2026-10-31 plan revision:
  /phase-plan each phase from plan.toml, which is authoritative.

Preflight completed by the seat 2026-10-31 (head 718a9e4):
- Host gate green: `just check` (coverage 97.25% lines) and `just ert` (48/48,
  byte-compile clean). The sub-orchestrators' shell runs them bare.
- Write form: fmt-check, lint, typecheck, ert all exit 0. Known sandbox-only
  failure: `test/room-behind.test.ts` › "runs only the fixed sync recipe and
  returns partial output on failure" (passes on host; unrelated to SL-012).
  pi workers run targeted tests; the host gate is authoritative.
- Background tasks enabled; spawn depth unset (default). Auto permission mode.
- No other writers at start; tree clean.

Standing rulings:
- PHASE-06 follows EN-3 (raw IMAP query; advice on gnus-request-set-mark).
- Cross-repo edits (~/dev/satan, ~/flakes) and the ~/satan-corpus persona
  sentence are out of the unattended run.
- The operator's preferences: YAGNI, simple mousetraps, no prompt-phrase
  tests (memories design-review-yagni, no-prompt-phrase-tests).

## Autonomy log

One line per envelope decision: phase · what · why · tier (decided / deferred / escalated).
- PHASE-02 · moved MailInputError + mail-id check from tools.ts to new src/mail/input.ts · pure plans.ts needs them and tools.ts will import plans.ts (cycle) · decided
- PHASE-02 · foreignLine whitespace = category Zs (single run rule over Cc/Cf/Zl/Zp/Zs; no re-trim after `…`) · design sec-5 leaves "whitespace" undefined; the TS and elisp twins need one definition · decided (flag for audit)
- PHASE-02 · plan file bytes = JSON.stringify(plan, null, 2) + "\n" via `planJson`; golden excluded from biome · design sec-4 says "whole JSON + newline" only; golden must be the daemon's bytes · decided
- PHASE-02 · snapshotOf takes withheld and returns undefined on an unusable Message-ID; targetOf returns PlanTarget | null | {miss} · signatures the design leaves open · decided
- PHASE-03 · "under a SATAN root" tested as rel === "" or not (".." or "../…" or absolute), not the design's "does not start with `..`" · the literal rule calls `/r/..x` outside `/r` · decided (flag for audit)
- PHASE-04 · mail_propose tests in new test/mail/propose.test.ts; plan.toml VT-1..3 test_file repointed there · tools.test.ts is 2100+ lines; set-wide shape (seven tools, replay) stays in tools.test.ts · decided
- PHASE-04 · result/journal `withheld` = messages with non-null `withheld` on any line (not the none line's size) · design sec-2 does not define W · decided (flag for audit)
- PHASE-04 · any MailSourceError on a withheld-line read drops the id into withheld_missing (not only not-found) · design says "no longer in the store"; the count is visible and agent reads still refuse on source failure · decided (flag for audit)
- PHASE-04 · R5 source failure re-raised as MailSourceError(failure, "mail_propose: line N: <source message>"); all line targets resolved before any read · prefix keeps the tool name like planInputOf's refusals; flowchart order · decided
- PHASE-04 · usableMessageIdOf exported from plans.ts (was private) · tool needs the rule before classification; no duplicate · decided
- PHASE-05 · `malebolge-mail--plan-of OBJECT FILE` (design writes one arg); act-record takes TIME last · the id/stem check and the error need the file; design says time is passed in · decided (flag for audit)
- PHASE-05 · reader also checks `created_at`/`date` against source.ts's RFC 3339 shape, non-empty `mailboxes`, move needs a target · renderer parses dates and builds the link group from the first mailbox · decided
- PHASE-05 · link group = `nnimap+<server>:<first mailbox of the message>` · design sec-6 leaves which mailbox open · decided (flag for audit)
- PHASE-05 · review F-1: org-open-at-point-functions hook instead of remaps (mouse-3, TAB, direct calls bypassed remap) · design sec-6 says "rebinds"; the hook is what stops org following plan text · decided (flag for audit)
- PHASE-05 · review F-2/F-7/F-8: babel confirm that refuses, org-pretty-entities/hide-emphasis off, LTR paragraphs, org/outline/text mode hooks not run · plan text could run inline babel / re-hide or reorder text / meet the operator's minor modes · decided (flag for audit)
- PHASE-05 · review F-3: refuse a symlinked acts.jsonl or dismissed/ in the jail-writable plans dir (TOCTOU residual remains) · sec-4 (DEC-110) weighed forged plans, not symlinks; moving acts/dismissed out of the jail bind is a design choice for the operator · decided mitigation; design gap deferred to audit
- PHASE-05 · review F-6: reader requires keys present, target iff move/archive/delete, null rationale iff none, one `none` line last, withheld reason enum · design sec-3 types; an archive line with no target must not reach Gnus (PHASE-06) · decided
- PHASE-05 · C-u label shows raw `created_at` (ms) instead of minutes · minute labels collide · decided
- seat · F-3 (plans dir jail-writable; symlink hole) escalated to operator for a choice before PHASE-07: (a) move acts.jsonl + dismissed/ out of the jail-bound dir, (b) bind plans dir read-only + separate daemon drop, (c) accept the race with PHASE-05's symlink refusals (interim state). C4 proceeds: PHASE-06 appends via malebolge-mail--append-act and must not change the act log's location. · escalated
- seat · 2026-11-03 operator chose F-3 option (a): DEC-119 (supersedes DEC-111's move) — act log in an Emacs-owned dir outside any jail, dismiss = act record; PHASE-09 appended between PHASE-06 and PHASE-07; PHASE-07/EN-3 added · user ruling, recorded
- PHASE-06 · an ephemeral open that returns nil logs every line message not_found · Gnus opens nothing when no article matches; a failed open would also read `failed` until the line is reopened · decided (flag for audit)
- PHASE-06 · not_found record: from null, to = target path on move/archive/delete lines, via malebolge · design sec-8 leaves from/to open for not_found · decided
- PHASE-06 · move hook finds the staged entry by article number (mail-header-number), not Message-ID · exact when one message sits in two snapshot mailboxes · decided (flag for audit)
- PHASE-06 · malebolge-mail-move refuses when nothing is process-marked; unstaged process-marked articles move but are not logged; failed sweep in unwind-protect · Gnus would otherwise move the current article; a signalling move must still log failed · decided
- PHASE-06 · B M via buffer-local minor mode malebolge-mail-staged-mode; quit-config left to Gnus's default; staged label e.g. ARCHIVE→Archive / READ · design leaves these phase-tuned (PHASE-08) · decided
- PHASE-06 · query builder re-checks every id with malebolge-mail--message-id-p and errors on an empty list · sender-chosen ids reach a raw IMAP query (trust boundary) · decided
- PHASE-09 · an unset malebolge-mail-acts-directory refuses reads too (malebolge-mail-plan, read-acts), not only appends; open-line and move refuse before Gnus · plan view needs status and the dismissed filter; explicit denial over silent fallback · decided
- PHASE-09 · malebolge-mail--acts-directory refuses a setting that is the plans directory or inside it (file-in-directory-p, truenames) · cheap guard for EX-1 "never writes in the plans directory" against misconfiguration · decided
- PHASE-09 · append creates the acts directory (parents) and returns non-nil on success; dismiss kills the buffer only when the append succeeded · a failed dismissed record must not look like a dismiss · decided
- PHASE-09 · RSK-004 closed as obsolete (backlog edit) + related edge to DEC-119 · DEC-119 removed the class · decided
- PHASE-09 · malebolge-mail--plan-file is now set but never read by the module (dismiss used it for the rename); left in place · removing it changes --show's signature across many tests; flag for audit · deferred
- PHASE-07 · operator agreed to the cross-repo edits (2026-11-03, "1. agree"). ~/dev/satan 82e57bb: mkJailedMalebolge gains mailPlans (mkdir + chmod 0700 before bwrap, rw bind, MALEBOLGE_MAIL_PLANS); only the operator's hunk-free lines committed, their workspaceDepsRw WIP left unstaged. ~/flakes 683ca044 passes ~/.local/state/malebolge/mail-plans. Built the launcher with mailPlans: bind and env present. Not pushed; ~/flakes pins satan from GitHub, so it needs push + `nix flake update satan` before the switch · user act, recorded
- PHASE-07 · VH-1 partial run with the operator (2026-11-03), plan 2187-20261103T032337148Z: plan written by the deployed room, staged, moved and logged. Line 2: 8 of 11 moved after unmarking 3, logged ok via malebolge; 3 mark_read via gnus from articles read in the summary; plan shows line 2 `varied`. · evidence
- PHASE-07 · VH-1 failures, re-entering PHASE-06 (EX-7..9, VT-4..5 appended; operator "agreed"): (1) a second RET on a staged line re-staged it, restoring the process marks the operator had removed, so B M on line 1 moved all 13 (confirmed: line 2 processable went from 9 to all 11 on re-open); (2) the %uM prefix shifts gnus-summary-mark-positions, so marks overwrite the label (`MO#E`); (3) `funcall-interactively: Wrong type argument: stringp, nil` before the first open, unreproduced · escalated → user ruling
- PHASE-08 · tuning items from VH-1: per-message status inside a line (operator: `varied` shows only at heading level); meow normal state shadows the plan mode's single keys (g/d/q) — operator's config: `(add-to-list 'meow-mode-state-list '(malebolge-mail-plan-mode . motion))`, not a module change · deferred
- PHASE-06 · EX-7: open-line on a line whose staged summary is live (`malebolge-mail--live-summary`, matched by plan id and line number, buffer named by `gnus-summary-buffer-name`) switches to it with no Gnus call, marks or records; re-staging needs the summary quit. Test stub now mirrors Gnus 31.1's summary-buffer reuse · decided
- PHASE-06 · EX-8: the `%uM` label goes last (before the format's trailing newline: `malebolge-mail--staged-line-format`), so Gnus's mark columns are those of the operator's own format; fixed width rejected (truncates long targets) · decided
- PHASE-06 · EX-9: not in malebolge-mail code. Reproduced in `emacs -Q -nw`: Emacs prefixes `funcall-interactively:` only when the failing op is in the body of a byte- or native-compiled command; malebolge-mail.el loads from source in the operator's Emacs (no .elc/.eln), where an error under open-line would be prefixed with one of its own functions or `let*:`. Candidates (a compiled Gnus, org or meow command around the first open) and the debug-on-error step in ISS-011 · deferred
- PHASE-06 · added a test that a live summary is reused only for its own plan and line (a mutation dropping the plan/line match survived the worker's tests) · decided
- PHASE-07 · EX-2/VA-1: README.md (MALEBOLGE_MAIL_PLANS row, seven tools with mail_report and mail_propose, new § Mail plans: flow, setup, key table, meow motion line) and docs/internals.md (§ Mail six read tools + mail_propose, replay-unsafe, new § Mail plans: write, variable, jail bind, trust, capture). VA-1 greps clean; `just check` exit 0 · decided
- PHASE-07 · VH-1 passed: operator reran on a fresh plan after the PHASE-06 reopen fixes ("yeah rerun passes", 2026-11-03). EX-1 (commits satan 82e57bb, ~ 683ca044), EX-3 (operator edited prompts/mail.txt) met earlier · evidence

## Implementation passes

- PHASE-02 · Sonnet (capsule-worker) · contract tests, text-rules.json (47+27 cases), golden basic.json · red as asked; one fixture slip (readWith used readOf's unlisted mailbox `mbx1`) and planMessageOf built keys out of sec-3 order — both fixed by the orchestrator
- PHASE-02 · pi implement · src/mail/plans.ts · $0.05, 33 requests · correct; flagged the fixture slip instead of working around it; added a key-reordering copy in buildPlan (removed once the fixture was fixed) · negative controls: 7 mutations each caught; text-rules.json cross-checked against Python unicodedata (Unicode 15)
- PHASE-03 · pi implement (tests, red) · plan-store + mailPlansOf tests · $0.02 · clean, flagged a muddled step in my spec
- PHASE-03 · pi implement (code) · src/mail/plan-store.ts, src/config.ts · $0.01 · correct first pass; one doc comment said "the mail tools" for mail_propose (fixed) · negative controls: `..` prefix, rename-for-link, 0o644 each caught
- PHASE-04 · Sonnet (capsule-worker) · propose.test.ts (50 tests), fixtures (memoryPlanStore, readById), tool-count tests · red for the right reason; sentinel-prefixed agent values make "repeats no agent value" checkable; pinned classify order (plan order)
- PHASE-04 · pi implement · tools.ts, extension.ts, daemon-start.ts, plans.ts export · $0.07, 35 requests · green first pass, no test edits · negative controls: 7 mutations (screen record, withheld count, line prefix, none-line exemption, agent-id repeat, overflow, maxBytes 0) each caught
- PHASE-05 · pi implement ×2 concurrent from one spec (tests; code) · test file 46 tests, code 982 lines · $0.13 + $0.16 · both green first pass; the test run saw the code mid-run (it landed first), so I ran my own mutations: one weak test (other-line records used other message ids) strengthened
- PHASE-05 · Opus (general-purpose, read-only) · trust-boundary review of reader/renderer/mode · F-1..F-10: text rules and link property sound (19-subject fuzz); holes in org's own opening (mouse-3, TAB, direct calls bypass remaps), inline Babel via C-c C-c, symlinks in the jail-writable plans dir, loose reader, display tricks, operator mode hooks — all accepted and fixed
- PHASE-05 · pi implement (continuation) · review fixes, 13 new tests red first · $0.17, hit the request ceiling with one test wrong (a `let` inside the buffer bound the buffer-local babel guard away) — fixed by me; negative controls on every fix caught
- PHASE-06 · Sonnet (capsule-worker) #1 · red tests (+658 lines, 25 tests) from phase-06-spec.md · cut off by an API billing error 2026-10-31 before code; its test file was swept into SL-013's commit 9518f0a
- PHASE-06 · Sonnet (capsule-worker) #2 · implementation to green, no test changes, stubs checked against staged Gnus 31.1 · green first pass; byte-compile caught a name clash with a cl-defstruct accessor · negative controls: 8 mutations (id re-check, snapshot rule, duplicate rule, pushing gate, never-signal, set delta, moved tracking, group match) each caught; one equivalent mutant replaced by a stronger one. I added a nil Message-ID guard.
- PHASE-09 · pi implement (tests, red, module unread) · 4 new tests, F-3 section removed, fixture binds a second temp acts dir · $0.05 · one test called a non-existent helper (fixed by me) and one used symbol-name on alist entries (fixed by the code run)
- PHASE-09 · pi implement (code) · acts directory setting, read-act-log split, dismissed filter, dismiss as a record, open-line/move refusal + 1 test · $0.03 · green first pass, byte-compile clean · negative controls: 6 mutations (dismiss pre-check, containment, filter, mkdir, open-line check, dismissed-act match) — the last survived; I added a non-dismissed act on the other plan, now caught
- PHASE-06 (VH-1 reopen) · Sonnet (capsule-worker) · red tests VT-4/VT-5, stub reuses an existing summary buffer as Gnus does, real `gnus-update-summary-mark-positions` · red for the right reasons (5 tests); module unread
- PHASE-06 (VH-1 reopen) · pi implement · live-summary switch, label-last format · $0.02, 18 requests · green first pass, byte-compile clean · negative controls: no switch, prefix label, label after newline, plan/line match dropped (survived; test added), plan-only, line-only — each caught
