# pi run 4881396eaef33ab4ce2fafa94ee0e44e · 13717 records

I'll start by reading the draft documents and locating relevant source.

… 71 entries elided
  ↳ daemon-env.ts:136:   const conversation = await contextOf(target.read, target.conversationId);

## Result
## Verified baseline (installed pi‑durable is `node_modules/@earendil-works/pi-durable/dist`, not the cited `~/.local/src/pi` tree)

- `InboxItem` carries `content` and optional `entry` (`inbox.d.ts:12-15`); `appendInput` writes one entry with the input's own kind/data **and** `model: [userMessage]` (`inbox.js:73-77`) — so atomic note+text pairing is genuinely feasible. ✓
- Busy default mode is `followUp` (`submissions.js:195`), and modes default to `one-at-a-time` (`agent.js:54-55`). Steer placement happens only at a `postTools` boundary (`inbox.d.ts:44-52`, `inbox.js:42-46`).
- Custom entry kinds are allowed if non-empty and not `pi.`-prefixed (`submissions.js:131-135`).
- Today's input frame is `{type,content:string,requestId?}` only (`src/protocol.ts:29,418-426`); Emacs sends no `requestId` (`emacs/malebolge.el:515`) and the daemon sends no ack for an input (`src/daemon.ts:80-87`).

## Severity-ranked findings

**F1 — High, verified: a custom human kind silently corrupts thread origins.** `originOf` (`src/threads/admission.ts:66-84`) recognises only `UserEntry`/`ResetEntry`, wake, bridge, post. `callerOrigin` (`:86-106`) walks *older* entries, so the first custom-kind operator input yields a stale origin — possibly a bridge/wake origin — or `Refusal("no input entry")` (`:105`). Design (design.md:26, :36) says only "update origin recognition"; it must state that a custom human input is origin-equivalent to `UserEntry` for family caps (`admission.ts:24-28`) and reaping, and add a test where the custom input is the conversation's *only* input. Otherwise a human steer can make a later post carry a reaped/foreign origin.

**F2 — High, verified: the inbox projection does not exist at any layer yet, and its consistency story is unspecified.** `src` never reads `InboxDoc` (repo-wide grep: only `.doctrine` references; `src/render.ts:394-405` silences `inbox_update` and `submission`). The snapshot's inbox is IDs+modes only (`events.d.ts:9-12,60,113-114`). So queued *text* needs a new daemon frame, a byte/item cap, and a revision or placement-tombstone rule; design.md:36 asks for "a consistent observation" without proposing either. Feasibility is fine (§basis above), but "safe projection" needs: read `InboxDoc`, prefer `entry.data` for exact draft, and treat `submission` records as authoritative for removals or a stale doc read can resurrect a placed row.

**F3 — High, verified: "last confirmed placed context" has no atomic home.** `submitInput` builds a draft and calls `conversation.submit` (`src/daemon.ts:80-87`) — one pi-durable commit with no tx seam for a daemon-side marker. Any read-then-submit marker is racy: two clients (Emacs + terminal, or two Emacs frames) can read the same predecessor and both *omit* their notes, leaving the model on the wrong implied path. design.md:33-35 requires exactly that omission not happen, but the named rule only works with a conversation-global marker, which doesn't exist. Cheapest correct fix: derive the predecessor by scanning the newest input entry's own recorded context, and if the submitter's previous write is not provably that entry, always include the note (design already accepts redundancy). This is the main hole.

**F4 — Medium-High, verified: submission outcome is unobservable, which undermines dedup and retry.** Emacs prints "sent N characters" unconditionally (`malebolge.el:511-517`); no `requestId`, no ack, no `submission` handling. So (a) idempotent retry is impossible, (b) a reconnect/duplicate single write can duplicate a whole steer *with its note*, and (c) design.md:36's "last confirmed placed" has nothing to confirm against. Add client-generated `requestId` per draft (protocol.ts:424-426 already passes it through) plus status display, and treat unknown outcome as "include the note next time".

**F5 — Medium, verified/inference: marker invalidation is asserted, not designed.** Design (design.md:34,37) says a reset or compaction reintroduces context, but no protocol exposes the active range or head, and `entry_appended`/`submission` are silenced (`render.ts:398-404`). Deriving from each input entry's own `data` (as in F3) makes both reconnect and reset cases self-healing and removes the "authoritative marker" class of bugs; caching a marker client-side does not.

**F6 — Medium, verified: "steer" is narrower than the design implies, so the UI may over-promise.** Steers land only at a `postTools` boundary and only one at a time by default (`inbox.js:42-46`, `agent.js:54`). A steer during a tool-free run behaves like a follow-up, and a burst leaves all but the first queued. The inbox UI therefore must show *mode* and *why it is still queued* (mode: one-at-a-time), or "operator prefers steering" reads as an interrupt that cannot happen. Steer also cannot affect the tool call already executing.

**F7 — Medium, inference: host-path note contradicts the room namespace.** Room tools run at room `home` (`src/daemon-env.ts:130-160`), and in-band project context is derived from that cwd (`:139`); `--here` refuses the room profile precisely because host and room paths differ (`README.md:219`). A model-visible note naming a host path the sandbox may not contain can read as a usable cwd. Require the note to name its namespace explicitly ("host project context; not the sandbox path") and keep it clearly data.

**F8 — Low-Medium, verified: render patching is one consumer among several.** `render.ts:283-288` derives `You:` text from message content; the note in message content is also the text any other message-text reader sees (search/transcript paths — inference, not checked). Design.md:36 patches "the renderer"; it should instead require a test that the stored user message equals the operator draft byte-for-byte, and enumerate every reader of `message.content` that must not display the envelope.

**F9 — Low, verified + inference: boundary validation is unnamed.** `checkInputEntry` accepts `malebolge.*` kinds (`submissions.js:131-135`), good. But `src/protocol.ts:418-426` only accepts a string plus `optionalString`; the new three-way context needs explicit `null | string | absent` parsing, a byte cap, control-character refusal, and a documented Emacs `json-serialize` convention for omitting versus clearing (plist `nil` → JSON `null` — inference, untested here).

**F10 — Low, verified: two visually identical path pickers.** `malebolge--attach-arguments` passes no cwd (`malebolge.el:266-271`), and topic cwd is `requested ?? topic.cwd ?? default` at creation (`src/conversations.ts:258-264`). The CLI `--dir` (room space) and the new host context (host space) will look the same to an operator; the design must label them distinctly and state the host value never feeds `topicCwd` or `conversationEnv`.

## Not verifiable in this pass

`~/.local/src/pi` does not exist (pi-durable checked via `node_modules` dist, so research's `inbox.ts:59/100/155` citations are unconfirmed line-for-line); `~/flakes/features/satan/malebolge.nix`, `~/dev/satan/flake.nix`, and `~/db/*` were not read, so the community/profile claims in research.md (§Thread 2, last three bullets) remain unverified. I also did not re-check research's `src/daemon-start.ts:392` / `src/session.ts:201` line references. ISS-008 is untouched, as the design requires.
