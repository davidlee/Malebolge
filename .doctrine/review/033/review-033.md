# Review RV-033 — reconciliation of SL-013

Adversarial-review ledger. Structured findings live in the sister
ledger toml; this prose companion carries the reviewer's framing.

## Brief

Conformance audit of SL-013 "Emacs topic management and CLI capability gaps":
seven phases complete, lifecycle at `started ⚠`, design run `dr-01a190ca-bf6c`
locked at revision 112.

Surface audited: the primary checkout at `447188c` on `main`, plus the three
uncommitted edits another session holds in `README.md`, `emacs/malebolge.el` and
`test/malebolge-ert.el` (the `malebolge-compact` respelling `C-c C-m` →
`C-c RET`, which is the same key event). Those edits are not this slice's work
and were read only to keep committed-vs-working-tree claims apart.

### Lines of attack

1. **Do the phase exit criteria hold on evidence that is not the phase's own
   suite?** PHASE-06's queue-projection test once enshrined a defect (an
   operator steer recorded as a follow-up, with a comment rationalising it;
   fixed at `4a74109`). Every PHASE-04/05 projection and admission expectation
   was therefore re-read as a claim, not as evidence, and the daemon's durable
   submission path was read against design sec-input-context, sec-queue-view and
   sec-compatibility.
2. **The two invariants the slice must keep.** (a) A submission's identity is
   the SL013/1 digest over content, normalised mode and three-way context —
   checked by recomputing the TypeScript encoding in Node and comparing it with
   the hard-coded ERT vectors, so the Emacs and TS encoders are proved to agree
   on multibyte text rather than each proving itself. (b) Nothing the client
   selects — topic, toolset, profile — may be claimed to isolate, and ISS-008
   must stay open in every doc the slice touched.
3. **Conformance as a lead, not a verdict.** `doctrine slice conformance 13`
   reports 26 undeclared and 4 undelivered paths. Each was attributed to a
   commit (`git log -1 -- <path>`) before being dispositioned: the slice's own
   footprint, a stray stage, a peer slice's change, or an artefact deliberately
   outside the selector algebra.
4. **The governance half of PHASE-01.** Design sec-room-cwd makes the cwd
   reconciliation in *both* repositories a precondition to implementation. Only
   the Malebolge half is inspectable here; `~/dev/satan` is an empty mount in
   this jail and its `.doctrine` store does not exist.
5. **The design basis.** The handover asks whether the design moved after
   RV-032's review pass. The answer is checked against commit dates for
   `design.md`, `.doctrine/review/032/` and the design run's section review state,
   not against the run's counters.
6. **The gate and the live workflow.** `doctrine check gate` and the project
   gate, then the difference between what a host run proved and what no run
   proved: there is no `emacs` and no daemon in this jail, and every daemon in
   the smoke path is a fake.

### Provenance note

Committed test comments (`test/runner/project-context-probe.test.ts`, `a0efde5`,
SL-026) already cite "RV-033 F-1", but no `.doctrine/review/033` ledger exists
anywhere in this repository's history. This ledger was allocated locally
(`[reservation] reach = "local"`, the jail cannot fetch
`refs/doctrine/reservation/*`), taking the trunk's next free number. If SL-026's
RV-033 ledger ever lands, the two share a number.

## Synthesis

SL-013 delivered what its design describes. The audit read seven phases, the
locked design, the plan's thirteen verification criteria and the code the
criteria name, ran the project gate itself, and recomputed the wire digest in a
second language. Twelve findings, none blocking; three are this slice's own
bookkeeping and three are evidence the environment cannot produce.

The closure story is that the interesting risks were found and fixed *inside* the
slice, by instruments the slice did not control. PHASE-06's Lisp was wrong three
times in ways no reading of the source found — a stub binding captured its
caller's variable, a directory stub named a non-local path, a `execute-kbd-macro`
redisplay moved point out of the draft — and the host's `just ert` found all
three. PHASE-05's entry-kind fix came from the structural suite rather than from
the phase's own tests. And the one defect that survived to the audit's door
(F-11) was found by reading `submitInput` against the design, not by any test:
the phase's own queue-projection test asserted the wrong behaviour with a comment
rationalising it. That is the pattern worth carrying: on this slice, the phase's
own suite was its weakest instrument.

