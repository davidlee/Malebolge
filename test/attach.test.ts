import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { attach, type AttachOptions, commandOf } from "../src/attach.ts";
import { context } from "../src/context.ts";
import type { Daemon } from "../src/daemon.ts";
import { isRecord, type JsonRecord } from "../src/json.ts";
import { type AttachTarget, QUEUE_PREVIEW_CHARS, QUEUE_ROWS } from "../src/protocol.ts";
import type { Presentation } from "../src/render.ts";
import { type ConnectWait, serveUnix } from "../src/unix-socket.ts";
import { encodeLine } from "../src/ndjson.ts";
import { refOf } from "../src/models.ts";
import {
  type FakeDaemon,
  collect,
  fakeDaemon,
  rejection,
  skewMessage,
  socketPath,
  staleSocket,
  tempDir,
} from "./fixtures.ts";
import { FAUX_MODEL, openTestHarness, serveTest, type TestHarness } from "./harness-fixture.ts";

describe("commandOf", () => {
  it.each([
    ["hello", { type: "input", content: "hello" }],
    ["  /abort ", { type: "abort" }],
    ["/compact", { type: "compact" }],
    ["/compact keep names", { type: "compact", instructions: "keep names" }],
    ["/orient", { type: "orient" }],
    ["/quit", "quit"],
    ["   ", undefined],
  ])("%j → %j", (line, command) => {
    expect(commandOf(line)).toEqual(command);
  });
});

interface Session {
  input: PassThrough;
  done: Promise<void>;
  /** Resolves once the client has printed `text`. */
  until: (text: string) => Promise<void>;
  printed: () => string;
}

/** An attach client of `path`, collecting what it prints. */
const session = (path: string, options: AttachOptions = {}): Session => {
  const [input, output] = [new PassThrough(), new PassThrough()];
  const printed = collect(output);
  const done = attach(path, input, output, options);
  const until = (text: string): Promise<void> =>
    new Promise<void>((resolve) => {
      const check = (): void => {
        if (printed().includes(text)) {
          resolve();
        }
      };
      output.on("data", check);
      check();
    });
  return { input, done, until, printed };
};

describe("attach: frame and connected banner", () => {
  it.each<[AttachTarget, unknown]>([
    [{ kind: "root" }, { type: "attach" }],
    [
      { kind: "existing", id: 3 },
      { type: "attach", conversation: 3 },
    ],
    [{ kind: "new" }, { type: "attach", new: true }],
    [
      { kind: "new", cwd: "/tmp/a b" },
      { type: "attach", new: true, cwd: "/tmp/a b" },
    ],
  ])("sends %j", async (target, frame) => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path, { target });
    await s.until("[connected]\n");
    const line = await fake.lines.next(() => true);
    expect(JSON.parse(line)).toEqual(frame);
    expect(s.printed().startsWith("[connected]\n")).toBe(true);
    s.input.end();
    await s.done;
  });
});

describe("attach: leaves before attached", () => {
  it("resolves when the user quits before attached", async () => {
    const path = await socketPath();
    await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    s.input.write("/quit\n");
    await s.done;
    expect(s.printed()).toContain("[detached]");
  });

  it("resolves when input ends before attached", async () => {
    const path = await socketPath();
    await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    s.input.end();
    await s.done;
    expect(s.printed()).toContain("[detached]");
  });
});

describe("attach: a line that is not JSON", () => {
  it("says so once and keeps the session, never a stack trace", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write("not json\n");
    });
    const s = session(path);
    await s.until("[the daemon sent a line that is not JSON]\n");
    fake.send({ type: "attached", conversation: 1 });
    await s.until("attached");
    s.input.end();
    await s.done;
    expect(s.printed()).toContain("[detached]");
  });
});

