// The command line as parsed: what each flag combination asks for, and what is
// refused before any socket is opened (SL-003 EX-2's table, EX-6's split).

import { spawn } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough, type Writable } from "node:stream";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { attach, NotAttachedError } from "../src/attach.ts";
import {
  ATTACH_OPTIONS,
  attachInvocationOf,
  attachTargetOf,
  HELP,
  helpRequested,
  HereRefusedError,
  resolveHere,
  type ResolvedInvocation,
  USAGE,
  UsageError,
} from "../src/attach-invocation.ts";
import { isRecord, type JsonRecord } from "../src/json.ts";
import { messageOf } from "../src/message-of.ts";
import { encodeLine } from "../src/ndjson.ts";
import type { AttachTarget, TopicsMessage } from "../src/protocol.ts";
import { requestFrameOf, skewHint, skewOf } from "../src/request.ts";
import {
  collect,
  fakeDaemon,
  type FakeDaemon,
  rejection,
  socketPath,
  tempDir,
} from "./fixtures.ts";

/** `--here`, as parsing leaves it: resolved against the daemon later (design sec-5, DEC-014). */
const HERE = { here: true } as const;

/** A request-reply invocation's connect wait: a listing runs against a daemon already up. */
const LIST_WAIT = { intervalMs: 200, timeoutMs: 1_000 };

/** What `attachInvocationOf` refuses `args` with: the one line `attach-main` prints, then exit 2. */
function usageErrorOf(args: string[]): string | undefined {
  try {
    attachInvocationOf(args);
    return undefined;
  } catch (error) {
    return messageOf(error);
  }
}

const ROOT_LINES = { target: { kind: "root" }, inputMode: "lines", presentation: "terminal" };
const ROOT_FRAMES = { target: { kind: "root" }, inputMode: "frames", presentation: "emacs" };

describe("attachTargetOf", () => {
  it.each<[string[], AttachTarget]>([
    [[], { kind: "root" }],
    [["--conversation", "3"], { kind: "existing", id: 3 }],
    [["--conversation=3"], { kind: "existing", id: 3 }],
    [["--new"], { kind: "new" }],
    [["--new", "--cwd", "/tmp/a b"], { kind: "new", cwd: "/tmp/a b" }],
    [["--new", "--cwd", ""], { kind: "new", cwd: "" }],
    [["--topic", "work"], { kind: "topic", name: "work", new: false }],
    [["--topic", "work", "--new"], { kind: "topic", name: "work", new: true }],
    [
      ["--topic", "work", "--new", "--cwd", "/tmp/x"],
      { kind: "topic", name: "work", new: true, cwd: "/tmp/x" },
    ],
    // One name rule, the protocol's: the boundary lengths and every allowed punctuation.
    [["--topic", "a"], { kind: "topic", name: "a", new: false }],
    [["--topic", "0default"], { kind: "topic", name: "0default", new: false }],
    [["--topic", `a${"b".repeat(63)}`], { kind: "topic", name: `a${"b".repeat(63)}`, new: false }],
    [["--topic", "a.b_c-d"], { kind: "topic", name: "a.b_c-d", new: false }],
    // `default` is the daemon's to reserve: attaching to it is how root is reached by name.
    [["--topic", "default"], { kind: "topic", name: "default", new: false }],
  ])("%j → %j", (args, target) => {
    expect(attachTargetOf(args)).toEqual(target);
  });

  it.each<string[][]>([
    [["--conversation", "3", "--new"]],
    [["--cwd", "/x"]],
    [["--conversation", "0"]],
    [["--conversation=-1"]],
    [["--conversation", "1.5"]],
    [["--conversation", "1e3"]],
    [["--conversation", "9007199254740992"]],
    [["--wat"]],
    [["x"]],
    [["--conversation"]],
    [["--new", "--cwd"]],
    // A topic target: one id, one name, and a directory only for a conversation being created.
    [["--topic"]],
    [["--topic", "work", "--conversation", "3"]],
    [["--topic", "work", "--cwd", "/x"]],
    [["--topic", ""]],
    [["--topic", "Work"]],
    [["--topic", "_work"]],
    [["--topic", `a${"b".repeat(64)}`]],
    // A directory without a topic write names no target at all.
    [["--dir", "/x"]],
    [["--no-dir"]],
    // ...and neither does a toolset: it is the topic write's too (PHASE-04).
    [["--toolset", "mail"]],
    [["--no-toolset"]],
    [["--new", "--toolset", "mail"]],
    // ...nor does a model, for the same reason (SL-010 PHASE-04).
    [["--model", "faux/faux-2"]],
    [["--no-model"]],
    [["--new", "--model", "faux/faux-2"]],
    // ...and beside a topic target it is still not one: `--cwd` is the attach's directory.
    [["--topic", "work", "--dir", "/x"]],
    [["--topic", "work", "--new", "--dir", "/x"]],
    [["--topic", "work", "--no-dir"]],
    [["--here", "--dir", "/x"]],
  ])("%j is a usage error", (args) => {
    expect(() => attachTargetOf(args)).toThrow(UsageError);
  });

  it.each<string[][]>([
    [["--list"]],
    [["--list", "--topic", "work"]],
    [["--topics"]],
    [["--set-topic", "work"]],
  ])("%j names no attach target", (args) => {
    expect(() => attachTargetOf(args)).toThrow(UsageError);
  });
});

