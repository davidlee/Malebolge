# IMP-034: SATAN cannot hand pi verbatim content: add a file-passing path, the reverse of malebolge-bridge send

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

Operator, 2026-11-05: pi has `malebolge-bridge send|tee` (DEC-075), which moves bytes to SATAN without passing through pi's context. SATAN has no equivalent. Its only path is `bridge_post {text}`, so the model retypes the content (not verbatim, costs output tokens) and the body is cut head-and-tail at 32 KiB. Suggested shape: a tool writes a file pi can read and hands pi the path.

## Findings (read from code and the live system)

Three places are involved, and the source is not where the daemon runs:

```
room VM (SATAN's read/write/bash)   -- ssh, pi-env -->  daemon (host jail)  -- rw --> .../durable/room/bridge/
                                                                                         | ro-bind (DEC-074)
                                                                                         v
                                                                                       pi jail
```

- SATAN's bash runs in the room VM and cannot reach the bridge directory, so a shell command like pi's is not possible. The transfer must be a daemon-side tool that reads the room file through `api.env`, as `src/grep.ts` uses it.
- `/run/user/1000/satan/durable/room/bridge` is already rw for the daemon and ro-bound into pi jails, so a file written there needs no new mount, assuming a directory bind shows new entries (to confirm in a real jail).
- That directory is tmpfs (6.3G) and is bound into every pi jail, so a file for one pairing is readable by other paired pi sessions.

## Options

A. Shared directory: `bridge_share {path}` copies the room file to `bridge/files/<random>` and posts the path to pi. Simple. Needs a size cap and cleanup, and has the cross-jail exposure above.

B. Fetch over the socket: `bridge_share` stages the content in the daemon; pi runs `malebolge-bridge get <id> > file` with its pairing token, a one-shot frame like DEC-075's. No cross-jail exposure and no contract change. Needs chunking above the wire line cap (`BRIDGE_LINE_MAX_BYTES`, about 196 KiB).

## Constraints for either

- The daemon picks the file name; a model-supplied name must never form a host path.
- Content stays untrusted data on pi's side.
- Output of tools with no room file (for example mail bodies) is out of reach unless SATAN writes it to a file first, which is retyping again. Check against RSK-002 (foreign text quarantine) if mail is in scope.

## Decision (2026-11-05)

Operator chose option A, the shared directory. Taken up by SL-014.