describe("attach: failures before attached", () => {
  it("rejects when the daemon reports an error before attached", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    await fake.lines.next((line) => line.includes('"attach"'));
    s.input.write("held\n");
    fake.send({ type: "error", message: "attach: conversation and new are exclusive" });
    await s.until("[error: attach: conversation and new are exclusive]\n");
    // A late attached must not flush the discarded line.
    fake.send({ type: "attached", conversation: 7 });
    s.input.end();
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    await fake.closed;
    expect(s.printed()).not.toContain("[detached]");
    expect(fake.lines.items).toHaveLength(1);
  });

  it("rejects when the daemon closes before attached", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    await fake.lines.next((line) => line.includes('"attach"'));
    fake.destroy();
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    expect(s.printed()).toContain("[the daemon closed before attach completed]\n");
    expect(s.printed()).not.toContain("[detached]");
  });
});

describe("attach: version skew", () => {
  it("prints the restart hint when the daemon predates attach", async () => {
    const path = await socketPath();
    const skew = skewMessage();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(
        encodeLine({
          type: "snapshot",
          entries: [{ kind: "pi.user", model: [{ role: "user", content: "earlier" }] }],
        }),
      );
      socket.write(encodeLine({ type: "error", message: skew }));
    });
    const s = session(path);
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    const text = s.printed();
    const order = [
      "[connected]\n",
      "» earlier\n",
      `[error: ${skew}]\n`,
      "[the daemon predates attach: restart it (malebolge-stop, then malebolge-start)]\n",
    ];
    let at = -1;
    for (const piece of order) {
      const found = text.indexOf(piece, at + 1);
      expect(found).toBeGreaterThan(at);
      at = found;
    }
    expect(text).not.toContain("[detached]");
    expect(fake.lines.items).toHaveLength(1);
  });

  it("prints the restart hint when the daemon predates the topic key on attach", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine({ type: "error", message: "attach: unknown key topic" }));
    });
    const s = session(path, { target: { kind: "topic", name: "work", new: false } });
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    expect(s.printed()).toContain(
      "[the daemon predates topic: restart it (malebolge-stop, then malebolge-start)]\n",
    );
    expect(fake.lines.items).toHaveLength(1);
  });
});

describe("attach: holds typed lines until attached", () => {
  it("does not send typed lines before the daemon announces the conversation", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    await fake.lines.next((line) => line.includes('"attach"'));
    s.input.write("one\n");
    s.input.write("two\n");
    s.input.write("/quit\n");
    await s.done;
    expect(fake.lines.items).toHaveLength(1);
    expect(s.printed()).toContain("[detached]");
  });

  it("renders events before attached as they arrive", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(
        encodeLine({
          type: "snapshot",
          entries: [{ kind: "pi.user", model: [{ role: "user", content: "earlier" }] }],
        }),
      );
    });
    const s = session(path);
    await s.until("» earlier\n");
    expect(s.printed()).not.toContain("[attached to conversation");
    fake.send({ type: "attached", conversation: 7 });
    await s.until("[attached to conversation 7]\n");
    expect(s.printed().indexOf("» earlier\n")).toBeLessThan(
      s.printed().indexOf("[attached to conversation 7]\n"),
    );
    s.input.end();
    await s.done;
  });

  it("sends held lines in order once the daemon announces the conversation", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    await fake.lines.next((line) => line.includes('"attach"'));
    s.input.write("one\n");
    s.input.write("two\n");
    fake.send({ type: "attached", conversation: 7 });
    fake.send({ type: "snapshot", entries: [] });
    await s.until("[attached to conversation 7]\n");
    await fake.lines.next((line) => line.includes('"two"'));
    expect(fake.lines.items.slice(1)).toEqual([
      JSON.stringify({ type: "input", content: "one" }),
      JSON.stringify({ type: "input", content: "two" }),
    ]);
    s.input.end();
    await s.done;
  });
});

describe("attach: after attached", () => {
  it("sends typed lines directly once attached", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    await fake.lines.next((line) => line.includes('"attach"'));
    fake.send({ type: "attached", conversation: 7 });
    await s.until("[attached to conversation 7]\n");
    s.input.write("after\n");
    await fake.lines.next((line) => line.includes('"after"'));
    expect(fake.lines.items.slice(1)).toEqual([
      JSON.stringify({ type: "input", content: "after" }),
    ]);
    s.input.end();
    await s.done;
  });

  it("prints an error after attached and stays attached", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    await fake.lines.next((line) => line.includes('"attach"'));
    fake.send({ type: "attached", conversation: 7 });
    await s.until("[attached to conversation 7]\n");
    fake.send({ type: "error", message: "boom" });
    await s.until("[error: boom]\n");
    s.input.write("still here\n");
    await fake.lines.next((line) => line.includes("still here"));
    s.input.write("/quit\n");
    await s.done;
    expect(s.printed()).toContain("[detached]");
  });
});

