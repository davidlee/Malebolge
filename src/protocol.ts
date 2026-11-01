// The daemon socket protocol, one JSON message per line.
//
//   client → daemon   ClientMessage, or a first-line frame: `attach`, which names
//                     the conversation the connection binds to, `list`, which
//                     asks for the conversations this store holds or its topics,
//                     or `topic`, which writes one topic's directory and toolset
//   daemon → client   AgentEvent (pi-durable `watchEvents`, the first a `snapshot`)
//                     | AttachedMessage, the reply to a successful attach
//                     | ConversationsMessage, the reply to a `list` frame
//                     | ModelsMessage, the reply to a `models` listing
//                     | TopicsMessage, the reply to a `topics` listing or a `topic` write
//                     | QueueMessage, one complete replacement of the attached queue
//                     | AdmissionMessage, the admission report for an operator input
//                     | SettlementMessage, an authoritative update on a followed submission
//                     | ErrorMessage, for a line the daemon could not act on
//
// A first-line frame is valid only as a connection's first line, and each ends
// the connection differently: `attach` binds it, `list` and `topic` answer and
// close it. A
// connection whose first line is neither is bound to root and receives no
// `attached`; a connection that sends nothing is never bound and receives
// nothing. A conversation id names a conversation only within this profile's
// store and socket, so a client that persists one must persist the profile
// with it.

import { createHash } from "node:crypto";
import type { Profile } from "./config.ts";
import { optionalString, parseObject, withOptional } from "./fields.ts";
import { isRecord, type JsonRecord } from "./json.ts";
import { messageOf } from "./message-of.ts";

/** How an input is delivered: a steer waits for a boundary, a follow-up waits its turn. */
export type DeliveryMode = "steer" | "followUp";

export type ClientMessage =
  | {
      type: "input";
      content: string;
      requestId?: string;
      /** Absent is a legacy sender: it means `followUp` when hashed (design sec-6). */
      mode?: DeliveryMode;
      /** Absent means this sender supplies no context; `null` explicitly clears it. */
      hostContext?: string | null;
    }
  | { type: "abort" }
  | { type: "compact"; instructions?: string }
  | { type: "orient" }
  // The client asks what the durable record actually says, so a reconnect reconciles by
  // request id or submission id instead of trusting a queue row (design sec-compatibility).
  | { type: "submission"; requestId: string; submission?: number };

export interface ErrorMessage {
  type: "error";
  message: string;
}

/**
 * Where an `attach` frame points: the conversation an `attach` frame names,
 * which nothing creates before it parses; only a client's unresolved parse
 * parameterises the name. A topic target names no id: it binds that topic's
 * latest conversation, or creates its first when `new` asks for one.
 */
export type AttachTarget<T = string> =
  | { kind: "root" }
  | { kind: "existing"; id: number }
  | { kind: "new"; cwd?: string }
  | { kind: "topic"; name: T; new: boolean; cwd?: string };

/**
 * The one capability this build negotiates: a new attach client requests it in
 * its first frame and enables nothing until the daemon grants it for that
 * connection. It is a version marker, not a list of features (design
 * sec-compatibility).
 */
export const SL013_V1 = "sl013-v1";

export type Sl013Capability = typeof SL013_V1;

export interface AttachMessage {
  type: "attach";
  target: AttachTarget;
  /**
   * The grant the client asks for; absent on every legacy client, which never
   * negotiates and keeps its existing wire shapes.
   */
  capabilities?: readonly Sl013Capability[];
}

/** The daemon's reply to a successful attach: which conversation this is, and its summary when indexed. */
export interface AttachedMessage {
  type: "attached";
  conversation: number;
  summary?: ConversationSummary;
  /** The grant, present only on a connection that asked for it and holds it (design sec-compatibility). */
  capabilities?: readonly Sl013Capability[];
}

/**
 * What the daemon reports about one operator submission (design sec-compatibility):
 * `refused` is a refusal before anything was submitted, `unknown` is a submission or a
 * status read the daemon could not prove, and the `unanswered*` pair is one terminal
 * record whose placement — whether an entry was ever added — is what tells them apart.
 */
export type AdmissionStatus =
  | "refused"
  | "queued"
  | "placed"
  | "done"
  | "unanswered-before-placement"
  | "unanswered-after-placement"
  | "unknown";

/**
 * The daemon's admission report for one operator input, on a negotiated connection
 * only: a control record, not terminal text. Its status is derived from the actual
 * durable submission record, never from the fact that a submit call returned a handle,
 * so `unknown` and `unanswered*` must never be read as an accepted input.
 */
