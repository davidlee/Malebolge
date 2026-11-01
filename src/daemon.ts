// The daemon socket: at most one conversation per connection, bound by its
// first line — the one an `attach` frame names, root for any other line; a
// connection that sends nothing is never bound (design sec-1, DEC-108). The
// Harness and its storage stay with this one process; `beforeInput` is one
// daemon-wide gate shared by every conversation (DEC-086).

import type { Socket } from "node:net";
import type {
  AgentEvent,
  AgentEventStream,
  Conversation,
  ConversationId,
  EntryRecord,
  Submission,
  SubmissionRecord,
} from "@earendil-works/pi-durable";
import type { Profile } from "./config.ts";
import { answer, errorMessage, fail, write, writeError } from "./connection-reply.ts";
import { context } from "./context.ts";
import {
  HOST_CONTEXT_KIND,
  HostContextLedger,
  hostContextNote,
  hostContextOfEntry,
} from "./conversation-context.ts";
import type { ConversationPage, Conversations } from "./conversations.ts";
import { lineSplitter } from "./ndjson.ts";
import {
  type AdmissionMessage,
  type AdmissionStatus,
  type AttachMessage,
  type ClientMessage,
  type ConversationsMessage,
  type ErrorMessage,
  type FirstLineFrame,
  FrameRefused,
  type ListQuery,
  type ModelsMessage,
  parseConnectionMessage,
  requestIdVerified,
  SL013_V1,
  type Sl013Capability,
  type TopicSummary,
  type TopicsMessage,
} from "./protocol.ts";
import { serveUnix, type UnixServer } from "./unix-socket.ts";

export type Daemon = UnixServer & {
  /** The conversations live operator clients are attached to, each id once (SL-011, DEC-104). */
  attached: () => readonly ConversationId[];
};

export interface ServeOptions {
  socketPath: string;
  /**
   * The profile these conversations run in, which every admission frame names. Absent
   * falls back to the resolved `Conversations`' own profile, which is the same value.
   */
  profile?: Profile;
  /** The daemon's conversations; every line's turn waits for it before binding. */
  conversations: Promise<Conversations>;
  /** One daemon-wide gate, shared by every conversation, before each input. */
  beforeInput: () => Promise<void>;
  /** The input an `orient` line submits to `conversation`: its fresh SATAN context (IMP-016). */
  orientation: (conversation: ConversationId) => Promise<string>;
  /** The catalogue's chat-model refs, for a `models` listing: the store is never asked. */
  modelRefs: () => string[];
  /**
   * Called after an operator's input is submitted; the bridge refills the
   * conversation's budget (SL-009 design sec-5). Absent outside the room.
   */
  onOperatorInput?: (conversation: ConversationId) => Promise<void>;
}

/**
 * What the daemon's connections share: one context comparison, and one chain per
 * conversation, so a note and its input never interleave with another pair's
 * (design sec-host-context).
 */
interface Shared {
  /** The last host context each conversation is known to have sent; daemon memory only. */
  ledger: HostContextLedger;
  /** The tail of each conversation's context-bearing submissions. */
  chains: Map<ConversationId, Promise<unknown>>;
}

/** One connection: its socket, the chain that orders its lines, and its one binding. */
interface Connection {
  socket: Socket;
  conversations: Promise<Conversations>;
  beforeInput: () => Promise<void>;
  orientation: (conversation: ConversationId) => Promise<string>;
  /** The catalogue's chat-model refs, for a `models` listing (SL-010 PHASE-06). */
  modelRefs: () => string[];
  /** The daemon's one after-input hook: the bridge's refill, on the room profile only. */
  onOperatorInput?: (conversation: ConversationId) => Promise<void>;
  /** The profile the caller named; absent falls back to the resolved conversations' own. */
  profile: Profile | undefined;
  /** The state every connection of this daemon shares. */
  shared: Shared;
  /** The grant this connection holds; absent until its own attach frame asked for it. */
  capabilities?: readonly Sl013Capability[] | undefined;
  /**
   * The next revision this connection's queue, admission and settlement frames carry
   * (design sec-compatibility): one increasing sequence per connection.
   */
  revision: number;
  /** The conversation the first line bound; `undefined` until then. */
  bound?: Conversation;
  /** The bound conversation's event stream, once acquired. */
  stream?: AgentEventStream;
  /** Set when this connection takes no further line: a failed attach, a listing, or a departure. */
  ended: boolean;
  /** Every line's turn, one after the previous one. */
  queue: Promise<void>;
}