describe("attach", () => {
  let cleanup: () => Promise<void>;
  let test: TestHarness;
  let daemon: Daemon;
  let path: string;

  /** The notice an attach to root prints: the default topic, on the harness's model. */
  const rootAttached = (): string =>
    `[attached to conversation ${String(test.root.id)}: topic default, model ${refOf(FAUX_MODEL)}]\n`;

  beforeEach(async () => {
    const tmp = await tempDir();
    cleanup = tmp.cleanup;
    path = join(tmp.dir, "durable.sock");
    test = await openTestHarness([]);
    daemon = await serveTest(test, path);
  });

  afterEach(async () => {
    await daemon.close();
    await test.harness.close(context);
    await cleanup();
  });

  it("sends typed lines as input and prints the answer", async () => {
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello back")])]);
    const s = session(path);
    s.input.write("hello\n");
    await s.until("hello back\n");
    s.input.write("/quit\n");
    await s.done;
  });

  it("shows the transcript so far on attach", async () => {
    test.faux.setResponses([fauxAssistantMessage([fauxText("earlier answer")])]);
    await (await test.root.submit({ type: "input", content: "earlier" }, context)).wait(context);
    const s = session(path);
    await s.until("» earlier\nearlier answer\n");
    s.input.end();
    await s.done;
  });

  it("rejects a refused attach from the real daemon and submits nothing", async () => {
    const s = session(path, { target: { kind: "existing", id: 999_999 } });
    await s.until("[connected]\n");
    s.input.write("held\n");
    await s.until("[error: no conversation 999999]\n");
    s.input.end();
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    expect(s.printed()).not.toContain("[detached]");
    expect(test.faux.state.callCount).toBe(0);
  });

  it("ends when the daemon goes away", async () => {
    const s = session(path);
    await s.until(rootAttached());
    await daemon.close();
    await s.done;
    expect(s.printed()).toContain("[detached]");
  });

  // IMP-026 #1: a failed model turn says why, rather than leaving only the prompt.
  it("says a failed model turn's error", async () => {
    test.faux.setResponses([
      fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request" }),
    ]);
    const s = session(path);
    await s.until(rootAttached());
    s.input.write("go\n");
    await s.until("[model error: Invalid request]\n");
    s.input.end();
    await s.done;
  });

  describe("with an answer streamed in many commits", () => {
    // Slow enough to span several 100 ms progress commits, so the client sees
    // what a real provider produces: message_start carrying a partial, deltas,
    // and a tail that only the final entry at message_end holds.
    const answer = Array.from({ length: 12 }, (_, i) => `w${String(i)}`).join(" ");

    beforeEach(async () => {
      await daemon.close();
      await test.harness.close(context);
      test = await openTestHarness([], { tokensPerSecond: 40, tokenSize: { min: 1, max: 1 } });
      test.faux.setResponses([fauxAssistantMessage([fauxText(answer)])]);
      daemon = await serveTest(test, path);
    });

    it("prints the answer once, with nothing else", async () => {
      const s = session(path);
      await s.until("[connected]\n");
      s.input.write("go\n");
      await s.until(`${answer}\n`);
      expect(s.printed()).toBe(`[connected]\n${rootAttached()}${answer}\n`);
      s.input.end();
      await s.done;
    });

    it("prints it exactly once for a client that attaches mid-answer", async () => {
      await test.root.submit({ type: "input", content: "go" }, context);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const s = session(path);
      await s.until(`${answer}\n`);
      expect(s.printed()).toBe(`[connected]\n${rootAttached()}» go\n${answer}\n`);
      s.input.end();
      await s.done;
    });
  });
});

