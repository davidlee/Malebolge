# ASM-011: openBinaryReader refuses a FIFO without blocking, in the room and on node

<!-- Knowledge record body — context, detail, links. The structured, queried
     fields live in the sister `record-NNN.toml`; this prose is free-form and is
     never structurally parsed (the storage rule). -->


## Validation, 2026-11-05

Probed ahead of PHASE-02, each open under a timeout, on `NodeExecutionEnv` and on `RemoteExecutionEnv` connected to the packaged daemon (`pi-env` 1.4.0, `bin/pi-env-linux-x64`).

| path | result on both envs |
|---|---|
| FIFO, no writer | `invalid`, "Not a regular file", no hang |
| symlink to `/dev/zero` | `invalid`, "Not a regular file" |
| directory | `is_directory` |
| symlink to a regular file | opens; `info()` gives the target's size |

The Node path opens with `O_NONBLOCK` (`pi-durable/dist/env/node.js:912-913`). The remote `missing` case gave `not_found`.

Limit: the daemon ran on this host, not inside the room VM. The room runs the binary this package deploys, for the room's platform.
