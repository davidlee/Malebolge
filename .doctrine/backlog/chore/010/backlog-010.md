# CHR-010: Report Gnus 31.1 bug: gnus-request-set-mark passes gnus-after-set-mark-hook's value to run-hook-with-args

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

## The bug

`gnus-request-set-mark` (`lisp/gnus/gnus-int.el`, Emacs/Gnus 31.1, :580)
runs the hook as

```elisp
(gnus-run-hook-with-args gnus-after-set-mark-hook group action)
```

passing the hook's **value**. `gnus-run-hook-with-args` (`gnus-util.el:920`)
applies `run-hook-with-args`, which needs the hook **symbol**. So any non-nil
value signals `(wrong-type-argument symbolp (FN))` after the backend's STORE
has gone out, aborting the rest of the push and the summary exit. The same
pattern is at `gnus-int.el:588` for `gnus-before-update-mark-hook`.

Fix: quote the hook symbols (`'gnus-after-set-mark-hook`,
`'gnus-before-update-mark-hook`).

## Evidence

SL-012 PHASE-01 live probe, row 4: `.doctrine/slice/012/research/live-probe.md`.
SL-012 works around it with `:after` advice on `gnus-request-set-mark`
(PHASE-06 EN-3).

## To do

Check the bug is still present in Emacs master, then report it with
`M-x report-emacs-bug` (Gnus bugs go to bug-gnu-emacs), with a minimal
recipe: add any function to `gnus-after-set-mark-hook`, tick an article in
an nnimap group, exit with `q`.