// A type alias, not an interface: a frame is JSON on the wire, and only an object
// literal type carries the implicit index signature `Record<string, unknown>` needs.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type AdmissionMessage = {
  type: "admission";
  profile: Profile;
  conversation: number;
  requestId: string;
  status: AdmissionStatus;
  revision: number;
};

/**
 * The most UTF-8 bytes one encoded settlement or admission frame may carry (design
 * sec-compatibility): a frame past this bound is no frame at all, never a bigger one.
 */
export const SETTLEMENT_FRAME_BYTES = 8192;

/** The most UTF-8 bytes one settlement's escaped `reason` may carry, before frame fitting. */
export const SETTLEMENT_REASON_BYTES = 1024;

/** The most UTF-8 bytes one `submission` reconciliation request id may carry. */
export const RECONCILE_REQUEST_BYTES = 512;

/**
 * One authoritative observation of a submission the daemon follows (design
 * sec-compatibility): the record's own status, never a queue row's disappearance.
 *
 * A settlement is an observation update, so it may carry a nonterminal state: `queued` and
 * `placed` say what the record reads now, and a later frame may say more. `submission` and
 * `entry` are present only when a durable record supplies them, and `reason` is bounded,
 * escaped text with `reasonTruncated` saying whether it was cut.
 */
// A type alias, not an interface, for the same reason as `AdmissionMessage`: a frame is JSON,
// and only an object literal type carries the implicit index signature `Record<string, unknown>`
// needs.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type SettlementMessage = {
  type: "settlement";
  profile: Profile;
  conversation: number;
  requestId: string;
  revision: number;
  status: AdmissionStatus;
  submission?: number;
  entry?: number;
  reason?: string;
  reasonTruncated?: boolean;
};

/** Whether `value` is one of the statuses an admission or settlement frame may report. */
const isAdmissionStatus = (value: unknown): value is AdmissionStatus =>
  value === "refused" ||
  value === "queued" ||
  value === "placed" ||
  value === "done" ||
  value === "unanswered-before-placement" ||
  value === "unanswered-after-placement" ||
  value === "unknown";

/** The most rows one queue frame lists: a display bound, not a bound on the queue itself. */
export const QUEUE_ROWS = 50;

/** The most Unicode code points one row's preview carries, once its controls are escaped. */
export const QUEUE_PREVIEW_CHARS = 1024;

/** The most UTF-8 bytes one encoded queue frame may carry. */
export const QUEUE_FRAME_BYTES = 131_072;

/**
 * Who queued one input, as its entry's kind says it and nothing else: a producer can spell any
 * text, so a preview never names an actor, and an unrecognized entry is `unknown` rather than
 * a guess (design sec-queue-view).
 */
export type QueueActor = "user" | "thread" | "wake" | "unknown";

/** One queued input as a queue frame lists it: stable submission id, mode, actor and safe preview. */
export interface QueueRow {
  submission: number;
  mode: DeliveryMode;
  actor: QueueActor;
  text: string;
  textTruncated: boolean;
}

/**
 * One complete replacement of the attached conversation's queue, on a negotiated connection
 * only (design sec-queue-view). A frame carries the whole list rather than a delta, so a client
 * never assembles a queue from frames it may have missed.
 *
 * `state` distinguishes a queue that is empty from one nobody could read: `unavailable` says so
 * out loud, so an unread observation never reads as an empty queue. `truncated` says the list
 * was cut, by `QUEUE_ROWS` or by `QUEUE_FRAME_BYTES`; a row's own `textTruncated` says its
 * preview was. These are display bounds, never claims about what the conversation holds.
 */
// A type alias, not an interface, for the same reason as `AdmissionMessage`: a frame is JSON,
// and only an object literal type carries the implicit index signature `Record<string, unknown>`
// needs. A client narrows an inbound frame with `queueFrameOf`, never with a cast.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type QueueMessage = {
  type: "queue";
  profile: Profile;
  conversation: number;
  revision: number;
  state: "ok" | "unavailable";
  rows: QueueRow[];
  truncated: boolean;
};

/** Whether `value` names one of the two profiles a frame can belong to. */
const isProfile = (value: unknown): value is Profile => value === "room" || value === "host";

/** Whether `value` is one of the two states a queue frame can report. */
const isQueueState = (value: unknown): value is QueueMessage["state"] =>
  value === "ok" || value === "unavailable";

/** Whether `value` is one of the three delivery modes a queued input can carry. */
const isDeliveryMode = (value: unknown): value is DeliveryMode =>
  value === "steer" || value === "followUp";

