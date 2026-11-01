import { once } from "node:events";
import { createHash } from "node:crypto";
import type { Socket } from "node:net";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  type FauxResponseFactory,
  fauxText,
} from "@earendil-works/pi-ai/providers/faux";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import {
  type AgentEventStream,
  type Conversation,
  type ConversationId,
  type ConversationView,
  type EntryRecord,
  type JsonObject,
  MemoryStorage,
  type SettledSubmissionRecord,
  type Submission,
  type SubmissionId,
  type SubmissionRecord,
  type WatchEnd,
  type WatchHandle,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { context } from "../src/context.ts";
import {
  type ConversationDefaults,
  type Conversations,
  conversations,
  isConversationKey,
  LIST_PAGE,
  topicInit,
} from "../src/conversations.ts";
import { type Daemon, MAX_TRACKED_SETTLEMENTS, serve } from "../src/daemon.ts";
import { isRecord, type JsonRecord } from "../src/json.ts";
import { refOf } from "../src/models.ts";
import { encodeLine } from "../src/ndjson.ts";
import {
  type AdmissionMessage,
  type ConversationsMessage,
  QUEUE_FRAME_BYTES,
  QUEUE_PREVIEW_CHARS,
  QUEUE_ROWS,
  type QueueMessage,
  type QueueRow,
  SETTLEMENT_FRAME_BYTES,
  SETTLEMENT_REASON_BYTES,
  type SettlementMessage,
  settlementFrameOf,
  type TopicSummary,
  type TopicsMessage,
} from "../src/protocol.ts";
import { type Printable, toPrintable } from "../src/render.ts";
import { registryOf } from "../src/registry.ts";
import { satanTools } from "../src/satan-tools.ts";
import { callerOrigin } from "../src/threads/admission.ts";
import type { Origin } from "../src/threads/origin.ts";
import { POST_KIND } from "../src/threads/task.ts";
import { WAKE_KIND } from "../src/wake/task.ts";
import {
  type FakeTool,
  fakeMcpServer,
  type LineClient,
  lineClient,
  type Recorder,
  recorder,
  tempDir,
} from "./fixtures.ts";
import {
  createTaskOwned,
  FAUX_CATALOG,
  FAUX_MODEL,
  forkConversation,
  NAME_RULE,
  indexOf,
  openFauxHarness,
  openTestHarness,
  type TestHarness,
} from "./harness-fixture.ts";
import { catalogOf as modelCatalogOf, FLASH_REF } from "./model-fixture.ts";

/**
 * The event streams the daemon watches, so a test can read their `closed` promise,
 * which streams had `start` called, and a barrier that can hold `watch` pending.
 */
const watched = vi.hoisted(() => {
  const streams: AgentEventStream[] = [];
  const started: AgentEventStream[] = [];
  let next = Promise.withResolvers<AgentEventStream>();
  let entered = Promise.withResolvers<undefined>();
  let gate = Promise.withResolvers<undefined>();
  /**
   * A fresh entered/gate pair, the outgoing gate settled first, so re-arming never
   * orphans a call already waiting; `opened` false holds the next call instead.
   */
  const rearm = (opened: boolean): void => {
    gate.resolve(undefined);
    entered = Promise.withResolvers<undefined>();
    gate = Promise.withResolvers<undefined>();
    if (opened) {
      gate.resolve(undefined);
    }
  };
  rearm(true); // Open by default: only a holding test sees a pause.
  return {
    streams,
    started,
    next: (): Promise<AgentEventStream> => next.promise,
    push: (stream: AgentEventStream): void => {
      streams.push(stream);
      next.resolve(stream);
    },
    /** Hold the next `watchEvents` call, just before it returns its stream. */
    hold: (): void => {
      rearm(false);
    },
    entered: (): Promise<undefined> => entered.promise,
    enter: (): void => {
      entered.resolve(undefined);
    },
    gate: (): Promise<undefined> => gate.promise,
    release: (): void => {
      gate.resolve(undefined);
    },
    reset: (): void => {
      streams.length = 0;
      started.length = 0;
      next = Promise.withResolvers<AgentEventStream>();
      rearm(true);
    },
  };
});

/** Every socket the daemon accepted, so a test can await its server-side close. */
const accepted = vi.hoisted(() => {
  let current: Recorder<Socket> | undefined;
  return {
    set: (value: Recorder<Socket>): void => {
      current = value;
    },
    push: (value: Socket): void => {
      current?.push(value);
    },
    next: (match: (value: Socket) => boolean): Promise<Socket> =>
      current?.next(match) ?? Promise.reject(new Error("accepted recorder is not set")),
  };
});

vi.mock("@earendil-works/pi-durable", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@earendil-works/pi-durable")>();
  return {
    ...actual,
    watchEvents: async (
      ...args: Parameters<typeof actual.watchEvents>
    ): Promise<AgentEventStream> => {
      const stream = await actual.watchEvents(...args);
      const start = stream.start.bind(stream);
      stream.start = (...startArgs: Parameters<typeof start>): void => {
        watched.started.push(stream);
        start(...startArgs);
      };
      // The stream exists (bind has reached `watch`): signal, then hold until released.
      watched.enter();
      await watched.gate();
      watched.push(stream);
      return stream;
    },
  };
});

vi.mock("../src/unix-socket.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/unix-socket.ts")>();
  return {
    ...actual, // connectUnix/listenUnix stay real for test/fixtures.ts.
    serveUnix: (
      ...args: Parameters<typeof actual.serveUnix>
    ): ReturnType<typeof actual.serveUnix> => {
      const [path, onConnection] = args;
      return actual.serveUnix(path, (socket) => {
        accepted.push(socket);
        onConnection(socket);
      });
    },
  };
});

/** One write holding the attach frame and the input behind it. */
const attachAndInput = (): string =>
  encodeLine({ type: "attach" }) + encodeLine({ type: "input", content: "hi" });

/** The daemon's creation defaults for the tests' conversations. */
const DEFAULTS: ConversationDefaults = { model: FAUX_MODEL, cwd: process.cwd() };

type EventOf<K extends Printable["type"]> = Extract<Printable, { type: K }>;

const isType =
  <K extends Printable["type"]>(type: K) =>
  (event: Printable): event is EventOf<K> =>
    event.type === type;

const noteTool: FakeTool = {
  name: "notes_read",
  description: "Read a note",
  call: () => ({ text: "note" }),
};

const noGate = (): Promise<void> => Promise.resolve();
const noOrientation = (): Promise<string> => Promise.resolve("");
const noLog = (): void => undefined;