describe("attachInvocationOf", () => {
  it.each<[string[], unknown]>([
    [[], ROOT_LINES],
    [["--emacs"], ROOT_FRAMES],
    [["--emacs", "--conversation", "3"], { ...ROOT_FRAMES, target: { kind: "existing", id: 3 } }],
    [["--emacs", "--new", "--cwd", "/x"], { ...ROOT_FRAMES, target: { kind: "new", cwd: "/x" } }],
    [["--topic", "work"], { ...ROOT_LINES, target: { kind: "topic", name: "work", new: false } }],
    [
      ["--topic", "work", "--new", "--cwd", "/x", "--emacs"],
      { ...ROOT_FRAMES, target: { kind: "topic", name: "work", new: true, cwd: "/x" } },
    ],
    [["--list"], { mode: "list", wait: LIST_WAIT }],
    [["--list", "--topic", "work"], { mode: "list", wait: LIST_WAIT, topic: "work" }],
    [["--topics"], { mode: "topics", wait: LIST_WAIT }],
    // SL-010 PHASE-06 VT-3: `--models` asks the daemon for the catalog's chat-model refs.
    [["--models"], { mode: "models", wait: LIST_WAIT }],
    // `cwd` absent leaves the topic's directory unchanged; `--no-dir` clears it.
    [["--set-topic", "work"], { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: undefined }],
    [
      ["--set-topic", "work", "--dir", "/tmp/x"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: "/tmp/x" },
    ],
    [
      ["--set-topic", "work", "--no-dir"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: null },
    ],
    // `toolset` beside `cwd`: a name sets it, `--no-toolset` clears it, neither leaves it.
    [
      ["--set-topic", "work", "--toolset", "mail"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: undefined, toolset: "mail" },
    ],
    [
      ["--set-topic", "work", "--no-toolset"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: undefined, toolset: null },
    ],
    // The two pairs are independent: either directory, either toolset.
    [
      ["--set-topic", "work", "--dir", "/tmp/x", "--toolset", "mail"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: "/tmp/x", toolset: "mail" },
    ],
    [
      ["--set-topic", "work", "--no-dir", "--toolset", "mail"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: null, toolset: "mail" },
    ],
    // `model` reads the same three ways (SL-010 PHASE-04): a ref sets it, `--no-model`
    // clears it, neither leaves it, and `toolset` beside it is the other field.
    [
      ["--set-topic", "work", "--model", "faux/faux-2"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: undefined, model: "faux/faux-2" },
    ],
    [
      ["--set-topic", "work", "--no-model"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: undefined, model: null },
    ],
    [
      ["--set-topic", "work", "--toolset", "mail", "--model", "faux/faux-2"],
      {
        mode: "set-topic",
        wait: LIST_WAIT,
        name: "work",
        cwd: undefined,
        toolset: "mail",
        model: "faux/faux-2",
      },
    ],
    // `--here` names the directory; the toolset it was given stays with it.
    [
      ["--set-topic", "work", "--here", "--toolset", "mail"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: HERE, toolset: "mail" },
    ],
    [
      ["--set-topic", "work", "--here", "--model", "faux/faux-2"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: HERE, model: "faux/faux-2" },
    ],
    // `--here` parses to a marker, where a topic's name or a directory would stand.
    [["--here"], { ...ROOT_LINES, target: { kind: "topic", name: HERE, new: false } }],
    [
      ["--here", "--new", "--cwd", "/repo"],
      { ...ROOT_LINES, target: { kind: "topic", name: HERE, new: true, cwd: "/repo" } },
    ],
    [["--list", "--here"], { mode: "list", wait: LIST_WAIT, topic: HERE }],
    [
      ["--set-topic", "work", "--here"],
      { mode: "set-topic", wait: LIST_WAIT, name: "work", cwd: HERE },
    ],
  ])("%j → %j", (args, invocation) => {
    expect(attachInvocationOf(args)).toEqual(invocation);
  });

  // PHASE-04 VT-2: `--toolset` writes a topic's toolset exactly as `--dir` writes its directory.
  it.each<[string[], string]>([
    [
      ["--set-topic", "work", "--toolset", "mail", "--no-toolset"],
      "toolset and no-toolset are exclusive",
    ],
    [["--toolset", "mail"], "toolset needs set-topic"],
    [["--no-toolset"], "toolset needs set-topic"],
    [["--new", "--toolset", "mail"], "toolset needs set-topic"],
    [["--topic", "work", "--no-toolset"], "toolset needs set-topic"],
  ])("%j refuses with %j", (args, message) => {
    expect(usageErrorOf(args)).toBe(message);
  });

  // VT-1: `--model` mirrors `--toolset` exactly, one refusal for each way it is misused.
  it.each<[string[], string]>([
    [["--set-topic", "work", "--model", "x", "--no-model"], "model and no-model are exclusive"],
    [["--model", "x"], "model needs set-topic"],
    [["--no-model"], "model needs set-topic"],
    [["--new", "--model", "x"], "model needs set-topic"],
    [["--topic", "work", "--no-model"], "model needs set-topic"],
  ])("%j refuses with %j", (args, message) => {
    expect(usageErrorOf(args)).toBe(message);
  });

  it("still refuses an unknown flag", () => {
    expect(() => attachInvocationOf(["--emacs", "--wat"])).toThrow(UsageError);
  });
});

// VT-3: `--models` is a stand-alone question, exactly as `--topics` is.
describe("checkAlone: --models takes no other flag", () => {
  it.each<string[][]>([
    [["--models", "--list"]],
    [["--models", "--topics"]],
    [["--topics", "--models"]],
    [["--models", "--new"]],
    [["--models", "--topic", "work"]],
    [["--models", "--set-topic", "work"]],
    [["--models", "--here"]],
    [["--list", "--models"]],
  ])("%j is a usage error naming the clash", (args) => {
    // The one shape: `<subject> and <other> are exclusive`; which name comes
    // first is the parse's order, not the test's business.
    expect(usageErrorOf(args)).toMatch(/(^models and [a-z-]+|^[a-z-]+ and models) are exclusive$/);
  });

  it.each<string[][]>([
    [["--models", "--emacs"]],
    [["--models", "--conversation", "3"]],
    [["--models", "--dir", "/x"]],
    [["--models", "--model", "faux/faux-2"]],
  ])("%j is a usage error", (args) => {
    expect(() => attachInvocationOf(args)).toThrow(UsageError);
  });
});