/** Whether `value` is one of the actors a frame can name. */
const isQueueActor = (value: unknown): value is QueueActor =>
  value === "user" || value === "thread" || value === "wake" || value === "unknown";

/** One row of an inbound frame, or `undefined` when it is not exactly a row. */
function queueRowOf(value: unknown): QueueRow | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { submission, mode, actor, text, textTruncated } = value;
  if (
    !isSafePositiveInteger(submission) ||
    !isDeliveryMode(mode) ||
    !isQueueActor(actor) ||
    typeof text !== "string" ||
    typeof textTruncated !== "boolean"
  ) {
    return undefined;
  }
  return { submission, mode, actor, text, textTruncated };
}

/** A queue frame's envelope with its rows still unchecked: the fields every frame must carry. */
interface QueueEnvelope {
  profile: Profile;
  conversation: number;
  revision: number;
  state: QueueMessage["state"];
  rows: unknown[];
  truncated: boolean;
}

/**
 * `value` as a queue frame's envelope, or `undefined` when a field is not what a frame carries.
 * The type, profile, conversation, revision, state and truncation flag are checked here; the
 * rows are `queueFrameOf`'s (design sec-queue-view).
 */
function queueEnvelopeOf(value: JsonRecord): QueueEnvelope | undefined {
  const { type, profile, conversation, revision, state, rows, truncated } = value;
  if (
    type !== "queue" ||
    !isProfile(profile) ||
    !isSafePositiveInteger(conversation) ||
    !isSafePositiveInteger(revision) ||
    !isQueueState(state) ||
    typeof truncated !== "boolean" ||
    !Array.isArray(rows)
  ) {
    return undefined;
  }
  return { profile, conversation, revision, state, rows, truncated };
}

/**
 * `value` as a queue frame, or `undefined` when it is not exactly one (design sec-queue-view).
 *
 * The attach client's parser: a frame arrives as bytes from another process, so every field is
 * checked rather than asserted, and a frame past `QUEUE_FRAME_BYTES` is no frame at all. A
 * malformed or oversized projection must stop the attachment instead of being shown as a queue.
 * An unknown extra key is not malformed: a later daemon may add one additively (DEC-007).
 */
export function queueFrameOf(value: unknown): QueueMessage | undefined {
  if (!isRecord(value) || Buffer.byteLength(JSON.stringify(value), "utf8") > QUEUE_FRAME_BYTES) {
    return undefined;
  }
  const envelope = queueEnvelopeOf(value);
  if (envelope === undefined) {
    return undefined;
  }
  const rows: QueueRow[] = [];
  for (const row of envelope.rows) {
    const parsed = queueRowOf(row);
    if (parsed === undefined) {
      return undefined;
    }
    rows.push(parsed);
  }
  return { type: "queue", ...envelope, rows };
}

/** The fields every admission and settlement frame carries, once each is checked. */
interface FrameEnvelope {
  profile: Profile;
  conversation: number;
  requestId: string;
  revision: number;
}

/**
 * `value`'s frame envelope when it is `type`'s frame and its every common field is what a
 * frame carries; `undefined` otherwise. The two frame types differ only in what they add.
 */
function frameEnvelopeOf(
  value: JsonRecord,
  type: "admission" | "settlement",
): FrameEnvelope | undefined {
  const { profile, conversation, requestId, revision } = value;
  if (
    value["type"] !== type ||
    !isProfile(profile) ||
    !isSafePositiveInteger(conversation) ||
    !isSafePositiveInteger(revision) ||
    typeof requestId !== "string" ||
    requestId === ""
  ) {
    return undefined;
  }
  return { profile, conversation, requestId, revision };
}

/** A settlement's optional identity fields, checked: `undefined` when one is not what it carries. */
interface SettlementOptionals {
  submission: number | undefined;
  entry: number | undefined;
  reason: string | undefined;
  reasonTruncated: boolean | undefined;
}

/** An optional id: absent, or a positive safe integer. */
const isOptionalId = (value: unknown): boolean =>
  value === undefined || isSafePositiveInteger(value);

/** A bounded escaped reason and the flag that says it was cut: absent means neither. */
function isSettlementReason(reason: unknown, reasonTruncated: unknown): boolean {
  if (reason === undefined) {
    // A cut of a reason that is not there states nothing: that pair is malformed.
    return reasonTruncated === undefined;
  }
  return (
    typeof reason === "string" &&
    Buffer.byteLength(reason, "utf8") <= SETTLEMENT_REASON_BYTES &&
    (reasonTruncated === undefined || typeof reasonTruncated === "boolean")
  );
}

