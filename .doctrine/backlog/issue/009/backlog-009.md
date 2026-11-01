# ISS-009: Large messages rejected with opaque client frame refusal

## Observed

The operator reports that sending a large message produces `[status] the client refused that frame`. The triggering size, content, and reproduction steps are not yet known. The refusal prevents the intended message from being submitted.

## Evidence and investigation

`src/attach.ts` emits that generic notice for several frame parsing or validation failures, so the message alone does not establish a size limit or root cause. `malebolge-submit` in `emacs/malebolge.el` erases the draft after sending the frame to the local client, before a daemon acknowledgement; investigate whether a refused large message loses its draft as well. These are source observations, not a reproduction of the reported failure.

Reproduce with representative large and multibyte drafts, locate the rejecting boundary and actual limit or other cause, and establish whether the message reached the daemon. Fix the failure or provide an actionable limit and preserve recoverable draft text on refusal. Verify the user-facing behavior and error reporting.
