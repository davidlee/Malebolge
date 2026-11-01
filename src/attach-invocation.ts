// The command line: what malebolge-attach was asked to do, and what it refuses
// before any socket exists. Parsing only, except `--here`, which is left as a
// marker for `resolveHere` to resolve against the answering daemon.

import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { messageOf } from "./message-of.ts";
import { gitRootOf } from "./project-context.ts";
import { type AttachTarget, type TopicSummary, topicNameOf } from "./protocol.ts";
import type { Presentation } from "./render.ts";
import { requestFrameOf, request } from "./request.ts";
import type { ConnectWait } from "./unix-socket.ts";

/** A request runs against a daemon that is already up, and Emacs calls a listing synchronously. */
const LIST_WAIT: ConnectWait = { intervalMs: 200, timeoutMs: 1_000 };

/** An attach may race `malebolge-start`, so it waits for the daemon to begin listening. */
export const ATTACH_WAIT: ConnectWait = { intervalMs: 200, timeoutMs: 10_000 };

/** A refused command line: `attach-main` prints the usage and exits 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** The flags as parsed, before their combination is checked. */
interface AttachArgs {
  conversation?: string;
  topic?: string;
  cwd?: string;
  dir?: string;
  setTopic?: string;
  toolset?: string;
  model?: string;
  isNew: boolean;
  here: boolean;
  emacs: boolean;
  /** The negotiated Emacs mode: it frames records and requires the `sl013-v1` grant. */
  emacsV1: boolean;
  list: boolean;
  topics: boolean;
  models: boolean;
  noDir: boolean;
  noToolset: boolean;
  noModel: boolean;
}

/** The options `parseArgs` reads, named as the user writes them. */
const OPTIONS = {
  conversation: { type: "string" },
  topic: { type: "string" },
  new: { type: "boolean" },
  cwd: { type: "string" },
  dir: { type: "string" },
  here: { type: "boolean" },
  "set-topic": { type: "string" },
  toolset: { type: "string" },
  model: { type: "string" },
  emacs: { type: "boolean" },
  "emacs-v1": { type: "boolean" },
  list: { type: "boolean" },
  topics: { type: "boolean" },
  models: { type: "boolean" },
  "no-dir": { type: "boolean" },
  "no-toolset": { type: "boolean" },
  "no-model": { type: "boolean" },
} as const;

/** The options the user writes, named as they write them: the grammar's own vocabulary. */
export const ATTACH_OPTIONS: readonly string[] = Object.keys(OPTIONS);

/** The terse grammar a refused command line prints after its one-line reason. */
export const USAGE = [
  "usage: malebolge-attach [--list [--topic NAME | --here]] | [--topics] | [--models]",
  " | [--set-topic NAME [--dir DIR | --no-dir | --here] [--toolset NAME | --no-toolset] [--model REF | --no-model]]",
  " | [--conversation N | --new [--cwd DIR] | (--topic NAME | --here) [--new [--cwd DIR]]] [--emacs | --emacs-v1]",
].join("\n");