function settlementOptionalsOf(value: JsonRecord): SettlementOptionals | undefined {
  const { submission, entry, reason, reasonTruncated } = value;
  if (
    !isOptionalId(submission) ||
    !isOptionalId(entry) ||
    !isSettlementReason(reason, reasonTruncated)
  ) {
    return undefined;
  }
  return {
    submission: isSafePositiveInteger(submission) ? submission : undefined,
    entry: isSafePositiveInteger(entry) ? entry : undefined,
    reason: typeof reason === "string" ? reason : undefined,
    reasonTruncated: typeof reasonTruncated === "boolean" ? reasonTruncated : undefined,
  };
}

/** `frame` with its checked optional fields set, each only when the record supplied it. */
function withSettlementOptionals(
  frame: SettlementMessage,
  optionals: SettlementOptionals,
): SettlementMessage {
  if (optionals.submission !== undefined) {
    frame.submission = optionals.submission;
  }
  if (optionals.entry !== undefined) {
    frame.entry = optionals.entry;
  }
  if (optionals.reason !== undefined) {
    frame.reason = optionals.reason;
  }
  if (optionals.reasonTruncated !== undefined) {
    frame.reasonTruncated = optionals.reasonTruncated;
  }
  return frame;
}

/**
 * `value` as an admission frame, or `undefined` when it is not exactly one (design
 * sec-compatibility). The attach client's parser: an admission arrives as bytes from another
 * process, so every field is checked rather than asserted, and a frame past
 * `SETTLEMENT_FRAME_BYTES` is no frame at all.
 */
export function admissionFrameOf(value: unknown): AdmissionMessage | undefined {
  if (
    !isRecord(value) ||
    Buffer.byteLength(JSON.stringify(value), "utf8") > SETTLEMENT_FRAME_BYTES
  ) {
    return undefined;
  }
  const envelope = frameEnvelopeOf(value, "admission");
  const status = value["status"];
  if (envelope === undefined || !isAdmissionStatus(status)) {
    return undefined;
  }
  return { type: "admission", ...envelope, status };
}

/**
 * `value` as a settlement frame, or `undefined` when it is not exactly one (design
 * sec-compatibility). Strict for the same reason as `admissionFrameOf`: a malformed or
 * oversized observation must stop the attachment rather than be shown as an outcome.
 */
export function settlementFrameOf(value: unknown): SettlementMessage | undefined {
  if (
    !isRecord(value) ||
    Buffer.byteLength(JSON.stringify(value), "utf8") > SETTLEMENT_FRAME_BYTES
  ) {
    return undefined;
  }
  const envelope = frameEnvelopeOf(value, "settlement");
  const status = value["status"];
  const optionals = settlementOptionalsOf(value);
  if (envelope === undefined || optionals === undefined || !isAdmissionStatus(status)) {
    return undefined;
  }
  // Built key by key, so a field the daemon left out stays absent.
  return withSettlementOptionals({ type: "settlement", ...envelope, status }, optionals);
}

/** What a `list` frame asks for: everything, one topic's ids, the topics themselves, or the catalogue's refs. */
export type ListQuery =
  | { kind: "all" }
  | { kind: "topic"; name: string }
  | { kind: "topics" }
  | { kind: "models" };

/** The `list` frame: this store's conversations, asked for on a fresh connection. */
export interface ListMessage {
  type: "list";
  query: ListQuery;
}

/** The `topic` frame: create one topic, set its directory, toolset or model, or leave it unchanged. */
export interface TopicMessage {
  type: "topic";
  name: string;
  /** Absent creates or leaves unchanged; a string sets the directory; `null` clears it. */
  cwd?: string | null;
  /** The same three cases for the toolset, which the profile's policy judges in `setTopic`. */
  toolset?: string | null;
  /** The same three cases for the model ref, which the gateway catalog judges in `setTopic`. */
  model?: string | null;
}

/**
 * How a listing marks a thread (DEC-037): the conversation it was forked from, or
 * the one whose `thread_start` created it.
 */
export type ThreadMark = { forkOf: number } | { startedBy: number };

/** One conversation as a listing describes it: the topic it is filed in, and its model ref. */
export interface ConversationSummary {
  topic: string;
  model?: string;
}

/**
 * The daemon's reply to a `list` frame: bare ids, newest first, and whether the
 * page was cut. A framed object rather than a bare array so keys can widen
 * additively (DEC-007).
 */
