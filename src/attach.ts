// A line-oriented client of the daemon: typed lines become messages, events
// become text. Used directly in a terminal and under Emacs comint; the framed
// `--emacs-v1` mode writes that text as one typed JSON record per stdout line.

import type { Socket } from "node:net";
import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { ATTACH_WAIT, type InputMode } from "./attach-invocation.ts";
import { isRecord } from "./json.ts";
import { encodeLine } from "./ndjson.ts";
import {
  admissionFrameOf,
  type AdmissionMessage,
  type AttachTarget,
  type AttachedMessage,
  type ClientMessage,
  type ErrorMessage,
  parseClientMessage,
  type QueueMessage,
  queueFrameOf,
  type SettlementMessage,
  settlementFrameOf,
  SL013_V1,
  type Sl013Capability,
} from "./protocol.ts";
import { createRenderer, type Presentation, type Printable, toPrintable } from "./render.ts";
import {
  connectOrExplain,
  MALFORMED_LINE,
  noticeText,
  type Render,
  skewHint,
  skewOf,
  wireClient,
} from "./request.ts";
import type { ConnectWait } from "./unix-socket.ts";

/** A connection the daemon never confirmed as attached; `attach-main` exits 1. */
export class NotAttachedError extends Error {
  readonly code = "NOT_ATTACHED";

  constructor(message: string) {
    super(message);
    this.name = "NotAttachedError";
  }
}

/** What a frame-mode stdin line asks for: a command, `quit`, or a refusal. */
type FrameOutcome = ClientMessage | "quit" | "refused";

/** The frame fields each command accepts; a frame with any other field is refused. */
const FRAME_FIELDS: ReadonlyMap<unknown, readonly string[]> = new Map([
  ["input", ["type", "content", "requestId", "mode", "hostContext"]],
  ["abort", ["type"]],
  ["compact", ["type", "instructions"]],
  ["orient", ["type"]],
  ["quit", ["type"]],
]);

/** Whether `frame` carries only the fields its declared type allows. */
function hasAllowedFields(frame: Record<string, unknown>): boolean {
  const allowed = FRAME_FIELDS.get(frame["type"]);
  return allowed !== undefined && Object.keys(frame).every((key) => allowed.includes(key));
}

/** The commands a frame carries; the daemon's own parser decides every refusal. */
function frameOf(line: string): FrameOutcome {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "refused";
  }
  if (!isRecord(value)) {
    return "refused";
  }
  if (!hasAllowedFields(value)) {
    return "refused";
  }
  if (value["type"] === "quit") {
    return "quit";
  }
  try {
    return parseClientMessage(line);
  } catch {
    return "refused";
  }
}

/** What a typed line asks for; `undefined` for a blank line. */
export function commandOf(typed: string): ClientMessage | "quit" | undefined {
  const text = typed.trim();
  if (text === "") {
    return undefined;
  }
  if (text === "/quit") {
    return "quit";
  }
  if (text === "/abort") {
    return { type: "abort" };
  }
  if (text === "/compact") {
    return { type: "compact" };
  }
  if (text.startsWith("/compact ")) {
    return { type: "compact", instructions: text.slice("/compact ".length).trim() };
  }
  if (text === "/orient") {
    return { type: "orient" };
  }
  return { type: "input", content: typed };
}

/** The target the client attaches to, how it reads input, and how long to wait. */
export interface AttachOptions {
  target?: AttachTarget;
  wait?: ConnectWait;
  inputMode?: InputMode;
  presentation?: Presentation;
  /** The grants this client asks for in its first frame; `--emacs-v1` asks for `sl013-v1`. */
  capabilities?: readonly Sl013Capability[];
  /** The bound on the capability acknowledgement: a silent daemon must not hold the client. */
  capabilityWait?: ConnectWait;
  /**
   * Where notices and pre-attach diagnostics go: `output` by default. The framed
   * `emacs-v1` presentation requires it, since its `output` carries records only.
   */
  diagnostics?: Writable;
}