const alreadyAttached = (conversation: Conversation): ErrorMessage => ({
  type: "error",
  message: `already attached to conversation ${String(conversation.id)}`,
});

/**
 * One input's turn: the daemon's gate, then the draft built from the validated
 * fields. It takes the input as given: what an operator input must also carry is
 * `verifiedInput`'s question, asked by `operatorInput` before this; the daemon's own
 * orientation text is no operator input and carries no id.
 */
async function submitInput(
  state: Connection,
  conversation: Conversation,
  message: Extract<ClientMessage, { type: "input" }>,
): Promise<Submission> {
  const draft: Extract<ClientMessage, { type: "input" }> = {
    type: "input",
    content: message.content,
    ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
  };
  await state.beforeInput();
  return conversation.submit(draft, context);
}

/**
 * The one operator path: identity first, then the input, with the host-context note the
 * comparison calls for in front of it and an admission report behind it (design
 * sec-input-context, sec-compatibility).
 */
async function operatorInput(
  state: Connection,
  profile: Profile,
  conversation: Conversation,
  message: Extract<ClientMessage, { type: "input" }>,
): Promise<void> {
  try {
    verifiedInput(state, message);
  } catch (error) {
    // A refused input touched no durable state, and its admission says so.
    admission(state, profile, conversation, message.requestId, "refused");
    throw error;
  }
  const { hostContext } = message;
  if (hostContext === undefined) {
    // No context update from this sender: the input alone, the comparison untouched.
    await submitReported(state, profile, conversation, message);
    return;
  }
  await serialized(state.shared.chains, conversation.id, () =>
    contextInput(state, profile, conversation, message, hostContext),
  );
}

/**
 * The operator's input with the host context it carries: the note the comparison calls
 * for, then the input itself, as two separate durable submissions (design
 * sec-host-context). Nothing here promises adjacency or atomic withdrawal — pi-durable
 * may place the note before an earlier queued message, and a note can survive
 * cancellation of the input it came with — so no note claims to be the exact context
 * of any one message.
 */
async function contextInput(
  state: Connection,
  profile: Profile,
  conversation: Conversation,
  message: Extract<ClientMessage, { type: "input" }>,
  hostContext: string | null,
): Promise<void> {
  const { id } = conversation;
  if (state.shared.ledger.needsNote(id, hostContext)) {
    try {
      await submitNote(state, conversation, hostContext);
    } catch (error) {
      // An unestablished note is not an established context: the input is never
      // submitted as if it were, and what the conversation last sent is unknown again.
      state.shared.ledger.invalidated(id);
      admission(state, profile, conversation, message.requestId, "refused");
      throw error;
    }
    state.shared.ledger.recorded(id, hostContext);
  }
  await submitReported(state, profile, conversation, message);
}

/**
 * The host-context note for `hostContext`: a durable submission of its own, a
 * `malebolge.host-context` entry — never `pi.user`, so it is never the human origin a
 * thread family is capped or reaped by (design sec-input-context).
 */
async function submitNote(
  state: Connection,
  conversation: Conversation,
  hostContext: string | null,
): Promise<void> {
  const note = hostContextNote(hostContext);
  await state.beforeInput();
  await conversation.submit(
    {
      type: "input",
      content: note.content,
      // A note never cuts into a running turn: it waits its turn, as a follow-up does.
      whenBusy: "followUp",
      entry: { kind: HOST_CONTEXT_KIND, data: note.data },
    },
    context,
  );
}

/**
 * Submit the operator's input, then report what pi-durable actually recorded for it: a
 * returned handle is not an admission, and a submit or status read that fails is
 * `unknown`, which is never an acceptance. Either failure also leaves the context
 * comparison unproven.
 */