export interface ConversationsMessage {
  type: "conversations";
  conversations: number[];
  truncated: boolean;
  /** Present when any listed id is a thread: its mark, by id. */
  marks?: Record<string, ThreadMark>;
  /** Every listed id's summary: optional on the wire only so a new client tolerates an old daemon. */
  summaries?: Record<string, ConversationSummary>;
}

/** One topic as a `topics` reply shows it: its name, its directory, its toolset and its model. */
export interface TopicSummary {
  name: string;
  cwd?: string;
  toolset?: string;
  model?: string;
}

/**
 * The daemon's reply to a `topics` listing and to a `topic` write: the records,
 * and the profile whose path space their `cwd`s are in (design sec-4).
 */
export interface TopicsMessage {
  type: "topics";
  profile: Profile;
  topics: TopicSummary[];
}

/**
 * The daemon's reply to a `models` listing: the chat models its catalogue serves,
 * as refs, sorted (design sec-2, sec-5). The store is not asked.
 */
export interface ModelsMessage {
  type: "models";
  models: string[];
}

/** A refused first-line frame; `instanceof` tells it from an ordinary parse error. */
export class FrameRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameRefused";
  }
}

/** Every refusal of a first-line frame names the frame it refused. */
function frameRefused(frame: string, problem: string): never {
  throw new FrameRefused(`${frame}: ${problem}`);
}

/** The first key of `message` that `allowed` does not name, if any: strict parsing. */
function unknownKey(message: JsonRecord, allowed: readonly string[]): string | undefined {
  return Object.keys(message).find((key) => !allowed.includes(key));
}

/** Strict, so a field this daemon does not know fails rather than attaches root. */
const ATTACH_KEYS: readonly string[] = [
  "type",
  "conversation",
  "new",
  "cwd",
  "topic",
  "capabilities",
];

/** Strict too: `{"type":"list","page":2}` is a refusal, not root's transcript. */
const LIST_KEYS: readonly string[] = ["type", "topic", "topics", "models"];

/** Strict: a `topic` write names the name, the directory, the toolset and the model, nothing else. */
const TOPIC_KEYS: readonly string[] = ["type", "name", "cwd", "toolset", "model"];

/**
 * The topic every conversation starts in: it always exists and is never stored
 * in `topics`, so it cannot be created or given a directory (DEC-015).
 */
export const DEFAULT_TOPIC = "default";

/** A topic name: a leading letter or digit, then up to 63 more of the same family. */
const TOPIC_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * The one name rule (design sec-3), for the parser and the client alike: `name`
 * when it matches, else a refusal naming the rule. The frame prefix is the
 * caller's, so this module's client can report it without a frame.
 */
export function topicNameOf(name: unknown): string {
  if (typeof name === "string" && TOPIC_NAME.test(name)) {
    return name;
  }
  throw new Error("topic must match [a-z0-9][a-z0-9._-]{0,63}");
}

/** `name` through `topicNameOf`, the refusal naming `frame` as every refusal does. */
function topicNamed(frame: string, name: unknown): string {
  try {
    return topicNameOf(name);
  } catch (error) {
    frameRefused(frame, messageOf(error));
  }
}

/** Every refusal of an `attach` frame says which field it read. */
function attachRefused(problem: string): never {
  frameRefused("attach", problem);
}

/** An id pi can return and a lookup can hold; `optionalPositiveInt` admits 2 ** 53. */
const isSafePositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** The target of a `new: true` frame: `cwd` only alongside it, untrimmed and as sent. */
function newTarget(message: JsonRecord): AttachTarget {
  if (message["new"] !== true) {
    attachRefused("new must be true");
  }
  if (message["conversation"] !== undefined) {
    attachRefused("conversation and new are exclusive");
  }
  const cwd = attachCwd(message);
  return cwd === undefined ? { kind: "new" } : { kind: "new", cwd };
}

/** An attach frame's `cwd`, untrimmed and as sent: absent, or a string. */
function attachCwd(message: JsonRecord): string | undefined {
  const cwd = message["cwd"];
  if (cwd !== undefined && typeof cwd !== "string") {
    attachRefused("cwd must be a string");
  }
  return cwd;
}

/** The target of a `conversation: N` frame, N a safe positive integer. */
function existingTarget(conversation: unknown): AttachTarget {
  if (!isSafePositiveInteger(conversation)) {
    attachRefused("conversation must be a positive integer");
  }
  return { kind: "existing", id: conversation };
}

/**
 * The directory a topic attach asks for: a string, and only alongside `new`,
 * because a directory makes sense only for a conversation being created.
 */
