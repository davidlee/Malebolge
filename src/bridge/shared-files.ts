// The files SATAN shares with pi (SL-014 design sec-1, DEC-122, DEC-123): the only
// module that knows their layout under the bridge directory.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import { messageOf } from "../message-of.ts";

/** The shared files' directory, beside the bridge socket. */
export const sharedFilesDir = (bridgeSocket: string): string =>
  join(dirname(bridgeSocket), "files");

/** Where `conversation`'s shared file `id` lives; pure, and it creates nothing. */
export const sharedFilePath = (dir: string, conversation: ConversationId, id: number): string =>
  join(dir, String(conversation), String(id));

/**
 * Write `bytes` as `conversation`'s shared file `id` and return its path. No temp
 * file and rename: nobody knows the path until this returns, so a half-written file
 * is one nobody can reach. A failed write takes the path with it and re-raises.
 */
export async function writeSharedFile(
  dir: string,
  conversation: ConversationId,
  id: number,
  bytes: Uint8Array,
): Promise<string> {
  const path = sharedFilePath(dir, conversation, id);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, bytes);
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  return path;
}

/**
 * Remove `dir` and everything under it, a regular file at that path included; a
 * `dir` that is absent is fine. A failure raises, naming the directory, because
 * DEC-122's guarantee that the daemon starts with no shared files would otherwise
 * be silently false.
 */
export async function clearSharedFiles(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch (error) {
    throw new Error(`cannot clear shared files at ${dir}: ${messageOf(error)}`, { cause: error });
  }
}