What the audit verified rather than accepted:

- **The submission identity holds across two encoders.** The SL013/1 digest's
  seven ERT vectors were recomputed from the TypeScript encoding in Node and
  match byte for byte, multibyte text included — so `malebolge--digest` and
  `canonicalInput` are proved to agree, rather than each being proved consistent
  with itself.
- **Nothing claims isolation.** README's toolset sentence, the HELP guide, both
  Emacs mode docstrings and the summaries describe what is selected, never what
  is enforced; ISS-008 is named as open where a toolset is described, and nowhere
  else needed to be.
- **The design basis is stable.** The design and its review were last committed
  before the first implementation commit, so RV-032's staleness is the primed
  path-set moving under the implementation, not the design drifting (F-12).
- **The daemon's admission path never trusts a handle.** `statusOf` derives every
  reported status from the durable record, an unreadable record is `unknown`
  rather than an implied outcome, a vanished queue row triggers a status read
  instead of an inferred outcome, and every skipped settlement carries a reason.

Standing risks, in the order they would hurt:

1. **No live-daemon evidence exists (F-8).** The live Emacs-to-room-daemon
   workflow has never been run. ERT and a fake daemon are precisely the two
   instruments that missed PHASE-06's three defects, so the absence is not
   cosmetic: the untested seam is Emacs ⇄ real daemon.
2. **The SATAN half of the cwd reconciliation is a claim in prose (F-1).** Until
   notes.md carries the record ids and revisions, a reader cannot check that the
   peer repository agrees with DEC-022, and the design is explicit that
   governance coherence is a precondition.
3. **q attribution after the cwd change is unverified (F-14).** A room
   conversation that stored one directory now runs in another; a consumer keying
   on cwd may attribute future work differently from its history. Unverified is
   not safe.
4. **`doctrine check gate` cannot run (F-7).** Every gate on this slice was a
   hand-run `just check`. Nothing diverged here, but the audit's own step is
   unrunnable until CHR-001 lands.

Tradeoffs consciously accepted:

- Wake and bridge turns are not driven by the room-cwd tests (F-9). The seam is
  singular and the thread case proves turns reach it; two more slow harness turns
  would test scheduling, not the cwd decision.
- The HELP guide's numbers duplicate the constants they describe (F-10). The
  values agree today and IMP-008 owns the tie; the guide's drift guard already
  covers vocabulary and refusals, which is where drift actually bit.
- The stray stage at 9518f0a stays partly uncorrected (F-5, F-6). The vitest
  artefact is untracked at reconcile; `.codex/config.toml` and
  `test/malebolge-mail-ert.el` keep their committed state, because reverting them
  would discard another writer's newer content. That recovery decision was
  escalated to the operator before this audit and is still theirs.

For a human wanting the shape of the thing: `emacs/malebolge.el` holds the whole
client (attachment state as one plist, the queue in its own buffer, the draft's
header derived from `:eval` state); `src/daemon.ts` holds the operator path
(`operatorInput` → `verifiedInput` → `contextInput` → `submitReported`, with
`serialized` per conversation and `state.revision` shared by queue, admission and
settlement frames); `src/protocol.ts` holds the digest and every wire bound. The
tests that bear on the risky half are `test/daemon.test.ts` (admission, notes,
human origin, queue races) and `test/malebolge-ert.el` (draft gating, resend
identity, header accuracy). To see either in depth, `/walkthrough` on
`src/daemon.ts`'s operator path is the highest-yield tour; `doctrine show SL-013`
and `doctrine design show 13` are the governance view.

## Reconciliation Brief

Every non-aligned, non-tolerated finding, by write surface. F-7, F-10 are
`follow-up` against CHR-001 and IMP-008 and need no write here; F-14, F-8, F-9 are
tolerated; F-11, F-12 are aligned; F-13 is `follow-up` and filed.