/**
 * How long a negotiating client waits for the daemon's grant. The grant rides its
 * `attached` frame, so this bound only catches a daemon that never answers.
 */
export const CAPABILITY_WAIT: ConnectWait = { intervalMs: 100, timeoutMs: 5_000 };

const ROOT: AttachTarget = { kind: "root" };
const REFUSED_FRAME = "the client refused that frame";
const CLOSED_BEFORE_ATTACH = "the daemon closed before attach completed";

/** The conversation part of the first line's frame (design sec-4). */
function targetFrameOf(target: AttachTarget): Record<string, unknown> {
  switch (target.kind) {
    case "root":
      return { type: "attach" };
    case "existing":
      return { type: "attach", conversation: target.id };
    case "new":
      return target.cwd === undefined
        ? { type: "attach", new: true }
        : { type: "attach", new: true, cwd: target.cwd };
    case "topic":
      // PHASE-04's `--topic` builds this target; the frame is design sec-4's.
      return {
        type: "attach",
        topic: target.name,
        ...(target.new ? { new: true } : {}),
        ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
      };
  }
}

/**
 * The first line's frame: the conversation and, when this client negotiates, the
 * exact grant it asks for. A legacy client's frame is byte-identical to before.
 */
function attachFrameOf(target: AttachTarget, capabilities: readonly string[]): unknown {
  const frame = targetFrameOf(target);
  return capabilities.length === 0 ? frame : { ...frame, capabilities: [...capabilities] };
}

/**
 * A stdout record of the framed `--emacs-v1` mode: one typed JSON line, so no raw model
 * text can be read as a control record (design sec-queue-view, sec-compatibility).
 */
interface TextRecord {
  type: "text";
  text: string;
}

/** One framed record as its single stdout line: `encodeLine` escapes newlines and controls. */
const recordLine = (
  record: TextRecord | QueueMessage | AdmissionMessage | SettlementMessage,
): string => encodeLine(record);

/** One connection's state: the socket, what to print, and what the next line may do. */
interface AttachState {
  socket: Socket;
  output: Writable;
  /** Notices and pre-attach diagnostics: stdout, or elsewhere when stdout is framed records. */
  diagnostics: Writable;
  /** Whether stdout carries typed records instead of raw text (`--emacs-v1`). */
  framed: boolean;
  render: Render;
  inputMode: InputMode;
  attached: boolean;
  /** The grants this connection asked for: its `attached` acknowledgement is exactly these. */
  requested: readonly Sl013Capability[];
  leaving: boolean;
  failure?: NotAttachedError;
  /**
   * The newest revision this attachment applied: one sequence for queue, admission and
   * settlement frames, so a frame that does not raise it is stale and is ignored rather
   * than shown as a newer outcome. Reset by the next connection.
   */
  revision: number;
  held: string[];
  grantTimer?: NodeJS.Timeout | undefined;
  resolve: (value: undefined) => void;
  reject: (error: Error) => void;
}

/**
 * A notice the operator reads as part of the transcript: `[status] connected`, a frame
 * this client refused, and the like. On stdout, so it reaches the transcript the same
 * way `--emacs` does; in the framed mode it travels as one `text` record, which keeps
 * stdout a record channel (design sec-queue-view).
 */
function notice(state: AttachState, text: string): void {
  writeText(state, noticeText(state.render, text));
}

/**
 * A diagnostic: why this attachment failed or never started. Never transcript text, so
 * it goes where the caller keeps diagnostics — stderr in the framed mode, where the
 * client reads it as startup/stop diagnostics rather than parsing it as a record.
 */
function diagnose(state: AttachState, text: string): void {
  state.diagnostics.write(noticeText(state.render, text));
}

/**
 * An event's rendered text on stdout: the raw text, or in the framed mode one
 * `text` record carrying exactly it. Empty text writes nothing either way, so the
 * records of a run concatenate to the text the same run prints in `--emacs`.
 */
function writeText(state: AttachState, text: string): void {
  if (text === "") {
    return;
  }
  state.output.write(state.framed ? recordLine({ type: "text", text }) : text);
}

