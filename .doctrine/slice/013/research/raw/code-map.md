# Code map

`src/attach-invocation.ts` represents the CLI's topic writes, attach targets,
and `--here` resolution; `README.md:125` describes selection and `README.md:180`
describes topic management. `emacs/malebolge.el:324` parses topic names;
`emacs/malebolge.el:355` creates a conversation only in an existing topic;
`emacs/malebolge.el:474` sets or clears the model of an existing topic.
`emacs/malebolge.el:276` is the bounded client seam. Tests for the chooser
and model writes are in `test/malebolge-ert.el:929` and :1137.
