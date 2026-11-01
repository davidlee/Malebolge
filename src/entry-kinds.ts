// The kinds this daemon writes into a durable conversation, in one place. A kind is
// shared vocabulary — a reader in any tier has to recognise the same string — so the
// spellings live in a root module rather than in whichever tier happens to write one
// (SL-027 design §4.1: allowlists, not denylists, decide who may import whom).

/** A thread post's entry kind: SATAN's own speech, placed by `threads/`. */
export const POST_KIND = "satan.post";

/** A wake's entry kind, placed by `wake/`. */
export const WAKE_KIND = "satan.wake";

/**
 * A host-context note's entry kind (SL-013 design sec-input-context): a wake, a post, a
 * bridge turn and the operator's own `pi.user` are all different kinds, and so is this.
 */
export const HOST_CONTEXT_KIND = "malebolge.host-context";
