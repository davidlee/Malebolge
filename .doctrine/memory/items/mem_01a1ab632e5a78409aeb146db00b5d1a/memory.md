The `malebolge-room` journal logs start-up and wakes, not turns. When SATAN goes quiet, open `~/.local/state/satan/durable/room/session.sqlite` read-only (`file:...?mode=ro`) and read:

- `entries`: JSON `record`; an assistant `model` message carries `stopReason`, `rawStopReason` and any `toolCall`. A tool call with no following tool result was dropped.
- `tasks`: anything not `terminal`. A `pi.generation` left `waiting` with a running `pi.tool` is a turn still in a tool.
- `submissions`: `queued` rows with `bridge:` request ids are pi replies waiting for the turn to end.

pi-durable runs tools only when `stopReason` is `toolUse`, so a provider that answers `finish_reason: stop` with a tool call ends the turn as `completed`, silently (ISS-013). Tabulate tool calls by model and `stopReason` over all of `entries` first: it separates a provider fault from a code fault in one query.

pi's side is in `~/.local/share/jail.nix/home/agent/.pi/agent/sessions/--workspace-<project>--/*.jsonl`. A model's account of itself is not evidence: SATAN denied holding text its recorded `sections.bridge` contained. Read the stored section.