// Every refused pair exits 2 with the usage line, because every one is a UsageError.
describe("checkAlone: exclusive flags", () => {
  it.each<string[][]>([
    // --topics stands alone.
    [["--topics", "--list"]],
    [["--topics", "--topic", "work"]],
    [["--topics", "--conversation", "3"]],
    [["--topics", "--new"]],
    [["--topics", "--cwd", "/x"]],
    [["--topics", "--emacs"]],
    [["--topics", "--dir", "/x"]],
    [["--topics", "--no-dir"]],
    [["--topics", "--toolset", "mail"]],
    [["--topics", "--no-toolset"]],
    [["--topics", "--model", "faux/faux-2"]],
    [["--topics", "--no-model"]],
    [["--topics", "--set-topic", "work"]],
    // --set-topic takes a directory and nothing else.
    [["--set-topic", "work", "--dir", "/x", "--no-dir"]],
    [["--set-topic", "work", "--list"]],
    [["--set-topic", "work", "--topic", "work"]],
    [["--set-topic", "work", "--conversation", "3"]],
    [["--set-topic", "work", "--new"]],
    [["--set-topic", "work", "--cwd", "/x"]],
    [["--set-topic", "work", "--emacs"]],
    [["--set-topic", "work", "--topics"]],
    // --list takes a topic filter only.
    [["--list", "--conversation", "3"]],
    [["--list", "--new"]],
    [["--list", "--new", "--cwd", "/x"]],
    [["--list", "--cwd", "/x"]],
    [["--list", "--emacs"]],
    [["--emacs", "--list"]],
    [["--list", "--dir", "/x"]],
    [["--list", "--no-dir"]],
    [["--list", "--toolset", "mail"]],
    [["--list", "--no-toolset"]],
    [["--list", "--model", "faux/faux-2"]],
    [["--list", "--no-model"]],
    [["--list", "--topic", "work", "--conversation", "3"]],
    // --here stands where a topic's name or a directory would: it cannot also be given.
    [["--here", "--topic", "work"]],
    [["--here", "--conversation", "3"]],
    [["--here", "--dir", "/repo"]],
    [["--here", "--no-dir"]],
    [["--list", "--here", "--topic", "work"]],
    [["--set-topic", "work", "--here", "--dir", "/repo"]],
    [["--set-topic", "work", "--here", "--no-dir"]],
    [["--topics", "--here"]],
  ])("%j is a usage error", (args) => {
    expect(() => attachInvocationOf(args)).toThrow(UsageError);
  });

  it.each<string[][]>([
    [["--set-topic", "Work"]],
    [["--set-topic", ""]],
    [["--set-topic", "work", "--toolset"]],
    [["--set-topic", "work", "--model"]],
    [["--list", "--topic", "Work"]],
    [["--list", "--topic"]],
  ])("%j is a usage error: a name off the rule, or none at all", (args) => {
    expect(() => attachInvocationOf(args)).toThrow(UsageError);
  });
});

// ---------------------------------------------------------------------------
// `--here`, resolved against the answering daemon (design sec-5, DEC-014): the
// git root, one silent lookup, then the daemon's own profile and its topics.
// ---------------------------------------------------------------------------

/** A `topics` reply as the daemon sends it; `profile` is the answering daemon's own. */
const topicsReply = (
  profile: "host" | "room",
  topics: { name: string; cwd?: string }[],
): TopicsMessage => ({ type: "topics", profile, topics });

/** A stub daemon answering every connection's lookup with `reply`, and what it heard. */
async function answering(
  reply: TopicsMessage,
  at?: string,
): Promise<{ path: string; fake: FakeDaemon }> {
  const path = at ?? (await socketPath());
  const fake = await fakeDaemon(path, (socket) => {
    socket.write(encodeLine(reply));
  });
  return { path, fake };
}

/** The git-root lookup, stubbed: `resolveHere` takes it, so no test runs git. */
const rootAt =
  (root: string | undefined): (() => string | undefined) =>
  () =>
    root;

/** `args`'s `--here` resolved against the daemon at `path`, the git root stubbed to `root`. */
const resolvedHere = (
  args: string[],
  path: string,
  root: string | undefined,
  errors: Writable = new PassThrough(),
): Promise<ResolvedInvocation> => resolveHere(attachInvocationOf(args), path, errors, rootAt(root));

/** What `resolveHere` refuses with: the one line `attach-main` prints, then exit 1. */
const refusalOf = async (run: Promise<unknown>): Promise<string> => messageOf(await rejection(run));

/** The frames the daemon heard, once the client is gone: a refusal sends nothing after the lookup. */
async function framesHeard(fake: FakeDaemon): Promise<readonly string[]> {
  await fake.lines.next((line) => line.includes('"topics":true'));
  fake.destroy();
  await fake.closed;
  return fake.lines.items;
}

describe("resolveHere: one exact match (EX-1)", () => {
  it("substitutes the one topic at the git root, for an attach and for a listing", async () => {
    const { path } = await answering(
      topicsReply("host", [
        { name: "default" },
        { name: "work", cwd: "/repo" },
        { name: "nested", cwd: "/repo/sub" },
      ]),
    );
    const attaching = await resolvedHere(["--here"], path, "/repo");
    expect(attaching).toMatchObject({
      target: { kind: "topic", name: "work", new: false },
      inputMode: "lines",
    });

    const listing = await resolvedHere(["--list", "--here"], path, "/repo");
    expect(listing.mode).toBe("list");
    if (listing.mode === "list") {
      expect(requestFrameOf(listing)).toEqual({ type: "list", topic: "work" });
    }
  });

  it("leaves an invocation with no --here alone, without asking the daemon", async () => {
    // No daemon listens at this path: a lookup would fail, so this proves none was made.
    const path = await socketPath();
    const invocation = attachInvocationOf(["--topic", "work"]);
    expect(await resolveHere(invocation, path, new PassThrough(), rootAt("/repo"))).toEqual(
      invocation,
    );
  });
});

describe("resolveHere: refusals (EX-2)", () => {
  it("refuses outside a git repository, and sends nothing at all", async () => {
    const path = await socketPath();
    expect(await refusalOf(resolvedHere(["--here"], path, undefined))).toBe(
      "--here needs a git repository: none is above this directory",
    );
  });

  it("refuses a room daemon's topics: the answering daemon's own profile decides", async () => {
    const { path, fake } = await answering(
      topicsReply("room", [{ name: "work", cwd: "/home/room/repo" }]),
    );
    const refusal = refusalOf(resolvedHere(["--here"], path, "/repo"));
    expect(await refusal).toBe(
      "--here needs a host daemon: this daemon runs under room, so its topic directories are room paths, not this shell's",
    );
    expect(await framesHeard(fake)).toHaveLength(1);
  });

  it("refuses when no topic has the git root as its directory", async () => {
    const { path, fake } = await answering(
      topicsReply("host", [{ name: "default" }, { name: "work", cwd: "/elsewhere" }]),
    );
    const run = resolvedHere(["--list", "--here"], path, "/repo");
    await expect(run).rejects.toBeInstanceOf(HereRefusedError);
    expect(await refusalOf(run)).toBe("no topic has directory /repo");
    expect(await framesHeard(fake)).toHaveLength(1);
  });

  it("refuses several matches, naming them, rather than picking one", async () => {
    const { path, fake } = await answering(
      topicsReply("host", [
        { name: "alpha", cwd: "/repo" },
        { name: "beta", cwd: "/repo" },
      ]),
    );
    const refusal = refusalOf(resolvedHere(["--here"], path, "/repo"));
    expect(await refusal).toBe("topics alpha, beta have directory /repo; name one with --topic");
    expect(await framesHeard(fake)).toHaveLength(1);
  });
});

