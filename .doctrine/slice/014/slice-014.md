# SATAN shares a room file with pi through the bridge directory

## Context

pi can move bytes to SATAN without passing them through its context:
`malebolge-bridge send|tee` (DEC-075). SATAN has no equivalent. Its only path
to pi is `bridge_post {text}`, so the model retypes the content, which is not
verbatim and costs output tokens, and the body is cut head-and-tail at 32 KiB.

IMP-034 holds the findings. SATAN's bash runs in the room VM, which cannot
reach the bridge directory, so the transfer has to be a daemon-side tool:

```
room VM (SATAN's read/write/bash) --ssh--> daemon (host jail) --rw--> .../durable/room/bridge/
                                                                        | read-only bind (DEC-074)
                                                                        v
                                                                      pi jail
```

Operator, 2026-11-05: option A, the shared directory ("easy and sufficient").
The rejected option B fetched over the socket with the pairing token.

## Scope & Objectives

- A new SATAN tool (working name `bridge_share {path}`) reads a file from the
  room through the conversation's execution environment, byte for byte, and
  writes it under the bridge directory.
- The tool returns the path pi reads the file at, and SATAN sends it with
  `bridge_post`, so the content enters pi's context only if pi reads it.
- The tool returns a sequential, monotonic id, encoded in the path
  `files/<conversation>/<id>` (DEC-123), so no model-supplied text forms a host
  path.
- A per-file size cap, with an explicit refusal above it.
- The daemon empties `files/` at start, so tmpfs does not fill.
- `BRIDGE_ENVIRONMENT` and pi's posture text say the tool exists and that a
  shared file is untrusted data.

## Non-Goals

- Isolating one pi jail from another. Every paired pi can read every shared
  file; the operator accepted this with option A.
- Sharing output that is not already a room file, such as a mail body.
- Changing the DEC-074 deployment contract or the wire caps.
- pi writing into the shared directory; the bind stays read-only.

## Summary

Affected surface: `src/bridge/shared-files.ts` (new), `src/bridge/pairing.ts`,
`src/bridge/extension.ts`, `src/daemon-extensions.ts`,
`src/daemon-start.ts`, `pi-bridge/posture.ts`, `docs/internals.md`.

Assumptions and risks:

- New entries in the bridge directory appear inside a running jail. Confirmed
  with `bwrap` (research.md); not yet run in the real pi jail.

Settled in design: DEC-120 (the tool returns the path; SATAN sends it with
`bridge_post`), DEC-121 (16 MiB per file), DEC-122 (the daemon empties `files/`
at start), DEC-123 (the id comes from `nextSeq` and is in the path).

Done when: in a live pairing attached from Emacs, SATAN shares a room file and
pi reads it with a matching checksum; a file over the cap is refused; `files/`
is empty after a daemon restart.

## Follow-Ups

- Sharing tool output that has no room file (IMP-034, Constraints).
