// ISS-010: the answer a bridge `turn` is owed. Protocol state is state.ts's;
// this is the smaller fact inside one pi run — a turn arrived that wants an
// answer, and whether one was accepted before the run settled. Everything here
// is pure so the shell only holds the field.
//
// Not every post reaches pi's context, and not every one the shell can see: a
// `malebolge-bridge send` in bash posts without the shell watching it resolve,
// so `postsFromBash` reads the command text instead. That is a heuristic, and
// it errs toward silence: a command that merely mentions the verb reads as a
// post, which withholds a hint rather than raising a false one.
import type { MessageKind } from "./wire.ts";

/** What one run owes: whether a bridge turn started it, and whether an answer was accepted since. */
export interface ReplyWatch {
  readonly owed: boolean;
  readonly posted: boolean;
}

/** A run nothing is owed for: no bridge turn started it (or its answer arrived). */
export const NOTHING_OWED: ReplyWatch = { owed: false, posted: false };

/** The watch an injection opens: a `turn` is owed an answer until its run settles, a note is not (DEC-069). */
export const owing = (kind: MessageKind): ReplyWatch =>
  kind === "turn" ? { owed: true, posted: false } : NOTHING_OWED;

/** An answer the daemon accepted: recorded whether or not a turn was owed one. */
export const answered = (watch: ReplyWatch): ReplyWatch => ({ ...watch, posted: true });

/**
 * Whether a settled run leaves a bridge turn unanswered. An aborted run owes
 * nothing: DEC-090 flushes it as a note, so no answer was wanted.
 */
export const unanswered = (watch: ReplyWatch, aborted: boolean): boolean =>
  watch.owed && !watch.posted && !aborted;

/** Whether a shell command line posts over the bridge: `malebolge-bridge send` or `tee`. */
export const postsFromBash = (command: string): boolean =>
  /\bmalebolge-bridge\b[^|;&\n]*\b(?:send|tee)\b/u.test(command);