describe("resolveHere: --set-topic --here (EX-3)", () => {
  it.each<[string, { name: string; cwd?: string }[]]>([
    ["no existing match", [{ name: "default" }]],
    ["one existing match", [{ name: "work", cwd: "/repo" }]],
    [
      "several existing matches",
      [
        { name: "alpha", cwd: "/repo" },
        { name: "beta", cwd: "/repo" },
      ],
    ],
  ])("writes the git root as the directory, with %s", async (_case, topics) => {
    const { path } = await answering(topicsReply("host", topics));
    const resolved = await resolvedHere(["--set-topic", "fresh", "--here"], path, "/repo");
    expect(resolved.mode).toBe("set-topic");
    if (resolved.mode === "set-topic") {
      expect(resolved.cwd).toBe("/repo");
      expect(requestFrameOf(resolved)).toEqual({ type: "topic", name: "fresh", cwd: "/repo" });
    }
  });

  it("keeps the toolset the write was given when --here names the directory (PHASE-04 VT-2)", async () => {
    const { path } = await answering(topicsReply("host", []));
    const resolved = await resolvedHere(
      ["--set-topic", "fresh", "--here", "--toolset", "mail"],
      path,
      "/repo",
    );
    expect(resolved.mode).toBe("set-topic");
    if (resolved.mode === "set-topic") {
      expect(resolved.cwd).toBe("/repo");
      expect(resolved.toolset).toBe("mail");
      expect(requestFrameOf(resolved)).toEqual({
        type: "topic",
        name: "fresh",
        cwd: "/repo",
        toolset: "mail",
      });
    }
  });

  it("keeps the model the write was given when --here names the directory (SL-010 PHASE-04)", async () => {
    const { path } = await answering(topicsReply("host", []));
    const resolved = await resolvedHere(
      ["--set-topic", "fresh", "--here", "--model", "faux/faux-2"],
      path,
      "/repo",
    );
    expect(resolved.mode).toBe("set-topic");
    if (resolved.mode === "set-topic") {
      expect(resolved.cwd).toBe("/repo");
      expect(resolved.model).toBe("faux/faux-2");
      expect(requestFrameOf(resolved)).toEqual({
        type: "topic",
        name: "fresh",
        cwd: "/repo",
        model: "faux/faux-2",
      });
    }
  });

  it("refuses against a room daemon, writing nothing", async () => {
    const { path, fake } = await answering(topicsReply("room", []));
    const refusal = refusalOf(resolvedHere(["--set-topic", "fresh", "--here"], path, "/repo"));
    expect(await refusal).toContain("--here needs a host daemon");
    expect(await framesHeard(fake)).toHaveLength(1);
  });
});

describe("resolveHere: the lookup is silent (EX-4)", () => {
  it("--list --here writes to neither stdout nor stderr: its caller renders the reply", async () => {
    const write = vi.spyOn(process.stdout, "write");
    onTestFinished(() => {
      write.mockRestore();
    });
    const { path } = await answering(topicsReply("host", [{ name: "work", cwd: "/repo" }]));
    const errors = new PassThrough();
    const errorText = collect(errors);
    const resolved = await resolvedHere(["--list", "--here"], path, "/repo", errors);
    expect(write).not.toHaveBeenCalled();
    expect(errorText()).toBe("");
    expect(resolved.mode).toBe("list");
  });
});

describe("resolveHere: the real git root (EX-1)", () => {
  it("finds the repository above the shell's directory when no lookup is injected", async () => {
    const tmp = await tempDir();
    onTestFinished(tmp.cleanup);
    // The physical path: `process.cwd()` resolves symlinks, so the topic must name it that way.
    const repo = await realpath(tmp.dir);
    await mkdir(join(repo, ".git"));
    await mkdir(join(repo, "sub"));
    const before = process.cwd();
    process.chdir(join(repo, "sub"));
    onTestFinished(() => {
      process.chdir(before);
    });
    const { path } = await answering(topicsReply("host", [{ name: "work", cwd: repo }]));
    const resolved = await resolveHere(attachInvocationOf(["--here"]), path, new PassThrough());
    expect(resolved).toMatchObject({ target: { kind: "topic", name: "work" } });
  });
});

describe("resolveHere: the lookup's wait", () => {
  it("waits for a starting daemon as long as an attach would, not a listing's second", async () => {
    const path = await socketPath();
    const resolving = resolvedHere(["--here"], path, "/repo");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await answering(topicsReply("host", [{ name: "work", cwd: "/repo" }]), path);
    expect(await resolving).toMatchObject({ target: { kind: "topic", name: "work" } });
  });
});

// ---------------------------------------------------------------------------
// SL-013 PHASE-02 (VT-2): the new Emacs output mode, its executable hello and
// capability negotiation. The executable is the public seam here: `--emacs-v1`
// must be a distinct parser mode, print one bounded hello JSON line before any
// socket is resolved, carry `capabilities:["sl013-v1"]` in its first attach
// frame, and fail closed against an old daemon or a non-granting one.
// ---------------------------------------------------------------------------

const CAPABILITY = "sl013-v1";
const ATTACH_MAIN = new URL("../src/attach-main.ts", import.meta.url).pathname;
const V1_FRAMES = {
  target: { kind: "root" },
  inputMode: "frames",
  presentation: "emacs-v1",
} as const;

