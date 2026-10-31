// SL-012 PHASE-03: the plan store, the only writer of plan files (design sec-4,
// DEC-110). A write is a link of a temporary file, so an existing plan is never
// replaced, and any failure is a MailSourceError in malebolge's own words.

import { link, mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Plan, planJson } from "./plans.ts";
import { MailSourceError } from "./source.ts";

export interface PlanStore {
  /** Writes `plan` as `<dir>/<plan.id>.json`; never replaces an existing file. */
  write(plan: Plan): Promise<void>;
}

/** A failed system call's errno code, or `unknown` when it carries none. */
function codeOf(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return "unknown";
}

/** The failure a plan write reports: the errno code, never a path or a plan value. */
function storeError(error: unknown): MailSourceError {
  return new MailSourceError("failed", `plan store: ${codeOf(error)}`);
}

/**
 * The plan store over `dir`: the temporary is linked into place so a second
 * write of one id fails with EEXIST, and it is removed on every outcome.
 */
export function planStore(dir: string): PlanStore {
  return {
    async write(plan): Promise<void> {
      const file = join(dir, `${plan.id}.json`);
      const tmp = join(dir, `.${plan.id}.json.tmp`);
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(tmp, planJson(plan), { flag: "wx", mode: 0o600 });
        await link(tmp, file);
      } catch (error) {
        throw storeError(error);
      } finally {
        await unlink(tmp).catch(() => undefined);
      }
    },
  };
}