### Per-slice (direct edit)

- **F-1 — `notes.md`**: append the SATAN DEC-104/DEC-107 amendment trail (ids,
  the revision or oil each now stands at, date, actor) and the confirmation that
  SATAN CON-005 was left unchanged; if the detail is not recoverable from this
  tree, say so and name who holds it. Do not touch `design.md` for this: the
  Malebolge half (DEC-022) is already amended.
- **F-4 — `design.md` sec-code-impact**: add that the slice centralises the
  durable entry-kind spellings in a new root module `src/entry-kinds.ts`, with
  `src/threads/task.ts` and `src/wake/task.ts` re-exporting the ones they own and
  why (daemon.ts read `POST_KIND` and crossed SL-027's threads allowlist); say in
  the same sentence that no selector covers `.doctrine/knowledge/**`, so the
  decision amendment at `6f561af` is declared rather than missing.
- **F-5 — `notes.md` § PHASE-06 closed**: replace the "26 undeclared paths are
  other slices' artefacts" sentence with the commit-attribution breakdown: the
  slice's own undeclared edits (`src/entry-kinds.ts`, the two re-exports at
  `d339773`; DEC-022 at `6f561af`), the stray stage at `9518f0a` and the paths it
  swept in, one peer change to `test/malebolge-mail-ert.el` (`cdd05a2`, SL-012),
  and `notes.md` plus `research/**` which are deliberately not selectors.
  § Disclosed stays as it is.

### Registry (load-bearing verb; prose is the mirror)

- **F-3 — selector registry**: `doctrine slice selector rm 13
  src/conversations.ts test/conversation-context.test.ts
  test/conversations.test.ts test/daemon-start.test.ts`. This is the change that
  turns conformance's undelivered cell to zero; the mirror is the
  `design.md` sec-code-impact bullet that lists those tests, which should keep
  only the files the slice changed, plus a sentence saying the stored-cwd
  retention needed no edit in `src/conversations.ts`.
- **F-4 — selector registry**: `doctrine slice selector add 13
  src/entry-kinds.ts --intent design-target` (add `src/threads/task.ts` and
  `src/wake/task.ts` too if the re-exports are to be tracked as intentional).
  This is the change that moves `src/entry-kinds.ts` out of the undeclared cell;
  the `design.md` line above is its mirror.

### Repository hygiene (no artefact edit)

- **F-6**: `git rm --cached .vitest/json/output.json` and add `.vitest/` to
  `.gitignore`. No content is lost and no other writer's work is touched.
  `.codex/config.toml` and `test/malebolge-mail-ert.el` stay tracked — see F-5's
  note and notes.md § Disclosed.

No brief item edits `plan.toml`: every `EN-`/`EX-`/`VT-` id and phase id above is
cited, never changed.

### Filed at the audit's harvest (allocation now works locally)

The slice's notes recorded four items as "unfiled, because `doctrine backlog new`
cannot reserve an id in this jail". With `[reservation] reach = "local"` set, they
are filed, and they are what F-14 and F-13 hand off:

- **RSK-005** — q attribution after the room cwd change is unverified (F-14).
- **IMP-031** — bound the Emacs client's tracked submissions, drop an entry on a
  known outcome, surface the limit (F-13).
- **IMP-032** — an empty topic's conversation prompt is a dead end.
- **IMP-033** — ask the daemon which toolsets a topic write may use instead of
  keeping `malebolge--toolsets` in the Lisp.

A fifth, RSK-006, was minted by mistake for F-14 and closed `duplicate` of
RSK-005.

### Ledger correction (read this before trusting the finding numbers)

F-2 is **withdrawn**. The first two raises were issued in one turn and raced on
the per-review lock: both computed the next finding number as F-2, the selector
finding overwrote the q-attribution one, and the q finding's response was then
written against the survivor. The ledger was repaired rather than left odd —
F-3 carries the selector finding with its `design-wrong` disposition, F-14
carries the q-attribution finding with its `tolerated` disposition, and F-2 stays
as a withdrawn duplicate saying so. Nothing was lost beyond a finding number.