describe("attachInvocationOf: --emacs-v1", () => {
  it.each<[string[], unknown]>([
    [["--emacs-v1"], V1_FRAMES],
    [["--emacs-v1", "--conversation", "3"], { ...V1_FRAMES, target: { kind: "existing", id: 3 } }],
    [["--emacs-v1", "--new", "--cwd", "/x"], { ...V1_FRAMES, target: { kind: "new", cwd: "/x" } }],
    [
      ["--emacs-v1", "--topic", "work"],
      { ...V1_FRAMES, target: { kind: "topic", name: "work", new: false } },
    ],
  ])("%j parses as the negotiated Emacs mode", (args, invocation) => {
    expect(attachInvocationOf(args)).toEqual(invocation);
  });

  it("is distinct from the legacy --emacs mode", () => {
    expect(attachInvocationOf(["--emacs-v1"])).toMatchObject({
      inputMode: "frames",
      presentation: "emacs-v1",
    });
    expect(attachInvocationOf(["--emacs"])).toMatchObject({ presentation: "emacs" });
  });

  it.each<string[][]>([
    [["--emacs-v1", "--emacs"]],
    [["--emacs", "--emacs-v1"]],
    [["--emacs-v1", "--list"]],
    [["--list", "--emacs-v1"]],
    [["--emacs-v1", "--topics"]],
    [["--emacs-v1", "--models"]],
    [["--emacs-v1", "--set-topic", "work"]],
  ])("%j is a usage error: the two output modes are exclusive", (args) => {
    expect(() => attachInvocationOf(args)).toThrow(UsageError);
  });
});

interface AttachRun {
  stdout: () => string;
  stderr: () => string;
  exited: () => boolean;
  exit: Promise<number | null>;
  kill: () => Promise<void>;
}