/** The guide `--help` prints: what each form is for, and what the parser refuses. */
export const HELP = `malebolge-attach: one conversation at a time, from a terminal or from Emacs.

  --help prints this guide and exits 0, whatever else the command line holds.

  A form either attaches to a conversation and carries what you type into it,
  or asks the daemon one question and prints the answer. Every form talks to a
  daemon that is already running, over its unix socket; none of them starts one.
  README.md has the longer story: Emacs session, Execution profiles, Where tools
  run.

WHERE IT CONNECTS
  The socket is $MALEBOLGE_SOCKET when that is set, and otherwise the socket of
  the profile $MALEBOLGE_PROFILE names -- room when the variable is unset, host
  when it says host. Each profile keeps its own store, so the profile decides
  which conversations exist to be reached at all.
  What a directory means depends on that profile. A conversation's stored
  directory, from --cwd or from its topic, is where a host daemon's tools run,
  and the launch directory stands in when it stores none. A room daemon's tools
  run in the room user's home, whatever a stored directory says; the stored
  value stays inspectable.
  --here is the host-side option: it names the topic whose stored directory is
  this shell's git root, and it needs a host daemon, whose topic directories are
  paths in this filesystem.

TALKING IN A CONVERSATION
  With no target option the client attaches to the daemon's root conversation.
    malebolge-attach
  --conversation N attaches to conversation N, which must already exist.
    malebolge-attach --conversation 3
  --new creates a conversation, and --cwd DIR is stored with it as its directory.
    malebolge-attach --new --cwd /home/you/project
  --topic NAME attaches to that topic's latest conversation, and starts its first
  when the topic has none. --new starts a fresh one in the topic instead.
    malebolge-attach --topic work
    malebolge-attach --topic work --new --cwd /home/you/project
  --here stands where a topic name stands: the topic at this shell's git root.
    malebolge-attach --here
    malebolge-attach --here --new

LOOKING AROUND
  Each of these asks one question on a connection of its own, prints the answer
  on stdout, and leaves; what the client itself says goes to stderr.
  --list prints the store's conversations, newest first, one per line as
  ID<TAB>TOPIC<TAB>MODEL (a field left empty when unset), and after another tab
  how a thread began. --list --topic NAME narrows it to one topic, --list --here
  to the topic at the git root.
    malebolge-attach --list
    malebolge-attach --list --topic work
    malebolge-attach --list --here
  --topics prints every topic as NAME<TAB>DIRECTORY<TAB>TOOLSET<TAB>MODEL, the
  tabs and empty fields included, so a script can read it.
    malebolge-attach --topics
  --models prints the catalogue's chat-model references, one per line.
    malebolge-attach --models

WRITING A TOPIC
  --set-topic NAME creates the topic when nobody has written it, or writes one of
  its fields, and prints the topic as --topics does. A field you do not write
  keeps its value, and the reserved default topic cannot be written.
    malebolge-attach --set-topic work --dir /home/you/project
    malebolge-attach --set-topic work --no-dir
    malebolge-attach --set-topic work --toolset mail
    malebolge-attach --set-topic work --no-toolset
    malebolge-attach --set-topic work --model REF
    malebolge-attach --set-topic work --no-model
  The directory: --dir DIR sets it, --no-dir clears it, and --here writes this
  shell's git root (host daemon only). The toolset: --toolset NAME sets it,
  --no-toolset clears it; a room daemon allows interactive and mail, a host
  daemon interactive alone. The model: --model REF sets it from the references
  --models prints, and --no-model clears it.
  A topic's toolset and model are taken by the conversations created after the
  write; one already created keeps what it was created with. The toolset picks
  which tools a conversation is given; it says nothing about what those tools
  can reach.

THE TWO EMACS MODES
  Emacs drives this program over pipes, so both modes read one JSON frame per
  stdin line and write what its client parses. Neither is for a person typing.
  --emacs is the earlier one: the transcript as plain text on stdout, notices
  included, and no control records. Older Emacs clients launch it.
  --emacs-v1 is the negotiated one, which emacs/malebolge.el launches now. It
  prints one hello record first, before it resolves a socket, then one JSON
  record per stdout line: text, queue, admission or settlement. It asks the
  daemon for the sl013-v1 grant and stops with restart or update guidance when
  it does not get it, sending no input. Its notices and diagnostics are
  stderr's, so stdout stays a record channel. The two modes are exclusive.
    malebolge-attach --emacs --conversation 3
    malebolge-attach --emacs-v1 --topic work

WHAT YOU TYPE
  Without --emacs or --emacs-v1 the client reads typed lines: one message per
  line, sent as you wrote it, blank lines ignored. Four lines are commands
  rather than messages: /quit leaves, /abort aborts the turn in flight,
  /compact [notes] compacts the conversation, and /orient submits the daemon's
  fresh orientation. End of input leaves as /quit does.
  A terminal line is a follow-up. Emacs submits a steer unless its follow-up key
  says otherwise: a steer waits for a post-tool or final boundary, and does not
  interrupt a tool already running.
  A conversation created without a directory takes its topic's, and the daemon's
  own default when the topic has none either: the launch directory on the host,
  the room user's home in the room.

COMBINATIONS IT REFUSES
  --topics and --models take no other option: no --list, no --topic, no --here,
  no attach target, no --new, no --cwd, no --emacs or --emacs-v1, no --set-topic
  or its fields.
  --list takes only --topic NAME or --here: no --new, no --cwd, no
  --conversation, no --emacs or --emacs-v1, no --set-topic or its fields.
  --set-topic NAME takes only --dir/--no-dir, --here, --toolset/--no-toolset and
  --model/--no-model: no --new, no --cwd, no --conversation, no --topic, no
  --emacs or --emacs-v1.
  --here carries no --conversation, no --topic and no --dir or --no-dir: alone
  it names a topic, and with --set-topic it names that topic's directory.
  --conversation N cannot be combined with --topic or --new.
  --cwd DIR needs --new.
  --dir, --toolset and --model need --set-topic, and so do --no-dir, --no-toolset
  and --no-model.
  --dir and --no-dir are exclusive, as are --toolset and --no-toolset, and --model
  and --no-model.
  --emacs and --emacs-v1 are exclusive.
  Values are checked too: --conversation takes digits only, no leading zero, and a
  topic name matches [a-z0-9][a-z0-9._-]{0,63}. An unknown option, an option
  missing its value, and a bare word that is not an option are refused as well.

LIMITS
  A conversation listing stops at 50 conversations, newest first. When the store
  holds more, the client writes "the listing was truncated: older conversations
  are not shown" to stderr, and stdout stays the listing alone. There is no
  pagination and no exact count.
  --emacs-v1's hello, admission and settlement records are at most 8192 bytes
  each, a settlement's reason at most 1024 bytes, and a queue frame at most
  131072 bytes carrying at most 50 rows of at most 1024 characters.
  A refused command line prints one reason and the usage, and exits 2. Every
  other failure exits non-zero, and says why on stderr.`;