async function submitReported(
  state: Connection,
  profile: Profile,
  conversation: Conversation,
  message: Extract<ClientMessage, { type: "input" }>,
): Promise<void> {
  let submission: Submission;
  try {
    submission = await submitInput(state, conversation, message);
  } catch (error) {
    state.shared.ledger.invalidated(conversation.id);
    admission(state, profile, conversation, message.requestId, "unknown");
    throw error;
  }
  let status: AdmissionStatus;
  try {
    status = statusOf(await submission.status(context));
  } catch {
    status = "unknown";
  }
  if (status === "unknown") {
    state.shared.ledger.invalidated(conversation.id);
  }
  admission(state, profile, conversation, message.requestId, status);
}

/** The admission status of one durable record: the record, never the handle a submit returned. */
const statusOf = (record: SubmissionRecord): AdmissionStatus => {
  switch (record.status) {
    case "queued":
      return "queued";
    case "placed":
      return "placed";
    case "done":
      return "done";
    case "unanswered":
      // Placement: whether an entry was ever added, which the two unanswered statuses tell apart.
      return record.entry === undefined
        ? "unanswered-before-placement"
        : "unanswered-after-placement";
  }
};

/**
 * The admission report for one operator input, carrying this connection's next
 * revision. Only a connection holding the grant receives one, and only for a request id
 * it can correlate: an unnegotiated peer gets no new frame at all, and a refusal before
 * submission has no submission id to name (design sec-compatibility).
 */
function admission(
  state: Connection,
  profile: Profile,
  conversation: Conversation,
  requestId: string | undefined,
  status: AdmissionStatus,
): void {
  if (state.capabilities === undefined || requestId === undefined) {
    return;
  }
  state.revision += 1;
  const frame: AdmissionMessage = {
    type: "admission",
    profile,
    conversation: conversation.id,
    requestId,
    status,
    revision: state.revision,
  };
  write(state, frame);
}

/** The entry an event reports, for the three events that carry an appended one. */
function appendedEntry(event: AgentEvent): EntryRecord | undefined {
  if (event.type === "entry_appended" || event.type === "message_end") {
    return event.entry;
  }
  return event.type === "tool_execution_end" ? event.entry : undefined;
}

/**
 * One streamed event of `id`'s conversation, applied to the host-context comparison (design
 * sec-host-context).
 *
 * The event stream carries no authorship — only an optional `byTaskId`, which an operator's
 * note never has — so this cannot tell this daemon's own note from another writer's. It does
 * not need to: an appended, model-visible host-context entry states the last context the
 * conversation actually received, whichever writer placed it, so its own path is evidence of
 * what reached the conversation rather than a belief about what was sent. What it does not
 * state — a value this code cannot read — establishes nothing, as a lost observation does
 * not, and both invalidate instead.
 */
function observeHostContext(
  ledger: HostContextLedger,
  id: ConversationId,
  event: AgentEvent,
): void {
  if (event.type === "snapshot") {
    // The overflow replacement, never the stream's own initial snapshot: the batches it
    // replaced were not delivered entry by entry, so no order of them survives.
    ledger.invalidated(id);
    return;
  }
  const entry = appendedEntry(event);
  if (entry?.kind !== HOST_CONTEXT_KIND) {
    return;
  }
  if (entry.model === undefined) {
    // A display-only write of this kind never reached the model: it states no context.
    return;
  }
  const hostContext = hostContextOfEntry(entry);
  if (hostContext === undefined) {
    ledger.invalidated(id);
    return;
  }
  ledger.recorded(id, hostContext);
}

/**
 * `work` after every earlier context-bearing submission into `id`, and before every
 * later one: this daemon-wide chain is what keeps two attachments' note and input pairs
 * from interleaving (design sec-host-context). It covers only what this daemon routes;
 * another writer or a reconnect can still intervene, so no note claims to be exact.
 */
function serialized<T>(
  chains: Map<ConversationId, Promise<unknown>>,
  id: ConversationId,
  work: () => Promise<T>,
): Promise<T> {
  const run = (chains.get(id) ?? Promise.resolve()).then(work);
  // The chain holds the settled outcome: a rejection is its own caller's to handle.
  const tail = run.catch(() => undefined);
  chains.set(id, tail);
  void tail.then(() => {
    if (chains.get(id) === tail) {
      // Nothing waits behind it: an idle conversation keeps no place in the chain.
      chains.delete(id);
    }
  });
  return run;
}