/** Stop waiting for the grant: nothing else will read this timer. */
function stopGrantWait(state: AttachState): void {
  if (state.grantTimer !== undefined) {
    clearTimeout(state.grantTimer);
    state.grantTimer = undefined;
  }
}

/** Send the lines the user typed before the daemon confirmed the attach. */
function flushHeld(state: AttachState): void {
  for (const line of state.held) {
    state.socket.write(line);
  }
  state.held = [];
}

/** The daemon refused or failed the attach: show it, drop held lines, and leave. */
function failBeforeAttach(state: AttachState, event: ErrorMessage): void {
  state.diagnostics.write(state.render(event));
  const feature = skewOf(event.message);
  if (feature !== undefined) {
    diagnose(state, skewHint(feature));
  }
  refuse(state, event.message);
}

/** Fail this connection closed: record why, drop what was held, and end the socket. */
function refuse(state: AttachState, message: string): void {
  stopGrantWait(state);
  state.failure = new NotAttachedError(message);
  state.held = [];
  state.socket.end();
}

/**
 * Whether an `attached` frame's `capabilities` value is exactly `requested`: a
 * list, of the same length, naming the same capabilities in order. The daemon is
 * a trusted peer for its shapes, but a bogus ack is a value, not a grant, so it
 * is narrowed here rather than asserted into the requested type.
 */
function acknowledges(acknowledgement: unknown, requested: readonly Sl013Capability[]): boolean {
  return (
    Array.isArray(acknowledgement) &&
    acknowledgement.length === requested.length &&
    acknowledgement.every((value: unknown, index: number) => value === requested[index])
  );
}

/**
 * What is wrong with an `attached` frame's capability acknowledgement (design
 * sec-compatibility), said as the sentence it completes; `undefined` when the
 * frame is the acknowledgement this connection's request earned.
 *
 * The client requires the exact grant, so a wider one is unsupported, an empty
 * one grants nothing, and a value that is not a list of the requested names is
 * malformed. A grant on a connection that asked for nothing is not an
 * acknowledgement either: absent is the only answer a legacy client expects.
 */
function grantFaultOf(
  requested: readonly Sl013Capability[],
  attached: AttachedMessage,
): string | undefined {
  const acknowledgement: unknown = attached.capabilities;
  if (acknowledgement === undefined && requested.length === 0) {
    return undefined;
  }
  if (acknowledgement !== undefined && acknowledges(acknowledgement, requested)) {
    return undefined;
  }
  return requested.length === 0
    ? "the daemon acknowledged capabilities this connection did not ask for"
    : `the daemon did not grant ${SL013_V1} in its attached frame`;
}

/**
 * This pairing is incompatible, so the client stops before any operator input and
 * says how to recover (design sec-compatibility). `lead` opens the sentence.
 */
function failGrant(state: AttachState, lead: string): void {
  const message = `${lead}: this pairing is incompatible; ${skewHint(SL013_V1)}`;
  refuse(state, message);
  diagnose(state, message);
}

/**
 * Print an event as it arrives; only an `attached` frame acknowledging exactly the
 * grants this connection asked for starts the held lines flowing.
 */
function handleEvent(state: AttachState, event: Printable): void {
  if (state.failure !== undefined) {
    return;
  }
  if (!state.attached && event.type === "error") {
    failBeforeAttach(state, event);
    return;
  }
  if (!state.attached && event.type === "attached") {
    const fault = grantFaultOf(state.requested, event);
    if (fault !== undefined) {
      // Nothing of this binding is used: no render, no held line, no transcript.
      failGrant(state, fault);
      return;
    }
  }
  writeText(state, state.render(event));
  if (event.type === "attached") {
    state.attached = true;
    stopGrantWait(state);
    flushHeld(state);
  }
}

/** The user is leaving: end the connection, which finishes normally. */
function leave(state: AttachState): void {
  state.leaving = true;
  state.socket.end();
}

