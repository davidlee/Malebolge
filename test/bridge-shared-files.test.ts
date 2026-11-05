// SL-014 PHASE-01 VT-2: the shared-files layout of src/bridge/shared-files.ts on
// real I/O: a byte-exact write, a write that fails with a real ENOSPC through a
// symlink to /dev/full, and the clear's populated, regular-file, absent and
// unwritable-parent cases. Written red first against
// .doctrine/slice/014/phases/phase-01.md.

import { chmod, lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  clearSharedFiles,
  sharedFilePath,
  sharedFilesDir,
  writeSharedFile,
} from "../src/bridge/shared-files.ts";
import { tempDir } from "./fixtures.ts";

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- no decimal literal is a branded id
const CONV_A = 1 as ConversationId;
// eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- no decimal literal is a branded id
const CONV_B = 2 as ConversationId;

/** Bytes that are not UTF-8: a NUL, a lone 0xff, a truncated 0xc3 and a stray 0x80. */
const BINARY = new Uint8Array([0x00, 0xff, 0xc3, 0x28, 0x80, 0x7f, 0xfe]);

/** `text` as its UTF-8 bytes. */
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A temp directory and its `files/` dir, cleaned up when the test ends. */
async function sharedDir(): Promise<string> {
  const { dir, cleanup } = await tempDir();
  onTestFinished(cleanup);
  return join(dir, "files");
}

describe("sharedFilesDir and sharedFilePath (SL-014 PHASE-01 VT-2)", () => {
  it("puts the files beside the socket, under files/", () => {
    expect(sharedFilesDir("/a/b/bridge.sock")).toBe("/a/b/files");
  });

  it("nests the conversation then the id under the directory", () => {
    expect(sharedFilePath("/a/files", CONV_A, 7)).toBe("/a/files/1/7");
  });
});

describe("writeSharedFile (SL-014 PHASE-01 VT-2)", () => {
  it("creates the directories, returns the path and writes the bytes exactly", async () => {
    const shared = await sharedDir();
    const written = await writeSharedFile(shared, CONV_A, 7, BINARY);
    expect(written).toBe(sharedFilePath(shared, CONV_A, 7));
    expect(await readFile(written)).toEqual(Buffer.from(BINARY));
  });

  it("writes an empty file for empty bytes", async () => {
    const shared = await sharedDir();
    const written = await writeSharedFile(shared, CONV_A, 1, new Uint8Array());
    expect((await readFile(written)).byteLength).toBe(0);
  });

  it("keeps ids apart, both within a conversation and across conversations", async () => {
    const shared = await sharedDir();
    const first = await writeSharedFile(shared, CONV_A, 1, utf8("one"));
    const second = await writeSharedFile(shared, CONV_A, 2, utf8("two"));
    const elsewhere = await writeSharedFile(shared, CONV_B, 1, utf8("elsewhere"));
    expect(new Set([first, second, elsewhere]).size).toBe(3);
    expect(await readFile(first, "utf8")).toBe("one");
    expect(await readFile(second, "utf8")).toBe("two");
    expect(await readFile(elsewhere, "utf8")).toBe("elsewhere");
  });

  it("leaves nothing behind when the write fails: a real ENOSPC through /dev/full", async () => {
    const shared = await sharedDir();
    const target = sharedFilePath(shared, CONV_A, 7);
    await mkdir(dirname(target), { recursive: true });
    await symlink("/dev/full", target);

    await expect(writeSharedFile(shared, CONV_A, 7, BINARY)).rejects.toThrow();
    // The symlink itself is gone, so the path is not left half-written.
    await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("clearSharedFiles (SL-014 PHASE-01 VT-2)", () => {
  it("removes a populated tree, and a later write still works", async () => {
    const shared = await sharedDir();
    await writeSharedFile(shared, CONV_A, 1, BINARY);
    await writeSharedFile(shared, CONV_B, 2, utf8("nested"));
    expect(await readFile(sharedFilePath(shared, CONV_B, 2), "utf8")).toBe("nested");

    await clearSharedFiles(shared);
    await expect(lstat(shared)).rejects.toMatchObject({ code: "ENOENT" });

    const again = await writeSharedFile(shared, CONV_A, 1, BINARY);
    expect(await readFile(again)).toEqual(Buffer.from(BINARY));
  });

  it("removes a regular file sitting at the directory path", async () => {
    const shared = await sharedDir();
    await writeFile(shared, "not a directory");
    await clearSharedFiles(shared);
    await expect(lstat(shared)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("resolves on an absent directory", async () => {
    const shared = await sharedDir();
    await expect(clearSharedFiles(shared)).resolves.toBeUndefined();
  });

  it("raises when the tree cannot be removed, leaving the directory in place", async () => {
    const { dir, cleanup } = await tempDir();
    onTestFinished(cleanup);
    const parent = join(dir, "parent");
    const shared = join(parent, "files");
    await writeSharedFile(shared, CONV_A, 1, BINARY);
    await chmod(parent, 0o500);
    // LIFO: the restore runs before tempDir's cleanup, which needs the write bit.
    onTestFinished(() => chmod(parent, 0o700));

    // The refusal names what it owns, so a failure is never silent (design sec-2).
    await expect(clearSharedFiles(shared)).rejects.toThrow(/shared/);
    expect((await lstat(shared)).isDirectory()).toBe(true);
  });
});