/**
 * The negotiated operator input's payload-bound identity, checked before submission
 * (design sec-input-context). A granted connection's id must be the canonical
 * SL013/1 id of exactly this content, normalized mode and three-way context, and
 * every operator input on that connection carries one — an admission and a retry
 * are keyed by it, so an input without one has nothing to be bound to. An
 * ungranted connection may not claim the new semantics at all, but its opaque
 * legacy request ids stay exactly as opaque as they were. Nothing here reaches
 * pi-durable: a refusal is answered and the input is never submitted.
 */
function verifiedInput(
  state: Connection,
  message: Extract<ClientMessage, { type: "input" }>,
): void {
  const negotiated = message.mode !== undefined || message.hostContext !== undefined;
  if (state.capabilities === undefined) {
    if (negotiated) {
      throw new Error(`input mode and hostContext need the ${SL013_V1} grant`);
    }
    return;
  }
  if (message.requestId === undefined) {
    throw new Error(`an operator input needs a payload-bound ${SL013_V1} requestId`);
  }
  requestIdVerified(message.requestId, {
    content: message.content,
    mode: message.mode,
    hostContext: message.hostContext,
  });
}

/** What a line asks the bound conversation to do; only an input or an orient runs `beforeInput`. */
async function act(
  state: Connection,
  profile: Profile,
  conversation: Conversation,
  message: ClientMessage,
): Promise<void> {
  switch (message.type) {
    case "input":
      await operatorInput(state, profile, conversation, message);
      // The daemon's own after-input hook, once the operator's input is submitted.
      await state.onOperatorInput?.(conversation.id);
      return;
    case "abort":
      await serialized(state.shared.chains, conversation.id, async () => {
        // A cancellation withdraws what the conversation held: its last context is unknown.
        state.shared.ledger.invalidated(conversation.id);
        await conversation.abort(context);
      });
      return;
    case "compact":
      await serialized(state.shared.chains, conversation.id, async () => {
        // A compaction rewrites what the conversation keeps: what it retains is not proved.
        state.shared.ledger.invalidated(conversation.id);
        await conversation.compact(message.instructions, context);
      });
      return;
    case "orient":
      // The daemon's own text: no note, no admission, no operator id.
      await submitInput(state, conversation, {
        type: "input",
        content: await state.orientation(conversation.id),
      });
      return;
  }
}

/**
 * Watch `conversation`, say which one this is (when asked), show it, and stream
 * it. False when the connection ended instead — a failed watch, or a client that
 * left — so the caller does not act on a binding that was never announced.
 */
async function bind(
  state: Connection,
  conversations: Conversations,
  conversation: Conversation,
  ack: boolean,
): Promise<boolean> {
  // Read before the watch: nothing awaits between binding and streaming.
  const summary = ack ? await conversations.summaryOf(conversation) : undefined;
  let stream: AgentEventStream;
  try {
    stream = await conversations.watch(conversation);
  } catch (error) {
    fail(state, error);
    return false;
  }
  state.stream = stream;
  if (state.socket.destroyed) {
    // The client left while the conversation was being opened: nothing will stop this later.
    await stream.stop();
    state.ended = true;
    return false;
  }
  state.bound = conversation;
  // This connection's binding is not the one the comparison was made under: whatever the
  // conversation last sent is unknown again, and the next context-bearing submission notes
  // afresh (design sec-host-context). A watch that failed bound nothing and got here never.
  state.shared.ledger.invalidated(conversation.id);
  if (ack) {
    // `exactOptionalPropertyTypes`: an unindexed conversation's reply has no summary key,
    // and an unnegotiated connection's reply has no capabilities key (design sec-compatibility).
    const attached = { type: "attached", conversation: conversation.id } as const;
    write(state, {
      ...attached,
      ...(summary === undefined ? {} : { summary }),
      ...(state.capabilities === undefined ? {} : { capabilities: [...state.capabilities] }),
    });
  }
  write(state, stream.snapshot);
  stream.start((events) => {
    for (const event of events) {
      // Applied before the write: a client that has the event can rely on the observation.
      observeHostContext(state.shared.ledger, conversation.id, event);
      write(state, event);
    }
    return Promise.resolve();
  });
  return true;
}

/** Bind root: a first line that names no conversation, or one that does not parse. */
const bindRoot = (state: Connection, conversations: Conversations): Promise<boolean> =>
  bind(state, conversations, conversations.root, false);

