# Research: Emacs topic management

Producer: orchestrator, both threads locally; no project research agents are
defined. Baseline: `baseline.toml`. Raw notes are in `raw/`.

Legend: ✓ independently checked against the cited source; unmarked is a
research claim requiring checking before it is relied on.

## Thread 1 — governance applicability

- ✓ DEC-017 and DEC-086 define the CLI topic write and model fields.
- ✓ DEC-089 and DEC-091 preserve existing topic choice and require one bounded
  client seam, with an unknown outcome on a timed-out write.
- ✓ DEC-015 reserves the default topic; do not offer it for writes (also
  reflected in `README.md:180`).
- ✓ No project ADRs, specifications, policies, or standards are listed; none
  applies. SL-010 is done, but its accepted decisions still apply.
- ✓ ISS-008 records an open operator-directed audit of whether coding tools
  can execute in the daemon's jail and access mail stores or plans. Its
  assertion about current execution placement is explicitly unverified.

## Thread 2 — code map

- ✓ `emacs/malebolge.el:324` reads topic names; `:355` creates a conversation
  in an existing topic; `:474` sets a model only for an existing topic.
- ✓ `emacs/malebolge.el:276` bounds client calls; `test/malebolge-ert.el:929`
  and `:1137` cover the chooser and model command.
- ✓ `README.md:180` describes topic writes and `README.md:219` describes
  host-only `--here`; the CLI accepts directory, toolset and model together.
- ✓ Room-mode Emacs offers root, an existing conversation, or a new
  conversation in an existing topic (`emacs/malebolge.el:355`, `:456`).
  It does not provide direct latest-by-topic attach, topic creation, directory
  or toolset editing, filtered listing, or a new-conversation cwd override.
- ✓ The topic model setter completes existing topics and catalog models only
  (`emacs/malebolge.el:474`); the shared client bounds listing and write calls
  and reports timeout outcomes as unknown (`emacs/malebolge.el:276`).
- ✓ The command-line entry point prints a compact usage on parse refusal
  (`src/attach-main.ts:18`); its strict parser has no help option
  (`src/attach-invocation.ts:79`). `node src/attach-main.ts --help` was
  observed to fail with an unknown-option error.
- ✓ The room environment passed to session construction (`src/daemon-start.ts:392`,
  `src/session.ts:201`) supplies an observed pi-env connection to the room
  with a per-conversation cwd (`src/daemon-env.ts:150`). Mail constructs its
  own local NodeExecutionEnv in the daemon (`src/daemon-start.ts:180`). This
  is source evidence about those paths, not an exhaustive runtime audit.
- ✓ `src/daemon-env.ts:125` uses the same cwd both for the room execution
  environment and `conversationVars`; `src/conversation-context.ts:68` puts it
  into `SATAN_CWD`. The operator wants an optional host-path picker, so design
  must reconcile host project context with this existing room-cwd contract.
  The referenced `~/db/b spawn` script was not found at that path; its use of
  these variables is not verified.
- Operator reports from SATAN: `~/db/q spawn` records SATAN_CWD in the
  memory origin key, and variable cwd could fragment origin rows; observed
  room PWD and SATAN_CWD were `/home/satan`. Not independently verified here.
  User directs room interactive tool cwd to remain at room home, runner
  excluded, and optional host project context to be mutable. Existing
  `src/conversations.ts:264` applies topic cwd at conversation creation, so
  changing that behavior requires explicit compatibility and decision work.
- ✓ `src/daemon-env.ts:130` derives shell variables from pi-durable's
  conversation-level EnvTarget; `src/session.ts:201` supplies that callback to
  the harness. An attachment-local project value is not currently an input to
  that callback, so routing it into tool calls requires an explicit concurrency
  and lifecycle design. DEC-020 governs the existing shellEnv route.
- Historical candidate, not the locked choice: pi-durable input submissions admit a custom entry and user content;
  queued items preserve both until placement (`~/.local/src/pi/packages/durable/src/harness/inbox.ts:100`).
  User content can contain text blocks (`~/.local/src/pi/packages/ai/src/types.ts:579`).
  A single input carrying note and text is a possible atomic pairing; it has
  not been prototyped and needs a decision on transcript rendering and what
  the model sees. Custom entry kinds require changing human-origin recognition
  (`src/threads/admission.ts:69`); existing rendering derives user text from
  message content (`src/render.ts:272`).
- ✓ Locked design uses separate model-visible writes; these do not have ordinary input ordering: the
  boundary puts selected writes before selected user inputs
  (`~/.local/src/pi/packages/durable/src/harness/inbox.ts:59`). Aborting
  queued inputs does not withdraw queued writes (`inbox.ts:155`), so an
  unpaired note may outlive its input. DEC-069 and ASM-006 validate the basic
  idle bridge-note seam but do not prove per-input ordering.
