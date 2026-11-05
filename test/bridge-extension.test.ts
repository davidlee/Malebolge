// SL-009 PHASE-06 VT-1: bridge_post through the model's own tool call, on a
// conversation paired, at the cap, ended, plain, or with an over-long text.
// SL-014 PHASE-02 VT-1: bridge_share copies a room file for pi, or refuses.
// Written red first against
// .doctrine/state/slice/009/briefs/phase-06-contract.md and
// .doctrine/slice/014/phases/phase-02.md.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolResultEntry, type ToolDiagnostic, type TypedEntry } from "@earendil-works/pi-durable";
import { type BinaryReader, err, FileError, ok, type Result } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, it, onTestFinished } from "vitest";
import { BRIDGE_BODY_MAX_BYTES, capHeadTail, type Posture } from "../pi-bridge/wire.ts";
import { BRIDGE_SHARE_MAX_BYTES, bridgeExtension } from "../src/bridge/extension.ts";
import {
  appendOutbox,
  BRIDGE_OUTBOX_CAP,
  endPairing,
  openPairing,
  type OutboxEntry,
  pairingDoc,
  pairingSnapshot,
} from "../src/bridge/pairing.ts";
import { sharedFilePath } from "../src/bridge/shared-files.ts";
import { context } from "../src/context.ts";
import type { SessionOptions } from "../src/session.ts";
import { selectionOf } from "../src/toolsets.ts";
import { tempDir } from "./fixtures.ts";
import {
  callThenAnswer,
  closing,
  openTestHarness,
  type TestHarness,
  textOf,
  toolResults,
} from "./harness-fixture.ts";

/** One tool call's result as the model saw it. */
interface ToolRun {
  text: string;
  isError: boolean;
}

/**
 * A harness whose root runs the bridge toolset, and the two directories a share
 * needs: `files`, where the tool writes, and `room`, where the model's own files are.
 */
interface BridgeFixture {
  test: TestHarness;
  files: string;
  room: string;
}

/** A fresh `files` and `room`, absolute, below one temp directory removed when the test ends. */
async function shareDirs(): Promise<{ files: string; room: string }> {
  const { dir, cleanup } = await tempDir();
  onTestFinished(cleanup);
  const room = join(dir, "room");
  await mkdir(room, { recursive: true });
  return { files: join(dir, "files"), room };
}

/**
 * A harness whose root runs the bridge toolset, so the model can call
 * `bridge_post`; no pairing is opened.
 */
async function bridgeToolset(env?: SessionOptions["env"]): Promise<BridgeFixture> {
  const { files, room } = await shareDirs();
  const test = await openTestHarness([bridgeExtension(files)], undefined, env);
  closing(test.harness);
  await test.root.configure({ extensions: selectionOf(["bridge"]) }, context);
  return { test, files, room };
}

interface PairingOptions {
  posture?: Posture;
  /** Unacked messages to open the outbox with: seqs 1..entries. */
  entries?: number;
  ended?: boolean;
}

/** The bridge toolset, with a pairing opened on the root as `options` asks. */
async function openPaired(
  options: PairingOptions = {},
  env?: SessionOptions["env"],
): Promise<BridgeFixture> {
  const fixture = await bridgeToolset(env);
  const { test } = fixture;
  await test.harness.commit(async (tx) => {
    const doc = await pairingDoc(tx, test.root.id);
    openPairing(doc, options.posture ?? "delegate", "proj", "root-token");
    for (let i = 0; i < (options.entries ?? 0); i++) {
      appendOutbox(doc, "note", `queued ${String(i + 1)}`);
    }
    if (options.ended === true) {
      endPairing(doc);
    }
  }, context);
  return fixture;
}

/** One model turn on the root calling `tool` with `args`: the result the model read. */
async function callFromModel(
  test: TestHarness,
  tool: string,
  args: Record<string, string>,
): Promise<ToolRun> {
  test.faux.setResponses(callThenAnswer(tool, args, "done"));
  const settled = await (await test.root.submit({ type: "input", content: "go" }, context)).wait(
    context,
  );
  expect(settled.status).toBe("done");
  const result = (await toolResults(test.harness, test.root)).at(-1);
  if (result === undefined) {
    throw new Error("the turn made no tool call");
  }
  return { text: textOf(result), isError: result.isError };
}

/** One model turn on the root calling `bridge_post` with `text`: the result it read. */
async function postFromModel(test: TestHarness, text: string): Promise<ToolRun> {
  return callFromModel(test, "bridge_post", { text });
}

/** One model turn on the root calling `bridge_share` with `path`: the result it read. */
async function shareFromModel(test: TestHarness, path: string): Promise<ToolRun> {
  return callFromModel(test, "bridge_share", { path });
}

