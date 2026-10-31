# RSK-004: Jail-writable plans dir: symlink race on acts.jsonl and dismissed/ (SL-012)

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

SL-012 design sec-4 (DEC-110) binds the plans directory read-write into the
mail agent's jail. Emacs appends to `<plans dir>/acts.jsonl` and renames plans
into `<plans dir>/dismissed/`. A process in the jail can replace either with a
symlink and redirect the append or the rename to any file the operator can
write. Once PHASE-06 logs sender-chosen Message-IDs into acts records, an
append into a shell rc file becomes code execution (the PHASE-05 Opus review
showed a Message-ID that passes `message-id-p` and runs under bash).

PHASE-05 mitigates: `malebolge-mail--append-act` and `malebolge-mail-dismiss`
refuse a symlinked target (`file-symlink-p`). A check-then-act race remains.

Options for the operator/design: keep the act log and `dismissed/` outside the
directory bound into the jail (e.g. a sibling directory the jail cannot see),
or bind the plans directory read-only and give the daemon a separate
write-only drop. Decide at /audit or before PHASE-07 wires the jail.
