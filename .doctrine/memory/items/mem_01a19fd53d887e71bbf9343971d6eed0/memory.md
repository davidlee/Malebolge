When a command is invoked interactively and its compiled body signals, the echo area
reads `funcall-interactively: <error>`. In a command loaded from source (.el, no
.elc/.eln) the error is attributed to the innermost interpreted form or function
(e.g. `let*:` or a named function) instead. So for a package loaded from source, a
`funcall-interactively:` error points at some other, compiled, command.

Observed in `emacs -Q -nw` during SL-012 (ISS-011 triage). Inference, not documented
behaviour: confirm with `toggle-debug-on-error` and a backtrace before relying on it.