/** The root's outbox, read without a commit. */
const outboxOf = async (test: TestHarness): Promise<readonly OutboxEntry[]> =>
  (await pairingSnapshot(test.harness, test.root.id))?.outbox ?? [];

describe("bridge_post (VT-1)", () => {
  it("answers sent #1, then sent #2, storing each turn without echoing its text", async () => {
    const { test } = await openPaired();
    const first = await postFromModel(test, "the first message for pi");
    expect(first).toEqual({ text: "sent #1", isError: false });
    const second = await postFromModel(test, "the second message for pi");
    expect(second).toEqual({ text: "sent #2, 1 earlier unread", isError: false });
    expect(first.text).not.toContain("the first message for pi");
    expect(second.text).not.toContain("the second message for pi");
    expect(await outboxOf(test)).toEqual([
      { seq: 1, kind: "turn", text: "the first message for pi" },
      { seq: 2, kind: "turn", text: "the second message for pi" },
    ]);
  });

  it("VT-2: answers sent #<seq>, <n> earlier unread on a seeded outbox", async () => {
    const { test } = await openPaired({ entries: 3 });
    expect(await postFromModel(test, "after three notes")).toEqual({
      text: "sent #4, 3 earlier unread",
      isError: false,
    });
    // The count is the entries ahead of it, notes included, and no more.
    expect((await outboxOf(test)).map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
  });

  it("refuses an outbox at the cap as outbox full, keeping every entry", async () => {
    const { test } = await openPaired({ entries: BRIDGE_OUTBOX_CAP });
    const before = await outboxOf(test);
    expect(before).toHaveLength(BRIDGE_OUTBOX_CAP);
    expect(await postFromModel(test, "one too many")).toEqual({
      text: "outbox full, pi is not draining",
      isError: true,
    });
    expect(await outboxOf(test)).toEqual(before);
  });

  it("refuses an ended pairing as pairing ended, storing nothing", async () => {
    const { test } = await openPaired({ ended: true });
    expect(await postFromModel(test, "too late")).toEqual({ text: "pairing ended", isError: true });
    expect(await outboxOf(test)).toEqual([]);
  });

  it("refuses a plain conversation, writing no pairing document", async () => {
    const { test } = await bridgeToolset();
    expect(await postFromModel(test, "anyone there")).toEqual({
      text: "not a bridged conversation",
      isError: true,
    });
    expect(await pairingSnapshot(test.harness, test.root.id)).toBeUndefined();
  });

  it("stores a text over the body cap as capHeadTail of it", async () => {
    const { test } = await openPaired();
    const long = `${"head ".repeat(BRIDGE_BODY_MAX_BYTES)}tail`;
    expect(await postFromModel(test, long)).toEqual({ text: "sent #1", isError: false });
    const [entry] = await outboxOf(test);
    expect(entry).toEqual({ seq: 1, kind: "turn", text: capHeadTail(long, BRIDGE_BODY_MAX_BYTES) });
  });
});

/** Bytes that are no UTF-8 and hold a NUL, a lone 0xff and a stray 0x80: a share decodes nothing. */
const BINARY = new Uint8Array([0x00, 0xff, 0xc3, 0x28, 0x80, 0x7f, 0xfe]);

/** The root's next seq, read without a commit: `undefined` when no pairing was ever written. */
const nextSeqOf = async (test: TestHarness): Promise<number | undefined> =>
  (await pairingSnapshot(test.harness, test.root.id))?.nextSeq;

/** The newest tool result entry on the root, with the structured diagnostics a throw leaves. */
async function lastToolResult(
  test: TestHarness,
): Promise<TypedEntry<{ diagnostics: ToolDiagnostic[] }> | undefined> {
  const page = await test.root.entries({}, 50, undefined, context);
  return [...page.items].reverse().find((entry) => ToolResultEntry.is(entry));
}

/**
 * What `setup` makes in `room` shares nothing: refused, with nothing under `files`
 * and no id taken, because the checks before the commit allocate none.
 */
async function refusedWithoutWriting(
  setup: (room: string) => string | Promise<string>,
): Promise<ToolRun> {
  const { test, files, room } = await openPaired();
  const path = await setup(room);
  const before = await nextSeqOf(test);
  const refused = await shareFromModel(test, path);
  expect(refused.isError).toBe(true);
  expect(refused.text.trim()).not.toBe("");
  expect(existsSync(files)).toBe(false);
  expect(await nextSeqOf(test)).toBe(before);
  return refused;
}

/**
 * A node environment whose binary readers wrap the real one, so `read` answers
 * `shorten` of what the file gave: a file that shrank after the check, or an abort.
 */
/** The paths whose readers a `CuttingEnv` has closed. */
const closedReaders = new Set<string>();

class CuttingEnv extends NodeExecutionEnv {
  private readonly shorten: (bytes: Uint8Array) => Result<Uint8Array, FileError>;

  constructor(
    options: ConstructorParameters<typeof NodeExecutionEnv>[0],
    shorten: (bytes: Uint8Array) => Result<Uint8Array, FileError>,
  ) {
    super(options);
    this.shorten = shorten;
  }

  override async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    readContext: Parameters<NodeExecutionEnv["openBinaryReader"]>[2],
  ): Promise<Result<BinaryReader, FileError>> {
    const opened = await super.openBinaryReader(path, options, readContext);
    if (!opened.ok) {
      return opened;
    }
    const inner = opened.value;
    return ok({
      close: (closeContext) => {
        closedReaders.add(path);
        return inner.close(closeContext);
      },
      info: (infoContext) => inner.info(infoContext),
      scanLines: (lineOptions, lineContext) => inner.scanLines(lineOptions, lineContext),
      read: async (offset, length, readContextOf) => {
        const read = await inner.read(offset, length, readContextOf);
        return read.ok ? this.shorten(read.value) : read;
      },
    });
  }
}

