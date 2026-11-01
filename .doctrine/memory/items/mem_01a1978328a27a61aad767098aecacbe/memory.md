Inside a pi jail, `/workspace/<project>` is a bind of the host checkout (`/home/david/dev/malebolge` → `/workspace/malebolge`), and the extension pi loads is a second bind of the *same tree*: `/home/david/dev/malebolge/pi-bridge` → `/home/david/.pi/agent/extensions/malebolge-bridge`, read-only (flake.nix clause 3 of DEC-074, via `try-ro-bind`).

Consequences, all verified 2026-11-01 (ISS-010):

- Editing `pi-bridge/` is live for pi. There is no copy to refresh and no deploy verb; `cp -a pi-bridge/. ~/.pi/agent/extensions/malebolge-bridge/` fails with "are the same file", because it is the same inode (`stat -c '%d %i'`, and `/proc/self/mountinfo` line for the extension path).
- The bind *source* looks absent from inside the jail: `~/dev/malebolge` lists empty and `git -C ~/dev/malebolge` says "not a git repository", because the session's own bind hides it. Do not conclude the flake clause is dead from that — check `stat` inode equality or mountinfo instead.
- `diff -r pi-bridge ~/.pi/agent/extensions/malebolge-bridge` is trivially empty; it cannot detect drift, so it is not a deployment check.

Historical note: an earlier session (2026-11-01, in ISS-010's first draft) reasoned from the empty `~/dev/malebolge` and the byte-identical files that a hand-kept copy existed and needed a `just bridge-deploy`; that was wrong and the recipe was dropped. CHR-009 still owns replacing the flake's hand-rolled bridgeOptions.