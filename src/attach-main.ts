#!/usr/bin/env node
// malebolge-attach: a line client of the running daemon.

import { attach } from "./attach.ts";
import {
  type AttachInvocation,
  attachInvocationOf,
  HereRefusedError,
  resolveHere,
  type ResolvedInvocation,
  UsageError,
} from "./attach-invocation.ts";
import { attachSocket } from "./config.ts";
import { encodeLine } from "./ndjson.ts";
import { SL013_V1 } from "./protocol.ts";
import { createRenderer } from "./render.ts";
import { requestFrameOf, replyTypeOf, request } from "./request.ts";
import { codeOf } from "./unix-socket.ts";

const USAGE = [
  "usage: malebolge-attach [--list [--topic NAME | --here]] | [--topics] | [--models]",
  " | [--set-topic NAME [--dir DIR | --no-dir | --here] [--toolset NAME | --no-toolset] [--model REF | --no-model]]",
  " | [--conversation N | --new [--cwd DIR] | (--topic NAME | --here) [--new [--cwd DIR]]] [--emacs | --emacs-v1]",
].join("\n");

/** The most UTF-8 bytes the `hello` record may occupy: a bounded startup record (design sec-compatibility). */
const HELLO_BYTES = 8192;

/**
 * The bounded typed `hello` record `--emacs-v1` prints as its first stdout record,
 * before any socket is resolved: it says the executable speaks the framed mode.
 * It grants nothing; only the daemon's per-connection ack can do that.
 */
const HELLO = { type: "hello", mode: "emacs-v1", protocol: SL013_V1 } as const;

/** Emit the startup record, refusing to emit a record that breaks the bound. */
function sayHello(): void {
  const line = encodeLine(HELLO);
  if (Buffer.byteLength(line, "utf8") > HELLO_BYTES) {
    throw new Error(`the hello record must be at most ${String(HELLO_BYTES)} bytes`);
  }
  process.stdout.write(line);
}

/** The invocation the command line names; a refusal is one line and exit 2, before any connect. */
function invocationOf(args: string[]): AttachInvocation {
  try {
    return attachInvocationOf(args);
  } catch (error) {
    if (!(error instanceof UsageError)) {
      throw error;
    }
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    process.exit(2);
  }
}

/** `--here` resolved against the answering daemon; a refusal is one line and exit 1, before any frame. */
async function resolved(
  invocation: AttachInvocation,
  socketPath: string,
): Promise<ResolvedInvocation> {
  try {
    return await resolveHere(invocation, socketPath, process.stderr);
  } catch (error) {
    if (!(error instanceof HereRefusedError)) {
      throw error;
    }
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

try {
  const parsed = invocationOf(process.argv.slice(2));
  // The new Emacs mode announces itself before any socket resolution; `--emacs` never does.
  const negotiated = parsed.mode === undefined && parsed.presentation === "emacs-v1";
  if (negotiated) {
    sayHello();
  }
  const socketPath = attachSocket(process.env);
  const invocation = await resolved(parsed, socketPath);
  if (invocation.mode === undefined) {
    await attach(socketPath, process.stdin, process.stdout, {
      ...invocation,
      // In the framed mode stdout carries records; its notices and diagnostics are stderr's.
      ...(invocation.presentation === "emacs-v1" ? { diagnostics: process.stderr } : {}),
    });
  } else {
    // Every request-reply mode: one frame through `request`, and its reply on stdout.
    const reply = await request(
      socketPath,
      requestFrameOf(invocation),
      replyTypeOf(invocation),
      process.stderr,
      invocation.wait,
    );
    process.stdout.write(createRenderer()(reply));
  }
} catch (error) {
  // A connect failure or a refused attach: attach has already said why, so no stack trace.
  if (codeOf(error) === undefined) {
    throw error;
  }
  process.exit(1);
}
process.exit(0);