/** Asked for before anything else, so nothing but the guide is read from the command line. */
const HELP_FLAG = "--help";

/**
 * Whether the command line asks for the guide. Any `--help` asks, whatever else it
 * holds: the guide explains the command, so it beats a refused combination and an
 * environment no client could resolve. Pure by design: the entry script prints it.
 */
export const helpRequested = (args: readonly string[]): boolean => args.includes(HELP_FLAG);

/** The options that take a value, and the `AttachArgs` field each lands in. */
const VALUED_FIELDS = [
  ["conversation", "conversation"],
  ["topic", "topic"],
  ["cwd", "cwd"],
  ["dir", "dir"],
  ["set-topic", "setTopic"],
  ["toolset", "toolset"],
  ["model", "model"],
] as const;

/** `parseArgs`, strict, with every one of its throws turned into a `UsageError`. */
function parseAttachArgs(args: string[]): AttachArgs {
  try {
    const { values } = parseArgs({
      args,
      options: OPTIONS,
      strict: true,
      allowPositionals: false,
    });
    const parsed: AttachArgs = {
      isNew: values.new === true,
      here: values.here === true,
      emacs: values.emacs === true,
      emacsV1: values["emacs-v1"] === true,
      list: values.list === true,
      topics: values.topics === true,
      models: values.models === true,
      noDir: values["no-dir"] === true,
      noToolset: values["no-toolset"] === true,
      noModel: values["no-model"] === true,
    };
    for (const [option, field] of VALUED_FIELDS) {
      const value = values[option];
      if (value !== undefined) {
        parsed[field] = value;
      }
    }
    return parsed;
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
}

/** Every flag the parse found, by the name the user writes it with. */
function flagsOf(args: AttachArgs): ReadonlyMap<string, boolean> {
  return new Map([
    ["conversation", args.conversation !== undefined],
    ["topic", args.topic !== undefined],
    ["new", args.isNew],
    ["cwd", args.cwd !== undefined],
    ["dir", args.dir !== undefined],
    ["no-dir", args.noDir],
    ["toolset", args.toolset !== undefined],
    ["no-toolset", args.noToolset],
    ["model", args.model !== undefined],
    ["no-model", args.noModel],
    ["here", args.here],
    ["emacs", args.emacs],
    ["emacs-v1", args.emacsV1],
    ["list", args.list],
    ["topics", args.topics],
    ["models", args.models],
    ["set-topic", args.setTopic !== undefined],
  ]);
}

/**
 * `subject` takes `allowed`'s flags and no others (DEC-008, extended by
 * design sec-5): the first other flag the parse holds is the refusal.
 */
function checkAlone(
  subject: string,
  allowed: readonly string[],
  given: ReadonlyMap<string, boolean>,
): void {
  const other = [...given].find(
    ([flag, held]) => held && flag !== subject && !allowed.includes(flag),
  )?.[0];
  if (other !== undefined) {
    throw new UsageError(`${subject} and ${other} are exclusive`);
  }
}

/** A topic name the client sends: the daemon's one rule, refused as a usage error. */
function topicNamed(name: string): string {
  try {
    return topicNameOf(name);
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
}

/** The id `--conversation` names: digits only, no leading zeros, safe. */
function conversationOf(text: string): number {
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw new UsageError("conversation must be a positive integer");
  }
  const id = Number(text);
  if (!Number.isSafeInteger(id)) {
    throw new UsageError("conversation must be a positive integer");
  }
  return id;
}

/** How a client reads its input: typed lines, or one private JSON frame per line. */
export type InputMode = "lines" | "frames";

/** `--here`'s marker: the topic at the client's git root, resolved against the daemon by `resolveHere`. */
export interface Here {
  here: true;
}

/** The one marker: `--here` given once (parsing refuses a `--here` that names a topic too). */
const HERE: Here = { here: true };

/** A parsed command line that attaches: where to attach, and how to read input and print. */
export interface AttachCommand<T = string> {
  /** Absent: the untagged arm of `AttachInvocation`, so the shipped shapes parse unchanged. */
  mode?: undefined;
  target: AttachTarget<T>;
  inputMode: InputMode;
  presentation: Presentation;
}

/** A listing: one `list` frame for the whole store or one topic (DEC-008, EX-2). */
export interface ListInvocation<T = string> {
  mode: "list";
  wait: ConnectWait;
  topic?: T;
}

/** The topics themselves: one `list` frame with `topics:true`. */
export interface TopicsInvocation {
  mode: "topics";
  wait: ConnectWait;
}

/** The catalogue's chat models: one `list` frame with `models:true` (design sec-5). */
export interface ModelsInvocation {
  mode: "models";
  wait: ConnectWait;
}

/** A topic write: create the topic, set its directory, or leave it (design sec-4). */
export interface SetTopicInvocation<T = string> {
  mode: "set-topic";
  wait: ConnectWait;
  name: string;
  /** A string sets the directory, `null` clears it, absent leaves it unchanged. */
  cwd: T | null | undefined;
  /** The same three cases for the toolset; the profile's policy judges a name. */
  toolset?: string | null | undefined;
  /** The same three cases for the model; the catalogue judges a ref. */
  model?: string | null | undefined;
}

/** The modes that ask one question over one connection, and print its one reply. */
export type RequestInvocation =
  | ListInvocation
  | TopicsInvocation
  | ModelsInvocation
  | SetTopicInvocation;

/**
 * What a command line asks for: attach to a target, or ask the daemon one
 * question. `Here` stands wherever `--here` did until `resolveHere` names it.
 */
export type AttachInvocation<T = string | Here> =
  | AttachCommand<T>
  | ListInvocation<T>
  | TopicsInvocation
  | ModelsInvocation
  | SetTopicInvocation<T>;

/** A command line with every `--here` resolved: what `attach-main` dispatches. */
export type ResolvedInvocation = AttachInvocation<string>;

/** The topic target a topic's name (or `--here`) names; the name is checked before it is passed. */
function topicTargetFrom<T>(topic: T, { conversation, cwd, isNew }: AttachArgs): AttachTarget<T> {
  if (conversation !== undefined) {
    throw new UsageError("conversation and topic are exclusive");
  }
  if (!isNew) {
    // A directory makes sense only for a conversation being created.
    if (cwd !== undefined) {
      throw new UsageError("cwd needs new");
    }
    return { kind: "topic", name: topic, new: false };
  }
  return cwd === undefined
    ? { kind: "topic", name: topic, new: true }
    : { kind: "topic", name: topic, new: true, cwd };
}

/** The target `--new` names: a fresh conversation, in `cwd` when one is given. */
function newTargetFrom({ conversation, cwd }: AttachArgs): AttachTarget {
  if (conversation !== undefined) {
    throw new UsageError("conversation and new are exclusive");
  }
  return cwd === undefined ? { kind: "new" } : { kind: "new", cwd };
}

/**
 * A topic's directory, toolset and model are written only by `--set-topic`, never
 * by an attach: any of them given without it is a refusal, before any target is
 * named.
 */
function requireSetTopic(args: AttachArgs): void {
  if (args.dir !== undefined || args.noDir) {
    throw new UsageError("dir needs set-topic");
  }
  if (args.toolset !== undefined || args.noToolset) {
    throw new UsageError("toolset needs set-topic");
  }
  if (args.model !== undefined || args.noModel) {
    throw new UsageError("model needs set-topic");
  }
}

/** The target the parsed flags name; every refusal is a `UsageError`. */
function targetFrom(args: AttachArgs): AttachTarget<string | Here> {
  requireSetTopic(args);
  if (args.here) {
    return topicTargetFrom<Here>(HERE, args);
  }
  if (args.topic !== undefined) {
    return topicTargetFrom(topicNamed(args.topic), args);
  }
  if (args.isNew) {
    return newTargetFrom(args);
  }
  if (args.cwd !== undefined) {
    throw new UsageError("cwd needs new");
  }
  return args.conversation === undefined
    ? { kind: "root" }
    : { kind: "existing", id: conversationOf(args.conversation) };
}

/**
 * The conversation the command line names; every refusal is a `UsageError`.
 * `--here` is left unresolved: only `resolveHere` can name the topic it means.
 */
export function attachTargetOf(args: string[]): AttachTarget<string | Here> {
  const invocation = attachInvocationOf(args);
  if (invocation.mode !== undefined) {
    throw new UsageError(`${invocation.mode} names no attach target`);
  }
  return invocation.target;
}

/**
 * One field a `--set-topic` writes: `value` sets it, `clear` clears it, neither
 * leaves it unchanged. Every field of the write takes this one reading.
 */
function writeOf<T>(value: T | undefined, clear: boolean, name: string): T | null | undefined {
  if (value !== undefined && clear) {
    throw new UsageError(`${name} and no-${name} are exclusive`);
  }
  if (value !== undefined) {
    return value;
  }
  return clear ? null : undefined;
}

/** The directory a `--set-topic` writes: a path sets it, `--no-dir` clears it, neither leaves it. */
const directoryOf = ({ dir, noDir }: AttachArgs): string | null | undefined =>
  writeOf(dir, noDir, "dir");

/** The toolset a `--set-topic` writes: a name sets it, `--no-toolset` clears it, neither leaves it. */
const toolsetOf = ({ toolset, noToolset }: AttachArgs): string | null | undefined =>
  writeOf(toolset, noToolset, "toolset");

/** The model a `--set-topic` writes: a ref sets it, `--no-model` clears it, neither leaves it. */
const modelOf = ({ model, noModel }: AttachArgs): string | null | undefined =>
  writeOf(model, noModel, "model");

/**
 * The stand-alone listings, which take no other flag: `--topics` asks the store
 * for its records, `--models` asks the catalogue for its refs (DEC-008, sec-5).
 */
function standaloneListing(
  parsed: AttachArgs,
  given: ReadonlyMap<string, boolean>,
): TopicsInvocation | ModelsInvocation | undefined {
  if (parsed.topics) {
    // The topics are a question about the store, so they take no other flag.
    checkAlone("topics", [], given);
    return { mode: "topics", wait: LIST_WAIT };
  }
  if (!parsed.models) {
    return undefined;
  }
  // The models are a question about the catalogue, and take no other flag either.
  checkAlone("models", [], given);
  return { mode: "models", wait: LIST_WAIT };
}

/**
 * The output mode a command line asks for: the terminal's own, the legacy Emacs
 * frames, or the negotiated `--emacs-v1` frames (design sec-compatibility).
 */
function presentationOf(parsed: AttachArgs): {
  inputMode: InputMode;
  presentation: Presentation;
} {
  if (parsed.emacs && parsed.emacsV1) {
    throw new UsageError("emacs and emacs-v1 are exclusive");
  }
  if (parsed.emacsV1) {
    // The new mode is the framed one, and it requires the sl013-v1 grant.
    return { inputMode: "frames", presentation: "emacs-v1" };
  }
  return parsed.emacs
    ? { inputMode: "frames", presentation: "emacs" }
    : { inputMode: "lines", presentation: "terminal" };
}

/** The one parse of a command line: what it asks, or a `UsageError` refusing it. */
export function attachInvocationOf(args: string[]): AttachInvocation {
  const parsed = parseAttachArgs(args);
  const given = flagsOf(parsed);
  checkHereAlone(parsed.here, given);
  const listing = standaloneListing(parsed, given);
  if (listing !== undefined) {
    return listing;
  }
  if (parsed.setTopic !== undefined) {
    checkAlone(
      "set-topic",
      ["dir", "no-dir", "here", "toolset", "no-toolset", "model", "no-model"],
      given,
    );
    return {
      mode: "set-topic",
      wait: LIST_WAIT,
      name: topicNamed(parsed.setTopic),
      // The git root, once resolved, is the directory; nothing else is a directory.
      cwd: parsed.here ? HERE : directoryOf(parsed),
      toolset: toolsetOf(parsed),
      model: modelOf(parsed),
    };
  }
  if (parsed.list) {
    checkAlone("list", ["topic", "here"], given);
    if (parsed.here) {
      return { mode: "list", wait: LIST_WAIT, topic: HERE };
    }
    return parsed.topic === undefined
      ? { mode: "list", wait: LIST_WAIT }
      : { mode: "list", wait: LIST_WAIT, topic: topicNamed(parsed.topic) };
  }
  const target = targetFrom(parsed);
  return { target, ...presentationOf(parsed) };
}

/** The client's git root, `undefined` outside a repository: injected, so tests need no repo. */
export type GitRoot = () => string | undefined;

/** A `--here` the filesystem or the daemon cannot resolve: `attach-main` prints it and exits 1. */
export class HereRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HereRefusedError";
  }
}