describe("daemon", () => {
  let cleanup: () => Promise<void>;
  let test: TestHarness;
  let daemon: Daemon;
  let socketPath: string;
  let dir: string;
  const clients: { close: () => void }[] = [];
  const extraStops: (() => Promise<void>)[] = [];

  /** The daemon on this test's socket, over a session that may not be ready yet. */
  const serveSession = (
    session: Promise<TestHarness>,
    beforeInput: () => Promise<void>,
    orientation: (conversation: ConversationId) => Promise<string> = noOrientation,
  ): Promise<Daemon> =>
    serve({
      socketPath,
      conversations: session.then((harness) =>
        conversations(harness, DEFAULTS, "host", FAUX_CATALOG),
      ),
      beforeInput,
      orientation,
      // The catalogue the test's conversations were built with answers `models` itself.
      modelRefs: () => FAUX_CATALOG.refs(),
    });

  const start = async (
    session: Promise<TestHarness> = openTestHarness([]),
    beforeInput: () => Promise<void> = noGate,
    orientation: (conversation: ConversationId) => Promise<string> = noOrientation,
  ): Promise<TestHarness> => {
    test = await session;
    daemon = await serveSession(session, beforeInput, orientation);
    return test;
  };

  const attach = async (): Promise<LineClient<Printable>> => {
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send({ type: "attach" });
    await client.next(isType("attached"));
    await client.next(isType("snapshot"));
    return client;
  };

  /** The `conversations` reply, strictly: PHASE-01's frame, which no renderer knows yet. */
  const listingFrame = (value: unknown): ConversationsMessage => {
    const ids = isRecord(value) ? value["conversations"] : undefined;
    const truncated = isRecord(value) ? value["truncated"] : undefined;
    if (
      !isRecord(value) ||
      value["type"] !== "conversations" ||
      !Array.isArray(ids) ||
      !ids.every((id: unknown): id is number => typeof id === "number") ||
      typeof truncated !== "boolean"
    ) {
      throw new Error(`not a listing: ${JSON.stringify(value)}`);
    }
    return { type: "conversations", conversations: ids, truncated };
  };

  /**
   * One `list` frame's reply as the daemon wrote it, before any parser: the keys a
   * listing carries on the wire are what an older client reads (DEC-007).
   */
  const wireList = async (frame: JsonRecord = { type: "list" }): Promise<JsonRecord> => {
    const client = await lineClient<unknown>(socketPath, (value) => value);
    clients.push(client);
    client.send(frame);
    const reply = await client.next(() => true);
    await client.closed();
    if (!isRecord(reply) || reply["type"] !== "conversations") {
      throw new Error(`not a listing: ${JSON.stringify(reply)}`);
    }
    return reply;
  };

  /**
   * One first-line frame's reply as the daemon wrote it, whatever it is, and the
   * clean close every first-line answer ends with: an error frame fails the test
   * at its assertion, not on a parser (SL-010 PHASE-06 VT-2).
   */
  const replyOnWire = async (frame: JsonRecord): Promise<JsonRecord> => {
    const client = await lineClient<unknown>(socketPath, (value) => value);
    clients.push(client);
    client.send(frame);
    const reply = await client.next(() => true);
    await client.closed();
    if (!isRecord(reply)) {
      throw new Error(`not a frame: ${JSON.stringify(reply)}`);
    }
    expect(client.received()).toHaveLength(1);
    return reply;
  };

  /** One topic as a `topics` reply shows it, strictly. */
  const topicSummary = (value: unknown): TopicSummary => {
    const name = isRecord(value) ? value["name"] : undefined;
    const cwd = isRecord(value) ? value["cwd"] : undefined;
    if (typeof name !== "string" || (cwd !== undefined && typeof cwd !== "string")) {
      throw new Error(`not a topic: ${JSON.stringify(value)}`);
    }
    return cwd === undefined ? { name } : { name, cwd };
  };

  /** The `topics` reply, strictly: its records and the profile their `cwd`s live in. */
  const topicsFrame = (value: unknown): TopicsMessage => {
    const profile = isRecord(value) ? value["profile"] : undefined;
    const topics = isRecord(value) ? value["topics"] : undefined;
    if (
      !isRecord(value) ||
      value["type"] !== "topics" ||
      (profile !== "host" && profile !== "room") ||
      !Array.isArray(topics)
    ) {
      throw new Error(`not a topics reply: ${JSON.stringify(value)}`);
    }
    return { type: "topics", profile, topics: topics.map(topicSummary) };
  };

  /** Anything the daemon sends on a first-line connection: its reply, or a `Printable`. */
  type Frame = Printable | ConversationsMessage | TopicsMessage;

  const isListing = (frame: Frame): frame is ConversationsMessage => frame.type === "conversations";

  const isTopics = (frame: Frame): frame is TopicsMessage => frame.type === "topics";

  const isError = (frame: Frame): frame is EventOf<"error"> => frame.type === "error";

  const toFrame = (value: unknown): Frame => {
    if (isRecord(value) && value["type"] === "conversations") {
      return listingFrame(value);
    }
    return isRecord(value) && value["type"] === "topics" ? topicsFrame(value) : toPrintable(value);
  };

  /** A client that understands the first-line replies; every one is closed by the afterEach. */
  const listClient = async (): Promise<LineClient<Frame>> => {
    const client = await lineClient(socketPath, toFrame);
    clients.push(client);
    return client;
  };

  /**
   * One first-line frame on a fresh connection, read through `read`: its single
   * reply, then a clean close. A second frame, or a hang-up, fails here (EX-1).
   */
  const replyTo = async <T extends Frame>(
    frame: unknown,
    read: (value: Frame) => value is T,
  ): Promise<T> => {
    const client = await listClient();
    client.send(frame);
    const reply = await client.next(read);
    await client.closed();
    expect(client.received()).toHaveLength(1);
    return reply;
  };

  /** Attach with `frame`, answering the conversation the daemon announced. */
  const attachWith = async (frame: unknown): Promise<number> => {
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send(frame);
    const attached = await client.next(isType("attached"));
    await client.next(isType("snapshot"));
    return attached.conversation;
  };

  /** The cwd a conversation's own agent carries: the one D1 says is never rewritten. */
  const cwdOf = async (id: number): Promise<string | undefined> => {
    if (!isConversationKey(id)) {
      throw new Error(`no conversation ${String(id)}`);
    }
    const conversation = await test.harness.conversation(id, context);
    if (conversation === undefined) {
      throw new Error(`no conversation ${String(id)}`);
    }
    return (await conversation.agent(context)).cwd;
  };

  /**
   * `client` leaves and resolves once the daemon's own socket has seen the hang-up
   * (a receipt, not a timer). Armed before the close, so this is its own close.
   */
  const departReceipt = async (
    client: LineClient<Printable>,
    serverSocket: Socket,
  ): Promise<void> => {
    const closed = once(serverSocket, "close");
    client.close();
    await closed;
  };

  /**
   * A raw client writes `frame` and leaves before the session is ready. Resolves
   * once the daemon's own socket has seen the hang-up (a receipt, not a timer).
   */
  const depart = async (frame: unknown): Promise<void> => {
    const pending = Promise.withResolvers<TestHarness>();
    test = await openTestHarness([]);
    daemon = await serveSession(pending.promise, noGate);
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    const serverSocket = await accepted.next(() => true);
    await client.write(encodeLine(frame));
    await departReceipt(client, serverSocket);
    pending.resolve(test);
  };

  /**
   * A raw client attaches, its turn reaches `watch` (the barrier holds it there),
   * then it leaves; the gate is released only once the daemon's own socket has
   * seen the hang-up. Returns the one stream the bind acquired.
   */
  const midBindDepart = async (frame: unknown): Promise<AgentEventStream> => {
    await start();
    watched.hold();
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    const serverSocket = await accepted.next(() => true);
    try {
      await client.write(encodeLine(frame));
      await watched.entered(); // the turn has started: bind is held inside `watch`
      await departReceipt(client, serverSocket);
    } finally {
      watched.release();
    }
    return watched.next();
  };

  /** The control connection's one completed input: the settle point for a negative assertion. */
  const settle = async (control: LineClient<Printable>): Promise<void> => {
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    control.send({ type: "input", content: "control" });
    await control.next(isType("run_end"));
    expect(watched.streams).toHaveLength(1);
    expect(test.faux.state.callCount).toBe(1);
  };

  /** The conversations the daemon's store holds, oldest first. */
  const conversationIds = async (): Promise<readonly number[]> => {
    const page = await test.harness.commit(
      (tx) => tx.scanConversations({}, 50, undefined),
      context,
    );
    return page.items.map((record) => record.id);
  };

  const runEnds = (client: LineClient<Printable>): number =>
    client.received().filter(isType("run_end")).length;

  /** Where in the received order the first event of `type` arrived; -1 if never. */
  const at = (client: LineClient<Printable>, type: Printable["type"]): number =>
    client.received().findIndex((event) => event.type === type);

  /** The visible text of `message`: string content, or its text blocks joined. */
  const textOf = (message: Message): string =>
    typeof message.content === "string"
      ? message.content
      : message.content.map((block) => (block.type === "text" ? block.text : "")).join("");

  /** The visible text of `entry`'s one message; `""` for an entry with none. */
  const entryText = (entry: EntryRecord): string => {
    const message = entry.model?.[0];
    return message === undefined ? "" : textOf(message);
  };

  /** The last user message's text: which conversation called the faux factory. */
  const lastUserText = (messages: readonly Message[]): string => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message?.role === "user") {
        return textOf(message);
      }
    }
    return "";
  };

  /** Every message entry `conversation` holds, joined. */
  const entriesText = async (conversation: Conversation): Promise<string> => {
    const page = await conversation.entries({}, 50, undefined, context);
    return page.items.map(entryText).join("\n");
  };

  /**
   * A faux factory that reads which conversation called it from the transcript it
   * receives: the `alpha` turn is held until `release`, every other turn answers.
   */
  const heldTurn =
    (entered: () => void, release: Promise<undefined>): FauxResponseFactory =>
    async (transcript) => {
      const text = lastUserText(transcript.messages);
      if (text !== "alpha") {
        return fauxAssistantMessage([fauxText(`${text} answer`)]);
      }
      entered();
      await release;
      return fauxAssistantMessage([fauxText("alpha answer")]);
    };

  /** Every entry `client` was sent as a completed message, joined. */
  const streamText = (client: LineClient<Printable>): string =>
    client
      .received()
      .filter(isType("message_end"))
      .map((event) => entryText(event.entry))
      .join("\n");

  /** A client bound with `frame`, once its attached reply and snapshot have arrived. */
  const attachTo = async (
    frame: unknown,
  ): Promise<{
    client: LineClient<Printable>;
    attached: EventOf<"attached">;
    snapshot: EventOf<"snapshot">;
  }> => {
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send(frame);
    const attached = await client.next(isType("attached"));
    const snapshot = await client.next(isType("snapshot"));
    return { client, attached, snapshot };
  };

  beforeEach(async () => {
    const tmp = await tempDir();
    cleanup = tmp.cleanup;
    dir = tmp.dir;
    socketPath = join(tmp.dir, "durable.sock");
    watched.reset();
    accepted.set(recorder<Socket>());
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.close();
    }
    await daemon.close();
    await test.harness.close(context);
    for (const stop of extraStops.splice(0).reverse()) {
      await stop();
    }
    await cleanup();
  });

  it("answers input and streams the run to the client", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await attach();
    client.send({ type: "input", content: "hi" });
    const answer = await client.next(
      (e): e is EventOf<"message_end"> =>
        isType("message_end")(e) && e.entry.kind === "pi.assistant",
    );
    expect(JSON.stringify(answer.entry.model)).toContain("hello");
    await client.next(isType("run_end"));
  });

  it("gives a late client the transcript so far as its snapshot", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const first = await attach();
    first.send({ type: "input", content: "hi" });
    await first.next(isType("run_end"));
    const late = await lineClient(socketPath, toPrintable);
    clients.push(late);
    late.send({ type: "attach" });
    await late.next(isType("attached"));
    const snapshot = await late.next(isType("snapshot"));
    expect(snapshot.entries.map((e) => e.kind)).toEqual(
      expect.arrayContaining(["pi.user", "pi.assistant"]),
    );
  });

  it("broadcasts one client's run to every attached client", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const [a, b] = [await attach(), await attach()];
    a.send({ type: "input", content: "hi" });
    await b.next(isType("run_end"));
  });

  it("answers a malformed line with an error and keeps the connection", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await attach();
    client.send({ type: "nonsense" });
    const error = await client.next(isType("error"));
    expect(error.message).toMatch(/nonsense/);
    client.send({ type: "input", content: "hi" });
    await client.next(isType("run_end"));
  });

  it("removes the socket file on close", async () => {
    await start();
    const { existsSync } = await import("node:fs");
    expect(existsSync(socketPath)).toBe(true);
    await daemon.close();
    expect(existsSync(socketPath)).toBe(false);
  });

  it("a connection that never sends is never bound and receives nothing (DEC-108)", async () => {
    await start();
    const passive = await lineClient(socketPath, toPrintable);
    clients.push(passive);
    // The control attaches and gets its snapshot: the session is ready, so silence means something.
    const control = await attach();
    expect(passive.received()).toEqual([]);
    await settle(control);
    expect(watched.streams).toHaveLength(1);
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("binds a connection silently and in order once ready (V-13)", async () => {
    const pending = Promise.withResolvers<TestHarness>();
    test = await openTestHarness([]);
    daemon = await serveSession(pending.promise, noGate);
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    // One write: the attach frame and the input behind it arrive together.
    await client.write(attachAndInput());
    expect(client.received()).toEqual([]);
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    pending.resolve(test);
    await client.next(isType("attached"));
    await client.next(isType("snapshot"));
    await client.next(isType("run_end"));
    expect(at(client, "attached")).toBeLessThan(at(client, "snapshot"));
    expect(at(client, "snapshot")).toBeLessThan(at(client, "run_end"));
  });

  it.each([
    { type: "attach", conversation: 1, new: true },
    { type: "attach", cwd: "/x" },
    { type: "attach", new: 1 },
    { type: "attach", new: "true" },
    { type: "attach", conversation: 0 },
    { type: "attach", conversation: "3" },
    { type: "attach", conversation: 1.5 },
    { type: "attach", new: true, cwd: 3 },
    { type: "attach", extra: 1 },
  ])("refuses the attach shape %j, creating nothing (V-1)", async (frame) => {
    await start();
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    await client.write(encodeLine(frame) + encodeLine({ type: "input", content: "dropped" }));
    const error = await client.next(isType("error"));
    expect(error.message).toMatch(/^attach: /);
    await client.closed();
    expect(client.received().some(isType("snapshot"))).toBe(false);
    expect(test.faux.state.callCount).toBe(0);
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("refuses an attach frame naming an unknown conversation (V-1)", async () => {
    await start();
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send({ type: "attach", conversation: 999999 });
    const error = await client.next(isType("error"));
    expect(error.message).toBe("no conversation 999999");
    await client.closed();
    expect(client.received().some(isType("snapshot"))).toBe(false);
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("refuses an attach frame naming a task-owned conversation (V-1)", async () => {
    await start(openFauxHarness(new MemoryStorage(), { resume: false }));
    const owned = await createTaskOwned(test);
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send({ type: "attach", conversation: owned });
    const error = await client.next(isType("error"));
    expect(error.message).toBe(`conversation ${String(owned)} belongs to a task`);
    await client.closed();
    expect(client.received().some(isType("snapshot"))).toBe(false);
    expect(await conversationIds()).toEqual([test.root.id, owned]);
  });

  it("attaches a created conversation, then resolves it by id (V-1, V-3)", async () => {
    await start();
    const creator = await lineClient(socketPath, toPrintable);
    clients.push(creator);
    creator.send({ type: "attach", new: true, cwd: "/own" });
    const attached = await creator.next(isType("attached"));
    const snapshot = await creator.next(isType("snapshot"));
    expect(creator.received().filter(isType("attached"))).toHaveLength(1);
    expect(at(creator, "attached")).toBeLessThan(at(creator, "snapshot"));
    expect(snapshot.agent.cwd).toBe("/own");
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    const created = await api.open({ kind: "existing", id: attached.conversation });
    expect((await created.agent(context)).cwd).toBe("/own");
    const second = await lineClient(socketPath, toPrintable);
    clients.push(second);
    second.send({ type: "attach", conversation: attached.conversation });
    const again = await second.next(isType("attached"));
    expect(again.conversation).toBe(attached.conversation);
    expect((await second.next(isType("snapshot"))).agent.cwd).toBe("/own");
    const plain = await lineClient(socketPath, toPrintable);
    clients.push(plain);
    plain.send({ type: "attach" });
    expect((await plain.next(isType("attached"))).conversation).toBe(test.root.id);
  });

  it("binds root for a first line that is a command, with no attached (V-2)", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send({ type: "input", content: "hi" });
    await client.next(isType("snapshot"));
    await client.next(isType("run_end"));
    expect(client.received().some(isType("attached"))).toBe(false);
  });

  it.each(["not json", '{"type":"warp"}'])(
    "binds root, reports the bad first line and stays open: %j (V-2)",
    async (raw) => {
      await start();
      test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
      const client = await lineClient(socketPath, toPrintable);
      clients.push(client);
      await client.write(`${raw}\n`);
      await client.next(isType("snapshot"));
      await client.next(isType("error"));
      expect(at(client, "snapshot")).toBeLessThan(at(client, "error"));
      client.send({ type: "input", content: "hi" });
      await client.next(isType("run_end"));
    },
  );

  it("handles attach and input written in one write, in order (V-5)", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    await client.write(attachAndInput());
    await client.next(isType("attached"));
    await client.next(isType("snapshot"));
    await client.next(isType("run_end"));
    expect(at(client, "attached")).toBeLessThan(at(client, "snapshot"));
    expect(at(client, "snapshot")).toBeLessThan(at(client, "run_end"));
  });

  it("handles one frame split across two writes, in order (V-5)", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    await client.write('{"type":"attach"}\n{"type":"inp');
    await client.write('ut","content":"hi"}\n');
    await client.next(isType("attached"));
    await client.next(isType("snapshot"));
    await client.next(isType("run_end"));
    expect(at(client, "attached")).toBeLessThan(at(client, "snapshot"));
    expect(at(client, "snapshot")).toBeLessThan(at(client, "run_end"));
  });

  it("answers a second attach with already attached and keeps the binding (V-6)", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    // A conversation this connection is not bound to: a re-bind would be visible.
    const other = await conversations(test, DEFAULTS, "host", FAUX_CATALOG).open({ kind: "new" });
    const client = await attach();
    client.send({ type: "attach", conversation: other.id });
    const error = await client.next(isType("error"));
    expect(error.message).toBe("already attached to conversation 1");
    expect(watched.streams).toHaveLength(1);
    client.send({ type: "input", content: "hi" });
    await client.next(isType("run_end"));
    expect((await test.root.entries({}, 50, undefined, context)).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "pi.user" })]),
    );
    expect((await other.entries({}, 50, undefined, context)).items).toHaveLength(0);
  });

  it("answers a malformed second attach with already attached (V-6)", async () => {
    await start();
    const client = await attach();
    client.send({ type: "attach", conversation: 0 });
    const error = await client.next(isType("error"));
    expect(error.message).toBe("already attached to conversation 1");
    client.send({ type: "nonsense" });
    const garbage = await client.next(
      (e): e is EventOf<"error"> => isType("error")(e) && e.message.includes("nonsense"),
    );
    expect(garbage.message).toMatch(/nonsense/);
  });

  it("answers a list frame with one page of ids, then closes cleanly (DEC-007)", async () => {
    await start();
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    const first = await api.open({ kind: "new" });
    const second = await api.open({ kind: "new" });
    const client = await listClient();
    client.send({ type: "list" });
    const reply = await client.next(isListing);
    await client.closed();
    // Newest first, and the whole reply is one frame: no snapshot, no error, no notice.
    expect(reply.conversations).toEqual([second.id, first.id, test.root.id]);
    expect(reply.truncated).toBe(false);
    expect(client.received()).toHaveLength(1);
    // A listing binds nothing and creates nothing.
    expect(await conversationIds()).toEqual([test.root.id, first.id, second.id]);
  });

  it("refuses every first-line frame on a bound connection, writing nothing (EX-5, F-11)", async () => {
    await start();
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await attach();
    // Well-formed and malformed alike: the rule is about the connection, not the frame.
    const later = [
      { type: "list" },
      { type: "list", page: 2 },
      { type: "topic", name: "work", cwd: "/w" },
      { type: "attach", topic: "work" },
    ];
    for (const frame of later) {
      client.send(frame);
      const error = await client.next(isType("error"));
      expect(error.message).toBe("already attached to conversation 1");
    }
    // `topic` is the one first-line frame that writes: refused, it wrote no topic.
    expect((await indexOf(test.harness)).topics).toEqual({});
    // The control: the binding survived, so an input still lands on it.
    client.send({ type: "input", content: "hi" });
    await client.next(isType("run_end"));
  });

  it("answers a topic listing for a topic nobody wrote with one error, then closes (EX-5)", async () => {
    await start();
    const error = await replyTo({ type: "list", topic: "work" }, isError);
    expect(error.message).toBe("no topic work");
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("refuses a list key this daemon does not know, naming the frame (EX-5)", async () => {
    await start();
    expect((await replyTo({ type: "list", page: 2 }, isError)).message).toBe(
      "list: unknown key page",
    );
  });

  it("passes a listed thread's mark through, and marks nothing when no id is a thread (EX-1)", async () => {
    await start();
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    const operator = await api.open({ kind: "new" });
    // A store with no thread: the reply has no `marks` key at all.
    expect(Object.hasOwn(await wireList(), "marks")).toBe(false);
    const forked = await forkConversation(test.harness, operator);
    expect((await wireList())["marks"]).toEqual({ [String(forked.id)]: { forkOf: operator.id } });
  });

  it("keeps the shipped list reply's shape, so SL-002's clients still read it (EX-4)", async () => {
    await start();
    // The wire keys, before any parser: `summaries` is the one widening this phase adds.
    const reply = await wireList();
    expect(Object.keys(reply).sort()).toEqual(["conversations", "summaries", "truncated", "type"]);
    expect(reply["conversations"]).toEqual([test.root.id]);
  });

  // SL-010 PHASE-05 VT-2: the reply always carries summaries, an empty map included.
  it("always carries summaries, {} for an empty topic page and one per id otherwise (VT-2)", async () => {
    await start();
    await replyTo({ type: "topic", name: "work" }, isTopics);
    // A topic with no conversation lists nothing, and its summaries map is empty, not absent.
    const empty = await wireList({ type: "list", topic: "work" });
    expect(empty["conversations"]).toEqual([]);
    expect(empty["summaries"]).toEqual({});

    const created = await attachWith({ type: "attach", topic: "work" });
    const page = await wireList({ type: "list", topic: "work" });
    expect(page["summaries"]).toEqual({
      [String(created)]: { topic: "work", model: refOf(FAUX_MODEL) },
    });
  });

  // IMP-026 #2: the attach reply names what the list reply would, so the client can say it.
  it("names the bound conversation's topic and model in the attached reply", async () => {
    await start();
    await replyTo({ type: "topic", name: "work" }, isTopics);
    const { attached } = await attachTo({ type: "attach", topic: "work" });
    expect(attached.summary).toEqual({ topic: "work", model: refOf(FAUX_MODEL) });
  });

  it("binds a topic's latest conversation, creating only with `new` or in an empty topic (EX-3)", async () => {
    await start();
    await replyTo({ type: "topic", name: "work", cwd: "/A" }, isTopics);
    // An empty topic gets its first conversation, in the topic's directory.
    const first = await attachWith({ type: "attach", topic: "work" });
    expect(await cwdOf(first)).toBe("/A");
    // Without `new` the same conversation binds; `new` creates the next one.
    expect(await attachWith({ type: "attach", topic: "work" })).toBe(first);
    const second = await attachWith({ type: "attach", topic: "work", new: true });
    expect(second).toBeGreaterThan(first);
    expect(await attachWith({ type: "attach", topic: "work" })).toBe(second);
    expect(await conversationIds()).toEqual([test.root.id, first, second]);
  });

  it("binds root for a plain attach, and default's latest for the name (EX-3)", async () => {
    await start();
    expect(await attachWith({ type: "attach" })).toBe(test.root.id);
    expect(await attachWith({ type: "attach", topic: "default" })).toBe(test.root.id);
    const created = await attachWith({ type: "attach", topic: "default", new: true });
    expect(await attachWith({ type: "attach", topic: "default" })).toBe(created);
    // A plain attach still binds root, whatever joined default.
    expect(await attachWith({ type: "attach" })).toBe(test.root.id);
  });

  it("copies a topic's directory once, never rewriting the conversation (EX-2, D1)", async () => {
    await start();
    await replyTo({ type: "topic", name: "work", cwd: "/A" }, isTopics);
    const first = await attachWith({ type: "attach", topic: "work" });
    await replyTo({ type: "topic", name: "work", cwd: "/B" }, isTopics);
    const second = await attachWith({ type: "attach", topic: "work", new: true });
    expect(await cwdOf(first)).toBe("/A");
    expect(await cwdOf(second)).toBe("/B");
  });

  // SL-010 PHASE-03 VT-6: a topic's stale model is one error frame, and nothing is created.
  it("answers an attach --topic --new naming an unknown model with one error, creating nothing (VT-6)", async () => {
    await start();
    // The store's writer knows the ref; this daemon's catalog does not (design sec-4).
    const seeded = conversations(
      test,
      DEFAULTS,
      "host",
      modelCatalogOf(refOf(FAUX_MODEL), FLASH_REF),
    );
    await seeded.setTopic({ name: "stale", model: FLASH_REF });
    const before = await conversationIds();

    expect((await replyTo({ type: "attach", topic: "stale", new: true }, isError)).message).toBe(
      `unknown model ${FLASH_REF}`,
    );
    expect(await conversationIds()).toEqual(before);
  });

  it.each([
    [
      { type: "attach", topic: "work", conversation: 1 },
      "attach: conversation and topic are exclusive",
    ],
    [{ type: "attach", topic: "work", cwd: "/tmp" }, "attach: cwd needs new"],
    [{ type: "attach", topic: "Work" }, `attach: ${NAME_RULE}`],
    [{ type: "attach", topic: "nope" }, "no topic nope"],
    [{ type: "list", topic: "work", topics: true }, "list: topic and topics are exclusive"],
    [{ type: "list", topics: false }, "list: topics must be true"],
    [{ type: "list", topic: "Work" }, `list: ${NAME_RULE}`],
    [{ type: "list", topic: "nope" }, "no topic nope"],
    [{ type: "topic", name: "default" }, "topic: default is reserved"],
    [{ type: "topic", name: "work", cwd: true }, "topic: cwd must be a string or null"],
    [{ type: "topic", name: "Work" }, `topic: ${NAME_RULE}`],
  ])("answers %j with one refusal, then closes (EX-1)", async (frame, refusal) => {
    await start();
    expect((await replyTo(frame, isError)).message).toBe(refusal);
    // A refusal creates nothing and binds nothing.
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("answers a topic listing with that topic's ids, newest first (EX-4)", async () => {
    await start();
    await replyTo({ type: "topic", name: "work" }, isTopics);
    const first = await attachWith({ type: "attach", topic: "work" });
    const second = await attachWith({ type: "attach", topic: "work", new: true });
    const outside = await attachWith({ type: "attach", new: true });
    expect(outside).toBeGreaterThan(second);
    expect(await wireList({ type: "list", topic: "work" })).toEqual({
      type: "conversations",
      conversations: [second, first],
      truncated: false,
      summaries: {
        [String(second)]: { topic: "work", model: refOf(FAUX_MODEL) },
        [String(first)]: { topic: "work", model: refOf(FAUX_MODEL) },
      },
    });
  });

  it(`cuts a topic listing at LIST_PAGE (${String(LIST_PAGE)}) and says so (EX-4)`, async () => {
    await start();
    await replyTo({ type: "topic", name: "many" }, isTopics);
    for (let made = 0; made < LIST_PAGE + 1; made += 1) {
      await test.harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          init: topicInit("room", "many", FAUX_CATALOG, FAUX_MODEL),
        },
        context,
      );
    }
    const page = await replyTo({ type: "list", topic: "many" }, isListing);
    expect(page.conversations).toHaveLength(LIST_PAGE);
    expect(page.truncated).toBe(true);
  });

  it("answers a topics listing with default first and the daemon's profile (EX-4)", async () => {
    await start();
    await replyTo({ type: "topic", name: "work", cwd: "/w" }, isTopics);
    await replyTo({ type: "topic", name: "bare" }, isTopics);
    expect(await replyTo({ type: "list", topics: true }, isTopics)).toEqual({
      type: "topics",
      profile: "host",
      topics: [{ name: "default" }, { name: "bare" }, { name: "work", cwd: "/w" }],
    });
  });

  // SL-010 PHASE-06 VT-2: the refs come from the catalog, never from the store.
  it("answers a models listing with the catalog's refs, touching no conversations (VT-2)", async () => {
    test = await openTestHarness([]);
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    // A listing that asked the store would fail here: `models` is a catalog question.
    const untouched: Conversations = {
      ...api,
      list: () => {
        throw new Error("a models listing must not list conversations");
      },
      topics: () => {
        throw new Error("a models listing must not read the store's topics");
      },
    };
    daemon = await serve({
      socketPath,
      conversations: Promise.resolve(untouched),
      beforeInput: noGate,
      orientation: noOrientation,
      // ServeOptions.modelRefs: the catalog's chat-model refs (PHASE-06 EX-2).
      modelRefs: () => ["faux/faux", "faux/faux-2"],
    });
    expect(await replyOnWire({ type: "list", models: true })).toEqual({
      type: "models",
      models: ["faux/faux", "faux/faux-2"],
    });
  });

  it("names the profile its own conversations were built for, room here (EX-4)", async () => {
    test = await openTestHarness([]);
    daemon = await serve({
      socketPath,
      conversations: Promise.resolve(conversations(test, DEFAULTS, "room", FAUX_CATALOG)),
      beforeInput: noGate,
      orientation: noOrientation,
      modelRefs: () => FAUX_CATALOG.refs(),
    });
    expect((await replyTo({ type: "list", topics: true }, isTopics)).profile).toBe("room");
  });

  it("creates a topic idempotently, sets its directory, and clears it (EX-5)", async () => {
    await start();
    const bare: TopicsMessage = {
      type: "topics",
      profile: "host",
      topics: [{ name: "work" }],
    };
    expect(await replyTo({ type: "topic", name: "work" }, isTopics)).toEqual(bare);
    expect(await replyTo({ type: "topic", name: "work" }, isTopics)).toEqual(bare);
    const set: TopicsMessage = { ...bare, topics: [{ name: "work", cwd: "/A" }] };
    expect(await replyTo({ type: "topic", name: "work", cwd: "/A" }, isTopics)).toEqual(set);
    // Absent `cwd` leaves what is there, so a write is never a silent clear.
    expect(await replyTo({ type: "topic", name: "work" }, isTopics)).toEqual(set);
    expect(await replyTo({ type: "topic", name: "work", cwd: null }, isTopics)).toEqual(bare);
    // A topic write is a commit on the index only: no conversation, no binding.
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("a failed listing answers one error and closes", async () => {
    test = await openTestHarness([]);
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    const failing = {
      ...api,
      list: (): Promise<never> => Promise.reject(new Error("listing failed")),
    };
    daemon = await serve({
      socketPath,
      conversations: Promise.resolve(failing),
      beforeInput: noGate,
      orientation: noOrientation,
      modelRefs: () => FAUX_CATALOG.refs(),
    });
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send({ type: "list" });
    const error = await client.next(isType("error"));
    expect(error.message).toBe("listing failed");
    await client.closed();
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("stops watching a bound conversation when its client leaves (EX-3)", async () => {
    await start();
    const client = await attach();
    const stream = await watched.next();
    client.close();
    expect(await stream.closed).toEqual({ reason: "stopped" });
  });

  it("drops a root attach that departs before the session is ready (V-11)", async () => {
    await depart({ type: "attach" });
    await settle(await attach());
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("drops a new attach that departs before ready, creating nothing (V-11)", async () => {
    await depart({ type: "attach", new: true, cwd: "/departed" });
    await settle(await attach());
    expect(await conversationIds()).toEqual([test.root.id]);
  });

  it("drops an input from a client that departs before the session is ready (V-14)", async () => {
    await depart({ type: "input", content: "departed" });
    await settle(await attach());
  });

  it("stops the stream of a root attach that departs mid-bind (V-15)", async () => {
    const stream = await midBindDepart({ type: "attach" });
    // Bind finished: the destroyed branch stopped the stream, so this resolves.
    expect(await stream.closed).toEqual({ reason: "stopped" });
    expect(watched.streams).toHaveLength(1);
    // `start` never ran: the destroyed branch stopped it, not the close handler.
    expect(watched.started).toHaveLength(0);
  });

  it("leaves the created conversation when a new attach departs mid-bind (V-15)", async () => {
    const stream = await midBindDepart({ type: "attach", new: true, cwd: "/own" });
    expect(await stream.closed).toEqual({ reason: "stopped" });
    expect(watched.streams).toHaveLength(1);
    expect(watched.started).toHaveLength(0);
    // The accepted DEC-108 strand: created before `watch`, still there, ownerless.
    const page = await test.harness.commit(
      (tx) => tx.scanConversations({}, 50, undefined),
      context,
    );
    const created = page.items.filter((record) => record.id !== test.root.id);
    expect(created).toHaveLength(1);
    expect(created[0]?.owner).toBeUndefined();
  });

  it("holds an input until beforeInput resolves", async () => {
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    await start(openTestHarness([]), () => {
      entered.resolve(undefined);
      return gate.promise;
    });
    test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
    const client = await attach();
    client.send({ type: "input", content: "hi" });
    await entered.promise;
    expect(test.faux.state.callCount).toBe(0);
    expect(client.received().some(isType("run_start"))).toBe(false);
    gate.resolve(undefined);
    const answer = await client.next(
      (e): e is EventOf<"message_end"> =>
        isType("message_end")(e) && e.entry.kind === "pi.assistant",
    );
    expect(JSON.stringify(answer.entry.model)).toContain("hello");
    await client.next(isType("run_end"));
  });

  it("does not run beforeInput for abort or compact", async () => {
    let calls = 0;
    await start(openTestHarness([]), () => {
      calls++;
      return Promise.resolve();
    });
    test.faux.setResponses([
      fauxAssistantMessage([fauxText("one")]),
      fauxAssistantMessage([fauxText("two")]),
      fauxAssistantMessage([fauxText("three")]),
      fauxAssistantMessage([fauxText("four")]),
    ]);
    const client = await attach();
    client.send({ type: "abort" });
    client.send({ type: "compact" });
    client.send({ type: "input", content: "hi" });
    await client.next(isType("run_end"));
    expect(calls).toBe(1);
  });

  it("submits the bound conversation's orientation as an input, after beforeInput", async () => {
    let gated = 0;
    const oriented: ConversationId[] = [];
    await start(
      openTestHarness([]),
      () => {
        gated++;
        return Promise.resolve();
      },
      (conversation) => {
        oriented.push(conversation);
        return Promise.resolve("<orient>fresh</orient>");
      },
    );
    test.faux.setResponses([fauxAssistantMessage([fauxText("oriented")])]);
    const client = await attach();
    client.send({ type: "orient" });
    await client.next(isType("run_end"));
    expect(oriented).toEqual([test.root.id]);
    expect(gated).toBe(1);
    const page = await test.root.entries({}, 50, undefined, context);
    const users = page.items.filter((entry) => entry.kind === "pi.user");
    expect(JSON.stringify(users)).toContain("<orient>fresh</orient>");
  });

  it("submits concurrent inputs after one held SATAN refresh (VT-8)", async () => {
    const mcp = await fakeMcpServer(join(dir, "mcp.sock"), [noteTool], {
      silent: ["tools/list"],
    });
    extraStops.push(() => mcp.close());
    const registry = registryOf([]);
    const satan = satanTools(mcp.socketPath, registry, noLog, { deadlineMs: 5000 });
    extraStops.push(() => satan.close());
    const entered = recorder<number>();
    let refreshes = 0;
    const beforeInput = (): Promise<void> => {
      entered.push(++refreshes);
      return satan.refresh();
    };
    await start(openFauxHarness(new MemoryStorage(), { registry }), beforeInput);
    test.faux.setResponses([
      fauxAssistantMessage([fauxText("one")]),
      fauxAssistantMessage([fauxText("two")]),
    ]);
    const [a, b] = [await attach(), await attach()];
    a.send({ type: "input", content: "one" });
    await entered.next((count) => count === 1);
    await mcp.requests.next((method) => method === "tools/list");
    b.send({ type: "input", content: "two" });
    await entered.next((count) => count === 2);
    expect(test.faux.state.callCount).toBe(0);
    await mcp.release();
    await a.next(() => runEnds(a) === 2);
    const page = await test.root.entries({}, 50, undefined, context);
    expect(page.items.filter((entry) => entry.kind === "pi.user")).toHaveLength(2);
    const lists = mcp.requests.items.filter((method) => method === "tools/list");
    expect(lists.length).toBeGreaterThanOrEqual(1);
    expect(lists.length).toBeLessThanOrEqual(2);
  });

  it("overlap: concurrent conversations stay isolated (V-4)", async () => {
    await start();
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    // Chosen from each call's own transcript, never from call order.
    test.faux.setResponses(
      Array.from({ length: 4 }, () =>
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
      ),
    );
    const a = await attach();
    a.send({ type: "input", content: "alpha" });
    await entered.promise; // A is mid-turn: its factory is held.
    const b = await attachTo({ type: "attach", new: true, cwd: "/bravo" });
    b.client.send({ type: "input", content: "bravo" });
    await b.client.next(isType("run_end"));
    // B completed while A was still held: the two conversations overlap.
    expect(runEnds(a)).toBe(0);
    expect(runEnds(b.client)).toBe(1);
    release.resolve(undefined);
    await a.next(isType("run_end"));
    // Each stream holds only its own conversation's input and answer.
    expect(streamText(a)).toContain("alpha answer");
    expect(streamText(a)).not.toContain("bravo answer");
    expect(streamText(b.client)).toContain("bravo answer");
    expect(streamText(b.client)).not.toContain("alpha answer");
    // Root is A; the conversation B attached to is read by the id it was given.
    expect(await entriesText(test.root)).toContain("alpha answer");
    expect(await entriesText(test.root)).not.toContain("bravo answer");
    const created = await conversations(test, DEFAULTS, "host", FAUX_CATALOG).open({
      kind: "existing",
      id: b.attached.conversation,
    });
    expect(await entriesText(created)).toContain("bravo answer");
    expect(await entriesText(created)).not.toContain("alpha answer");
  });

  it("aborts a created A while overlapping root B, leaving B intact and A aborted (V-4)", async () => {
    test = await openTestHarness([]);
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    // The daemon opens A through this seam, so the spy below holds the very instance
    // it binds and aborts; only the one created target resolves `opened`.
    const opened = Promise.withResolvers<Conversation>();
    const seam: Conversations = {
      root: api.root,
      profile: api.profile,
      open: async (target) => {
        const conversation = await api.open(target);
        if (target.kind === "new") {
          opened.resolve(conversation);
        }
        return conversation;
      },
      watch: (conversation) => api.watch(conversation),
      list: (query) => api.list(query),
      summaryOf: (conversation) => api.summaryOf(conversation),
      topics: () => api.topics(),
      setTopic: (topic) => api.setTopic(topic),
    };
    daemon = await serve({
      socketPath,
      conversations: Promise.resolve(seam),
      beforeInput: noGate,
      orientation: noOrientation,
      modelRefs: () => FAUX_CATALOG.refs(),
    });
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    test.faux.setResponses(
      Array.from({ length: 4 }, () =>
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
      ),
    );
    const a = await attachTo({ type: "attach", new: true, cwd: "/alpha" });
    a.client.send({ type: "input", content: "alpha", requestId: "alpha-turn" });
    await entered.promise; // A is mid-turn: its factory is held.
    // B is root, attached and idle before the abort, so a mis-scoped abort would hit it.
    const b = await attach();
    const bound = await opened.promise;
    expect(bound.id).not.toBe(test.root.id); // A is created; root is B.
    expect(a.attached.conversation).toBe(bound.id); // The spy holds the bound one.
    // A receipt that the daemon called abort on the bound conversation; it does not
    // await abort's resolution.
    const abortEntered = Promise.withResolvers<undefined>();
    const originalAbort = bound.abort.bind(bound);
    const spy = vi.spyOn(bound, "abort").mockImplementation((ctx, options) => {
      abortEntered.resolve(undefined);
      return originalAbort(ctx, options);
    });
    try {
      await a.client.write(encodeLine({ type: "abort" }));
      await abortEntered.promise; // Abort waits for A's scope, which the barrier holds.
      b.send({ type: "input", content: "bravo" });
      await b.next(isType("run_end"));
      // B ran to its end while A was held: abort on A did not serialise B.
      expect(runEnds(b)).toBe(1);
      expect(runEnds(a.client)).toBe(0);
      release.resolve(undefined);
      await a.client.next(isType("run_end"));
      // A's held answer was never delivered; pi settled A's input as aborted.
      expect(streamText(a.client)).not.toContain("alpha answer");
      const entries = await bound.entries({}, 50, undefined, context);
      // Any assistant entry A did commit carries the abort; no partial lands here.
      const assistants = entries.items
        .filter((entry) => entry.kind === "pi.assistant")
        .flatMap((entry) => [...(entry.model ?? [])])
        .filter((message) => message.role === "assistant");
      expect(assistants.every((message) => message.stopReason === "aborted")).toBe(true);
      expect(entries.items.some((entry) => entry.kind === "pi.user")).toBe(true);
      expect(await entriesText(bound)).not.toContain("alpha answer");
      const submission = await test.harness.commit(
        (tx) => tx.submissionByRequest(bound.id, "alpha-turn"),
        context,
      );
      expect(submission?.status).toBe("unanswered");
      const reason = submission?.status === "unanswered" ? submission.reason : undefined;
      expect(reason).toBe("aborted");
      // B's run and transcript are untouched by A's abort.
      expect(runEnds(b)).toBe(1);
      expect(streamText(b)).toContain("bravo answer");
      expect(streamText(b)).not.toContain("alpha answer");
      expect(await entriesText(test.root)).not.toContain("alpha");
    } finally {
      release.resolve(undefined);
      spy.mockRestore();
    }
  });

  it("reattach: A by id streams only A's history (V-4)", async () => {
    await start();
    // Every answer echoes the transcript's last user text: chosen per call, not per order.
    const answer: FauxResponseFactory = (transcript) =>
      fauxAssistantMessage([fauxText(`${lastUserText(transcript.messages)} answer`)]);
    test.faux.setResponses(Array.from({ length: 6 }, () => answer));
    const a = await attach();
    a.send({ type: "input", content: "alpha" });
    await a.next(isType("run_end"));
    const b = await attachTo({ type: "attach", new: true, cwd: "/bravo" });
    b.client.send({ type: "input", content: "bravo" });
    await b.client.next(isType("run_end"));
    const again = await attachTo({ type: "attach", conversation: test.root.id });
    const history = again.snapshot.entries.map(entryText).join("\n");
    expect(history).toContain("alpha answer");
    expect(history).not.toContain("bravo");
    // The reattached client's next run lands on A, and B hears none of it.
    again.client.send({ type: "input", content: "alpha-two" });
    await again.client.next(isType("run_end"));
    expect(runEnds(b.client)).toBe(1);
    expect(streamText(b.client)).not.toContain("alpha-two");
    expect(await entriesText(test.root)).toContain("alpha-two answer");
  });

  it("offers SATAN tools at the next input once the server appears (VT-2/VT-3)", async () => {
    const mcpSocket = join(dir, "late-mcp.sock");
    const registry = registryOf([]);
    const satan = satanTools(mcpSocket, registry, noLog, { deadlineMs: 500 });
    extraStops.push(() => satan.close());
    const offered: string[][] = [];
    const observe: FauxResponseFactory = (transcript) => {
      offered.push(getCurrentTools(transcript.messages).map((tool) => tool.name));
      return fauxAssistantMessage([fauxText("ok")]);
    };
    await start(openFauxHarness(new MemoryStorage(), { registry }), satan.refresh);
    test.faux.setResponses([observe, observe]);
    const client = await attach();
    client.send({ type: "input", content: "one" });
    await client.next(isType("run_end"));
    expect(offered[0]).not.toContain("notes_read");
    const mcp = await fakeMcpServer(mcpSocket, [noteTool]);
    extraStops.push(() => mcp.close());
    client.send({ type: "input", content: "two" });
    await client.next(() => runEnds(client) === 2);
    expect(offered[1]).toContain("notes_read");
  });

  // The negotiated attach and the canonical request id are PHASE-02's helpers, shared
  // with PHASE-04 so both phases' vectors stay identical (design sec-input-context).
  const CAPABILITY = "sl013-v1";
  const NONCE = "0123456789abcdef0123456789abcdef";
  const V1_ATTACH = { type: "attach", capabilities: [CAPABILITY] } as const;

  const canonicalField = (bytes: Buffer): Buffer =>
    Buffer.concat([Buffer.from(String(bytes.length), "ascii"), Buffer.from(":"), bytes]);

  const canonicalContext = (value: string | null | undefined): Buffer => {
    if (value === undefined) {
      return Buffer.from("A");
    }
    return value === null
      ? Buffer.from("N")
      : Buffer.concat([Buffer.from("S"), Buffer.from(value, "utf8")]);
  };

  /** The canonical id of design sec-6, built here so a forged id is a real mismatch. */
  const requestIdFor = (input: {
    content: string;
    mode?: string;
    hostContext?: string | null | undefined;
  }): string => {
    const mode = input.mode ?? "followUp";
    const payload = Buffer.concat([
      Buffer.from("SL013/1\n"),
      canonicalField(Buffer.from(input.content, "utf8")),
      canonicalField(Buffer.from(mode, "utf8")),
      canonicalField(canonicalContext(input.hostContext)),
    ]);
    return `${NONCE}.${createHash("sha256").update(payload).digest("hex")}`;
  };

  /** A negotiated attach, once the grant, snapshot and binding are all visible. */
  const negotiatedAttach = async (
    frame: unknown = V1_ATTACH,
  ): Promise<{
    client: LineClient<Printable>;
    attached: EventOf<"attached">;
    snapshot: EventOf<"snapshot">;
  }> => {
    const client = await lineClient(socketPath, toPrintable);
    clients.push(client);
    client.send(frame);
    const attached = await Promise.race([
      client.next(isType("attached")),
      client.next(isType("error")).then((error) => {
        throw new Error(`negotiated attach refused: ${error.message}`);
      }),
      client.closed().then(() => {
        throw new Error("daemon closed before granting sl013-v1");
      }),
    ]);
    const snapshot = await client.next(isType("snapshot"));
    return { client, attached, snapshot };
  };

  const submissionOf = (requestId: string): Promise<SubmissionRecord | undefined> =>
    test.harness.commit((tx) => tx.submissionByRequest(test.root.id, requestId), context);

  /** The daemon over `seam`: a test's one injected answer, over a real harness. */
  const serveSeam = async (seam: Conversations): Promise<void> => {
    daemon = await serve({
      socketPath,
      conversations: Promise.resolve(seam),
      beforeInput: noGate,
      orientation: noOrientation,
      modelRefs: () => FAUX_CATALOG.refs(),
    });
  };

  /** The real conversations, with every opened conversation passing through `wrap`. */
  const wrapping = (wrap: (conversation: Conversation) => Conversation): Conversations => {
    const api = conversations(test, DEFAULTS, "host", FAUX_CATALOG);
    return { ...api, open: async (target) => wrap(await api.open(target)) };
  };

  describe("SL-013 PHASE-02 negotiation and request identity", () => {
    const operatorEntries = async (): Promise<readonly unknown[]> =>
      (await test.root.entries({}, 50, undefined, context)).items.filter(
        (entry) => entry.kind === "pi.user",
      );

    it("grants sl013-v1 on an explicit root attach, after binding", async () => {
      await start();
      const { client, attached } = await negotiatedAttach();
      expect(isRecord(attached) ? attached.capabilities : undefined).toEqual([CAPABILITY]);
      expect(attached.conversation).toBe(test.root.id);
      expect(at(client, "attached")).toBeLessThan(at(client, "snapshot"));
      expect(daemon.attached()).toEqual([test.root.id]);
    });

    it("grants sl013-v1 on a created non-root conversation too", async () => {
      await start();
      const { attached } = await negotiatedAttach({
        type: "attach",
        new: true,
        capabilities: [CAPABILITY],
      });
      expect(isRecord(attached) ? attached.capabilities : undefined).toEqual([CAPABILITY]);
      expect(attached.conversation).not.toBe(test.root.id);
    });

    it("withholds the grant and every new frame from an unnegotiated client", async () => {
      await start();
      test.faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
      const client = await lineClient(socketPath, toPrintable);
      clients.push(client);
      client.send({ type: "attach" });
      const attached = await client.next(isType("attached"));
      expect(Object.hasOwn(attached, "capabilities")).toBe(false);
      await client.next(isType("snapshot"));

      // A legacy request id is still exactly that: opaque and accepted.
      client.send({ type: "input", content: "hi", requestId: "legacy:1" });
      await client.next(isType("run_end"));
      expect(await submissionOf("legacy:1")).toBeDefined();

      const newFrameTypes = new Set(["queue", "admission", "settlement", "hello"]);
      expect(
        client.received().filter((value) => isRecord(value) && newFrameTypes.has(value.type)),
      ).toEqual([]);
      expect(
        client
          .received()
          .filter((value) => isRecord(value) && Object.hasOwn(value, "capabilities")),
      ).toEqual([]);
    });

    it.each([
      { capabilities: CAPABILITY },
      { capabilities: null },
      { capabilities: ["sl013-v2"] },
      { capabilities: [CAPABILITY, "sl013-v2"] },
      { capabilities: [1] },
    ])("refuses malformed or unknown capabilities %j before binding", async (extra) => {
      await start();
      const client = await lineClient(socketPath, toPrintable);
      clients.push(client);
      client.send({ type: "attach", ...extra });
      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/^attach: /);
      expect(error.message).toMatch(/capabilit/);
      await client.closed();
      expect(client.received().some(isType("snapshot"))).toBe(false);
      expect(await conversationIds()).toEqual([test.root.id]);
    });

    it("accepts a canonical id for the exact content, normalized mode and context", async () => {
      await start();
      test.faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
      const { client } = await negotiatedAttach();
      const content = "h\u00e9llo";
      const mode = "steer";
      const hostContext = "/tmp/S:\u65e5\u672c";
      const requestId = requestIdFor({ content, mode, hostContext });
      client.send({ type: "input", content, mode, hostContext, requestId });
      await client.next(isType("run_end"));
      expect(await submissionOf(requestId)).toBeDefined();
    });

    it("normalizes an omitted mode to followUp before hashing", async () => {
      await start();
      test.faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
      const { client } = await negotiatedAttach();
      const requestId = requestIdFor({ content: "hi", mode: "followUp" });
      // No mode key: the canonical spelling is the explicit followUp one.
      client.send({ type: "input", content: "hi", requestId });
      await client.next(isType("run_end"));
      expect(await submissionOf(requestId)).toBeDefined();
    });

    // A granted connection speaks the negotiated semantics for every operator
    // input, not only the ones that carry mode or context: without a valid id
    // there is nothing to bind an admission or a retry to (design sec-6).
    it("refuses a granted connection's input without a requestId, even with no mode or context", async () => {
      await start();
      const { client } = await negotiatedAttach();
      client.send({ type: "input", content: "hi" });
      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/requestId|request id|SL013/);
      expect(test.faux.state.callCount).toBe(0);
      expect(await operatorEntries()).toHaveLength(0);
    });

    it("refuses an opaque legacy request id once this connection holds the grant", async () => {
      await start();
      const { client } = await negotiatedAttach();
      client.send({ type: "input", content: "hi", requestId: "legacy:1" });
      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/requestId|request id|SL013/);
      expect(test.faux.state.callCount).toBe(0);
      expect(await submissionOf("legacy:1")).toBeUndefined();
      expect(await operatorEntries()).toHaveLength(0);
    });

    it("still submits the daemon's own orientation text on a granted connection", async () => {
      await start(
        openTestHarness([]),
        () => Promise.resolve(),
        () => Promise.resolve("<orient>fresh</orient>"),
      );
      test.faux.setResponses([fauxAssistantMessage([fauxText("oriented")])]);
      const { client } = await negotiatedAttach();
      client.send({ type: "orient" });
      await client.next(isType("run_end"));
      expect(JSON.stringify(await operatorEntries())).toContain("<orient>fresh</orient>");
    });

    it.each([
      ["absent", undefined, {}],
      ["null", null, { hostContext: null }],
      ["string", "/tmp/S:/N", { hostContext: "/tmp/S:/N" }],
    ])("keeps %s context in the canonical id", async (_name, context, extra) => {
      await start();
      test.faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
      const { client } = await negotiatedAttach();
      const content = `hi-${_name}`;
      const mode = "followUp";
      const requestId = requestIdFor({ content, mode, hostContext: context });
      client.send({ type: "input", content, mode, ...extra, requestId });
      await client.next(isType("run_end"));
      expect(await submissionOf(requestId)).toBeDefined();
    });

    it.each([
      ["too short", (id: string): string => id.slice(0, -1)],
      ["too long", (id: string): string => `${id}0`],
      ["uppercase", (id: string): string => id.toUpperCase()],
      ["no separator", (id: string): string => id.replace(".", "_")],
      ["non-hex", (id: string): string => `${id.slice(0, -1)}g`],
    ])("refuses the %s request id before submission", async (_name, forge) => {
      await start();
      const { client } = await negotiatedAttach();
      const requestId = forge(
        requestIdFor({ content: "hi", mode: "steer", hostContext: "/tmp/x" }),
      );
      client.send({
        type: "input",
        content: "hi",
        mode: "steer",
        hostContext: "/tmp/x",
        requestId,
      });
      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/requestId|request id|digest|SL013/);
      expect(test.faux.state.callCount).toBe(0);
      expect(
        (await test.root.entries({}, 50, undefined, context)).items.filter(
          (entry) => entry.kind === "pi.user",
        ),
      ).toHaveLength(0);
    });

    it.each([
      [
        "content",
        { content: "other", mode: "steer", hostContext: "/tmp/x" },
        { content: "hi", mode: "steer", hostContext: "/tmp/x" },
      ],
      [
        "mode",
        { content: "hi", mode: "followUp", hostContext: "/tmp/x" },
        { content: "hi", mode: "steer", hostContext: "/tmp/x" },
      ],
      [
        "string context",
        { content: "hi", mode: "steer", hostContext: "/tmp/y" },
        { content: "hi", mode: "steer", hostContext: "/tmp/x" },
      ],
      [
        "absent versus null context",
        { content: "hi", mode: "steer" },
        { content: "hi", mode: "steer", hostContext: null },
      ],
      [
        "null versus absent context",
        { content: "hi", mode: "steer", hostContext: null },
        { content: "hi", mode: "steer" },
      ],
      ["steer versus omitted mode", { content: "hi", mode: "steer" }, { content: "hi" }],
    ])(
      "refuses a reused id after a %s change before submission",
      async (_name, idInput, message) => {
        await start();
        const { client } = await negotiatedAttach();
        const requestId = requestIdFor(idInput);
        client.send({ type: "input", ...message, requestId });
        const error = await client.next(isType("error"));
        expect(error.message).toMatch(/requestId|request id|digest|SL013/);
        expect(test.faux.state.callCount).toBe(0);
        expect(await submissionOf(requestId)).toBeUndefined();
      },
    );

    it("refuses an over-limit host context before submission", async () => {
      await start();
      const { client } = await negotiatedAttach();
      const hostContext = `${"\u00e9".repeat(2048)}a`;
      expect(Buffer.byteLength(hostContext, "utf8")).toBe(4097);
      const requestId = requestIdFor({ content: "hi", mode: "steer", hostContext });
      client.send({ type: "input", content: "hi", mode: "steer", hostContext, requestId });
      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/hostContext|4096|bytes/);
      expect(test.faux.state.callCount).toBe(0);
    });
  });

  // SL-013 PHASE-04 (VT-1): host-context notes and durable admission. Each operator
  // submission carries a three-way context; the daemon writes a note only when the
  // conversation's last-sent value differs or is unknown, then submits the operator's
  // own input, and reports admission from the submission record it actually read.
  describe("SL-013 PHASE-04 host-context notes and durable admission", () => {
    /** A host-context note's entry kind (design sec-input-context): never a `pi.user` turn. */
    const HOST_CONTEXT_KIND = "malebolge.host-context";

    /** The answer every unheld model call gets; unused scripted answers are harmless. */
    const plainAnswer: FauxResponseFactory = () => fauxAssistantMessage([fauxText("ok")]);

    /** Scripts `count` plain answers, so a note's own turn cannot run the script dry. */
    const answering = (count = 12): void => {
      test.faux.setResponses(Array.from({ length: count }, () => plainAnswer));
    };

    /** The transcript oldest first: where a note sits relative to the operator inputs. */
    const transcript = async (
      conversation: Conversation = test.root,
    ): Promise<readonly EntryRecord[]> => {
      const page = await conversation.entries({}, 50, undefined, context);
      return [...page.items].reverse();
    };

    /** Every host-context note entry, oldest first. */
    const notes = async (): Promise<readonly EntryRecord[]> =>
      (await transcript()).filter((entry) => entry.kind === HOST_CONTEXT_KIND);

    /** Every operator input entry (`pi.user`), oldest first. */
    const inputs = async (): Promise<readonly EntryRecord[]> =>
      (await transcript()).filter((entry) => entry.kind === "pi.user");

    /** The one entry of `entries`, or a failure naming what the transcript lacked. */
    const only = (entries: readonly EntryRecord[], what: string): EntryRecord => {
      const [entry] = entries;
      if (entry === undefined) {
        throw new Error(`no ${what} entry in the transcript`);
      }
      return entry;
    };

    /** The host path a note encodes, read from its model-visible text as a model would. */
    const notePath = (entry: EntryRecord): string | null => {
      const parsed: unknown = JSON.parse(entryText(entry));
      const host = isRecord(parsed) ? parsed["host"] : undefined;
      const path = isRecord(host) ? host["path"] : undefined;
      if (path !== null && typeof path !== "string") {
        throw new Error(`not a host-context note: ${entryText(entry)}`);
      }
      return path;
    };

    /** Whether `value` is an event carrying an entry of `kind` (the wire's own event shape). */
    const carriesKind = (value: unknown, kind: string): boolean => {
      if (!isRecord(value)) {
        return false;
      }
      const { entry } = value;
      if (!isRecord(entry)) {
        return false;
      }
      const { kind: entryKind } = entry;
      return entryKind === kind;
    };

    /**
     * Waits until `client` was sent `count` events carrying a host-context entry. The
     * daemon applies an observed entry to its comparison before it writes the event, so
     * the event is the barrier: once it arrived, the observation has happened.
     */
    const contextEventsAwaiting = async (
      client: LineClient<Printable>,
      count: number,
    ): Promise<void> => {
      await vi.waitFor(() => {
        expect(
          client.received().filter((event) => carriesKind(event, HOST_CONTEXT_KIND)),
        ).toHaveLength(count);
      });
    };

    /**
     * A host-context entry appended by another writer, as a model-visible input: the
     * daemon's own note writer is not the only producer of this kind (design sec-host-context).
     */
    const externalNote = async (data: JsonObject): Promise<void> => {
      await test.root.submit(
        {
          type: "input",
          content: JSON.stringify(data),
          entry: { kind: HOST_CONTEXT_KIND, data },
        },
        context,
      );
    };

    /** The statuses the daemon may report; a frame outside this set is not readable. */
    const ADMISSION_STATUSES: readonly string[] = [
      "refused",
      "queued",
      "placed",
      "done",
      "unanswered-before-placement",
      "unanswered-after-placement",
      "unknown",
    ];

    /** Whether `value` is one status the daemon reports (a wire value, never a guess). */
    const isAdmissionStatus = (value: unknown): value is AdmissionMessage["status"] =>
      typeof value === "string" && ADMISSION_STATUSES.includes(value);

    const admissionOf = (value: unknown): AdmissionMessage => {
      const frame = isRecord(value) ? value : {};
      const { profile, conversation, requestId, status, revision } = frame;
      if (
        (profile !== "host" && profile !== "room") ||
        typeof conversation !== "number" ||
        typeof requestId !== "string" ||
        !isAdmissionStatus(status) ||
        typeof revision !== "number"
      ) {
        throw new Error(`not an admission frame: ${JSON.stringify(value)}`);
      }
      return { type: "admission", profile, conversation, requestId, status, revision };
    };

    /** Every admission frame `client` received, in arrival order. */
    const admissionFrames = (client: LineClient<Printable>): AdmissionMessage[] =>
      client
        .received()
        .filter((value) => isRecord(value) && value.type === "admission")
        .map(admissionOf);

    /** The admission frames naming `requestId`, in arrival order (a retry adds a second). */
    const admissionsFor = (client: LineClient<Printable>, requestId: string): AdmissionMessage[] =>
      admissionFrames(client).filter((frame) => frame.requestId === requestId);

    /** Waits until `client` holds `count` admission frames naming `requestId`. */
    const admissionsAwaiting = async (
      client: LineClient<Printable>,
      requestId: string,
      count = 1,
    ): Promise<[AdmissionMessage, ...AdmissionMessage[]]> => {
      await vi.waitFor(() => {
        expect(admissionsFor(client, requestId)).toHaveLength(count);
      });
      // The wait proved the count, so the frames are there; the tuple says so to the reader.
      const [first, ...rest] = admissionsFor(client, requestId);
      if (first === undefined) {
        throw new Error(`no admission frame names ${requestId}`);
      }
      return [first, ...rest];
    };

    /** The admission frame at `index`; the wait above proved it exists. */
    const admissionAt = (frames: readonly AdmissionMessage[], index: number): AdmissionMessage => {
      const frame = frames[index];
      if (frame === undefined) {
        throw new Error(`no admission frame at ${String(index)}`);
      }
      return frame;
    };

    /** A real conversation whose note writes fail: the note outcome is not established. */
    const noteFailing = (conversation: Conversation): Conversation =>
      new Proxy(conversation, {
        get(target, key): unknown {
          const member: unknown = Reflect.get(target, key);
          if (key !== "submit") {
            return typeof member === "function" ? member.bind(target) : member;
          }
          const submit = target.submit.bind(target);
          return (
            draft: Parameters<typeof submit>[0],
            tx: Parameters<typeof submit>[1],
          ): ReturnType<typeof submit> =>
            isRecord(draft) && isRecord(draft.entry) && draft.entry.kind === HOST_CONTEXT_KIND
              ? Promise.reject(new Error(`host-context note write failed`))
              : submit(draft, tx);
        },
      });

    /** A real submission whose status read fails: the daemon cannot prove placement. */
    const statusUnreadable = (submission: Submission): Submission =>
      new Proxy(submission, {
        get(target, key): unknown {
          if (key === "status") {
            return (): Promise<never> => Promise.reject(new Error("submission status unavailable"));
          }
          const member: unknown = Reflect.get(target, key);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });

    /** A real conversation whose admitted submissions never report a status. */
    const reportingNothing = (conversation: Conversation): Conversation => {
      let admitted = false;
      return new Proxy(conversation, {
        get(target, key): unknown {
          const member: unknown = Reflect.get(target, key);
          if (key === "commit" && admitted) {
            // The status read's other route: a commit after the admission is unprovable too.
            return (): Promise<never> => Promise.reject(new Error("submission status unavailable"));
          }
          if (key !== "submit") {
            return typeof member === "function" ? member.bind(target) : member;
          }
          const submit = target.submit.bind(target);
          return async (
            draft: Parameters<typeof submit>[0],
            tx: Parameters<typeof submit>[1],
          ): Promise<Submission> => {
            const submission = await submit(draft, tx);
            admitted = true;
            return statusUnreadable(submission);
          };
        },
      });
    };

    it("sends no note when the host path is unchanged", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const first = { content: "one", mode: "followUp", hostContext: "/tmp/host" } as const;
      client.send({ type: "input", ...first, requestId: requestIdFor(first) });
      await admissionsAwaiting(client, requestIdFor(first));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
        expect(await inputs()).toHaveLength(1);
      });

      const second = { content: "two", mode: "followUp", hostContext: "/tmp/host" } as const;
      client.send({ type: "input", ...second, requestId: requestIdFor(second) });
      await admissionsAwaiting(client, requestIdFor(second));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(2);
      });
      // The comparison precedes the input's admission, so no note can arrive later.
      expect((await notes()).map(notePath)).toEqual(["/tmp/host"]);
      expect((await inputs()).map(entryText)).toEqual(["one", "two"]);
    });

    it("sends one note for a changed path, before the operator input is admitted", async () => {
      await start();
      // Every model turn's user texts, in call order: the input's own turn must hold the note.
      const seen: string[][] = [];
      const observe: FauxResponseFactory = (turn) => {
        seen.push(turn.messages.filter((message) => message.role === "user").map(textOf));
        return fauxAssistantMessage([fauxText("ok")]);
      };
      test.faux.setResponses(Array.from({ length: 12 }, () => observe));
      const { client } = await negotiatedAttach();

      const alpha = { content: "alpha", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...alpha, requestId: requestIdFor(alpha) });
      await admissionsAwaiting(client, requestIdFor(alpha));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });

      const bravo = { content: "bravo", mode: "followUp", hostContext: "/tmp/b" } as const;
      const bravoId = requestIdFor(bravo);
      client.send({ type: "input", ...bravo, requestId: bravoId });
      await admissionsAwaiting(client, bravoId);
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(2);
        expect(await inputs()).toHaveLength(2);
      });

      // Precedence, not adjacency: the note was submitted and placed before the input.
      const order = (await transcript()).map((entry): string => {
        if (entry.kind === "pi.user") {
          return `input:${entryText(entry)}`;
        }
        return entry.kind === HOST_CONTEXT_KIND ? `note:${String(notePath(entry))}` : "";
      });
      expect(order.indexOf("note:/tmp/a")).toBeLessThan(order.indexOf("input:alpha"));
      expect(order.indexOf("note:/tmp/b")).toBeLessThan(order.indexOf("input:bravo"));

      // The model turn that received the input already held the note: the operator's
      // message is never placed under a stale context.
      const bravoTurn = seen.find((texts) => texts.includes("bravo"));
      if (bravoTurn === undefined) {
        throw new Error("the model never saw the bravo input");
      }
      const noteAt = bravoTurn.findIndex((text) => text.includes("/tmp/b"));
      expect(noteAt).toBeGreaterThanOrEqual(0);
      expect(noteAt).toBeLessThan(bravoTurn.indexOf("bravo"));

      // The operator input keeps its own id, its kind and its exact content.
      const operator = (await inputs())[1];
      if (operator === undefined) {
        throw new Error("the bravo input was never placed");
      }
      expect(operator.kind).toBe("pi.user");
      expect(entryText(operator)).toBe("bravo");
      expect(await submissionOf(bravoId)).toBeDefined();
      // One admission per operator submission: the notes added none. The queue shares this
      // connection's one revision sequence, so the later admission is still the later revision.
      const [alphaAdmission, bravoAdmission] = admissionFrames(client);
      expect(bravoAdmission?.revision).toBeGreaterThan(alphaAdmission?.revision ?? 0);
    });

    it("sends an explicit clear as a note with a null path, and does not repeat it", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const set = { content: "at-a", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...set, requestId: requestIdFor(set) });
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });

      const clear = { content: "cleared", mode: "followUp", hostContext: null } as const;
      client.send({ type: "input", ...clear, requestId: requestIdFor(clear) });
      await admissionsAwaiting(client, requestIdFor(clear));
      await vi.waitFor(async () => {
        expect((await notes()).map(notePath)).toEqual(["/tmp/a", null]);
      });

      // `null` is a recorded value, not an unknown: clearing twice sends nothing the second time.
      const again = { content: "still clear", mode: "followUp", hostContext: null } as const;
      client.send({ type: "input", ...again, requestId: requestIdFor(again) });
      await admissionsAwaiting(client, requestIdFor(again));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(3);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a", null]);
    });

    it("sends no note when the frame carries no hostContext, and changes no comparison", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const set = { content: "set", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...set, requestId: requestIdFor(set) });
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });

      const silent = { content: "no context", mode: "followUp" } as const;
      client.send({ type: "input", ...silent, requestId: requestIdFor(silent) });
      await admissionsAwaiting(client, requestIdFor(silent));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(2);
      });
      expect(await notes()).toHaveLength(1);

      // The absent frame was no update, so the same value once more still needs no note.
      const repeat = { content: "set again", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...repeat, requestId: requestIdFor(repeat) });
      await admissionsAwaiting(client, requestIdFor(repeat));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(3);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a"]);
    });

    it("writes the note as its own kind, whose model content is bounded JSON naming the host namespace", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const hostContext = '/tmp/S: "quoted"\n\u0000 w\u00f6rk/\u65e5';
      const frame = { content: "hi", mode: "followUp", hostContext } as const;
      client.send({ type: "input", ...frame, requestId: requestIdFor(frame) });
      await admissionsAwaiting(client, requestIdFor(frame));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });

      const note = only(await notes(), "host-context note");
      expect(note.kind).toBe(HOST_CONTEXT_KIND);
      expect(note.kind).not.toBe("pi.user");
      // The data names the host namespace explicitly, and so does the model-visible text.
      expect(note.data).toEqual({ host: { path: hostContext } });
      const content = entryText(note);
      expect(JSON.parse(content)).toEqual({ host: { path: hostContext } });
      // Quotes, markers, newlines and controls stay data: the JSON text carries no raw control.
      expect(content).not.toMatch(/[\u0000-\u001f]/u);
      expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(
        Buffer.byteLength(hostContext, "utf8") + 64,
      );
      // The operator's input is untouched by the note that preceded it.
      expect((await inputs()).map(entryText)).toEqual(["hi"]);
    });

    it("does not submit the operator input when its note fails", async () => {
      test = await openTestHarness([]);
      answering();
      await serveSeam(wrapping(noteFailing));
      const { client } = await negotiatedAttach();
      const frame = { content: "hi", mode: "followUp", hostContext: "/tmp/a" } as const;
      const requestId = requestIdFor(frame);
      client.send({ type: "input", ...frame, requestId });

      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/note|host.?context|write/i);
      // An unestablished note is not an established context: the input is not submitted,
      // and no admission claims it was.
      expect(await submissionOf(requestId)).toBeUndefined();
      expect(await inputs()).toHaveLength(0);
      expect(await notes()).toHaveLength(0);
      expect(
        admissionFrames(client).filter(
          (admission) => admission.status !== "refused" && admission.status !== "unknown",
        ),
      ).toEqual([]);
    });

    it("reports placed then queued from the real submission records", async () => {
      await start();
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => plainAnswer),
      ]);
      try {
        const { client } = await negotiatedAttach();

        const alpha = { content: "alpha", mode: "followUp" } as const;
        const alphaId = requestIdFor(alpha);
        client.send({ type: "input", ...alpha, requestId: alphaId });
        const [placed] = await admissionsAwaiting(client, alphaId);
        await entered.promise; // alpha's entry is placed and its run is held

        const bravo = { content: "bravo", mode: "followUp" } as const;
        const bravoId = requestIdFor(bravo);
        client.send({ type: "input", ...bravo, requestId: bravoId });
        const [queued] = await admissionsAwaiting(client, bravoId);

        expect(placed.status).toBe("placed");
        expect(queued.status).toBe("queued");
        expect(placed.profile).toBe("host");
        expect(placed.conversation).toBe(test.root.id);
        expect(queued.conversation).toBe(test.root.id);
        // One increasing sequence per connection: the queue shares it, so a snapshot can sit
        // between two admissions, and each admission's revision is still the later one.
        expect(queued.revision).toBeGreaterThan(placed.revision);
        expect((await submissionOf(bravoId))?.status).toBe("queued");

        // Once the held run lets go, the queued input is placed and answered.
        release.resolve(undefined);
        await vi.waitFor(async () => {
          expect((await submissionOf(bravoId))?.status).toBe("done");
        });
      } finally {
        release.resolve(undefined); // a failed assertion must not strand the held run
      }
    });

    it("reports done when the same id is submitted again after it was answered", async () => {
      await start();
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => plainAnswer),
      ]);
      try {
        const { client } = await negotiatedAttach();
        // `heldTurn` holds the run whose last user text is `alpha`, so this one holds.
        const frame = { content: "alpha", mode: "followUp" } as const;
        const requestId = requestIdFor(frame);

        client.send({ type: "input", ...frame, requestId });
        const [first] = await admissionsAwaiting(client, requestId);
        expect(first.status).toBe("placed");
        await entered.promise;
        release.resolve(undefined);
        await vi.waitFor(async () => {
          expect((await submissionOf(requestId))?.status).toBe("done");
        });

        // The same id with the same payload is the existing submission, not a second input.
        client.send({ type: "input", ...frame, requestId });
        const again = admissionAt(await admissionsAwaiting(client, requestId, 2), 1);
        expect(again.status).toBe("done");
        expect((await inputs()).map(entryText)).toEqual(["alpha"]);
        expect(runEnds(client)).toBeGreaterThanOrEqual(1);
      } finally {
        release.resolve(undefined); // a failed assertion must not strand the held run
      }
    });

    it("reports unanswered-after-placement for a placed input that was withdrawn", async () => {
      await start();
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => plainAnswer),
      ]);
      try {
        const { client } = await negotiatedAttach();
        const frame = { content: "alpha", mode: "followUp" } as const;
        const requestId = requestIdFor(frame);

        client.send({ type: "input", ...frame, requestId });
        const [admission] = await admissionsAwaiting(client, requestId);
        expect(admission.status).toBe("placed");
        await entered.promise; // placed, and its run is held

        // A withdrawal on the real harness: the placed input settles unanswered, entry kept.
        const withdrawn = test.root.abort(context);
        release.resolve(undefined);
        await withdrawn;
        await vi.waitFor(async () => {
          expect((await submissionOf(requestId))?.status).toBe("unanswered");
        });
        const record = await submissionOf(requestId);
        expect(record?.status).toBe("unanswered");
        expect(record?.status === "unanswered" ? record.entry : undefined).toBeDefined();

        client.send({ type: "input", ...frame, requestId });
        const again = admissionAt(await admissionsAwaiting(client, requestId, 2), 1);
        expect(again.status).toBe("unanswered-after-placement");
        expect((await inputs()).map(entryText)).toEqual(["alpha"]);
      } finally {
        release.resolve(undefined); // a failed assertion must not strand the held run
      }
    });

    it("reports unanswered-before-placement for a queued input that was withdrawn", async () => {
      await start();
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => plainAnswer),
      ]);
      try {
        const { client } = await negotiatedAttach();

        const alpha = { content: "alpha", mode: "followUp" } as const;
        client.send({ type: "input", ...alpha, requestId: requestIdFor(alpha) });
        await entered.promise; // the conversation is busy: the next input queues

        const bravo = { content: "bravo", mode: "followUp" } as const;
        const bravoId = requestIdFor(bravo);
        client.send({ type: "input", ...bravo, requestId: bravoId });
        await admissionsAwaiting(client, bravoId);
        await vi.waitFor(async () => {
          expect((await submissionOf(bravoId))?.status).toBe("queued");
        });

        const withdrawn = test.root.abort(context);
        release.resolve(undefined);
        await withdrawn;
        await vi.waitFor(async () => {
          expect((await submissionOf(bravoId))?.status).toBe("unanswered");
        });
        const record = await submissionOf(bravoId);
        expect(record?.status).toBe("unanswered");
        // Withdrawn while still queued: it never reached the transcript.
        expect(record?.status === "unanswered" ? record.entry : "kept").toBeUndefined();

        client.send({ type: "input", ...bravo, requestId: bravoId });
        const again = admissionAt(await admissionsAwaiting(client, bravoId, 2), 1);
        expect(again.status).toBe("unanswered-before-placement");
        expect((await inputs()).map(entryText)).toEqual(["alpha"]);
      } finally {
        release.resolve(undefined); // a failed assertion must not strand the held run
      }
    });

    it("reports unknown when the submission's own status cannot be proven", async () => {
      test = await openTestHarness([]);
      answering();
      await serveSeam(wrapping(reportingNothing));
      const { client } = await negotiatedAttach();
      const frame = { content: "hi", mode: "followUp" } as const;
      const requestId = requestIdFor(frame);
      client.send({ type: "input", ...frame, requestId });

      const [admission] = await admissionsAwaiting(client, requestId);
      expect(admission.status).toBe("unknown");
      // Unknown is not a refusal and not a placement claim: the input is durable, once.
      expect(await submissionOf(requestId)).toBeDefined();
      expect((await inputs()).map(entryText)).toEqual(["hi"]);
    });

    it("reports refused, with the error frame, for a digest mismatch, and submits nothing", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const sent = { content: "hi", mode: "steer", hostContext: "/tmp/x" } as const;
      // A canonical id for a different context: the same grammar, a real mismatch.
      const requestId = requestIdFor({ content: "hi", mode: "steer", hostContext: "/tmp/y" });
      client.send({ type: "input", ...sent, requestId });

      const error = await client.next(isType("error"));
      expect(error.message).toMatch(/requestId|request id|digest|SL013/);
      const [refused] = await admissionsAwaiting(client, requestId);
      expect(refused.status).toBe("refused");
      expect(refused.conversation).toBe(test.root.id);
      // Still correlated: a refusal carries this connection's next revision. The queue snapshot
      // the grant opened took the first one, so an admission's is always past it.
      expect(refused.revision).toBeGreaterThan(0);
      // Nothing crossed to pi-durable: no submission, no note, no `pi.user` entry.
      expect(await submissionOf(requestId)).toBeUndefined();
      expect(await inputs()).toHaveLength(0);
      expect(await notes()).toHaveLength(0);
    });

    it("withholds notes and admission frames from an unnegotiated connection", async () => {
      await start();
      answering();
      const client = await attach();
      client.send({ type: "input", content: "hi", requestId: "legacy:1" });
      await client.next(isType("run_end"));

      expect((await inputs()).map(entryText)).toEqual(["hi"]);
      // Another producer's input creates no note, and a legacy connection holds no admission.
      expect(await notes()).toHaveLength(0);
      expect(admissionFrames(client)).toEqual([]);
    });

    it("sends no note or admission frame for the daemon's own orientation text", async () => {
      await start(
        openTestHarness([]),
        () => Promise.resolve(),
        () => Promise.resolve("<orient>fresh</orient>"),
      );
      answering();
      const { client } = await negotiatedAttach();
      client.send({ type: "orient" });
      await client.next(isType("run_end"));

      expect((await inputs()).map(entryText)).toEqual(["<orient>fresh</orient>"]);
      expect(await notes()).toHaveLength(0);
      expect(admissionFrames(client)).toEqual([]);
    });

    it("serializes two connections' context-bearing pairs without interleaving them", async () => {
      await start();
      answering();
      const first = await negotiatedAttach();
      const second = await negotiatedAttach();
      const alpha = { content: "alpha", mode: "followUp", hostContext: "/tmp/a" } as const;
      const bravo = { content: "bravo", mode: "followUp", hostContext: "/tmp/b" } as const;
      first.client.send({ type: "input", ...alpha, requestId: requestIdFor(alpha) });
      second.client.send({ type: "input", ...bravo, requestId: requestIdFor(bravo) });
      await admissionsAwaiting(first.client, requestIdFor(alpha));
      await admissionsAwaiting(second.client, requestIdFor(bravo));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(2);
        expect(await inputs()).toHaveLength(2);
      });

      // Each input follows its own connection's note: a pair never interleaves with the
      // other's, so no input is placed under the other connection's context (EX-1).
      const declared = new Map([
        ["alpha", "/tmp/a"],
        ["bravo", "/tmp/b"],
      ]);
      let preceding: string | null | undefined;
      for (const entry of await transcript()) {
        if (entry.kind === HOST_CONTEXT_KIND) {
          preceding = notePath(entry);
        } else if (entry.kind === "pi.user") {
          expect(preceding).toBe(declared.get(entryText(entry)));
          preceding = undefined;
        }
      }
    });

    it("sends a fresh note when a reconnect binds the conversation again", async () => {
      await start();
      answering();
      const live = await negotiatedAttach();
      const first = { content: "one", mode: "followUp", hostContext: "/tmp/a" } as const;
      live.client.send({ type: "input", ...first, requestId: requestIdFor(first) });
      await admissionsAwaiting(live.client, requestIdFor(first));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });
      // The daemon's own observation of that note, before a second binding intervenes.
      await contextEventsAwaiting(live.client, 1);

      // A reconnect: another connection binds the same conversation.
      const reconnected = await negotiatedAttach();
      expect(reconnected.attached.conversation).toBe(test.root.id);

      const second = { content: "two", mode: "followUp", hostContext: "/tmp/a" } as const;
      live.client.send({ type: "input", ...second, requestId: requestIdFor(second) });
      await admissionsAwaiting(live.client, requestIdFor(second));
      await vi.waitFor(async () => {
        expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
      });
      await contextEventsAwaiting(live.client, 2);

      // One-shot: that note was established, so the same path on the live connection needs none.
      const third = { content: "three", mode: "followUp", hostContext: "/tmp/a" } as const;
      live.client.send({ type: "input", ...third, requestId: requestIdFor(third) });
      await admissionsAwaiting(live.client, requestIdFor(third));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(3);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
    });

    it("sends a fresh note after an abort, then none for the same path", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const first = { content: "before", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...first, requestId: requestIdFor(first) });
      await admissionsAwaiting(client, requestIdFor(first));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });
      await contextEventsAwaiting(client, 1);

      // The daemon's lines are ordered on this connection: the abort is admitted before
      // the input behind it, and the invalidation it makes already holds.
      client.send({ type: "abort" });
      const second = { content: "after", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...second, requestId: requestIdFor(second) });
      await admissionsAwaiting(client, requestIdFor(second));
      await vi.waitFor(async () => {
        expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
      });
      await contextEventsAwaiting(client, 2);

      const third = { content: "again", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...third, requestId: requestIdFor(third) });
      await admissionsAwaiting(client, requestIdFor(third));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(3);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
    });

    it("sends a fresh note after a compaction, then none for the same path", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const first = { content: "before", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...first, requestId: requestIdFor(first) });
      await admissionsAwaiting(client, requestIdFor(first));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });
      await contextEventsAwaiting(client, 1);

      // Whether the compaction summarises anything is not this test's claim: only that
      // the comparison is unknown again once it was asked for.
      client.send({ type: "compact" });
      const second = { content: "after", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...second, requestId: requestIdFor(second) });
      await admissionsAwaiting(client, requestIdFor(second));
      await vi.waitFor(async () => {
        expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
      });
      await contextEventsAwaiting(client, 2);

      const third = { content: "again", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...third, requestId: requestIdFor(third) });
      await admissionsAwaiting(client, requestIdFor(third));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(3);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
    });

    it("takes another writer's observed host-context entry as the conversation's context", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const own = { content: "own", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...own, requestId: requestIdFor(own) });
      await admissionsAwaiting(client, requestIdFor(own));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });
      await contextEventsAwaiting(client, 1);

      await externalNote({ host: { path: "/tmp/ext" } });
      await contextEventsAwaiting(client, 2);

      // The comparison follows the observed entry: the same path needs no note of its own.
      const observed = { content: "observed", mode: "followUp", hostContext: "/tmp/ext" } as const;
      client.send({ type: "input", ...observed, requestId: requestIdFor(observed) });
      await admissionsAwaiting(client, requestIdFor(observed));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(2);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/ext"]);

      // A path other than the observed one still needs its own note.
      const other = { content: "other", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...other, requestId: requestIdFor(other) });
      await admissionsAwaiting(client, requestIdFor(other));
      await vi.waitFor(async () => {
        expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/ext", "/tmp/a"]);
      });
    });

    it("invalidates the comparison when an observed host-context entry is unreadable", async () => {
      await start();
      answering();
      const { client } = await negotiatedAttach();
      const first = { content: "before", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...first, requestId: requestIdFor(first) });
      await admissionsAwaiting(client, requestIdFor(first));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });
      await contextEventsAwaiting(client, 1);

      // Model-visible, of the note's kind, and its value is one this code cannot read.
      await externalNote({ host: { path: 42 } });
      await contextEventsAwaiting(client, 2);

      const again = { content: "again", mode: "followUp", hostContext: "/tmp/a" } as const;
      client.send({ type: "input", ...again, requestId: requestIdFor(again) });
      await admissionsAwaiting(client, requestIdFor(again));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(3);
      });
      // The daemon's own note, the unreadable entry as the other writer left it, then a
      // fresh note: the unreadable value invalidated the comparison rather than being read.
      expect((await notes()).map((entry) => entry.data)).toEqual([
        { host: { path: "/tmp/a" } },
        { host: { path: 42 } },
        { host: { path: "/tmp/a" } },
      ]);
    });

    it("sends a fresh note after a daemon restart, then none for the same path", async () => {
      await start();
      answering();
      const first = await negotiatedAttach();
      const before = { content: "before", mode: "followUp", hostContext: "/tmp/a" } as const;
      first.client.send({ type: "input", ...before, requestId: requestIdFor(before) });
      await admissionsAwaiting(first.client, requestIdFor(before));
      await vi.waitFor(async () => {
        expect(await notes()).toHaveLength(1);
      });

      // A restart: a new daemon over the same store, whose memory of the conversation is none.
      await daemon.close();
      daemon = await serveSession(Promise.resolve(test), noGate);
      const second = await negotiatedAttach();
      expect(second.attached.conversation).toBe(test.root.id);

      const after = { content: "after", mode: "followUp", hostContext: "/tmp/a" } as const;
      second.client.send({ type: "input", ...after, requestId: requestIdFor(after) });
      await admissionsAwaiting(second.client, requestIdFor(after));
      await vi.waitFor(async () => {
        expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
      });
      await contextEventsAwaiting(second.client, 1);

      const third = { content: "again", mode: "followUp", hostContext: "/tmp/a" } as const;
      second.client.send({ type: "input", ...third, requestId: requestIdFor(third) });
      await admissionsAwaiting(second.client, requestIdFor(third));
      await vi.waitFor(async () => {
        expect(await inputs()).toHaveLength(3);
      });
      expect((await notes()).map(notePath)).toEqual(["/tmp/a", "/tmp/a"]);
    });

    // Notes are writes of their own kind, so the human origin a conversation's turn
    // carries is still the operator's `pi.user` entry (design sec-input-context).
    describe("human origin", () => {
      const originOf = (id: ConversationId): Promise<Origin> =>
        test.harness.commit((tx) => callerOrigin(tx, id), context);

      it("keeps the first and only operator input as the origin when it carried context", async () => {
        await start();
        answering();
        const { client } = await negotiatedAttach();
        const frame = { content: "only", mode: "followUp", hostContext: "/tmp/a" } as const;
        client.send({ type: "input", ...frame, requestId: requestIdFor(frame) });
        await admissionsAwaiting(client, requestIdFor(frame));
        await vi.waitFor(async () => {
          expect(await notes()).toHaveLength(1);
          expect(await inputs()).toHaveLength(1);
        });

        const operator = only(await inputs(), "pi.user");
        expect(only(await notes(), "host-context note").kind).not.toBe("pi.user");
        expect(await originOf(test.root.id)).toEqual({
          conversation: test.root.id,
          entry: operator.id,
          kind: "human",
        });
      });

      it("keeps an older human origin while a context-bearing submission is queued", async () => {
        await start();
        const entered = Promise.withResolvers<undefined>();
        const release = Promise.withResolvers<undefined>();
        test.faux.setResponses([
          heldTurn(() => {
            entered.resolve(undefined);
          }, release.promise),
          ...Array.from({ length: 6 }, () => plainAnswer),
        ]);
        try {
          const { client } = await negotiatedAttach();

          // `heldTurn` holds the run whose last user text is `alpha`: the older input's.
          const older = { content: "alpha", mode: "followUp" } as const;
          client.send({ type: "input", ...older, requestId: requestIdFor(older) });
          await entered.promise;
          const olderEntry = only(await inputs(), "pi.user");
          expect(await originOf(test.root.id)).toEqual({
            conversation: test.root.id,
            entry: olderEntry.id,
            kind: "human",
          });

          const next = { content: "next", mode: "followUp", hostContext: "/tmp/b" } as const;
          client.send({ type: "input", ...next, requestId: requestIdFor(next) });
          await admissionsAwaiting(client, requestIdFor(next));
          // The submission is queued behind the held run, and a note is never a human origin.
          expect(await originOf(test.root.id)).toEqual({
            conversation: test.root.id,
            entry: olderEntry.id,
            kind: "human",
          });

          release.resolve(undefined);
          await vi.waitFor(async () => {
            expect((await inputs()).map(entryText)).toEqual(["alpha", "next"]);
          });
          await vi.waitFor(async () => {
            expect(await notes()).toHaveLength(1);
          });
          // Once placed, the newer operator input is the origin: still human, still not the note.
          const nextEntry = (await inputs())[1];
          if (nextEntry === undefined) {
            throw new Error("the context-bearing input was never placed");
          }
          expect(await originOf(test.root.id)).toEqual({
            conversation: test.root.id,
            entry: nextEntry.id,
            kind: "human",
          });
        } finally {
          release.resolve(undefined); // a failed assertion must not strand the held run
        }
      });

      it("keeps a human steer as the origin when it carries context", async () => {
        await start();
        answering();
        const { client } = await negotiatedAttach();
        const steer = { content: "steer", mode: "steer", hostContext: "/tmp/s" } as const;
        client.send({ type: "input", ...steer, requestId: requestIdFor(steer) });
        await admissionsAwaiting(client, requestIdFor(steer));
        await vi.waitFor(async () => {
          expect(await notes()).toHaveLength(1);
          expect(await inputs()).toHaveLength(1);
        });

        const operator = only(await inputs(), "pi.user");
        expect(only(await notes(), "host-context note").kind).not.toBe("pi.user");
        expect(await originOf(test.root.id)).toEqual({
          conversation: test.root.id,
          entry: operator.id,
          kind: "human",
        });
      });
    });
  });

  // SL-013 PHASE-05 (VT-1): the queue projection. A granted connection watches the public
  // conversation view and receives one complete replacement frame per changed projection:
  // stable submission ids, actors read from entry metadata, escaped bounded previews. What
  // the daemon cannot read is `unavailable`, never an empty queue.
  describe("SL-013 PHASE-05 queue projection and withdrawal recovery", () => {
    /** The answer every unheld model call gets; unused scripted answers are harmless. */
    const answer: FauxResponseFactory = () => fauxAssistantMessage([fauxText("ok")]);

    /** A stopped watch's terminal result: what a fabricated handle reports when it stops. */
    const STOPPED: WatchEnd = { reason: "stopped" };

    /** The vocabulary a frame's own fields are read against: a value outside one is not a frame. */
    const isMode = (value: unknown): value is QueueRow["mode"] =>
      value === "steer" || value === "followUp";

    const isActor = (value: unknown): value is QueueRow["actor"] =>
      value === "user" || value === "thread" || value === "wake" || value === "unknown";

    const isProfile = (value: unknown): value is QueueMessage["profile"] =>
      value === "room" || value === "host";

    const isState = (value: unknown): value is QueueMessage["state"] =>
      value === "ok" || value === "unavailable";

    /** A conversation or revision as a frame carries it: a positive integer. */
    const isIdentifier = (value: unknown): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value > 0;

    /** Whether `value` is a queue frame on the wire: the discriminator no reader is needed for. */
    const isQueueFrame = (value: unknown): value is JsonRecord & { type: "queue" } => {
      const { type } = isRecord(value) ? value : {};
      return type === "queue";
    };

    /** A queue row as the daemon wrote it, read strictly: a wire value, never an assumption. */
    const queueRow = (value: unknown): QueueRow => {
      const row = isRecord(value) ? value : {};
      const { submission, mode, actor, text, textTruncated } = row;
      if (
        typeof submission !== "number" ||
        !isMode(mode) ||
        !isActor(actor) ||
        typeof text !== "string" ||
        typeof textTruncated !== "boolean"
      ) {
        throw new Error(`not a queue row: ${JSON.stringify(value)}`);
      }
      return { submission, mode, actor, text, textTruncated };
    };

    /** A queue frame as the daemon wrote it, read strictly: every field, and every row. */
    const queueOf = (value: unknown): QueueMessage => {
      if (!isQueueFrame(value)) {
        throw new Error(`not a queue frame: ${JSON.stringify(value)}`);
      }
      const { profile, conversation, revision, state, rows, truncated } = value;
      if (
        !isProfile(profile) ||
        !isIdentifier(conversation) ||
        !isIdentifier(revision) ||
        !isState(state) ||
        typeof truncated !== "boolean" ||
        !Array.isArray(rows)
      ) {
        throw new Error(`not a queue frame: ${JSON.stringify(value)}`);
      }
      return {
        type: "queue",
        profile,
        conversation,
        revision,
        state,
        rows: rows.map(queueRow),
        truncated,
      };
    };

    /** Every queue frame `client` received, in arrival order. */
    const queueFrames = (client: LineClient<unknown>): QueueMessage[] =>
      client.received().filter(isQueueFrame).map(queueOf);

    /** Waits until `client` holds a queue frame `match` accepts, and answers with the last one. */
    const queueAwaiting = async (
      client: LineClient<unknown>,
      match: (frame: QueueMessage) => boolean,
    ): Promise<QueueMessage> => {
      await vi.waitFor(() => {
        expect(queueFrames(client).filter(match)).not.toEqual([]);
      });
      const last = queueFrames(client).filter(match).at(-1);
      if (last === undefined) {
        throw new Error("no queue frame matched");
      }
      return last;
    };

    /**
     * A real conversation whose public view watch is `watch`: a Proxy, so every other member
     * still reaches the real conversation and only the projection boundary is a test's.
     */
    const viewing = (
      conversation: Conversation,
      watch: () => Promise<WatchHandle<ConversationView>>,
    ): Conversation =>
      new Proxy(conversation, {
        get(target, key): unknown {
          if (key === "watch") {
            return watch;
          }
          const member: unknown = Reflect.get(target, key);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });

    /** A handle a test fabricates: the daemon's projection boundary is what it exercises. */
    const fakeWatch = (
      value: ConversationView,
      onStop?: () => void,
    ): WatchHandle<ConversationView> => ({
      value,
      start: (): void => undefined,
      stop: (): Promise<WatchEnd> => {
        onStop?.();
        return Promise.resolve(STOPPED);
      },
      closed: Promise.resolve(STOPPED),
    });

    /** The real view of the root conversation's value, as a fabricated handle may reuse it. */
    const realView = async (): Promise<ConversationView> => {
      const watch = await test.root.watch(context);
      const { value } = watch;
      await watch.stop();
      return value;
    };

    /** The view of `value` with its inbox replaced by `inbox`: a document this code cannot read. */
    const withInbox = (value: ConversationView, inbox: JsonObject): ConversationView => ({
      ...value,
      docs: { ...value.docs, "pi.inbox": inbox },
    });

    /** A fabricated submission id: no store mints this one, and this record is a test's. */
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- no store mints this id
    const submissionIdOf = (id: number): SubmissionId => id as SubmissionId;

    /** A durable record of this test's root conversation, still queued. */
    const queuedRecord = (id: SubmissionId): SubmissionRecord => ({
      id,
      conversationId: test.root.id,
      type: "input",
      status: "queued",
    });

    /** A durable record of this test's root conversation, terminal and unanswered. */
    const unansweredSettled = (id: SubmissionId, reason: string): SettledSubmissionRecord => ({
      id,
      conversationId: test.root.id,
      type: "input",
      status: "unanswered",
      reason,
    });

    /**
     * A submission the daemon follows but the store does not hold: `status` answers each read
     * from `statuses` (the last one repeating) and `wait` settles at once with `settled` or
     * never. It exercises the daemon's own settlement and race handling, not the harness's.
     */
    const fabricated = (
      id: SubmissionId,
      statuses: readonly SubmissionRecord[],
      settled: SettledSubmissionRecord | undefined,
    ): Submission => {
      let reads = 0;
      return {
        id,
        status: (): Promise<SubmissionRecord> => {
          const record = statuses[Math.min(reads, statuses.length - 1)];
          reads += 1;
          return record === undefined
            ? Promise.reject(new Error("no status staged"))
            : Promise.resolve(record);
        },
        wait: (): Promise<SettledSubmissionRecord> =>
          settled === undefined
            ? new Promise<SettledSubmissionRecord>(() => undefined)
            : Promise.resolve(settled),
        abort: (): Promise<"settled"> => Promise.resolve("settled"),
      };
    };

    /** Whether `value` is a settlement frame on the wire, by its own discriminator. */
    const isSettlementFrame = (value: unknown): value is JsonRecord & { type: "settlement" } =>
      isRecord(value) && value["type"] === "settlement";

    /** A settlement as the daemon wrote it, validated by the protocol's own strict parser. */
    const settlementOf = (value: unknown): SettlementMessage => {
      const frame = settlementFrameOf(value);
      if (frame === undefined) {
        throw new Error(`not a settlement frame: ${JSON.stringify(value)}`);
      }
      return frame;
    };

    /** Every settlement frame `client` received, in arrival order. */
    const settlements = (client: LineClient<unknown>): SettlementMessage[] =>
      client.received().filter(isSettlementFrame).map(settlementOf);

    /** Waits until `client` holds a settlement `match` accepts, and answers with the last one. */
    const settlementAwaiting = async (
      client: LineClient<unknown>,
      match: (frame: SettlementMessage) => boolean,
    ): Promise<SettlementMessage> => {
      await vi.waitFor(() => {
        expect(settlements(client).filter(match)).not.toEqual([]);
      });
      const last = settlements(client).filter(match).at(-1);
      if (last === undefined) {
        throw new Error("no settlement frame matched");
      }
      return last;
    };

    /**
     * A real conversation whose `submit` answers `submit`: every other member still reaches
     * the conversation, so only the record the daemon reads is a test's.
     */
    const faking = (conversation: Conversation, submit: () => Promise<Submission>): Conversation =>
      new Proxy(conversation, {
        get(target, key): unknown {
          if (key === "submit") {
            return submit;
          }
          const member: unknown = Reflect.get(target, key);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });

    /**
     * A negotiated attach whose conversation is busy: the `alpha` run is held, so every input
     * submitted behind it stays in `pi.inbox` for the projection to show.
     */
    const busyAttach = async (): Promise<{
      client: LineClient<Printable>;
      release: () => void;
    }> => {
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 12 }, () => answer),
      ]);
      const { client } = await negotiatedAttach();
      const alpha = { content: "alpha", mode: "followUp" } as const;
      client.send({ type: "input", ...alpha, requestId: requestIdFor(alpha) });
      await entered.promise; // alpha's entry is placed and its run is held
      return {
        client,
        release: (): void => {
          release.resolve(undefined);
        },
      };
    };

    /** One input queued on the conversation itself: the producers the daemon does not route. */
    const queueInput = async (
      content: string,
      extra: {
        whenBusy?: "steer" | "followUp";
        requestId?: string;
        entry?: { kind: string; data?: JsonObject[string] };
      } = {},
    ): Promise<void> => {
      await test.root.submit(
        {
          type: "input",
          content,
          whenBusy: extra.whenBusy ?? "followUp",
          ...(extra.requestId === undefined ? {} : { requestId: extra.requestId }),
          ...(extra.entry === undefined ? {} : { entry: extra.entry }),
        },
        context,
      );
    };

    it("projects a populated inbox with stable ids and entry-kind actors", async () => {
      await start();
      const busy = await busyAttach();
      const { client } = busy;
      try {
        // A note and the input it came with: the note queues as a write of context and the
        // input behind it as the human one.
        const contextual = {
          content: "human one",
          mode: "steer",
          hostContext: "/tmp/host",
        } as const;
        client.send({ type: "input", ...contextual, requestId: requestIdFor(contextual) });
        await queueAwaiting(client, (frame) => frame.rows.some((row) => row.text === "human one"));

        // A thread post and a wake are the other queued producers; a second human input
        // covers the mode the daemon's own submission does not ask for.
        await queueInput("posted by a thread", {
          whenBusy: "steer",
          requestId: "post:1",
          entry: { kind: POST_KIND, data: { conversation: 1 } },
        });
        await queueInput("woken up", {
          whenBusy: "followUp",
          requestId: "wake:1",
          entry: { kind: WAKE_KIND, data: { n: 1 } },
        });
        await queueInput("human steer", { whenBusy: "steer", requestId: "operator:2" });
        const frame = await queueAwaiting(client, (candidate) => candidate.rows.length === 4);

        expect(frame).toMatchObject({ state: "ok", truncated: false, conversation: test.root.id });
        expect(frame.rows.map((row) => row.text)).toEqual([
          "human one",
          "posted by a thread",
          "woken up",
          "human steer",
        ]);
        expect(frame.rows.map((row) => row.actor)).toEqual(["user", "thread", "wake", "user"]);
        // Every row reports the delivery mode its sender asked for: the operator's steer and
        // the producer's, and a follow-up where one was asked for.
        expect(frame.rows.map((row) => row.mode)).toEqual(["steer", "steer", "followUp", "steer"]);

        // Every row is a submission the store still reports as queued, in submission order.
        const inspection = await test.harness.inspect(context);
        const queued = new Map(inspection.submissions.map((record) => [String(record.id), record]));
        for (const row of frame.rows) {
          expect(queued.get(String(row.submission))?.status).toBe("queued");
        }
        expect(frame.rows.map((row) => row.submission)).toEqual(
          [...frame.rows.map((row) => row.submission)].sort((a, b) => a - b),
        );
        // The queued host-context note is a submission with no row: a write of context is not
        // an input waiting to be placed.
        expect(inspection.submissions.filter((record) => record.status === "queued")).toHaveLength(
          frame.rows.length + 1,
        );
      } finally {
        busy.release(); // a failed assertion must not strand the held run
      }
    });

    it("queues an operator's steer as a steer, and a follow-up as a follow-up", async () => {
      await start();
      const busy = await busyAttach();
      const { client } = busy;
      try {
        // The operator's delivery mode is a promise to the operator: a steer the client sent
        // and a row the store called a follow-up would be two different promises.
        for (const mode of ["steer", "followUp"] as const) {
          client.send({
            type: "input",
            content: mode,
            mode,
            requestId: requestIdFor({ content: mode, mode }),
          });
        }
        // A legacy input names no mode, so the store's own default answers for it.
        client.send({
          type: "input",
          content: "plain",
          requestId: requestIdFor({ content: "plain" }),
        });
        const frame = await queueAwaiting(client, (candidate) => candidate.rows.length === 3);
        expect(frame.rows.map((row) => [row.text, row.mode])).toEqual([
          ["steer", "steer"],
          ["followUp", "followUp"],
          ["plain", "followUp"],
        ]);
      } finally {
        busy.release(); // a failed assertion must not strand the held run
      }
    });

    it("escapes controls, keeps marker-like text as data, and bounds each preview", async () => {
      await start();
      const busy = await busyAttach();
      const { client } = busy;
      try {
        const hostile = "\u0000bell\u0007 esc\u001b[31m del\u007f c1\u0085";
        const marker = '{"type":"queue","revision":99}';
        const long = "a".repeat(1100);
        await queueInput(hostile);
        await queueInput(marker);
        // A mixed content list: the text block's own text, then the visible placeholder.
        await test.root.submit(
          {
            type: "input",
            content: [
              { type: "text", text: "see" },
              { type: "image", data: "AAAA", mimeType: "image/png" },
            ],
            whenBusy: "followUp",
          },
          context,
        );
        await queueInput(long);
        const frame = await queueAwaiting(client, (candidate) => candidate.rows.length === 4);
        const [controls, envelope, mixed, truncated] = frame.rows;

        // Every C0/C1 control and DEL is visible text, never a byte that reaches a terminal.
        expect(controls?.text).toBe("\\u0000bell\\u0007 esc\\u001B[31m del\\u007F c1\\u0085");
        expect(controls?.textTruncated).toBe(false);
        // Marker-like text is text: the projection never parses a message.
        expect(envelope?.text).toBe(marker);
        expect(mixed?.text).toBe("see\\u000A[non-text block]");
        expect(truncated?.text).toBe("a".repeat(QUEUE_PREVIEW_CHARS));
        expect(truncated?.textTruncated).toBe(true);
      } finally {
        busy.release();
      }
    });

    it("sends one empty queue for a fresh conversation, and no repeat while it is unchanged", async () => {
      await start();
      const { client } = await negotiatedAttach();
      await queueAwaiting(client, (frame) => frame.state === "ok" && frame.rows.length === 0);

      // A whole run commits many view revisions; none of them changes the empty queue.
      test.faux.setResponses([answer]);
      const input = { content: "hi", mode: "followUp" } as const;
      client.send({ type: "input", ...input, requestId: requestIdFor(input) });
      await client.next(isType("run_end"));
      await vi.waitFor(() => {
        expect(test.faux.state.callCount).toBe(1);
      });
      expect(queueFrames(client)).toHaveLength(1);
    });

    it("withholds every queue frame from an unnegotiated connection", async () => {
      await start();
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => answer),
      ]);
      try {
        const client = await attach();
        client.send({ type: "input", content: "alpha" });
        await entered.promise;
        await queueInput("queued for a peer that did not ask");
        // The inbox did change: a granted peer would have been sent a frame for it.
        await vi.waitFor(async () => {
          const inspection = await test.harness.inspect(context);
          expect(
            inspection.submissions.filter((record) => record.status === "queued"),
          ).toHaveLength(1);
        });
        expect(queueFrames(client)).toEqual([]);
      } finally {
        release.resolve(undefined);
      }
    });

    it("reports the queue unavailable when the view cannot be acquired", async () => {
      test = await openTestHarness([]);
      await serveSeam(
        wrapping((conversation) =>
          viewing(conversation, () => Promise.reject(new Error("view watch failed"))),
        ),
      );
      // Binding does not fail with the view: the attach is the conversation's, not the queue's.
      const { attached, client } = await negotiatedAttach();
      expect(attached.conversation).toBe(test.root.id);
      const frame = await queueAwaiting(client, (candidate) => candidate.state === "unavailable");
      expect(frame.rows).toEqual([]);
      // One frame states the failure: nothing is read, so nothing more is written.
      expect(queueFrames(client)).toHaveLength(1);
    });

    it.each<[string, JsonObject]>([
      ["items that is not an array", { items: "not a list" }],
      ["items that is null", { items: null }],
      ["an item that is not a record", { items: [42] }],
      ["an item with a mode that is no delivery mode", { items: [{ id: 1, mode: "reject" }] }],
      ["an item with no positive id", { items: [{ id: 0, mode: "steer", content: "x" }] }],
      ["an item whose content is no text", { items: [{ id: 1, mode: "steer", content: 7 }] }],
    ])("reports the queue unavailable for %s", async (_name, inbox) => {
      test = await openTestHarness([]);
      const value = withInbox(await realView(), inbox);
      await serveSeam(
        wrapping((conversation) => viewing(conversation, () => Promise.resolve(fakeWatch(value)))),
      );
      const { client } = await negotiatedAttach();
      const frame = await queueAwaiting(client, (candidate) => candidate.state === "unavailable");
      // A queue this daemon cannot read is not a queue it can prove empty.
      expect(frame).toMatchObject({ type: "queue", state: "unavailable", rows: [] });
    });

    it("drops trailing rows to keep the encoded frame within its bound", async () => {
      test = await openTestHarness([]);
      // 50 rows of 1024 four-byte code points cannot fit in one frame: the daemon must bound it.
      const items = Array.from({ length: QUEUE_ROWS }, (_unused, index) => ({
        id: index + 1,
        mode: "followUp",
        content: "\u{1f600}".repeat(QUEUE_PREVIEW_CHARS),
      }));
      const value = withInbox(await realView(), { items });
      await serveSeam(
        wrapping((conversation) => viewing(conversation, () => Promise.resolve(fakeWatch(value)))),
      );

      const client = await lineClient<unknown>(socketPath, (received) => received);
      clients.push(client);
      client.send(V1_ATTACH);
      await client.next(isQueueFrame);
      const [frame] = queueFrames(client);
      if (frame === undefined) {
        throw new Error("no queue frame");
      }

      expect(Buffer.byteLength(JSON.stringify(frame), "utf8")).toBeLessThanOrEqual(
        QUEUE_FRAME_BYTES,
      );
      // Below the row limit, and the rows that stayed are the first ones in submission order.
      expect(frame.rows.length).toBeLessThan(QUEUE_ROWS);
      expect(frame.truncated).toBe(true);
      expect(frame.rows.map((row) => row.submission)).toEqual(
        frame.rows.map((_row, index) => index + 1),
      );
    });

    it("stops the view when the socket closes", async () => {
      test = await openTestHarness([]);
      let stops = 0;
      await serveSeam(
        wrapping((conversation) =>
          viewing(conversation, () =>
            conversation.watch(context).then(
              (handle): WatchHandle<ConversationView> => ({
                value: handle.value,
                start: (listener): void => {
                  handle.start(listener);
                },
                stop: (): Promise<WatchEnd> => {
                  stops += 1;
                  return handle.stop();
                },
                closed: handle.closed,
              }),
            ),
          ),
        ),
      );
      const { client } = await negotiatedAttach();
      const serverSocket = await accepted.next(() => true);
      // The initial view is what proves the watch was acquired and started.
      await queueAwaiting(client, () => true);
      expect(stops).toBe(0);

      await departReceipt(client, serverSocket);
      await vi.waitFor(() => {
        expect(stops).toBe(1);
      });
    });

    it("stops a view that arrives after the socket closed, and writes nothing", async () => {
      test = await openTestHarness([]);
      const late = Promise.withResolvers<WatchHandle<ConversationView>>();
      let stops = 0;
      await serveSeam(wrapping((conversation) => viewing(conversation, () => late.promise)));
      const { client } = await negotiatedAttach();
      const serverSocket = await accepted.next(() => true);
      await departReceipt(client, serverSocket);
      expect(queueFrames(client)).toEqual([]);

      late.resolve(
        fakeWatch(await realView(), () => {
          stops += 1;
        }),
      );
      await vi.waitFor(() => {
        expect(stops).toBe(1);
      });
    });

    // --- settlement (design sec-compatibility): the durable record is the only outcome, and
    // a queue row's disappearance only triggers a read of it.

    it("reports a queued input withdrawn before placement, from its record", async () => {
      await start();
      const busy = await busyAttach();
      const { client } = busy;
      const input = { content: "withdraw me", mode: "followUp" } as const;
      const requestId = requestIdFor(input);
      try {
        client.send({ type: "input", ...input, requestId });
        // The row is queued first: the settlement that follows is not the row's inference.
        const frame = await queueAwaiting(client, (candidate) =>
          candidate.rows.some((row) => row.text === "withdraw me"),
        );
        const submission = frame.rows.find((row) => row.text === "withdraw me")?.submission;
        expect(submission).toBeDefined();

        client.send({ type: "abort" });
        const settlement = await settlementAwaiting(
          client,
          (candidate) => candidate.requestId === requestId,
        );
        expect(settlement.status).toBe("unanswered-before-placement");
        expect(settlement.submission).toBe(submission);
        expect(settlement.entry).toBeUndefined();
        // A bounded, escaped reason: the record's own, not a row's.
        expect(settlement.reason).toBe("aborted");
        expect(Buffer.byteLength(settlement.reason ?? "", "utf8")).toBeLessThanOrEqual(
          SETTLEMENT_REASON_BYTES,
        );
        // The row left the queue too, and only the record above stated what became of it.
        await queueAwaiting(
          client,
          (candidate) => !candidate.rows.some((row) => row.submission === submission),
        );
      } finally {
        busy.release();
      }
    });

    it("reports a placed input that ends unanswered with the entry its record holds", async () => {
      test = await openTestHarness([]);
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const aborting = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => answer),
      ]);
      // A receipt that the abort reached the conversation: it holds until the run unwinds.
      await serveSeam(
        wrapping(
          (conversation) =>
            new Proxy(conversation, {
              get(target, key): unknown {
                if (key === "abort") {
                  return (...args: Parameters<Conversation["abort"]>) => {
                    aborting.resolve(undefined);
                    return target.abort(...args);
                  };
                }
                const member: unknown = Reflect.get(target, key);
                return typeof member === "function" ? member.bind(target) : member;
              },
            }),
        ),
      );
      const { client } = await negotiatedAttach();
      const alpha = { content: "alpha", mode: "followUp" } as const;
      const requestId = requestIdFor(alpha);
      try {
        client.send({ type: "input", ...alpha, requestId });
        await entered.promise; // alpha is placed and its run is held
        client.send({ type: "abort" });
        await aborting.promise;
        release.resolve(undefined); // the held turn unwinds as an aborted input

        const settlement = await settlementAwaiting(
          client,
          (candidate) =>
            candidate.requestId === requestId && candidate.status === "unanswered-after-placement",
        );
        // The entry the record kept is what tells this from a withdrawal before placement.
        expect(settlement.entry).toBeDefined();
        expect(settlement.submission).toBe((await submissionOf(requestId))?.id);
        expect(settlement.reason).toBe("aborted");
      } finally {
        release.resolve(undefined);
      }
    });

    it("follows a queued input to done once the conversation reaches it", async () => {
      await start();
      const busy = await busyAttach();
      const { client } = busy;
      const input = { content: "later", mode: "followUp" } as const;
      const requestId = requestIdFor(input);
      client.send({ type: "input", ...input, requestId });
      await queueAwaiting(client, (candidate) =>
        candidate.rows.some((row) => row.text === "later"),
      );
      busy.release();

      const settlement = await settlementAwaiting(
        client,
        (candidate) => candidate.requestId === requestId && candidate.status === "done",
      );
      const record = await submissionOf(requestId);
      expect(record?.status).toBe("done");
      expect(settlement.submission).toBe(record?.id);
      expect(settlement.entry).toBe(record?.entry);
    });

    it("reconciles a reconnected attachment by request id, and answers unknown otherwise", async () => {
      await start();
      const busy = await busyAttach();
      const requestId = requestIdFor({ content: "alpha", mode: "followUp" });
      try {
        const record = await submissionOf(requestId);
        // A second connection reconciles the same request from the durable record itself.
        const second = await negotiatedAttach();
        second.client.send({
          type: "submission",
          requestId,
          ...(record === undefined ? {} : { submission: record.id }),
        });
        const settlement = await settlementAwaiting(
          second.client,
          (candidate) => candidate.requestId === requestId,
        );
        expect(settlement.status).toBe(record?.status);
        expect(settlement.submission).toBe(record?.id);
        expect(settlement.conversation).toBe(test.root.id);

        // A request no record names is unknown, never evidence of non-admission.
        second.client.send({ type: "submission", requestId: "no-such-request" });
        const unknown = await settlementAwaiting(
          second.client,
          (candidate) => candidate.requestId === "no-such-request",
        );
        expect(unknown).toMatchObject({ status: "unknown", profile: "host" });
        expect(unknown.submission).toBeUndefined();
        expect(unknown.reason).toBe("no durable record names this request");
      } finally {
        busy.release();
      }
    });

    it("refuses reconciliation and writes no settlement on an unnegotiated connection", async () => {
      await start();
      test.faux.setResponses([answer]);
      const client = await attach();
      client.send({ type: "input", content: "legacy", requestId: "legacy:1" });
      await client.next(isType("run_end"));
      client.send({ type: "submission", requestId: "legacy:1" });
      const error = await client.next(isType("error"));
      expect(error.message).toContain("grant");
      expect(settlements(client)).toEqual([]);
    });

    it("bounds a long reason to the reason and frame bounds, and says it was cut", async () => {
      test = await openTestHarness([]);
      const long = `aborted: \u0007 ${"x".repeat(SETTLEMENT_REASON_BYTES * 4)}`;
      await serveSeam(
        wrapping((conversation) =>
          faking(conversation, () => {
            const id = submissionIdOf(1);
            const settled = unansweredSettled(id, long);
            return Promise.resolve(fabricated(id, [queuedRecord(id), settled], settled));
          }),
        ),
      );
      const { client } = await negotiatedAttach();
      const input = { content: "long reason", mode: "followUp" } as const;
      const requestId = requestIdFor(input);
      client.send({ type: "input", ...input, requestId });

      const settlement = await settlementAwaiting(
        client,
        (candidate) => candidate.requestId === requestId,
      );
      expect(settlement.status).toBe("unanswered-before-placement");
      expect(settlement.reasonTruncated).toBe(true);
      expect(Buffer.byteLength(settlement.reason ?? "", "utf8")).toBeLessThanOrEqual(
        SETTLEMENT_REASON_BYTES,
      );
      // The escaped reason carries no control byte, and the whole frame stays bounded.
      expect(settlement.reason ?? "").toContain("\\u0007");
      expect(Buffer.byteLength(JSON.stringify(settlement), "utf8")).toBeLessThanOrEqual(
        SETTLEMENT_FRAME_BYTES,
      );
    });

    it("answers unknown when a queue row disappears while the record still reads queued", async () => {
      test = await openTestHarness([]);
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      test.faux.setResponses([
        heldTurn(() => {
          entered.resolve(undefined);
        }, release.promise),
        ...Array.from({ length: 4 }, () => answer),
      ]);
      // The staged record never leaves `queued`: this exercises the daemon's race handling,
      // not the harness's, so the row's disappearance is all the evidence there is.
      await serveSeam(
        wrapping((conversation) =>
          faking(conversation, () => {
            const id = submissionIdOf(1);
            return Promise.resolve(fabricated(id, [queuedRecord(id)], undefined));
          }),
        ),
      );
      try {
        const { client } = await negotiatedAttach();
        void test.root.submit({ type: "input", content: "alpha" }, context);
        await entered.promise; // the root conversation is busy, so its inbox can change
        const input = { content: "raced", mode: "followUp" } as const;
        const requestId = requestIdFor(input);
        client.send({ type: "input", ...input, requestId });
        // The admission proves the submission is followed before the queue moves again.
        await client.next((value) => value.type === "admission" && value.requestId === requestId);
        // A row the fabricated submission never had: its absence is the race, not an outcome.
        await queueInput("another input");

        const settlement = await settlementAwaiting(
          client,
          (candidate) => candidate.requestId === requestId,
        );
        expect(settlement.status).toBe("unknown");
        expect(settlement.reason).toContain("disappeared");
      } finally {
        release.resolve(undefined);
      }
    });

    it("surfaces the tracking bound instead of dropping a submission silently", async () => {
      test = await openTestHarness([]);
      let submissions = 0;
      await serveSeam(
        wrapping((conversation) =>
          faking(conversation, () => {
            submissions += 1;
            const id = submissionIdOf(submissions);
            return Promise.resolve(fabricated(id, [queuedRecord(id)], undefined));
          }),
        ),
      );
      const { client } = await negotiatedAttach();
      const requestIds = Array.from({ length: MAX_TRACKED_SETTLEMENTS + 1 }, (_unused, index) => {
        const input = { content: `input ${String(index)}`, mode: "followUp" } as const;
        const requestId = requestIdFor(input);
        client.send({ type: "input", ...input, requestId });
        return requestId;
      });
      const beyond = requestIds.at(-1);

      const settlement = await settlementAwaiting(
        client,
        (candidate) => candidate.requestId === beyond,
      );
      // The record's actual status, and a reason that names the bound it hit.
      expect(settlement.status).toBe("queued");
      expect(settlement.submission).toBe(MAX_TRACKED_SETTLEMENTS + 1);
      expect(settlement.reason).toContain(String(MAX_TRACKED_SETTLEMENTS));
    });
  });

  describe("attached()", () => {
    it("attached(): a listing connection binds nothing and does not count", async () => {
      await start();
      await wireList();
      expect(daemon.attached()).toEqual([]);
    });

    it("attached(): root counts once bound", async () => {
      await start();
      expect(daemon.attached()).toEqual([]);
      const passive = await lineClient(socketPath, toPrintable);
      clients.push(passive);
      // A connection that never sent a line is never bound, so it counts for nothing.
      expect(daemon.attached()).toEqual([]);
      await attach();
      expect(daemon.attached()).toEqual([test.root.id]);
    });

    it("attached(): two clients on one conversation count once", async () => {
      await start();
      await attach();
      await attach();
      expect(daemon.attached()).toEqual([test.root.id]);
    });

    it("attached(): a closed connection drops out", async () => {
      await start();
      const client = await attach();
      expect(daemon.attached()).toEqual([test.root.id]);
      client.close();
      await vi.waitFor(() => {
        expect(daemon.attached()).toEqual([]);
      });
    });
  });
});