/** The attach executable in `env`, with `args`; stdin is closed when `stdinText` is given. */
function startAttachWith(
  env: Readonly<Record<string, string | undefined>>,
  args: string[],
  stdinText?: string,
): AttachRun {
  const child = spawn(process.execPath, [ATTACH_MAIN, ...args], {
    env: {
      ...env,
      ...(process.execArgv.length > 0 ? { NODE_OPTIONS: process.execArgv.join(" ") } : {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  let exited = false;
  const exit = new Promise<number | null>((resolve) => {
    child.on("close", (code) => {
      exited = true;
      resolve(code ?? null);
    });
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    out += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    err += chunk;
  });
  child.stdin.on("error", () => undefined);
  if (stdinText !== undefined) {
    child.stdin.end(stdinText);
  }
  return {
    stdout: () => out,
    stderr: () => err,
    exited: () => exited,
    exit,
    kill: async (): Promise<void> => {
      if (!exited) {
        child.kill("SIGKILL");
        await exit;
      }
    },
  };
}

/** The attach executable on `path`, with `args`; stdin is closed when `stdinText` is given. */
function startAttach(path: string, args: string[], stdinText?: string): AttachRun {
  return startAttachWith({ ...process.env, MALEBOLGE_SOCKET: path }, args, stdinText);
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  run: AttachRun,
  done: () => boolean,
  what: string,
  ms = 1_500,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${what}: stdout=${JSON.stringify(run.stdout())} ` +
          `stderr=${JSON.stringify(run.stderr())}`,
      );
    }
    if (run.exited()) {
      return;
    }
    await delay(10);
  }
}

const firstLine = (text: string): string => text.split("\n")[0] ?? "";

/** The first attach frame, or the executable's failure if it exits before sending one. */
const firstAttachFrame = async (fake: FakeDaemon, run: AttachRun): Promise<unknown> => {
  const line = await Promise.race([
    fake.lines.next((value) => value.includes('"attach"')),
    run.exit.then(() => {
      throw new Error(`attach exited before a frame: ${run.stderr()}`);
    }),
  ]);
  return JSON.parse(line);
};

describe("attach --emacs-v1 executable hello", () => {
  it("prints one bounded hello JSON record first, before resolving a socket", async () => {
    const path = await socketPath();
    const run = startAttach(path, ["--emacs-v1"]);
    try {
      await waitFor(run, () => run.stdout().includes("\n") || run.exited(), "the hello record");
      const line = firstLine(run.stdout());
      expect(line).not.toBe("");
      expect(JSON.parse(line)).toMatchObject({ type: "hello" });
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(8192);
    } finally {
      await run.kill();
    }
  });

  it("leaves the legacy --emacs output free of a hello record", async () => {
    const path = await socketPath();
    const run = startAttach(path, ["--emacs"]);
    try {
      // It is waiting to connect, but must not have emitted a control record first.
      await delay(300);
      expect(run.stdout()).not.toContain('"hello"');
    } finally {
      await run.kill();
    }
  });
});

describe("attach --emacs-v1 capability negotiation", () => {
  it("requests sl013-v1 in its first attach frame", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const run = startAttach(path, ["--emacs-v1"]);
    try {
      await waitFor(run, () => run.stdout().includes("\n") || run.exited(), "hello");
      expect(await firstAttachFrame(fake, run)).toEqual({
        type: "attach",
        capabilities: [CAPABILITY],
      });
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  it("keeps a legacy --emacs attach frame unchanged", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const run = startAttach(path, ["--emacs"]);
    try {
      expect(await firstAttachFrame(fake, run)).toEqual({ type: "attach" });
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  it("fails closed with restart guidance when an old daemon refuses capabilities", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine({ type: "error", message: "attach: unknown key capabilities" }));
    });
    const run = startAttach(path, ["--emacs-v1"], '{"type":"input","content":"draft"}\n');
    try {
      await waitFor(run, () => run.exited(), "the refusal to stop the executable");
      expect(await run.exit).not.toBe(0);
      const hello = firstLine(run.stdout());
      expect(hello).not.toBe("");
      expect(JSON.parse(hello)).toMatchObject({ type: "hello" });
      expect(run.stderr()).toMatch(/sl013-v1|capabilit/);
      expect(run.stderr()).toMatch(/restart|update/);
      expect(fake.lines.items.filter((line) => line.includes('"input"'))).toHaveLength(0);
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  it("fails closed when the daemon attaches without granting sl013-v1", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine({ type: "attached", conversation: 1 }));
    });
    const run = startAttach(path, ["--emacs-v1"], '{"type":"input","content":"draft"}\n');
    try {
      await waitFor(run, () => run.exited(), "the missing grant to stop the executable");
      expect(await run.exit).not.toBe(0);
      const hello = firstLine(run.stdout());
      expect(hello).not.toBe("");
      expect(JSON.parse(hello)).toMatchObject({ type: "hello" });
      expect(run.stderr()).toMatch(/sl013-v1|capabilit|incompatible/);
      expect(fake.lines.items.filter((line) => line.includes('"input"'))).toHaveLength(0);
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  // The acknowledgement must be exactly what this connection asked for (design
  // sec-compatibility): a wider grant, an empty one, a bare string, or a grant on
  // a connection that asked for nothing are all incompatible pairings, and none
  // of them may send an operator input.
  it.each<{
    name: string;
    args: string[];
    capabilities: unknown;
    diagnostics: "stderr" | "stdout";
  }>([
    {
      name: "a grant wider than the one asked for",
      args: ["--emacs-v1"],
      capabilities: [CAPABILITY, "sl013-v2"],
      diagnostics: "stderr",
    },
    {
      name: "an empty grant",
      args: ["--emacs-v1"],
      capabilities: [],
      diagnostics: "stderr",
    },
    {
      name: "a bare string grant",
      args: ["--emacs-v1"],
      capabilities: CAPABILITY,
      diagnostics: "stderr",
    },
    {
      name: "a grant on a legacy --emacs connection that asked for nothing",
      args: ["--emacs"],
      // The legacy mode renders its notices on stdout; only `--emacs-v1` keeps stdout framed.
      diagnostics: "stdout",
      capabilities: [CAPABILITY],
    },
  ])("fails closed on $name, sending no input", async ({ args, capabilities, diagnostics }) => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine({ type: "attached", conversation: 1, capabilities }));
    });
    const run = startAttach(path, args, '{"type":"input","content":"draft"}\n');
    try {
      await waitFor(run, () => run.exited(), "the bad acknowledgement to stop the executable");
      expect(await run.exit).not.toBe(0);
      const said = diagnostics === "stderr" ? run.stderr() : run.stdout();
      expect(said).toMatch(/sl013-v1|capabilit|incompatible/);
      expect(fake.lines.items.filter((line) => line.includes('"input"'))).toHaveLength(0);
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  it("bounds the capability wait when no acknowledgement arrives", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path);
    const [input, output] = [new PassThrough(), new PassThrough()];
    const done = attach(path, input, output, {
      target: { kind: "root" },
      inputMode: "frames",
      presentation: "emacs",
      // Expected public seam: the capability ack has its own bound, so a silent
      // daemon cannot hold the client until the connect wait expires.
      capabilities: [CAPABILITY],
      capabilityWait: { intervalMs: 10, timeoutMs: 60 },
    });
    try {
      const error = await rejection(
        Promise.race([
          done,
          delay(1_000).then(() => {
            throw new Error("the capability wait did not settle");
          }),
        ]),
      );
      expect(error).toBeInstanceOf(NotAttachedError);
      expect(messageOf(error)).toMatch(/sl013-v1|capabilit|timed out/);
    } finally {
      input.end();
      fake.destroy();
    }
  });

  it("refuses the framed mode with no diagnostics stream, writing nothing to stdout", async () => {
    const path = await socketPath();
    const [input, output] = [new PassThrough(), new PassThrough()];
    const printed = collect(output);
    try {
      const error = await rejection(attach(path, input, output, { presentation: "emacs-v1" }));
      expect(messageOf(error)).toBe(
        "the framed --emacs-v1 mode needs a diagnostics stream; stdout carries records only",
      );
      // A stray write would have reached the readable side by the next tick.
      await delay(10);
      expect(printed()).toBe("");
    } finally {
      input.end();
    }
  });
});

// The framed mode's stdout carries typed JSON records only (design sec-queue-view):
// every write is one line with an explicit type, and a `text` record carries
// exactly the text the legacy `--emacs` presentation renders for the same event.
// Queue, admission and settlement records are later phases; no other type exists yet.
const RECORD_TYPES = new Set(["hello", "text", "queue", "admission", "settlement"]);

/** `stdout`'s complete lines as records: a line that is not a JSON object fails the test. */
function stdoutRecords(stdout: string): JsonRecord[] {
  const complete = stdout.slice(0, stdout.lastIndexOf("\n") + 1);
  if (complete === "") {
    return [];
  }
  return complete
    .slice(0, -1)
    .split("\n")
    .map((line): JsonRecord => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error(`not a JSON record: ${JSON.stringify(line)}`);
      }
      if (!isRecord(value)) {
        throw new Error(`not a JSON record object: ${JSON.stringify(line)}`);
      }
      return value;
    });
}

/** A user turn as the daemon sends it in a snapshot. */
const userEntry = (text: string): JsonRecord => ({
  kind: "pi.user",
  model: [{ role: "user", content: text }],
});

/** An assistant answer as the daemon sends it; its text may hold newlines and controls. */
const assistantEntry = (text: string): JsonRecord => ({
  kind: "pi.assistant",
  model: [{ role: "assistant", content: [{ type: "text", text }] }],
});

const snapshotOf = (entries: unknown[]): JsonRecord => ({
  type: "snapshot",
  entries,
  tools: [],
  nestedTools: [],
  compactions: [],
  inbox: [],
  agent: {},
  usage: {},
});

/** The multi-line answer both modes must carry as the same text. */
const MULTILINE = "first line\nsecond line\n\nfourth line";

/**
 * A daemon that binds the connection, replays a snapshot, then ends one more
 * multi-line answer. It acknowledges exactly `capabilities`: the framed client
 * asks for `sl013-v1`, a legacy `--emacs` client for nothing.
 */
const scriptedDaemon = (path: string, capabilities?: readonly string[]): Promise<FakeDaemon> =>
  fakeDaemon(path, (socket) => {
    socket.write(
      encodeLine({
        type: "attached",
        conversation: 1,
        ...(capabilities === undefined ? {} : { capabilities: [...capabilities] }),
      }),
    );
    const entries = [userEntry("hi"), assistantEntry(MULTILINE)];
    socket.write(encodeLine(snapshotOf(entries)));
    socket.write(encodeLine({ type: "message_end", entry: assistantEntry("tail one\ntail two") }));
  });

/** The transcript both runs print once the scripted daemon has said everything: its last line. */
const TRANSCRIPT_END = "tail two";

describe("attach --emacs-v1 text framing", () => {
  it("writes one typed JSON record per stdout line, text escaped so newlines stay in one record", async () => {
    const path = await socketPath();
    const fake = await scriptedDaemon(path, [CAPABILITY]);
    const run = startAttach(path, ["--emacs-v1"]);
    try {
      await waitFor(run, () => run.stdout().includes(TRANSCRIPT_END), "the framed transcript");
      const records = stdoutRecords(run.stdout());
      const types = records.map((record) => record["type"]);
      // The hello record stays first, and nothing outside the typed set is written.
      expect(types[0]).toBe("hello");
      expect(types.filter((type) => !RECORD_TYPES.has(String(type)))).toEqual([]);
      // This phase frames text and hello only: no raw transcript line reaches stdout.
      expect(types.filter((type) => type !== "hello" && type !== "text")).toEqual([]);
      const texts = records
        .filter((record) => record["type"] === "text")
        .map((record) => record["text"]);
      expect(texts).not.toHaveLength(0);
      // A record carrying multi-line text is still one stdout line, JSON escaped.
      expect(texts.filter((text) => typeof text === "string" && text.includes("\n"))).not.toEqual(
        [],
      );
      // Every newline in stdout ends a record: no write of the transcript broke a line.
      expect(run.stdout().split("\n").length).toBe(records.length + 1);
      expect(run.stdout()).not.toContain(MULTILINE);
      expect(texts.join("")).toContain(MULTILINE);
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  it("carries exactly the text --emacs renders, whose stdout is unchanged", async () => {
    const framedPath = await socketPath();
    const framedFake = await scriptedDaemon(framedPath, [CAPABILITY]);
    const framed = startAttach(framedPath, ["--emacs-v1"]);
    try {
      await waitFor(
        framed,
        () => framed.stdout().includes(TRANSCRIPT_END),
        "the framed transcript",
      );
      const texts = stdoutRecords(framed.stdout())
        .filter((record) => record["type"] === "text")
        .map((record) => String(record["text"]));
      const legacyPath = await socketPath();
      const legacyFake = await scriptedDaemon(legacyPath);
      const legacy = startAttach(legacyPath, ["--emacs"]);
      try {
        await waitFor(
          legacy,
          () => legacy.stdout().includes(TRANSCRIPT_END),
          "the emacs transcript",
        );
        // The legacy mode prints on stdout exactly the text the framed mode sends as
        // `text` records — the client's own notices included, so an operator sees the
        // same transcript either way.
        expect(legacy.stdout()).toBe(texts.join(""));
        expect(texts[0]).toBe("[status] connected\n");
        expect(framed.stderr()).not.toContain("[status] connected");
      } finally {
        await legacy.kill();
        legacyFake.destroy();
      }
    } finally {
      await framed.kill();
      framedFake.destroy();
    }
  });

  it("says a refused attach on stderr, leaving records alone on stdout", async () => {
    const path = await socketPath();
    const fake = await fakeDaemon(path, (socket) => {
      socket.write(encodeLine({ type: "error", message: "attach: no such conversation 9" }));
    });
    const run = startAttach(path, ["--emacs-v1"]);
    try {
      await waitFor(run, () => run.exited(), "the refusal to stop the executable");
      expect(await run.exit).not.toBe(0);
      // stdout stays a record channel: the hello, and the notice that the socket was
      // connected. The refusal's explanation is a diagnostic, so it is stderr's.
      expect(stdoutRecords(run.stdout()).map((record) => record["type"])).toEqual([
        "hello",
        "text",
      ]);
      expect(run.stdout()).not.toContain("no such conversation 9");
      expect(run.stderr()).toContain("no such conversation 9");
    } finally {
      await run.kill();
      fake.destroy();
    }
  });

  it("says a usage refusal on stderr, with stdout empty and exit 2", async () => {
    const path = await socketPath();
    const run = startAttach(path, ["--emacs-v1", "--emacs"]);
    try {
      expect(await run.exit).toBe(2);
      expect(run.stdout()).toBe("");
      expect(run.stderr()).toContain("usage: malebolge-attach");
    } finally {
      await run.kill();
    }
  });

  // No daemon answers, so the connect wait runs its full ten seconds before failing.
  it("says a connect failure on stderr, leaving only the hello record on stdout", async () => {
    const path = await socketPath();
    const run = startAttach(path, ["--emacs-v1"]);
    try {
      expect(await run.exit).not.toBe(0);
      expect(stdoutRecords(run.stdout()).map((record) => record["type"])).toEqual(["hello"]);
      expect(run.stderr()).toMatch(/cannot connect/);
    } finally {
      await run.kill();
    }
  }, 20_000);
});

describe("attach --emacs-v1 old-daemon skew", () => {
  it("names capabilities as version skew and tells the operator to restart", () => {
    expect(skewOf("attach: unknown key capabilities")).toBe("capabilities");
    expect(skewHint("capabilities")).toMatch(/restart|update/);
  });
});

// ---------------------------------------------------------------------------
// SL-013 PHASE-07 (VT-1): `--help`. The grammar module owns the guide beside the
// refusals it explains, so help is answered before any configuration, socket or
// parser refusal, and the entry script only prints it. The guide is checked
// against the parser here: the option vocabulary, the examples it shows, and
// every combination it says is refused.
// ---------------------------------------------------------------------------

/** What the client is called: the program name each example line starts with. */
const PROGRAM = "malebolge-attach";

/** Every command line the guide shows, as argv: a line that is the program and its options. */
const examplesIn = (help: string): string[][] =>
  help
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line === PROGRAM || line.startsWith(`${PROGRAM} `))
    .map((line) => line.split(" ").slice(1));

/** `process.env` without the named variables: the environment a client starts in. */
const envWithout = (...names: string[]): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !names.includes(name)));

/** A profile the client cannot resolve, and no socket to save it the lookup. */
const invalidProfile = (): Record<string, string | undefined> => ({
  ...envWithout("MALEBOLGE_SOCKET"),
  MALEBOLGE_PROFILE: "not-a-profile",
});

/** What a client with no environment at all sees: no socket, no profile, no runtime directory. */
const absentEnv = (): Record<string, string | undefined> =>
  envWithout("MALEBOLGE_SOCKET", "MALEBOLGE_PROFILE", "XDG_RUNTIME_DIR");

describe("helpRequested", () => {
  it.each<[string[]]>([
    [[]],
    [["--new"]],
    [["--topic", "work"]],
    [["--emacs", "--emacs-v1"]],
    [["--list"]],
  ])("%j does not ask for help", (args) => {
    expect(helpRequested(args)).toBe(false);
  });

  it.each<[string[]]>([
    [["--help"]],
    [["--new", "--cwd", "/x", "--help"]],
    [["--emacs-v1", "--new", "--help"]],
    // A combination the parser refuses, and a value it would refuse: help wins.
    [["--topics", "--here", "--help"]],
    [["--conversation", "0", "--help"]],
    [["--help", "--unknown-option"]],
  ])("%j asks for help", (args) => {
    expect(helpRequested(args)).toBe(true);
  });

  it("does not ask for help merely because the parser would refuse", () => {
    expect(usageErrorOf(["--topics", "--here"])).toBe("here and topics are exclusive");
    expect(helpRequested(["--topics", "--here"])).toBe(false);
  });
});

describe("the guide against the grammar", () => {
  it("uses only command lines the parser accepts", () => {
    const examples = examplesIn(HELP);
    expect(examples.length).toBeGreaterThan(5);
    for (const args of examples) {
      expect(
        () => attachInvocationOf(args),
        `the guide's example: ${args.join(" ")}`,
      ).not.toThrow();
    }
  });

  it("shows an example for every option the parser reads", () => {
    const examples = examplesIn(HELP);
    const undemonstrated = ATTACH_OPTIONS.filter(
      (name) => !examples.some((args) => args.includes(`--${name}`)),
    );
    expect(undemonstrated).toEqual([]);
    // `--help` itself is answered before the parser, so it is no `ATTACH_OPTIONS` name.
    expect(HELP).toContain("--help");
  });

  // Each refusal the grammar implements, with the one line it gives. The guide
  // must state that combination: a rule the parser adds without help text fails
  // here, because a refusal names its flags from the same vocabulary.
  it.each<[string[], string]>([
    [["--topics", "--list"], "topics and list are exclusive"],
    [["--models", "--list"], "models and list are exclusive"],
    [["--list", "--new"], "list and new are exclusive"],
    [["--set-topic", "work", "--new"], "set-topic and new are exclusive"],
    [["--here", "--conversation", "3"], "here and conversation are exclusive"],
    [["--conversation", "3", "--topic", "work"], "conversation and topic are exclusive"],
    [["--conversation", "3", "--new"], "conversation and new are exclusive"],
    [["--cwd", "/x"], "cwd needs new"],
    [["--topic", "work", "--cwd", "/x"], "cwd needs new"],
    [["--dir", "/x"], "dir needs set-topic"],
    [["--toolset", "mail"], "toolset needs set-topic"],
    [["--model", "REF"], "model needs set-topic"],
    [["--no-dir"], "dir needs set-topic"],
    [["--no-toolset"], "toolset needs set-topic"],
    [["--no-model"], "model needs set-topic"],
    [["--set-topic", "work", "--dir", "/x", "--no-dir"], "dir and no-dir are exclusive"],
    [
      ["--set-topic", "work", "--toolset", "mail", "--no-toolset"],
      "toolset and no-toolset are exclusive",
    ],
    [["--set-topic", "work", "--model", "REF", "--no-model"], "model and no-model are exclusive"],
    [["--emacs", "--emacs-v1"], "emacs and emacs-v1 are exclusive"],
    [["--conversation", "0"], "conversation must be a positive integer"],
    [["--conversation", "3x"], "conversation must be a positive integer"],
    [["--topic", "Work!"], "topic must match [a-z0-9][a-z0-9._-]{0,63}"],
  ])("%j is refused as %j, and the guide says so", (args, reason) => {
    expect(usageErrorOf(args)).toBe(reason);
    // The flags the refusal names, read out of the grammar's own vocabulary.
    const flags = reason.split(/\s+/).filter((word) => ATTACH_OPTIONS.includes(word));
    expect(flags.length).toBeGreaterThan(0);
    const stated = HELP.split("\n").find((line) =>
      flags.every((flag) => line.includes(`--${flag}`)),
    );
    expect(stated, `${reason} is not stated in one line of the guide`).toBeDefined();
  });

  it("keeps one usage string: the guide carries no second `usage:` line", () => {
    expect(USAGE.startsWith(`usage: ${PROGRAM}`)).toBe(true);
    expect(HELP).not.toContain("usage:");
  });
});