describe("attach: waits for the daemon (design §4.2)", () => {
  const harnessAt = async (path: string): Promise<void> => {
    const test = await openTestHarness([]);
    onTestFinished(() => test.harness.close(context));
    const daemon = await serveTest(test, path);
    onTestFinished(daemon.close);
  };

  /** One attach attempt to `path`, with nothing written to its stream. */
  const attempt = (path: string, wait: ConnectWait): Promise<void> =>
    attach(path, new PassThrough(), new PassThrough(), { wait });

  it("waits for a daemon that has not started yet (ENOENT)", async () => {
    const path = await socketPath();
    const s = session(path);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await harnessAt(path);
    await s.until("[connected]\n");
    s.input.end();
    await s.done;
  });

  it("waits for a stale socket to be replaced (ECONNREFUSED)", async () => {
    const path = await socketPath();
    await staleSocket(path);
    const s = session(path);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await harnessAt(path);
    await s.until("[connected]\n");
    s.input.end();
    await s.done;
  });

  it("gives up with the last error once the bound is spent", async () => {
    const path = await socketPath();
    const wait = { intervalMs: 20, timeoutMs: 100 };
    expect(await rejection(attempt(path, wait))).toMatchObject({ code: "ENOENT" });
    await staleSocket(path);
    expect(await rejection(attempt(path, wait))).toMatchObject({ code: "ECONNREFUSED" });
  });

  it("says why when it gives up, naming the socket and the error", async () => {
    const path = await socketPath();
    const s = session(path, { wait: { intervalMs: 20, timeoutMs: 100 } });
    expect(await rejection(s.done)).toMatchObject({ code: "ENOENT" });
    expect(s.printed()).toBe(`[cannot connect to ${path}: ENOENT]\n`);
  });

  it("fails at once on an error other than ENOENT/ECONNREFUSED", async () => {
    const path = await socketPath();
    const server = await serveUnix(path, () => undefined);
    onTestFinished(server.close);
    await chmod(path, 0o000);
    const started = Date.now();
    expect(await rejection(attempt(path, { intervalMs: 20, timeoutMs: 5_000 }))).toMatchObject({
      code: "EACCES",
    });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

// ---------------------------------------------------------------------------
// PHASE-02 (SL-001): frame input mode and Emacs presentation.
//
// Assumed API (not yet implemented in src/attach.ts):
//   attachInvocationOf(argv) -> {
//     target: AttachTarget,
//     inputMode: "lines" | "frames",
//     presentation: "terminal" | "emacs",
//   }
//     Strict: the parse errors of `parseAttachArgs` still throw `UsageError`.
//     `--emacs` selects frames + emacs; it composes with `--conversation N`
//     and `--new --cwd D`. `attachTargetOf` keeps working (may delegate).
//   attach(socketPath, input, output, { target, wait, inputMode, presentation })
//     A frame-mode stdin line is one JSON frame, forwarded unchanged as exactly
//     one socket message; `{"type":"quit"}` is local and never sent.
//   Client-local notices all go through the renderer: one shared client path.
//   In emacs presentation a client notice is one line starting "[status] ".
// ---------------------------------------------------------------------------

/** A frame-mode attach session: typed lines become JSON frames. */
const frameSession = (path: string, options: AttachOptions = {}): Session =>
  session(path, { ...options, inputMode: "frames", presentation: "emacs" });

/**
 * An attach session bound to `path` with a fake daemon already listening.
 * The emacs presentation frames notices as status lines, so the waits match it.
 */
const attachedSession = async (
  options: AttachOptions = {},
): Promise<{ path: string; fake: FakeDaemon; s: Session }> => {
  const path = await socketPath();
  const fake = await fakeDaemon(path);
  const s = session(path, options);
  await s.until("[status] connected\n");
  await fake.lines.next((line) => line.includes('"attach"'));
  fake.send({ type: "attached", conversation: 7 });
  await s.until("[status] attached to conversation 7\n");
  return { path, fake, s };
};

describe("attach: frame input mode", () => {
  it("sends a draft with newlines and a slash line as one input message", async () => {
    const { fake, s } = await attachedSession({ inputMode: "frames", presentation: "emacs" });
    const content = "  lead\n\n/slash line\ntrail  ";
    s.input.write(`${JSON.stringify({ type: "input", content })}\n`);
    await fake.lines.next((line) => line.includes('"input"'));
    expect(fake.lines.items.slice(1)).toEqual([JSON.stringify({ type: "input", content })]);
    s.input.write('{"type":"quit"}\n');
    await s.done;
  });

  it("forwards abort, compact and orient unchanged", async () => {
    const { fake, s } = await attachedSession({ inputMode: "frames", presentation: "emacs" });
    s.input.write('{"type":"abort"}\n');
    s.input.write('{"type":"compact"}\n');
    s.input.write('{"type":"compact","instructions":"keep names"}\n');
    s.input.write('{"type":"orient"}\n');
    await fake.lines.next((line) => line.includes("orient"));
    expect(fake.lines.items.slice(1)).toEqual([
      JSON.stringify({ type: "abort" }),
      JSON.stringify({ type: "compact" }),
      JSON.stringify({ type: "compact", instructions: "keep names" }),
      JSON.stringify({ type: "orient" }),
    ]);
    s.input.write('{"type":"quit"}\n');
    await s.done;
  });

  it("detaches on quit without sending it", async () => {
    const { fake, s } = await attachedSession({ inputMode: "frames", presentation: "emacs" });
    s.input.write('{"type":"quit"}\n');
    await s.done;
    expect(fake.lines.items).toHaveLength(1);
    expect(s.printed()).not.toContain("quit");
    expect(s.printed()).toContain("[status] detached");
  });

  it("holds frames until attached, then sends them in order", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = frameSession(path);
    await s.until("[status] connected");
    await fake.lines.next((line) => line.includes('"attach"'));
    s.input.write('{"type":"input","content":"one"}\n');
    s.input.write('{"type":"input","content":"two"}\n');
    fake.send({ type: "attached", conversation: 7 });
    await s.until("[status] attached to conversation 7");
    await fake.lines.next((line) => line.includes('"two"'));
    expect(fake.lines.items.slice(1)).toEqual([
      JSON.stringify({ type: "input", content: "one" }),
      JSON.stringify({ type: "input", content: "two" }),
    ]);
    s.input.write('{"type":"quit"}\n');
    await s.done;
  });

  it.each<[string, string]>([
    ["malformed JSON", "{not json"],
    ["an unknown type", '{"type":"wat"}'],
    ["a wrong field type", '{"type":"input","content":3}'],
    ["an extra field", '{"type":"abort","extra":1}'],
    ["an extra field on quit", '{"type":"quit","extra":1}'],
    ["a prototype key as type", '{"type":"constructor"}'],
    ["__proto__ as type", '{"type":"__proto__"}'],
  ])("sends nothing and notices on %s", async (_name, line) => {
    const { fake, s } = await attachedSession({ inputMode: "frames", presentation: "emacs" });
    s.input.write(`${line}\n`);
    await s.until("[status] ");
    expect(fake.lines.items).toHaveLength(1);
    const statusLines = s
      .printed()
      .split("\n")
      .filter((l) => l.startsWith("[status] "));
    expect(statusLines.length).toBeGreaterThanOrEqual(2);
    s.input.write('{"type":"quit"}\n');
    await s.done;
    expect(fake.lines.items).toHaveLength(1);
  });
});

describe("attach: emacs presentation of client notices", () => {
  it("labels the version-skew hint `[status]`", async () => {
    const path = await socketPath();
    const skew = skewMessage();
    await fakeDaemon(path, (socket) => {
      socket.write(encodeLine({ type: "error", message: skew }));
    });
    const s = frameSession(path);
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    expect(s.printed()).toContain(
      "[status] the daemon predates attach: restart it (malebolge-stop, then malebolge-start)\n",
    );
  });

  it("prints the connected banner as a status line", async () => {
    const path = await socketPath();
    await fakeDaemon(path);
    const s = session(path, { inputMode: "frames", presentation: "emacs" });
    await s.until("[status] ");
    expect(s.printed()).toContain("[status] connected");
    expect(s.printed()).not.toContain("[connected]");
    s.input.write('{"type":"quit"}\n');
    await s.done;
  });

  it("keeps today's exact text in the default presentation", async () => {
    const path = await socketPath();
    await fakeDaemon(path);
    const s = session(path);
    await s.until("[connected]\n");
    expect(s.printed().startsWith("[connected]\n")).toBe(true);
    s.input.end();
    await s.done;
    expect(s.printed()).toContain("[detached]\n");
  });
});

// ---------------------------------------------------------------------------
// SL-013 PHASE-05 (VT-2): queue frames on the framed `--emacs-v1` channel. A
// queue frame is a control record, never text: it is validated against the
// protocol's own bounds, a stale revision is ignored, and a malformed or
// oversized frame stops the attachment instead of forwarding a queue nobody
// bounded. The legacy presentations write nothing for one.
// ---------------------------------------------------------------------------

const CAPABILITY = "sl013-v1";

/** A daemon's grant of the one capability a framed client asks for. */
const GRANTED: JsonRecord = {
  type: "attached",
  conversation: 1,
  capabilities: [CAPABILITY],
};

/** A well-formed queue frame as the daemon writes one. */
const queueFrame = (revision: number, text = "queued input"): JsonRecord => ({
  type: "queue",
  profile: "host",
  conversation: 1,
  revision,
  state: "ok",
  rows: [{ submission: 4, mode: "followUp", actor: "user", text, textTruncated: false }],
  truncated: false,
});

/** An attached answer whose text settles the waits of a legacy presentation. */
const ANSWER_END: JsonRecord = {
  type: "message_end",
  entry: {
    kind: "pi.assistant",
    model: [{ role: "assistant", content: [{ type: "text", text: "tail" }] }],
  },
};

/** A queue frame far past `QUEUE_FRAME_BYTES`: rows the daemon would have dropped. */
const oversizedFrame = (): JsonRecord => ({
  type: "queue",
  profile: "host",
  conversation: 1,
  revision: 1,
  state: "ok",
  rows: Array.from({ length: QUEUE_ROWS }, (_unused, index) => ({
    submission: index + 1,
    mode: "followUp",
    actor: "user",
    text: "\u{1f600}".repeat(QUEUE_PREVIEW_CHARS),
    textTruncated: false,
  })),
  truncated: false,
});

interface Framed {
  input: PassThrough;
  done: Promise<void>;
  /** The records written to stdout so far. */
  printed: () => string;
  /** The notices and diagnostics so far. */
  notices: () => string;
}

/** A framed `--emacs-v1` client of `path`: records on stdout, notices and diagnostics elsewhere. */
const framedClient = (path: string): Framed => {
  const [input, output, errors] = [new PassThrough(), new PassThrough(), new PassThrough()];
  const printed = collect(output);
  const notices = collect(errors);
  return {
    input,
    printed,
    notices,
    done: attach(path, input, output, {
      presentation: "emacs-v1",
      inputMode: "frames",
      diagnostics: errors,
    }),
  };
};

/** `stdout`'s complete records, one JSON object per finished line; a partial last line is not one. */
const records = (stdout: string): JsonRecord[] => {
  const complete = stdout.slice(0, stdout.lastIndexOf("\n") + 1);
  if (complete === "") {
    return [];
  }
  return complete
    .slice(0, -1)
    .split("\n")
    .map((line) => {
      const value: unknown = JSON.parse(line);
      if (!isRecord(value)) {
        throw new Error(`not a JSON record: ${line}`);
      }
      return value;
    });
};

/** `stdout`'s queue records only: the control records these tests are about. */
const queueRecords = (stdout: string): JsonRecord[] =>
  records(stdout).filter((record) => record["type"] === "queue");

describe("attach --emacs-v1 queue records", () => {
  /** A framed client of a fresh fake daemon, once that daemon holds its attach frame. */
  const framedAttach = async (): Promise<{ fake: FakeDaemon; s: Framed }> => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = framedClient(path);
    await fake.lines.next((line) => line.includes('"attach"'));
    return { fake, s };
  };

  it("writes one queue record per well-formed frame, its rows intact", async () => {
    const { fake, s } = await framedAttach();
    fake.send(GRANTED);
    fake.send(queueFrame(1));
    await vi.waitFor(() => {
      expect(queueRecords(s.printed())).toEqual([queueFrame(1)]);
    });
    // Nothing about the queue went to the notice stream: it is a record, not a status line.
    expect(s.notices()).not.toContain("queue");
    s.input.end();
    await s.done;
  });

  it("parses a record split around a socket write boundary whole", async () => {
    const path = await socketPath();
    const line = encodeLine(queueFrame(1, "split across writes"));
    const cut = line.length >> 1;
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine(GRANTED));
      socket.write(line.slice(0, cut));
      setTimeout(() => socket.write(line.slice(cut)), 20);
    });
    const s = framedClient(path);
    await vi.waitFor(() => {
      expect(queueRecords(s.printed())).toEqual([queueFrame(1, "split across writes")]);
    });
    s.input.end();
    await s.done;
    fake.destroy();
  });

  it("ignores a stale revision and keeps the newer projection", async () => {
    const { fake, s } = await framedAttach();
    fake.send(GRANTED);
    fake.send(queueFrame(3, "newer"));
    await vi.waitFor(() => {
      expect(queueRecords(s.printed())).toHaveLength(1);
    });
    fake.send(queueFrame(2, "older"));
    // The text record that follows is the barrier: the stale frame was already handled.
    fake.send(ANSWER_END);
    await vi.waitFor(() => {
      expect(s.printed()).toContain("tail");
    });
    expect(queueRecords(s.printed())).toEqual([queueFrame(3, "newer")]);
    s.input.end();
    await s.done;
  });

  it.each<[string, JsonRecord]>([
    [
      "malformed",
      {
        type: "queue",
        profile: "host",
        conversation: 1,
        revision: 1,
        state: "maybe",
        rows: [],
        truncated: false,
      },
    ],
    ["oversized", oversizedFrame()],
  ])("stops the attachment for a %s frame, with a notice and no record", async (_name, frame) => {
    const { fake, s } = await framedAttach();
    fake.send(GRANTED);
    fake.send(frame);
    expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
    // The frame is never forwarded: the attachment stops instead.
    expect(queueRecords(s.printed())).toEqual([]);
    expect(s.notices()).toContain("queue");
  });

  it.each<[Presentation]>([["terminal"], ["emacs"]])(
    "writes nothing for a queue frame in the %s presentation",
    async (presentation) => {
      const path = await socketPath();
      const fake = await fakeDaemon(path);
      const s = session(path, { presentation });
      await fake.lines.next((line) => line.includes('"attach"'));
      fake.send({ type: "attached", conversation: 1 });
      fake.send(queueFrame(1, "never shown here"));
      // The answer after it is the barrier: a queue frame neither stops nor prints.
      fake.send(ANSWER_END);
      await vi.waitFor(() => {
        expect(s.printed()).toContain("tail");
      });
      expect(s.printed()).not.toContain("never shown here");
      expect(s.printed()).not.toContain("queue");
      s.input.end();
      await s.done;
    },
  );
});

