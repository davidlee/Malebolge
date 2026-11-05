Thread 1 — governance applicability

## Binding constraints

- **DEC-029(2)(6)** — the tool must join the `bridge` extension inside room `interactive`'s ordered list (`src/bridge/extension.ts:88-90`). The list is re-derived from code at every startup, so existing conversations gain it at the next restart and startup logs each changed list; no stored toolset is rewritten (DEC-101 reconciles only retired names).
- **DEC-100** — `bridge_post` "is always installed in room interactive conversations and refuses when unbridged (`not a bridged conversation`)", and the host profile never installs bridge. The new tool inherits both: always installed, refusal (not absence) when the pairing is absent or ended; a host daemon must not carry it.
- **DEC-025** — the toolset name is fixed at creation, its contents follow the code. The tool cannot be gated on "conversation was created after SL-014" or on a new topic/toolset.
- **DEC-065 + DEC-073 (consequences)** — authority is the pairing document (token hash), and "the daemon trusts nothing the client says: budget and framing and caps are daemon-side". The tool must resolve the target from the conversation's `pairingDoc` (`src/bridge/pairing.ts:75-101`), never from an argument; caps and refusals are daemon constants.
- **DEC-064 + `src/config.ts:212,226-229`** — every daemon host path is checked to sit in a `bridge/` directory inside the one named room (`inProfileDir`). The files directory must derive from that checked socket path, so no path text can name a host location; the tool's own `{path}` argument is a *room* path only.
- **DEC-074 clause (1)** — the contract's shape is "the directory …/durable/room/bridge, created before a pi jail starts, ro-bound into pi jails". Writing under a subdirectory needs no new bind, but the contract enumerates the directory; a new subtree and its lifetime are contract text, not implementation detail.
- **DEC-064 (consequences) / DEC-065 (rationale)** — "modes only stop other uids; every jail is the same uid", and "the mount is the real boundary". Cross-jail readability of a shared file is therefore irreducible property of this design; the tool must not imply per-pairing confidentiality.
- **DEC-069 + DEC-066** — telling pi is one outbox entry with `kind` `turn` or `note` (`src/bridge/pairing.ts:32,157`), capped by `BRIDGE_OUTBOX_CAP` 32 and refusable `outbox full, pi is not draining`. A note starts no pi turn; a turn does and spends no SATAN budget (DEC-070 counts pi-started SATAN turns only). The tool must choose and say which.
- **DEC-090** — pi is handed nothing while it runs; the path message is buffered and flushed at `agent_settled`. The tool's result text and description must not claim pi has the file.
- **DEC-073 (caps) + `pi-bridge/wire.ts:9,12`** — `BRIDGE_BODY_MAX_BYTES` 32 KiB / `BRIDGE_LINE_MAX_BYTES` bound message bodies, not files. Any file-size cap is the daemon's own constant with an explicit refusal; it cannot be borrowed from the wire caps.
- **Slice objectives** (`.doctrine/state/slice/014/slice-014.md:30-35`) — daemon-chosen name, per-file cap with explicit refusal, a cleanup trigger, and `BRIDGE_ENVIRONMENT`/posture text updated. The cleanup trigger is explicitly undecided and has no governing record.

## Checked, not applicable

- **DEC-067** (pi→SATAN `post` framing, escaping, caps, `requestId`) — this tool's message travels SATAN→pi through the outbox; the reverse direction's framing rules do not bind it.
- **DEC-107 / DEC-102** (bridge framing covers inherited history) — governs `<bridge>` bodies in SATAN's prompt; the shared path is SATAN→pi, and it is not a `<bridge>` body.
- **DEC-075** — the one-shot `post-once` frame is pi's own path to SATAN; this tool is daemon-side and needs no one-shot frame or token.
- **DEC-007 / DEC-064's first-line table** — option A adds no wire frame and no verb, so the listener vocabulary is unchanged.
- **DEC-061 / RSK-002** — both are scoped to mail text entering SATAN's context (headers, `mail-data`, quarantine ranges). This tool moves room text *out* to pi; it opens no foreign read into SATAN. Caveat, not dismissed: content SATAN writes to the file could be mail-derived, and no control governs a room-file channel out.
- **DEC-055** — the nearest precedent for "configured path, explicit denial over silent absence", but its scope is the bookmark directory; it binds nothing here (the bridge directory already has a checked derivation, above).

## Revision candidates

- **DEC-098** (`record-098.toml:9` choice + amendment) — "what crosses: bridge_post, and from pi also the malebolge-bridge command" becomes false: a file path now crosses SATAN→pi.
- **`src/bridge/extension.ts:39`** — `BRIDGE_ENVIRONMENT`'s "Your replies here do not reach pi; only bridge_post does" is stale once a second tool delivers to pi (and false if the tool appends to the outbox itself rather than only via `bridge_post`).
- **`docs/internals.md:383`** — "reachable only through `bridge_post`" is stale; and `:384` ("bodies cut head-and-tail at 32 KiB on both sides") is silent on a file path that is not a body.
- **`pi-bridge/posture.ts:24`** — "Only bridge_post and the malebolge-bridge command reach it" must gain the tool plus the untrusted-data rule for a shared file (slice objective). **CHR-008** (open) owns authoring these posture texts, so the change competes with it.
- **DEC-065** (`record-065.toml:17`) — rationale "the mount is the real boundary" now overstates: the mount is a boundary for the socket, not for files in a directory every pi jail reads.
- **DEC-074 clause (1)** — the contract names the directory only; a `bridge/files/` subtree, its lifetime and its cleanup duty are unstated. **CHR-009** owns the flake side that implements these clauses.
- **DEC-029** — if the tool's presence is meant to be discoverable in the toolset description, the catalog text at `docs/internals.md:73-79` and DEC-029(2)'s interactive list wording follow the code, not a new record.

Not found: any record for a shared-file size cap, for the cleanup trigger, or for pi-side "shared file is untrusted data" framing (only the opposite direction, `BRIDGE_UNTRUSTED`). IMP-034 remains `started`; nothing records the operator's decision text beyond `.doctrine/state/slice/014/slice-014.md`.