/**
 * Open the attach target, then bind it with the ack; a refusal ends the connection.
 * A requested grant is answered in that ack, and only after the binding exists, so
 * a granted connection is one the daemon has already watched. Root is an explicit
 * attach too: it asks in the same frame, and it is answered in the same ack.
 */
async function bindTarget(
  state: Connection,
  conversations: Conversations,
  frame: AttachMessage,
): Promise<void> {
  state.capabilities = frame.capabilities;
  try {
    const conversation = await conversations.open(frame.target);
    await bind(state, conversations, conversation, true);
  } catch (error) {
    fail(state, error);
  }
}

/** The `list` frame's reply: one page of this store's ids, its threads' marks and its summaries. */
const listReply = (page: ConversationPage): ConversationsMessage => ({
  type: "conversations",
  conversations: page.ids,
  truncated: page.truncated,
  // Absent when the page holds no thread, so an unmarked reply is unchanged on the wire.
  ...(page.marks === undefined ? {} : { marks: page.marks }),
  // Always sent, `{}` for an empty page: the line every id prints is `id<TAB>topic<TAB>model`.
  summaries: page.summaries,
});

/** The `topics` reply, for a listing or a write: the records, and whose path space they are in. */
const topicsReply = (
  conversations: Conversations,
  topics: readonly TopicSummary[],
): TopicsMessage => ({
  type: "topics",
  profile: conversations.profile,
  topics: [...topics],
});

/**
 * The `models` reply: the catalogue's chat-model refs, read from the daemon's own
 * port. No `Conversations` method is called (the turn still awaits the resumed session).
 */
const modelsReply = (state: Connection): ModelsMessage => ({
  type: "models",
  models: state.modelRefs(),
});

/** The `list` frame's one reply, by the question it asked (design sec-4, sec-5). */
async function listAnswer(
  state: Connection,
  conversations: Conversations,
  query: ListQuery,
): Promise<ConversationsMessage | ModelsMessage | TopicsMessage> {
  if (query.kind === "models") {
    return modelsReply(state);
  }
  if (query.kind === "topics") {
    return topicsReply(conversations, await conversations.topics());
  }
  return listReply(await conversations.list(query));
}

/** One row of `FIRST_LINE`: what one first-line frame does to this connection. */
type FrameHandler<K extends FirstLineFrame["type"]> = (
  state: Connection,
  conversations: Conversations,
  frame: Extract<FirstLineFrame, { type: K }>,
) => Promise<void>;

/**
 * The one per-verb dispatch: a new first-line frame costs one parser case in
 * `src/protocol.ts` and one row here, and the mapped type makes a frame without a
 * row a compile error. Each row stays thin; `answer` settles.
 */
const FIRST_LINE: { [K in FirstLineFrame["type"]]: FrameHandler<K> } = {
  attach: (state, conversations, frame) => bindTarget(state, conversations, frame),
  list: (state, conversations, frame) =>
    answer(state, () => listAnswer(state, conversations, frame.query)),
  // One write, one record back, the same reply shape a topics listing uses.
  topic: (state, conversations, frame) =>
    answer(state, async () => topicsReply(conversations, [await conversations.setTopic(frame)])),
};

/** Whether `message` is a first-line frame: the table's keys answer it, so a row is a frame. */
const isFirstLineFrame = (message: FirstLineFrame | ClientMessage): message is FirstLineFrame =>
  Object.hasOwn(FIRST_LINE, message.type);

/** The row that settles `frame`, looked up by its own `type`, so handler and frame agree. */
const handlerOf = <K extends FirstLineFrame["type"]>(
  frame: Extract<FirstLineFrame, { type: K }>,
): FrameHandler<K> => FIRST_LINE[frame.type];

/** The first line binds: a first-line frame's row, root for any other valid line. */
async function firstLine(
  state: Connection,
  conversations: Conversations,
  profile: Profile,
  line: string,
): Promise<void> {
  let message: FirstLineFrame | ClientMessage;
  try {
    message = parseConnectionMessage(line);
  } catch (error) {
    if (error instanceof FrameRefused) {
      fail(state, error);
      return;
    }
    // Not a first-line frame and not a valid command: root, then that error, and stay open.
    if (await bindRoot(state, conversations)) {
      writeError(state, error);
    }
    return;
  }
  if (!isFirstLineFrame(message)) {
    if (await bindRoot(state, conversations)) {
      await act(state, profile, conversations.root, message);
    }
    return;
  }
  await handlerOf(message)(state, conversations, message);
}

