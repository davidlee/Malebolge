Symptom, verbatim:

    Error: reach=auto: reservation remote origin unreachable and local fallback
    declined. Set [reservation] allow-local-fallback=true or
    DOCTRINE_RESERVATION_FALLBACK=1 to allocate locally.
    Caused by: git command failed: fetch origin
    +refs/doctrine/reservation/*:refs/doctrine/reservation/*: fatal: cannot exec
    '/nix/store/1v69j5xi16adng2x0zyf9zy4nyrczzsh-git-ssh-disabled': No such file or
    directory

The jail sets `GIT_SSH_COMMAND` to a `git-ssh-disabled` wrapper that is not in the
jail's /nix/store closure, so `git fetch` of the reservation refs cannot run, and
the default `[reservation] reach` refuses to fall back. `doctrine backlog new`,
`doctrine review new` and any other id-allocating verb are blocked by it — this is
why SL-013's notes carry an "Open (recorded, not filed)" list instead of backlog
items.

Fixed in `.doctrine/doctrine.toml` (the project's own config, not an env var):

    [reservation]
    allow-local-fallback = true
    reach = "local"

With that, allocation reads this checkout's own counter: `refs/doctrine/reservation-local/*`
plus the entity directories. Two consequences worth knowing:

- **Ids are checkout-local.** The counter cannot see ids another clone has minted
  and not pushed. Before allocating in a jail, check whether the number you are
  about to take is already cited somewhere: `grep -rn "RV-0NN" test/ .doctrine/`.
  RV-033 was minted here while committed test comments already cited "RV-033 F-1"
  (SL-026, a0efde5) from a ledger that exists in no branch of this repository.
- **It is a config change, not a flag.** The env var
  `DOCTRINE_RESERVATION_FALLBACK=1` does the same thing for one shell, but a
  project that audits in a jail wants the config line.
