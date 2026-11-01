# ISS-010: A bridge turn is indistinguishable from screen work: the payload drops the delivery kind and an unanswered turn is silent

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

Operator report, 2026-11-01, relayed from the pi session that failed: three
occurrences of pi answering a question on its own screen instead of posting the
answer back over the bridge. The first two were corrected by a human turn.

Operator direction, 2026-11-01: this does not need a slice. Work from this item
with the fix sketch below agreed first.

## Mechanism

`injectEffect` (`pi-bridge/shell.ts:332-344`) has `delivery.kind` in scope and
drops it: the injected custom message carries `content: delivery.text` and
`details: {pairing, seq}`. `MessageKind` is `turn | note` (`pi-bridge/wire.ts`,
DEC-069) — the one discrimination pi needs in order to know whether an answer
is owed. pi reads content, so every bridge delivery reaches it as an ordinary
user turn, and it defaults to replying where the turn appears to be.

`PI_BRIDGE_ENVIRONMENT` (`pi-bridge/posture.ts`) gives the tool mechanics
("only bridge_post and the malebolge-bridge command reach it") and the posture
section gives a reporting duty ("Report to SATAN what you did"). Neither states
the routing rule: *an answer to a bridge question goes back over the bridge*.
The reporting duty is satisfiable by a screen report, which is what happened.

Nothing errors on misdelivery: the answer is on the operator's screen, readable,
so the only signal is a human correction a turn later.

## Consequence

The invariant "a reply goes to the origin" has no instrument. That is why this
recurred rather than being corrected once.

## Fix sketch (agreed with the operator, 2026-11-01)

1. **Render the kind.** `injectEffect` prefixes the content with one short
   header line, `turn` vs `note`, and adds `kind` to `details` (`keyOf`
   already reads that record tolerantly, `shell.ts:660`).
2. **State the rule.** A few sentences in `PI_BRIDGE_ENVIRONMENT`, which
   applies in both postures: an answer to a bridge question is posted with
   `bridge_post`, a screen answer is not an answer; when unsure, post anyway —
   duplication is cheap, misdelivery is not.
3. **Instrument it.** On `agent_settled` and not aborted — DEC-090 makes that
   the boundary, not `agent_end` — when a `kind: "turn"` delivery started the
   turn and no post was *accepted* during it, hand pi a note it reads on its
   next turn (`sendMessage` with `triggerTurn: false`; no turn is started and
   SATAN's conversation is not touched). A `malebolge-bridge send`/`tee` in a
   bash command counts as accepted, since both bash paths (`registerBashTool`'s
   `spawnHook`, `registerUserBash`'s `exec`) see the command text; without that
   clause the warning cries wolf on correct behaviour and gets ignored, which
   is not an instrument.
4. **Deploy: nothing to do, and the earlier note here was wrong.** The
   extension is not a hand-kept copy: `~/.pi/agent/extensions/malebolge-bridge`
   is a read-only bind of `~/dev/malebolge/pi-bridge` (clause 3 of DEC-074,
   `flake.nix:91`), and `stat` gives it the same inode as `pi-bridge/shell.ts`
   in this checkout, so a committed fix is what pi loads. The bind's source
   *looks* missing from inside a pi jail because the session's own mount hides
   it. CHR-009 still owns replacing the flake's hand-rolled bridgeOptions.

## Not doing

Auto-mirroring pi's reply onto the bridge. It changes delivery semantics
silently, double-posts every turn pi already routes correctly, and would make
the instrument in (3) unreadable — the mirror would itself count as a post.

## Landed

Shape as built: the watch is not protocol state, so it lives in
`pi-bridge/reply.ts` (`ReplyWatch`, `owing`, `answered`, `unanswered`,
`postsFromBash`) and the shell holds one field. A field on `state.ts` would
have made every turn-injection row of the sec-7 table carry a flag about pi's
conduct, and every existing reducer test with it.

- `pi-bridge/shell.ts`: `contentOf` renders the kind's header; `details` grows
  `kind`; `completeEffect` marks an accepted post; `injectEffect` opens the
  watch; `hintUnanswered` runs at `agent_settled` before the settle is
  dispatched, so the flush cannot overwrite the watch; `noteBashPost` reads
  both bash paths' command text.
- `pi-bridge/notices.ts`: `unansweredText`.
- `pi-bridge/posture.ts`: the routing rule and the duplication preference in
  `PI_BRIDGE_ENVIRONMENT`.
- Tests: `test/pi-bridge-reply.test.ts` (pure), and eight cases in
  `test/pi-bridge-shell.test.ts` — unanswered, answered, refused, bash `send`,
  operator `!` `tee`, aborted, a note, and a run no bridge turn started.

Not yet observed in a live pi session: that takes a fresh pairing, so the
header and the hint have only been seen against the fake pi.

## Done when

- A bridge delivery reaches pi carrying its kind, in content and in `details`.
- `PI_BRIDGE_ENVIRONMENT` states the routing rule and the duplication
  preference.
- A `turn` that settled unrouted leaves pi a note naming it, and a routed turn
  leaves nothing.
- The tests that pin injected content (the delivery cases and VT-5 in
  `test/pi-bridge-shell.test.ts`) reflect the header, and the instrument has
  red-green tests.
- A live pi session shows the header, and the hint on a miss.