// ---------------------------------------------------------------------------
// SL-013 PHASE-05 (VT-2): admission and settlement records on the same framed
// channel. One record per frame, validated by the protocol's own parsers; the
// three control types share one revision sequence per attachment, so a stale
// frame of any of them is ignored. A malformed or oversized settlement stops the
// attachment instead of forwarding an outcome nobody bounded; the legacy
// presentations write nothing for one.
// ---------------------------------------------------------------------------

/** A well-formed admission frame as the daemon writes one. */
const admissionFrame = (revision: number, requestId = "r-1"): JsonRecord => ({
  type: "admission",
  profile: "host",
  conversation: 1,
  requestId,
  status: "queued",
  revision,
});

/** A well-formed settlement frame as the daemon writes one. */
const settlementFrame = (revision: number, requestId = "r-1"): JsonRecord => ({
  type: "settlement",
  profile: "host",
  conversation: 1,
  requestId,
  revision,
  status: "unanswered-before-placement",
  submission: 9,
  reason: "aborted",
  reasonTruncated: false,
});

/** `stdout`'s records of one control type only. */
const recordsOf = (stdout: string, type: string): JsonRecord[] =>
  records(stdout).filter((record) => record["type"] === type);

describe("attach --emacs-v1 admission and settlement records", () => {
  /** A framed client of a fresh fake daemon, once that daemon holds its attach frame. */
  const framedAttach = async (): Promise<{ fake: FakeDaemon; s: Framed }> => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const s = framedClient(path);
    await fake.lines.next((line) => line.includes('"attach"'));
    return { fake, s };
  };

  it("writes one admission and one settlement record, each exactly once", async () => {
    const { fake, s } = await framedAttach();
    fake.send(GRANTED);
    fake.send(admissionFrame(1));
    fake.send(settlementFrame(2));
    await vi.waitFor(() => {
      expect(recordsOf(s.printed(), "admission")).toEqual([admissionFrame(1)]);
      expect(recordsOf(s.printed(), "settlement")).toEqual([settlementFrame(2)]);
    });
    // Each control record is one line and carries no raw text: nothing went to notices.
    expect(s.notices()).not.toContain("settlement");
    s.input.end();
    await s.done;
  });

  it("parses a settlement split around a socket write boundary whole", async () => {
    const path = await socketPath();
    const line = encodeLine(settlementFrame(2, "split-request"));
    const cut = line.length >> 1;
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine(GRANTED));
      socket.write(line.slice(0, cut));
      setTimeout(() => socket.write(line.slice(cut)), 20);
    });
    const s = framedClient(path);
    await vi.waitFor(() => {
      expect(recordsOf(s.printed(), "settlement")).toEqual([settlementFrame(2, "split-request")]);
    });
    s.input.end();
    await s.done;
    fake.destroy();
  });

  it("ignores a settlement whose revision this attachment already passed", async () => {
    const { fake, s } = await framedAttach();
    fake.send(GRANTED);
    // One connection-wide sequence: the queue frame raised it, so the older settlement is stale.
    fake.send(queueFrame(5));
    fake.send(settlementFrame(4));
    fake.send(ANSWER_END);
    await vi.waitFor(() => {
      expect(s.printed()).toContain("tail");
    });
    expect(recordsOf(s.printed(), "queue")).toEqual([queueFrame(5)]);
    expect(recordsOf(s.printed(), "settlement")).toEqual([]);
    s.input.end();
    await s.done;
  });

  it.each<[string, JsonRecord]>([
    ["an unknown status", { ...settlementFrame(2), status: "delivered" }],
    ["a submission that is not a positive id", { ...settlementFrame(2), submission: 0 }],
    [
      "a truncation flag with no reason",
      { ...settlementFrame(2), reason: undefined, reasonTruncated: true },
    ],
    ["an oversized reason", { ...settlementFrame(2), reason: "x".repeat(2048) }],
    ["a missing request id", { ...settlementFrame(2), requestId: "" }],
  ])(
    "stops the attachment for a settlement with %s, with a notice and no record",
    async (_name, frame) => {
      const { fake, s } = await framedAttach();
      fake.send(GRANTED);
      fake.send(frame);
      expect(await rejection(s.done)).toMatchObject({ code: "NOT_ATTACHED" });
      // The frame is never forwarded: the attachment stops instead.
      expect(recordsOf(s.printed(), "settlement")).toEqual([]);
      expect(s.notices()).toContain("settlement");
    },
  );

  it.each<[Presentation]>([["terminal"], ["emacs"]])(
    "writes nothing for a settlement in the %s presentation",
    async (presentation) => {
      const path = await socketPath();
      const fake = await fakeDaemon(path);
      const s = session(path, { presentation });
      await fake.lines.next((line) => line.includes('"attach"'));
      fake.send({ type: "attached", conversation: 1 });
      fake.send(admissionFrame(1));
      fake.send(settlementFrame(2));
      // The answer after it is the barrier: a control frame neither stops nor prints.
      fake.send(ANSWER_END);
      await vi.waitFor(() => {
        expect(s.printed()).toContain("tail");
      });
      expect(s.printed()).not.toContain("settlement");
      expect(s.printed()).not.toContain("aborted");
      s.input.end();
      await s.done;
    },
  );
});