/** One input command: `quit` leaves, none (a blank line) is ignored, a refusal is noticed, the rest is held or sent. */
function handleLine(state: AttachState, command: FrameOutcome | undefined): void {
  if (state.failure !== undefined) {
    return;
  }
  if (command === "quit") {
    leave(state);
    return;
  }
  if (command === undefined) {
    return;
  }
  if (command === "refused") {
    notice(state, REFUSED_FRAME);
    return;
  }
  const line = encodeLine(command);
  if (state.attached) {
    state.socket.write(line);
  } else {
    state.held.push(line);
  }
}

/**
 * A `queue`, `admission` or `settlement` frame (design sec-queue-view, sec-compatibility):
 * this attachment's next control record, or nothing. True when `value` was one of them, so
 * the text path never renders a control frame as transcript.
 *
 * The daemon is a trusted peer for its text, not for its bounds: a malformed or oversized
 * frame stops this attachment rather than being shown as an outcome nobody bounded, and a
 * revision this connection has already passed is ignored, so all three views only move
 * forward within one attachment and reset with the next.
 */
/** The control record a frame type names, validated by its own parser: `undefined` if it is none. */
type ControlFrame = QueueMessage | AdmissionMessage | SettlementMessage;

function controlFrameOf(type: string, value: unknown): ControlFrame | undefined {
  switch (type) {
    case "queue":
      return queueFrameOf(value);
    case "admission":
      return admissionFrameOf(value);
    case "settlement":
      return settlementFrameOf(value);
    default:
      return undefined;
  }
}

/** Whether `value` names one of the three control record types (design sec-queue-view). */
const isControlType = (value: unknown): value is string =>
  value === "queue" || value === "admission" || value === "settlement";

function handleControlFrame(state: AttachState, value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const { type } = value;
  if (!isControlType(type)) {
    return false;
  }
  const frame = controlFrameOf(type, value);
  if (!state.framed || state.failure !== undefined) {
    // A legacy presentation has no control channel, and a failed connection writes nothing.
    return true;
  }
  if (frame === undefined) {
    const message = `the daemon sent a ${type} frame the client cannot accept`;
    diagnose(state, message);
    refuse(state, message);
    return true;
  }
  if (frame.revision <= state.revision) {
    return true;
  }
  state.revision = frame.revision;
  state.output.write(recordLine(frame));
  return true;
}

/** The socket's events and end: a failure rejects, a normal detach resolves. */
function settle(state: AttachState): void {
  stopGrantWait(state);
  if (state.failure !== undefined) {
    state.reject(state.failure);
    return;
  }
  if (!state.attached && !state.leaving) {
    diagnose(state, CLOSED_BEFORE_ATTACH);
    state.reject(new NotAttachedError(CLOSED_BEFORE_ATTACH));
    return;
  }
  state.resolve(undefined);
}

/** Wire the socket: each event renders, a line that is not JSON is said and skipped, close settles. */
function wire(state: AttachState): void {
  wireClient(state.socket, {
    value: (value) => {
      if (!handleControlFrame(state, value)) {
        handleEvent(state, toPrintable(value));
      }
    },
    malformed: () => {
      diagnose(state, MALFORMED_LINE);
    },
    close: () => {
      settle(state);
    },
  });
}

/** Read the user's lines; end of input leaves like `/quit` does. */
function startTyping(state: AttachState, input: Readable): Interface {
  const lines = createInterface({ input, terminal: false });
  lines.on("line", (typed) => {
    handleLine(state, state.inputMode === "frames" ? frameOf(typed) : commandOf(typed));
  });
  lines.on("close", () => {
    leave(state);
  });
  return lines;
}

/** Whether `presentation` writes typed records to stdout: only the negotiated `--emacs-v1` mode. */
function framedOf(presentation: Presentation): boolean {
  return presentation === "emacs-v1";
}

/**
 * The grants this connection asks for: `sl013-v1` where stdout is framed, nothing
 * for a legacy client, and whatever the caller names instead.
 */