/** `--here` stands where a topic's name or a directory would, so it takes neither. */
function checkHereAlone(here: boolean, given: ReadonlyMap<string, boolean>): void {
  if (here) {
    // `--set-topic --here` still takes the toolset and model: `--here` names the directory alone.
    checkAlone(
      "here",
      [
        "new",
        "cwd",
        "emacs",
        "emacs-v1",
        "list",
        "set-topic",
        "toolset",
        "no-toolset",
        "model",
        "no-model",
      ],
      given,
    );
  }
}

/** Whether `value` is the unresolved marker, not a name the parser checked or a directory. */
const isHere = (value: string | Here | null | undefined): value is Here =>
  value !== null && value !== undefined && typeof value !== "string";

/** `value` when it is the unresolved marker: the one place a name may not be a string. */
const hereIn = (value: string | Here | null | undefined): Here | undefined =>
  isHere(value) ? value : undefined;

/** Where `--here` stood in `invocation`, if anywhere: only these modes carry one. */
function hereOf(invocation: AttachInvocation): Here | undefined {
  switch (invocation.mode) {
    case "topics":
    case "models":
      return undefined;
    case "list":
      return hereIn(invocation.topic);
    case "set-topic":
      return hereIn(invocation.cwd);
    case undefined:
      return invocation.target.kind === "topic" ? hereIn(invocation.target.name) : undefined;
  }
}