/** A bound connection: a first-line frame is refused, anything else acts on the binding. */
async function laterLine(
  state: Connection,
  profile: Profile,
  conversation: Conversation,
  line: string,
): Promise<void> {
  let message: FirstLineFrame | ClientMessage;
  try {
    message = parseConnectionMessage(line);
  } catch (error) {
    // A well-formed first-line frame is still refused here: this connection is bound already.
    write(
      state,
      error instanceof FrameRefused ? alreadyAttached(conversation) : errorMessage(error),
    );
    return;
  }
  if (isFirstLineFrame(message)) {
    // No frame is actionable for the bound conversation, so none reaches `act`.
    write(state, alreadyAttached(conversation));
    return;
  }
  await act(state, profile, conversation, message);
}

/** One line's turn: wait for the conversations, then let the binding take it. */
async function handleLine(state: Connection, line: string): Promise<void> {
  let conversations: Conversations;
  try {
    conversations = await state.conversations;
  } catch (error) {
    fail(state, error);
    return;
  }
  // A turn that starts after the socket is gone drops this line and every line behind it.
  if (state.socket.destroyed || state.ended) {
    state.ended = true;
    return;
  }
  // The profile every admission frame names: the caller's own, else the conversations'.
  const profile = state.profile ?? conversations.profile;
  const { bound } = state;
  if (bound === undefined) {
    await firstLine(state, conversations, profile, line);
  } else {
    await laterLine(state, profile, bound, line);
  }
}

/** One line's turn in the chain: its failure is written, and the chain continues. */
async function actOn(state: Connection, line: string): Promise<void> {
  try {
    await handleLine(state, line);
  } catch (error) {
    writeError(state, error);
  }
}

function enqueue(state: Connection, line: string): void {
  state.queue = state.queue.then(() => actOn(state, line));
}

/**
 * One connection: the close handler and the one line splitter are installed
 * here, at connect, before `conversations` resolves, so nothing is lost or
 * reordered while the daemon waits.
 */
function startConnection(
  options: ServeOptions,
  shared: Shared,
  connections: Set<Connection>,
  socket: Socket,
): void {
  const state: Connection = {
    socket,
    conversations: options.conversations,
    beforeInput: options.beforeInput,
    orientation: options.orientation,
    modelRefs: options.modelRefs,
    ...(options.onOperatorInput === undefined ? {} : { onOperatorInput: options.onOperatorInput }),
    profile: options.profile,
    shared,
    revision: 0,
    ended: false,
    queue: Promise.resolve(),
  };
  // The set's membership is the socket's life: added at connect, dropped at close.
  connections.add(state);
  // Registered before any await: a close emitted while `conversations` opens is not replayed.
  socket.on("close", () => {
    connections.delete(state);
    void state.stream?.stop();
  });
  socket.on(
    "data",
    lineSplitter((line) => {
      enqueue(state, line);
    }),
  );
}

/**
 * The distinct conversations the live connections are bound to: a connection
 * that ended (a listing, a refusal) or whose socket is gone is not attached.
 */
const attachedIds = (connections: Iterable<Connection>): readonly ConversationId[] => {
  const ids = new Set<ConversationId>();
  for (const state of connections) {
    const { bound } = state;
    if (bound !== undefined && !state.ended && !state.socket.destroyed) {
      ids.add(bound.id);
    }
  }
  return [...ids];
};

/**
 * Serve on a unix socket at `socketPath`: SocketInUse if a server answers there,
 * a stale socket replaced (serveUnix). Each connection waits for `conversations`
 * and binds one conversation by its first line; every input runs `beforeInput`.
 * The live connections are this call's own state, for `attached`; so are the host-context
 * comparison and the per-conversation chains, which every connection shares.
 */
export async function serve(options: ServeOptions): Promise<Daemon> {
  const connections = new Set<Connection>();
  const shared: Shared = { ledger: new HostContextLedger(), chains: new Map() };
  const server = await serveUnix(options.socketPath, (socket) => {
    startConnection(options, shared, connections, socket);
  });
  return { ...server, attached: () => attachedIds(connections) };
}
