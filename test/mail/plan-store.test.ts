// SL-012 PHASE-03: the plan store, the one writer of plan files (design sec-4).
// VT-1 the write's bytes, modes and no-replace rule; VT-3 its failures as
// MailSourceError. Nothing here reads the implementation's shape.

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planStore } from "../../src/mail/plan-store.ts";
import { buildPlan, type Plan, planJson } from "../../src/mail/plans.ts";
import { MailSourceError } from "../../src/mail/source.ts";
import { basicDraft } from "./plan-fixtures.ts";

const PLAN = buildPlan(basicDraft());
const NAME = `${PLAN.id}.json`;

/** A second plan with the same id and different bytes: what a replacing write would put there. */
const OTHER: Plan = { ...PLAN, created_at: "2026-10-30T15:00:00.000Z" };

/** A plan for a later moment: the same conversation, a different id. */
const LATER = buildPlan({ ...basicDraft(), now: new Date("2026-10-31T00:00:00.000Z") });

/** What writing `plan` with a planStore on `dir` rejects with; a resolution is a test failure. */
async function rejection(dir: string, plan: Plan): Promise<MailSourceError> {
  try {
    await planStore(dir).write(plan);
  } catch (error) {
    if (!(error instanceof MailSourceError)) {
      throw error;
    }
    return error;
  }
  throw new Error("planStore.write resolved");
}

/** `path`'s permission bits, without the file type. */
async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

describe("planStore (VT-1)", () => {
  let root: string;
  let dir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "malebolge-plan-store-"));
    dir = join(root, "plans");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("planStore writes <id>.json with planJson's bytes, mode 0o600 and no tmp left", async () => {
    await planStore(dir).write(PLAN);
    const file = join(dir, NAME);
    expect(await readFile(file)).toEqual(Buffer.from(planJson(PLAN), "utf8"));
    expect(await modeOf(file)).toBe(0o600);
    expect(await readdir(dir)).toEqual([NAME]);
  });

  it("planStore creates a missing nested plans directory with mode 0o700", async () => {
    const nested = join(root, "a", "b", "plans");
    await planStore(nested).write(PLAN);
    expect(await modeOf(nested)).toBe(0o700);
    expect(await readdir(nested)).toEqual([NAME]);
  });

  it("planStore never replaces a plan: a second write of the id fails plan store: EEXIST", async () => {
    await planStore(dir).write(PLAN);
    const failure = await rejection(dir, OTHER);
    expect(failure.failure).toBe("failed");
    expect(failure.message).toBe("plan store: EEXIST");
    // The first file is untouched, and the temporary is gone.
    expect(await readFile(join(dir, NAME))).toEqual(Buffer.from(planJson(PLAN), "utf8"));
    expect(await readdir(dir)).toEqual([NAME]);
  });

  it("planStore writes two different ids into the one directory", async () => {
    const store = planStore(dir);
    await store.write(PLAN);
    await store.write(LATER);
    expect(await readdir(dir)).toEqual([PLAN.id, LATER.id].map((id) => `${id}.json`).sort());
    expect(await readFile(join(dir, `${LATER.id}.json`), "utf8")).toBe(planJson(LATER));
  });
});

describe("planStore failures (VT-3)", () => {
  let root: string;
  let dir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "malebolge-plan-store-"));
    dir = join(root, "plans");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("planStore refuses a dir path that is a regular file, as plan store: EEXIST or ENOTDIR", async () => {
    const file = join(root, "not-a-directory");
    await writeFile(file, "");
    const failure = await rejection(file, PLAN);
    expect(failure.failure).toBe("failed");
    expect(["plan store: EEXIST", "plan store: ENOTDIR"]).toContain(failure.message);
  });

  it.skipIf(process.getuid?.() === 0)(
    "planStore refuses a read-only directory as plan store: EACCES and leaves no tmp",
    async () => {
      await mkdir(dir, { mode: 0o700 });
      await chmod(dir, 0o500);
      try {
        const failure = await rejection(dir, PLAN);
        expect(failure.failure).toBe("failed");
        expect(failure.message).toBe("plan store: EACCES");
        expect(await readdir(dir)).toEqual([]);
      } finally {
        await chmod(dir, 0o700);
      }
    },
  );
});