/** The harness's env hook: a node env at the conversation's cwd that cuts every read short. */
const cuttingEnv =
  (shorten: (bytes: Uint8Array) => Result<Uint8Array, FileError>): SessionOptions["env"] =>
  ({ cwd }) =>
    new CuttingEnv({ cwd: cwd ?? process.cwd() }, shorten);

/** A read one byte short of the size the check took: the file shrank after `info`. */
const shrinkingEnv = cuttingEnv((bytes) =>
  ok<Uint8Array, FileError>(bytes.subarray(0, Math.max(0, bytes.length - 1))),
);

/** The text of an aborted read; a refusal would have answered instead of throwing it. */
const ABORT_TEXT = "the read was aborted";

/** A read that fails as an abort: a FileError with code aborted is thrown, not answered. */
const abortingEnv = cuttingEnv(() =>
  err<Uint8Array, FileError>(new FileError("aborted", ABORT_TEXT)),
);

describe("bridge_share (SL-014 PHASE-02 VT-1)", () => {
  it("copies a binary file byte-identical and returns its id and path #1", async () => {
    const { test, files, room } = await openPaired();
    const source = join(room, "image.bin");
    await writeFile(source, BINARY);

    const shared = await shareFromModel(test, source);
    expect(shared.isError).toBe(false);
    const path = sharedFilePath(files, test.root.id, 1);
    expect(shared.text.startsWith(`shared #1: ${path}`)).toBe(true);
    // The path is useless until SATAN sends it: a share delivers nothing (DEC-090).
    expect(shared.text).toContain("bridge_post");
    expect(await readFile(path)).toEqual(Buffer.from(BINARY));
  });

  it("takes one id per share, outbox untouched: share, post, share give 1, 2, 3", async () => {
    const { test, files, room } = await openPaired();
    const first = join(room, "first.txt");
    const second = join(room, "second.txt");
    await writeFile(first, "first\n");
    await writeFile(second, "second\n");

    const a = await shareFromModel(test, first);
    const posted = await postFromModel(test, "one for pi");
    const b = await shareFromModel(test, second);
    expect(a.text.startsWith(`shared #1: ${sharedFilePath(files, test.root.id, 1)}`)).toBe(true);
    expect(posted).toEqual({ text: "sent #2", isError: false });
    expect(b.text.startsWith(`shared #3: ${sharedFilePath(files, test.root.id, 3)}`)).toBe(true);
    // A share adds nothing to the outbox and takes no id 2: the post holds seq 2.
    expect(await outboxOf(test)).toEqual([{ seq: 2, kind: "turn", text: "one for pi" }]);
    expect(existsSync(sharedFilePath(files, test.root.id, 2))).toBe(false);
  });

  it("follows a symlink to a regular file and copies the target's bytes", async () => {
    const { test, files, room } = await openPaired();
    const target = join(room, "target.txt");
    await writeFile(target, "through the link\n");
    await symlink(target, join(room, "link.txt"));

    const shared = await shareFromModel(test, join(room, "link.txt"));
    expect(shared.isError).toBe(false);
    const path = sharedFilePath(files, test.root.id, 1);
    expect(shared.text.startsWith(`shared #1: ${path}`)).toBe(true);
    expect(await readFile(path, "utf8")).toBe("through the link\n");
  });

  it("shares a file exactly at the cap", async () => {
    const { test, files, room } = await openPaired();
    const source = join(room, "at-cap.bin");
    await writeFile(source, "");
    // Sparse: the size is there, the 16 MiB of zeros are not written.
    await truncate(source, BRIDGE_SHARE_MAX_BYTES);

    const shared = await shareFromModel(test, source);
    expect(shared.isError).toBe(false);
    const path = sharedFilePath(files, test.root.id, 1);
    expect(shared.text.startsWith(`shared #1: ${path}`)).toBe(true);
    expect((await stat(path)).size).toBe(BRIDGE_SHARE_MAX_BYTES);
  });

  it("refuses a missing file, writing nothing and taking no id", async () => {
    const refused = await refusedWithoutWriting((room) => join(room, "missing.txt"));
    expect(refused.text).not.toBe("");
  });

  it("refuses a directory", async () => {
    await refusedWithoutWriting(async (room) => {
      const path = join(room, "a-directory");
      await mkdir(path);
      return path;
    });
  });

  it("refuses a FIFO without waiting on a writer", { timeout: 5000 }, async () => {
    await refusedWithoutWriting((room) => {
      const path = join(room, "a-fifo");
      execFileSync("mkfifo", [path]);
      return path;
    });
  });

  it("refuses a symlink to /dev/zero", async () => {
    await refusedWithoutWriting(async (room) => {
      const path = join(room, "zero");
      await symlink("/dev/zero", path);
      return path;
    });
  });

  it("refuses a file one byte over the cap", async () => {
    await refusedWithoutWriting(async (room) => {
      const path = join(room, "over-cap.bin");
      await writeFile(path, "");
      await truncate(path, BRIDGE_SHARE_MAX_BYTES + 1);
      return path;
    });
  });

  it("refuses a symlink to a regular file over the cap", async () => {
    await refusedWithoutWriting(async (room) => {
      const target = join(room, "big.bin");
      await writeFile(target, "");
      await truncate(target, BRIDGE_SHARE_MAX_BYTES + 1);
      const path = join(room, "big-link.bin");
      await symlink(target, path);
      return path;
    });
  });

  it("refuses a conversation with no pairing as not a bridged conversation", async () => {
    const { test, files, room } = await bridgeToolset();
    const source = join(room, "note.txt");
    await writeFile(source, "note\n");

    expect(await shareFromModel(test, source)).toEqual({
      text: "not a bridged conversation",
      isError: true,
    });
    expect(existsSync(files)).toBe(false);
    expect(await pairingSnapshot(test.harness, test.root.id)).toBeUndefined();
  });

  it("refuses an ended pairing as pairing ended, writing nothing", async () => {
    const { test, files, room } = await openPaired({ ended: true });
    const source = join(room, "note.txt");
    await writeFile(source, "note\n");
    const before = await nextSeqOf(test);

    expect(await shareFromModel(test, source)).toEqual({ text: "pairing ended", isError: true });
    expect(existsSync(files)).toBe(false);
    expect(await nextSeqOf(test)).toBe(before);
  });

  it("refuses when the write fails, its text holding no path", async () => {
    const { test, files, room } = await openPaired();
    const source = join(room, "note.txt");
    await writeFile(source, "note\n");
    // A regular file where the files directory belongs: the mkdir fails.
    await writeFile(files, "not a directory");

    const refused = await shareFromModel(test, source);
    expect(refused.isError).toBe(true);
    expect(refused.text).not.toContain(files);
  });

  it("refuses a file that shrank after the size check", async () => {
    const { test, files, room } = await openPaired({}, shrinkingEnv);
    const source = join(room, "shrinking.bin");
    await writeFile(source, BINARY);
    const before = await nextSeqOf(test);

    const refused = await shareFromModel(test, source);
    expect(refused.isError).toBe(true);
    expect(existsSync(files)).toBe(false);
    expect(await nextSeqOf(test)).toBe(before);
    expect(closedReaders).toContain(source);
  });

  it("throws on an aborted read: the abort text is a diagnostic, not a refusal", async () => {
    const { test, files, room } = await openPaired({}, abortingEnv);
    const source = join(room, "aborted.bin");
    await writeFile(source, BINARY);
    const before = await nextSeqOf(test);

    // No refusal carries the abort text: the throw lands in the entry's structured
    // diagnostics, so the test reads those rather than the result text.
    test.faux.setResponses(callThenAnswer("bridge_share", { path: source }, "done"));
    await (await test.root.submit({ type: "input", content: "go" }, context)).wait(context);

    const entry = await lastToolResult(test);
    expect(entry?.data.diagnostics).toContainEqual({
      severity: "error",
      code: "tool_error",
      message: ABORT_TEXT,
    });
    expect(existsSync(files)).toBe(false);
    expect(await nextSeqOf(test)).toBe(before);
    expect(closedReaders).toContain(source);
  });
});