A note for the next audit: `doctrine review` is one writer per ledger, and the
lock makes a *concurrent* raise fail — it does not make two raises atomic. Raise
serially.

## Reconciliation Outcome

Ledger confirmed terminal before writing: `findings: 0 of 14`,
`done · await=none`, concluded. No REV was needed — no brief item was
governance/spec truth; the one governance amendment this slice made (DEC-022) was
already landed and inspectable, and the SATAN peer records were amended in their
own repository.

### Direct edits applied

- **F-1** → `notes.md`, new § *SATAN half of the cwd reconciliation — the trail*.
  Records the recovered trail rather than its absence: SATAN DEC-104 and DEC-107
  amended in place by `76ea94f` (David Lee, 2026-11-01 17:11:33 +1100), what each
  now says, that DEC-104's `updated` header was left at 2026-10-20, and that
  CON-005 is unchanged (`updated` 2026-10-19, last commit `ecac297`).
- **F-3** → `slice-013.toml` (load-bearing) plus its `design.md`
  `sec-code-impact` mirror. Four over-declared `design-target` selectors removed
  (`src/conversations.ts`, `test/conversation-context.test.ts`,
  `test/conversations.test.ts`, `test/daemon-start.test.ts`); the design's test
  bullet now names only the files the slice changed, and the stored-cwd sentence
  says the retention needed no edit.
- **F-4** → same two surfaces. `src/entry-kinds.ts`, `src/threads/task.ts` and
  `src/wake/task.ts` added as `design-target` selectors; the design gained the
  entry-kind bullet — the root module, the two peer re-exports, why (`daemon.ts`
  read `POST_KIND` across SL-027's threads allowlist), and the statement that no
  selector covers `.doctrine/knowledge/**`, so the `6f561af` DEC-022 amendment is
  declared rather than missing.
- **F-5** → `notes.md` § *PHASE-06 closed*. The "other slices' artefacts" summary
  replaced with the commit-attribution breakdown: this slice's undeclared edits,
  the `9518f0a` stray stage, the one peer change (`cdd05a2`, SL-012), and the
  artefacts deliberately outside the selector algebra. § *Disclosed* untouched.

### Repository hygiene

- **F-6** → `.vitest/json/output.json` untracked (`git rm --cached`, content
  intact on disk) and `.vitest/` added to `.gitignore`; `git check-ignore` now
  resolves it. `.codex/config.toml` and `test/malebolge-mail-ert.el` stay tracked
  — their newer content is another writer's, and that recovery is still the
  operator's.

### No write needed

- **F-7** follow-up → CHR-001 (`doctrine check gate` names a missing recipe).
- **F-10** follow-up → IMP-008 (HELP's duplicated constants).
- **F-13** follow-up → IMP-031 (bound the client's tracked submissions).
- **F-14** tolerated → RSK-005 (q attribution after the room cwd change).
- **F-8** tolerated → VH-1 unrun: no live Emacs-to-daemon evidence exists, and
  this jail cannot produce it.
- **F-9** tolerated → wake and bridge turns are not driven by the room-cwd tests.
- **F-11** aligned → the steer defect, fixed at `4a74109`.
- **F-12** aligned → RV-032's staleness is the primed path-set, not design drift.
- **F-2** withdrawn → duplicate of F-14, produced by the raise race.

### State after the pass

`doctrine slice conformance 13`: undelivered **0** (was 4), undeclared **23**
(was 26). The residue is exactly what the brief predicted — the `9518f0a` stray
stage's paths, the peer path, DEC-022 (no knowledge selector), and `notes.md` /
`research/**`. No `plan.toml` edit: every `EN-`/`EX-`/`VT-` and phase id is cited,
never changed. Slice lifecycle untouched — `reconcile → done` is `/close`'s
transition, not this pass's.
