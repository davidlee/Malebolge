In Gnus 31.1 `gnus-request-set-mark` (gnus-int.el:580) calls
`(gnus-run-hook-with-args gnus-after-set-mark-hook group action)` with the
hook's *value*; `run-hook-with-args` needs the symbol. Any function on the hook
signals `wrong-type-argument symbolp` after the STORE has gone out, aborting
the rest of the push and the summary exit (the summary stays open).
`gnus-before-update-mark-hook` (:588) has the same defect.

Use `:after` advice on `gnus-request-set-mark` (args GROUP ACTION) instead, and
make it never signal: an error there aborts the operator's push. Observed live
in SL-012 PHASE-01; upstream report tracked as CHR-010.