/** Whether `invocation` holds no unresolved `--here`: only then may a caller dispatch it. */
export const isResolved = (invocation: AttachInvocation): invocation is ResolvedInvocation =>
  hereOf(invocation) === undefined;

/**
 * The one topic whose directory is exactly `root`. Names are unique and
 * directories are not, so several matches refuse rather than pick one.
 */
function topicAt(topics: readonly TopicSummary[], root: string): string {
  const names = topics.filter((topic) => topic.cwd === root).map((topic) => topic.name);
  const [one, ...several] = names;
  if (one === undefined) {
    throw new HereRefusedError(`no topic has directory ${root}`);
  }
  if (several.length > 0) {
    throw new HereRefusedError(
      `topics ${names.join(", ")} have directory ${root}; name one with --topic`,
    );
  }
  return one;
}

/** `invocation` with the resolved topic `name` where its `Here` stood. */
function withTopic(invocation: AttachInvocation, name: string): ResolvedInvocation {
  if (invocation.mode === "list") {
    return { ...invocation, topic: name };
  }
  if (invocation.mode === undefined && invocation.target.kind === "topic") {
    return { ...invocation, target: { ...invocation.target, name } };
  }
  // Unreachable: only attach and `--list` name a topic, and parsing puts `Here` there.
  throw new Error("--here stood where no topic is named");
}