describe("attach --help", () => {
  it("prints the guide and exits 0 with an invalid environment", async () => {
    // Negative control: this environment stops the client before it attaches.
    const blocked = startAttachWith(invalidProfile(), []);
    try {
      expect(await blocked.exit).not.toBe(0);
      expect(blocked.stderr()).toContain("MALEBOLGE_PROFILE");
    } finally {
      await blocked.kill();
    }
    const run = startAttachWith(invalidProfile(), ["--help"]);
    try {
      expect(await run.exit).toBe(0);
      expect(run.stdout()).toBe(`${HELP}\n`);
      expect(run.stderr()).toBe("");
    } finally {
      await run.kill();
    }
  });

  it("prints the guide and exits 0 with no environment at all", async () => {
    // Negative control: with nothing set the client cannot resolve a socket.
    const blocked = startAttachWith(absentEnv(), []);
    try {
      expect(await blocked.exit).not.toBe(0);
      expect(blocked.stderr()).toContain("XDG_RUNTIME_DIR");
    } finally {
      await blocked.kill();
    }
    const run = startAttachWith(absentEnv(), ["--help"]);
    try {
      expect(await run.exit).toBe(0);
      expect(run.stdout()).toBe(`${HELP}\n`);
      expect(run.stderr()).toBe("");
    } finally {
      await run.kill();
    }
  });

  it("wins over a combination the parser refuses", async () => {
    const run = startAttachWith(absentEnv(), ["--topics", "--here", "--help"]);
    try {
      expect(await run.exit).toBe(0);
      expect(run.stdout()).toBe(`${HELP}\n`);
      expect(run.stderr()).toBe("");
    } finally {
      await run.kill();
    }
  });

  it("wins over valid flags, printing no hello record and no transcript", async () => {
    const run = startAttachWith(invalidProfile(), ["--emacs-v1", "--new", "--cwd", "/x", "--help"]);
    try {
      // Exit 0 without a wait: nothing was resolved and no socket was opened.
      expect(await run.exit).toBe(0);
      expect(run.stdout()).toBe(`${HELP}\n`);
      expect(run.stderr()).toBe("");
    } finally {
      await run.kill();
    }
  });

  it("leaves the refusal path printing the reason and the usage, exit 2", async () => {
    const run = startAttachWith(absentEnv(), ["--emacs-v1", "--emacs"]);
    try {
      expect(await run.exit).toBe(2);
      expect(run.stdout()).toBe("");
      expect(run.stderr()).toBe(`emacs and emacs-v1 are exclusive\n${USAGE}\n`);
    } finally {
      await run.kill();
    }
  });
});