function askedCapabilities(options: AttachOptions, framed: boolean): readonly Sl013Capability[] {
  return options.capabilities ?? (framed ? [SL013_V1] : []);
}

/**
 * The options `attach` resolves once: what the connection asks for, where its
 * output and diagnostics go, and the wait its grant is bounded by.
 */
interface ResolvedOptions {
  target: AttachTarget;
  wait: ConnectWait;
  capabilities: readonly Sl013Capability[];
  capabilityWait: ConnectWait;
  render: Render;
  diagnostics: Writable;
  framed: boolean;
  inputMode: InputMode;
}

/**
 * Where notices and pre-attach diagnostics go. The framed `emacs-v1` mode writes
 * records to `output`, so it has nowhere to put raw text: a caller that names no
 * stream is a mistake to refuse, not a leak to allow.
 */
function diagnosticsOf(options: AttachOptions, output: Writable, framed: boolean): Writable {
  if (options.diagnostics !== undefined) {
    return options.diagnostics;
  }
  if (framed) {
    throw new Error(
      "the framed --emacs-v1 mode needs a diagnostics stream; stdout carries records only",
    );
  }
  return output;
}

/**
 * `options` and the stdout `output` with every default filled in. The framed
 * `--emacs-v1` mode asks for `sl013-v1`, and keeps its notices and diagnostics
 * off `output`, which carries records only.
 */
function resolveOptions(options: AttachOptions, output: Writable): ResolvedOptions {
  const {
    target = ROOT,
    wait = ATTACH_WAIT,
    capabilityWait = CAPABILITY_WAIT,
    inputMode = "lines",
    presentation = "terminal",
  } = options;
  const framed = framedOf(presentation);
  return {
    target,
    wait,
    capabilities: askedCapabilities(options, framed),
    capabilityWait,
    render: createRenderer({ presentation }),
    diagnostics: diagnosticsOf(options, output, framed),
    framed,
    inputMode,
  };
}

/**
 * Attach until `input` ends, `/quit`, or the daemon closes the connection.
 * Waits for the daemon to start listening (design §4.2), for `wait`'s bound;
 * if none answers, says so on the diagnostics stream and rejects with the
 * connect error. Until the daemon confirms with `attached`, a refusal or a
 * close rejects with a `code: "NOT_ATTACHED"` error after it has printed why.
 */
export async function attach(
  socketPath: string,
  input: Readable,
  output: Writable,
  options: AttachOptions = {},
): Promise<void> {
  const resolved = resolveOptions(options, output);
  // The daemon binds this connection by its first line: root, until flags name another.
  const frame = encodeLine(attachFrameOf(resolved.target, resolved.capabilities));
  // A connect failure is told where the notices go, so a framed stdout stays records.
  const socket = await connectOrExplain(
    socketPath,
    resolved.diagnostics,
    resolved.render,
    resolved.wait,
  );
  socket.write(frame);
  const { promise, resolve, reject } = Promise.withResolvers<undefined>();
  const state: AttachState = {
    socket,
    output,
    diagnostics: resolved.diagnostics,
    framed: resolved.framed,
    render: resolved.render,
    inputMode: resolved.inputMode,
    attached: false,
    requested: resolved.capabilities,
    leaving: false,
    revision: 0,
    held: [],
    resolve,
    reject,
  };
  if (resolved.capabilities.includes(SL013_V1)) {
    // Waiting is for the client that asked; a legacy connection has no acknowledgement to await.
    // Bounded: a daemon that never acknowledges is incompatible, not merely slow.
    state.grantTimer = setTimeout(() => {
      failGrant(state, `the daemon did not grant ${SL013_V1} in time`);
    }, resolved.capabilityWait.timeoutMs);
  }
  notice(state, "connected");
  wire(state);
  const lines = startTyping(state, input);
  try {
    await promise;
  } finally {
    stopGrantWait(state);
    lines.close();
  }
  // A refused or failed attach has said why already, and its stdout must stay the
  // records of what did happen; a connection that ended without a failure detached.
  if (state.failure === undefined) {
    notice(state, "detached");
  }
}