/**
 * `--here`, resolved against the answering daemon (design sec-5, DEC-014): the
 * client's git root, then one silent `topics` lookup whose reply must say the
 * daemon is `host`, because its topic directories are paths in its own
 * profile's space. Returns `invocation` untouched when it holds no `Here`;
 * every refusal is a `HereRefusedError`, and nothing is created.
 */
export async function resolveHere(
  invocation: AttachInvocation,
  socketPath: string,
  errors: Writable,
  gitRoot: GitRoot = () => gitRootOf(process.cwd()),
): Promise<ResolvedInvocation> {
  if (isResolved(invocation)) {
    return invocation;
  }
  const root = gitRoot();
  if (root === undefined) {
    throw new HereRefusedError("--here needs a git repository: none is above this directory");
  }
  // The lookup waits as the invocation would: an attach may race the daemon's start.
  const inquiry: TopicsInvocation = {
    mode: "topics",
    wait: invocation.mode === undefined ? ATTACH_WAIT : invocation.wait,
  };
  // Silent: the reply is the caller's to render, and the errors are the client's own.
  const reply = await request(socketPath, requestFrameOf(inquiry), "topics", errors, inquiry.wait);
  if (reply.profile !== "host") {
    throw new HereRefusedError(
      `--here needs a host daemon: this daemon runs under ${reply.profile}, ` +
        `so its topic directories are ${reply.profile} paths, not this shell's`,
    );
  }
  if (invocation.mode === "set-topic") {
    // The git root is the directory; no topic needs to match it, and others may share it.
    return { ...invocation, cwd: root };
  }
  return withTopic(invocation, topicAt(reply.topics, root));
}
