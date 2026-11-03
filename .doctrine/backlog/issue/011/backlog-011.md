# ISS-011: VH-1: unexplained 'funcall-interactively: Wrong type argument: stringp, nil' before the first open-line

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

## What was seen

SL-012 VH-1 (2026-11-03), operator's live Emacs: `funcall-interactively: Wrong
type argument: stringp, nil` in *Messages* just after "nnimap read 0k" and
before the first successful `malebolge-mail-open-line` message. No backtrace.
A later RET on the same line worked.

## What the message says (evidence, reproduced in `emacs -Q -nw`)

Emacs names the error's context by skipping the innermost backtrace frame and
reporting the next one (eval.c `signal_or_quit`, `Vsignaling_function`).
Measured with four commands driven through the real command loop:

| failing code | message prefix |
|---|---|
| interpreted command calling an interpreted helper that errs | `ctx-helper:` |
| interpreted command erring in its own body | `ctx-interp-top:` |
| compiled command calling a compiled helper (inlined op) | `ctx-comp-nested:` |
| compiled command erring in its own body (inlined op) | `funcall-interactively:` |

`funcall-interactively:` therefore means the string operation failed inside
the body of a byte- or native-compiled interactive command, with no Lisp frame
of its own. `malebolge-mail.el` is loaded from source in the operator's Emacs
(no .elc/.eln anywhere; compile-angel runs on save only), so an error anywhere
under `malebolge-mail-open-line` would be prefixed with one of our function
names or a special form (`let*:`), never `funcall-interactively:`.

## Inference

The error was most likely not raised by malebolge-mail code, but by a compiled
command run around the first open: a Gnus command (RET / SPC in the group or
summary buffer, e.g. `gnus-summary-scroll-up`, `gnus-group-select-group`), an
org or meow command bound in the plan buffer while meow's normal state
shadowed the plan keys (PHASE-08 tuning item), or another package's command.

## To pin it down

Re-run VH-1 with `(setq debug-on-error t)` (or `M-x toggle-debug-on-error`)
and keep the backtrace if it recurs.