function topicDirectory(message: JsonRecord): string | undefined {
  if (message["cwd"] !== undefined && message["new"] !== true) {
    attachRefused("cwd needs new");
  }
  return attachCwd(message);
}

/**
 * The target of a `topic` frame: that topic's latest conversation, or a new one
 * carrying the client's directory. `default` is not reserved here: attaching to
 * it is how a client reaches root by name (DEC-015).
 */
function topicTarget(message: JsonRecord, topic: unknown): AttachTarget {
  if (message["conversation"] !== undefined) {
    attachRefused("conversation and topic are exclusive");
  }
  const fresh = message["new"];
  if (fresh !== undefined && fresh !== true) {
    attachRefused("new must be true");
  }
  const cwd = topicDirectory(message);
  const name = topicNamed("attach", topic);
  return {
    kind: "topic",
    name,
    new: fresh === true,
    ...(cwd === undefined ? {} : { cwd }),
  };
}

/**
 * The grant an `attach` frame asks for: absent on a legacy client, otherwise the
 * one capability this build speaks and nothing else. The exact spelling is the
 * contract, so an unknown or malformed request is a refusal, never root.
 */
function capabilitiesOf(message: JsonRecord): readonly Sl013Capability[] | undefined {
  const value = message["capabilities"];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 1 || value[0] !== SL013_V1) {
    attachRefused(`capabilities must be exactly ["${SL013_V1}"]`);
  }
  return [SL013_V1];
}

/** The target an `attach` frame names; every refusal is a `FrameRefused`. */
function attachTarget(message: JsonRecord): AttachTarget {
  const unknown = unknownKey(message, ATTACH_KEYS);
  if (unknown !== undefined) {
    attachRefused(`unknown key ${unknown}`);
  }
  const topic = message["topic"];
  if (topic !== undefined) {
    return topicTarget(message, topic);
  }
  if (message["new"] !== undefined) {
    return newTarget(message);
  }
  if (message["cwd"] !== undefined) {
    attachRefused("cwd needs new");
  }
  const conversation = message["conversation"];
  return conversation === undefined ? { kind: "root" } : existingTarget(conversation);
}

/** The three questions a `list` frame can ask: any two of them are a refusal. */
const LIST_QUESTIONS = ["topic", "topics", "models"] as const;

/**
 * `topic`, `topics` and `models` name different questions, so asking any two of
 * them is a refusal; `topics` and `models` are asked by being `true` (design sec-5).
 */
function listQuery(message: JsonRecord): ListQuery {
  const asked = LIST_QUESTIONS.filter((key) => message[key] !== undefined);
  const [question, clash] = asked;
  if (clash !== undefined) {
    frameRefused("list", `${String(question)} and ${clash} are exclusive`);
  }
  if (question === undefined) {
    return { kind: "all" };
  }
  if (question === "topic") {
    return { kind: "topic", name: topicNamed("list", message["topic"]) };
  }
  if (message[question] !== true) {
    frameRefused("list", `${question} must be true`);
  }
  return { kind: question };
}

/** The `list` frame, parsed strictly: a field this daemon does not know is a refusal. */
function listFrame(message: JsonRecord): ListMessage {
  const unknown = unknownKey(message, LIST_KEYS);
  if (unknown !== undefined) {
    frameRefused("list", `unknown key ${unknown}`);
  }
  return { type: "list", query: listQuery(message) };
}

/** C0 controls and DEL: what would split or corrupt a tab-separated line. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;

/**
 * One optional field of a `topic` frame, checked as every optional field is:
 * `undefined` when the frame leaves it out, a string or `null` otherwise.
 */
function topicField(
  message: JsonRecord,
  key: "cwd" | "toolset" | "model",
): string | null | undefined {
  const value = message[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string" && CONTROL_CHARACTER.test(value)) {
    // `--topics` prints `NAME<TAB>DIR<TAB>TOOLSET` lines: each value is one field of one line.
    frameRefused("topic", `${key} must not contain a control character`);
  }
  if (value === null || typeof value === "string") {
    return value;
  }
  frameRefused("topic", `${key} must be a string or null`);
}

/**
 * The `topic` frame, parsed strictly. `cwd`, `toolset` and `model` absent create or leave
 * the topic unchanged (so the frame is idempotent), a string sets one, `null` clears it.
 * The frame judges neither a toolset's name (the profile's policy does) nor a model's
 * ref (the catalog does): both are `setTopic`'s.
 */
