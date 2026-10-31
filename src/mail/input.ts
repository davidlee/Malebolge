// Tool-input rules shared by the mail tools and the pure plan functions: the
// input error, and what counts as a mail id an agent may pass.

import { isJmapId } from "./source.ts";

/** Bad tool arguments: refused before the port, in a message that never repeats the value. */
export class MailInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailInputError";
  }
}

/**
 * Whether `raw` is a mail id an agent may pass. Not a bare isJmapId call: the Id
 * form allows a leading "-", and screwtape would read such a value as an option
 * (SL-005 design, "Inputs").
 */
export function isMailId(raw: unknown): raw is string {
  return typeof raw === "string" && !raw.startsWith("-") && isJmapId(raw);
}

/** `raw` as a mail id, or a MailInputError naming the tool and parameter. */
export function idOf(tool: string, param: string, raw: unknown): string {
  if (!isMailId(raw)) {
    throw new MailInputError(
      `${tool}: ${param} must be a mail id ([A-Za-z0-9_-], 1 to 255 characters)`,
    );
  }
  return raw;
}
