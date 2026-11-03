The design's room-only execution cwd rule (`SATAN_CWD` and room daemon tools start
at configured room home regardless of a conversation's stored cwd) required a
reconciliation in both repositories. RV-033 F-1 found only the Malebolge half
evidenced; the SATAN half was recovered during SL-013's reconcile and is recorded
in `.doctrine/slice/013/notes.md` § *SATAN half of the cwd reconciliation — the
trail*.

Peer-repository facts:

- One commit does the whole peer half: SATAN `76ea94f` "docs(sl-013): reconcile
  room cwd decisions" (David Lee, 2026-11-01 17:11:33 +1100). It touches exactly
  `DEC-104` and `DEC-107`.
- `DEC-104` (model as a creation-time default) gained the room-only clause in
  `choice`/`consequences` and an amended `decided_by`, but its `updated` header
  still reads 2026-10-20 — the amendment date lives in the commit, not the
  record. Do not read a stale `updated` as "not amended".
- `DEC-107` was retitled in place from "a client-supplied cwd is an opaque string
  passed to pi unchanged" to "client cwd remains opaque metadata; room tools
  start at room home", `updated = 2026-11-01`, status still `accepted`.
- `CON-005` (execution profiles; confinement is the jail's) is unchanged:
  `updated` 2026-10-19, last commit `ecac297`, before the amendment.
- No REV on either side: knowledge records are amended by direct edit.

Reachability: `~/dev/satan` here is a mount of the operator's checkout, and the
malebolge jail does not bind the satan repo by default (`flake.nix`
`workspaceDeps` is the knob). From a jailed session an empty or absent
`/home/david/dev/satan` is a mount gap, not evidence that the peer half was never
done — ask the operator for the path rather than concluding the trail is missing.