function topicFrame(message: JsonRecord): TopicMessage {
  const unknown = unknownKey(message, TOPIC_KEYS);
  if (unknown !== undefined) {
    frameRefused("topic", `unknown key ${unknown}`);
  }
  const name = topicNamed("topic", message["name"]);
  if (name === DEFAULT_TOPIC) {
    frameRefused("topic", "default is reserved");
  }
  // Built key by key, so a field the frame left out stays absent.
  const frame: TopicMessage = { type: "topic", name };
  const cwd = topicField(message, "cwd");
  if (cwd !== undefined) {
    frame.cwd = cwd;
  }
  const toolset = topicField(message, "toolset");
  if (toolset !== undefined) {
    frame.toolset = toolset;
  }
  const model = topicField(message, "model");
  if (model !== undefined) {
    frame.model = model;
  }
  return frame;
}

/**
 * A connection's first line: `attach`, which binds the connection to one
 * conversation, or `list` and `topic`, which answer and close it.
 */
export type FirstLineFrame = AttachMessage | ListMessage | TopicMessage;

/**
 * `message` as a first-line frame, parsed strictly; `undefined` when its `type`
 * names none, so the caller can read it as a client message instead.
 */
export function parseFirstLineFrame(message: JsonRecord): FirstLineFrame | undefined {
  switch (message["type"]) {
    case "attach": {
      const target = attachTarget(message);
      const capabilities = capabilitiesOf(message);
      // Built key by key, so a legacy attach frame stays byte-identical on the wire.
      return capabilities === undefined
        ? { type: "attach", target }
        : { type: "attach", target, capabilities };
    }
    case "list":
      return listFrame(message);
    case "topic":
      return topicFrame(message);
    default:
      return undefined;
  }
}

/**
 * A connection's line: a first-line frame parsed strictly, or any other message
 * exactly as `parseClientMessage` parses it, errors included.
 */
export function parseConnectionMessage(line: string): FirstLineFrame | ClientMessage {
  const message = parseObject(line);
  return parseFirstLineFrame(message) ?? clientMessage(message);
}

export function parseClientMessage(line: string): ClientMessage {
  return clientMessage(parseObject(line));
}

/** The most UTF-8 bytes a host context path may carry (design sec-input-context). */
export const HOST_CONTEXT_BYTES = 4096;

/** The delivery mode a negotiated input names: exactly `steer` or `followUp`. */
function deliveryModeOf(message: JsonRecord): DeliveryMode | undefined {
  const value = message["mode"];
  if (value === undefined) {
    return undefined;
  }
  if (value === "steer" || value === "followUp") {
    return value;
  }
  throw new Error('input mode must be "steer" or "followUp"');
}

/**
 * The three-way host context: absent (no update), JSON `null` (explicit clear), or
 * a path. A path is data of bounded size, never expanded, and keeps its controls.
 */
function hostContextOf(message: JsonRecord): string | null | undefined {
  const value = message["hostContext"];
  if (value === undefined || value === null) {
    return value;
  }
  if (typeof value !== "string") {
    throw new Error("input hostContext must be null or a string");
  }
  if (Buffer.byteLength(value, "utf8") > HOST_CONTEXT_BYTES) {
    throw new Error(`input hostContext must be at most ${String(HOST_CONTEXT_BYTES)} UTF-8 bytes`);
  }
  return value;
}

function inputMessage(message: JsonRecord): ClientMessage {
  const content = message["content"];
  if (typeof content !== "string") {
    throw new Error("input needs string content");
  }
  const requestId = optionalString(message, "requestId");
  const mode = deliveryModeOf(message);
  const hostContext = hostContextOf(message);
  // Built key by key, so a field the client left out stays absent for the digest.
  const input: Extract<ClientMessage, { type: "input" }> = { type: "input", content };
  if (requestId !== undefined) {
    input.requestId = requestId;
  }
  if (mode !== undefined) {
    input.mode = mode;
  }
  if (hostContext !== undefined) {
    input.hostContext = hostContext;
  }
  return input;
}

/**
 * The `submission` frame: the request id whose durable record this client asks about, and
 * optionally the submission id it holds. Bounded before any read, so a reconnect can
 * reconcile once without letting a caller multiply the daemon's work.
 */
function submissionMessage(message: JsonRecord): ClientMessage {
  const requestId = message["requestId"];
  if (typeof requestId !== "string" || requestId === "") {
    throw new Error("submission needs a non-empty requestId string");
  }
  if (Buffer.byteLength(requestId, "utf8") > RECONCILE_REQUEST_BYTES) {
    throw new Error(
      `submission requestId must be at most ${String(RECONCILE_REQUEST_BYTES)} UTF-8 bytes`,
    );
  }
  const submission = message["submission"];
  if (submission !== undefined && !isSafePositiveInteger(submission)) {
    throw new Error("submission must be a positive integer");
  }
  return submission === undefined
    ? { type: "submission", requestId }
    : { type: "submission", requestId, submission };
}

