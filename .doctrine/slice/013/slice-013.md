# Emacs topic management and CLI capability gaps

## Context

Creating a topic and setting its model currently requires CLI topic writes.
The Emacs model command requires a topic that already exists, so it cannot
complete that workflow. The attach CLI also exposes topic directory and
toolset management that has no corresponding Emacs command.

## Scope & Objectives

- Survey room-mode attach capabilities against Emacs and close meaningful
  gaps, including topic creation with its model in one workflow and setting
  or clearing topic model and toolset.
- Cover room-mode topic and conversation workflows with topic-first and then
  conversation completion, compatible with Vertico and Marginalia. Provide
  create, open latest, choose or create a conversation, and focused settings
  edits; make list truncation visible.
- Optional host project context uses a host path picker and is changeable,
  rather than immutably bound to a topic or conversation. Room conversation
  tools should use the room home as cwd, including existing conversations and
  room-daemon wake, thread and bridge turns; stored cwd values remain inspectable. Task runner environments remain
  separate. Reconcile this with the current `--cwd` contract and SATAN_CWD
  attribution before changing behavior.
- Show host context in the draft, default it from the originating Emacs buffer
  when suitable, and allow changing or clearing it. Send model-visible context notes when the selected context changes, with
  occasional refreshes after uncertainty. Buffer changes alone send nothing;
  separate queued notes may precede other inputs or survive cancellation.
  Wakes do not create notes.
- Use operator steering by default, bind C-c C-f to follow-up, and expose
  queued-message feedback;
  preserve separate bridge and thread delivery policy; negotiate new client
  capabilities and preserve drafts across rejected or ambiguous admission. See IDE-001 and DEC-036.
- Add `--help` to the attach CLI as a practical guide to its use cases.
- Make commands discoverable and preserve existing topic fields when editing.
- Support the existing daemon validation, bounded client calls and error
  reporting. Update user documentation and exercise the workflows.
- Consider ISS-008 when exposing topic toolsets and directory choices: do not
  imply that a topic, toolset, or daemon profile establishes isolation. Assess
  whether the proposed UI can enable or obscure the access path under audit.

Affected surfaces: `emacs/malebolge.el`, attach and daemon protocol, room
environment and conversation handling, their tests, and user documentation.
Determine per-turn transport, queue persistence and compatibility during design.

## Non-Goals

- Changing models of existing conversations, or adding agent-facing topic
  administration.
- Expanding the daemon's topic data model without a separately established need.
- Host-mode feature work; focus on the room daemon for now.
- Human-readable conversation labels (IDE-011).
- Pagination beyond the existing 50-item limit and exact topic counts.

## Risks and verification

Editing an existing topic must not silently clear other fields; cancellation,
invalid values, timeouts, and daemon refusals need understandable outcomes.
ISS-008's question of where coding tools execute and what they can access is
unverified; this slice must not claim that the mail quarantine is enforced by
the daemon jail or infer an audit result from a UI selection.
Verify create, edit, clear, and preservation behavior with focused tests, then
validate the interactive workflow against a running daemon where available.

## Summary

Bring topic management and other meaningful attach CLI capabilities into
Emacs, with topic creation and model selection as the motivating workflow.

## Follow-Ups