- ✓ The configured room service launches `jailed-malebolge`
  (`~/flakes/features/satan/malebolge.nix:87`); its launcher sets the room
  profile (`~/dev/satan/flake.nix:274`) and has a read-write Screwtape store
  bind (`~/dev/satan/flake.nix:310`). The live systemd bus was inaccessible.

## Cross-thread findings

- ✓ A topic can be created with its model in a single CLI write, but the Emacs
  model command requires an existing topic. Topic directory and toolset writes
  and latest-by-topic attach have no direct Emacs command.
- ✓ Room directory paths refer to the daemon's profile; host `--here`
  semantics cannot simply be assumed for a room (`README.md:219`).
- ISS-008 may affect what topic/toolset configuration can safely expose or
  imply. Establish the relevant execution and capability boundaries before
  deciding UI behavior; do not present the open audit as resolved.
- ✓ The room profile permits `interactive` and `mail` and defaults to
  `interactive` (`src/toolsets.ts:69`). Topic toolset selection is existing
  CLI functionality, not a new execution boundary; whether exposing it in
  Emacs depends on resolving ISS-008 remains a design question.
- ✓ `--here` refuses the room profile (`README.md:219`), so no room workflow
  should silently equate a host path with a room path.

## Design-input deltas

Provide a discoverable create path with optional model, retain existing field
values when editing, and assess selection/listing gaps alongside topic writes.
Specify handling of profile paths and bounded writes before implementation.
Assess ISS-008 alongside the toolset workflow and identify any dependency on
the separate audit rather than silently treating the topic UI as isolation.
Teach the CLI by examples, including a single topic write that sets a model;
retain accurate coverage for all existing flags even though new Emacs work
focuses on room mode. Decide how to make room paths useful without host-path
completion silently suggesting the wrong namespace.


## Planning refresh — 2026-11-01

The scope and design changed since the original baseline. This refresh records
only evidence needed by the locked design; older design-input questions above
are historical and are not open choices.

### Governance applicability

- ✓ DEC-118 records room-home execution and mutable host context; DEC-022 and
  SATAN DEC-107/104 still need formal reconciliation before implementation.
  SATAN CON-005 governs profile isolation; ISS-008 remains open. See the locked
  design's room-cwd section. No cwd governance record was changed by locking.
- ✓ RV-032 has 28 verified design findings and one withdrawn; all severe routes
  are `review`, so there are no demonstrate/probe/control findings to transcribe
  into phase criteria. Review verification is not runtime proof.

### Code map and hotspot refresh

- ✓ `src/daemon-env.ts:126` derives execution cwd from the agent or default;
  `src/conversation-context.ts:68` sets SATAN_CWD, and `src/cwd.ts:6` renders
  agent cwd in the prompt. Room home changes must cover all three surfaces.
- ✓ `src/protocol.ts:406` accepts input content and optional requestId;
  `src/attach.ts:40` has a strict frame allowlist; `src/render.ts:409` dispatches
  event types without a fallback. Mixed-version negotiation must gate new frames.
- ✓ Installed `node_modules/@earendil-works/pi-durable/dist/harness/inbox.js:35`
  puts queued writes before selected inputs and withdraws queued inputs without
  withdrawing writes. `dist/harness/submissions.js:145` deduplicates request ids;
  the returned handle's `status()` reads the actual record, including unanswered.
- ✓ `dist/harness/view.js:85` describes an atomic initial watch and serialized
  updates; `dist/harness/view.d.ts:6` says absent documents are absent. Queue
  projection and recovery remain implementation/test obligations, not evidence.
- ✓ `emacs/malebolge.el:105` shares a static header and `:505` clears the draft
  after writing the frame. The locked design replaces those mechanics with
  negotiated, acknowledged submission and recovery.
- ✓ Design code-impact paths and tests were checked on disk on 2026-11-01;
  selectors include them. The additional `src/attach*.ts` scope selector
  overlaps three explicit design-target paths and is advisory redundancy only.

### Planning implications

Preserve the accepted weak ordering for context notes; plan governance
reconciliation as an entry condition before room-cwd implementation. Stage
mixed-version negotiation before using new frames, then test the real harness,
queue/withdrawal recovery and Emacs transport as a whole. No research claim
above constitutes a live daemon, activation or end-to-end verification.

### Plan baseline refresh

The plan added after the preceding refresh follows the verified hotspot map and
places cross-repository cwd reconciliation before room-environment work. Its
phase criteria require real-harness, mixed-version and Emacs recovery evidence;
those tests have not yet been implemented or run.