/** A message a bound connection acts on, from a line already parsed as an object. */
function clientMessage(message: JsonRecord): ClientMessage {
  const type = message["type"];
  switch (type) {
    case "input":
      return inputMessage(message);
    case "abort":
      return { type: "abort" };
    case "compact":
      return withOptional(
        { type: "compact" },
        "instructions",
        optionalString(message, "instructions"),
      );
    case "orient":
      return { type: "orient" };
    case "submission":
      return submissionMessage(message);
    default:
      throw new Error(`unknown message type ${JSON.stringify(type)}`);
  }
}

// ---------------------------------------------------------------------------
// The negotiated request identity (design sec-input-context): a nonce and the
// SHA-256 digest of a canonical encoding of the exact content, normalized mode
// and three-way context. The id binds a submission to its payload, so a reused
// id with a different payload is a refusal rather than a silent resend.
// ---------------------------------------------------------------------------

/** What a negotiated id binds: the exact payload pi-durable would receive. */
export interface InputIdentity {
  content: string;
  /** Absent is normalized to `followUp` before hashing, as a legacy sender means. */
  mode?: DeliveryMode | undefined;
  /** Absent, explicit `null` (clear) and a path hash to three distinct contexts. */
  hostContext?: string | null | undefined;
}

/** The digest version prefix: the first bytes of every digest input. */
const CANONICAL_VERSION = "SL013/1\n";

/** One digest field: its UTF-8 byte length in ASCII decimal, a colon, then the bytes. */
function canonicalField(bytes: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`${String(bytes.byteLength)}:`, "ascii"), bytes]);
}

/** The context field: `A` absent, `N` null, `S` then the path for a string. */
function canonicalContext(hostContext: string | null | undefined): Buffer {
  if (hostContext === undefined) {
    return Buffer.from("A", "ascii");
  }
  if (hostContext === null) {
    return Buffer.from("N", "ascii");
  }
  return Buffer.concat([Buffer.from("S", "ascii"), Buffer.from(hostContext, "utf8")]);
}

/** The exact bytes the id hashes: `SL013/1\n`, then content, mode and context fields. */
export function canonicalInput(input: InputIdentity): Buffer {
  const mode = input.mode ?? "followUp";
  return Buffer.concat([
    Buffer.from(CANONICAL_VERSION, "utf8"),
    canonicalField(Buffer.from(input.content, "utf8")),
    canonicalField(Buffer.from(mode, "utf8")),
    canonicalField(canonicalContext(input.hostContext)),
  ]);
}

/** A nonce: 128 random bits in lowercase hexadecimal, 32 ASCII bytes. */
const NONCE_RULE = /^[0-9a-f]{32}$/;

/** The whole id: the nonce, a period, and the 64 lowercase hexadecimal digest digits. */
const REQUEST_ID_RULE = /^[0-9a-f]{32}\.[0-9a-f]{64}$/;

/** The canonical digest of `input`, as the id's second half spells it. */
function digestOf(input: InputIdentity): string {
  return createHash("sha256").update(canonicalInput(input)).digest("hex");
}

/**
 * The negotiated request id: an opaque 128-bit `nonce`, a period, and the SHA-256
 * digest of `input`'s canonical encoding. Stable only for the identical payload.
 */
export function requestIdOf(nonce: string, input: InputIdentity): string {
  if (!NONCE_RULE.test(nonce)) {
    throw new Error("requestId nonce must be 32 lowercase hexadecimal digits");
  }
  return `${nonce}.${digestOf(input)}`;
}

/**
 * `requestId` when it is the canonical id of exactly `input`; a refusal naming
 * the grammar or the mismatch otherwise. Self-contained: it holds no receipt
 * map, so the check is the same on a fresh process after a restart.
 */
export function requestIdVerified(requestId: string, input: InputIdentity): string {
  if (!REQUEST_ID_RULE.test(requestId)) {
    throw new Error(
      "requestId must be 32 lowercase hexadecimal nonce digits, a period, " +
        "and 64 lowercase hexadecimal SL013/1 digest digits",
    );
  }
  if (requestId.slice(-64) !== digestOf(input)) {
    throw new Error("requestId is not the SL013/1 digest of this content, mode and hostContext");
  }
  return requestId;
}
