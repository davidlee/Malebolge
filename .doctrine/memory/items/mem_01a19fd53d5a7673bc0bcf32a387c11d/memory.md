`gnus-update-summary-mark-positions` computes where the unread/process marks sit by
formatting a dummy line once, with an empty subject and default user-format values.
A `%u` user-format spec placed before the marks (SL-012's `%uM` label) has a different
width on real lines, so `gnus-summary-mark-article` writes marks at the wrong columns and
overwrites label text (seen live as `MO#E` for `MOVE`).

Fix used in SL-012: append the label at the end of the line, before the trailing
newline (`malebolge-mail--staged-line-format`). A fixed-width prefix also works but cuts
long labels. Tests must run the real `gnus-update-summary-mark-positions`, not a stub,
to catch this.
