// SL-012 PHASE-04: the mail_propose tool and withheld tracking (design sec-2,
// DEC-108, DEC-117), driven through its `execute` over a fake MailSource and an
// in-memory PlanStore. VT-1 each refusal stores nothing and repeats no agent
// value; VT-2 a valid call writes one plan from the store's reads; VT-3 withheld
// mail shown in a conversation lands on that conversation's none line.
//
// Every value the agent supplies starts with "Sentinel" and nothing malebolge or
// the fake store produces does, so a result that contains it repeated an agent value.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { type Plan, type PlanLine, SHOWN_WITHHELD_MAX } from "../../src/mail/plans.ts";
import { MailSourceError, type ReadData, type Unclassified } from "../../src/mail/source.ts";
import { MAIL_ERROR_PREFIX, type MailDeps, mailTools } from "../../src/mail/tools.ts";
import {
  classifyAll,
  type FakeReplies,
  type FakeMailSource,
  fakeMailDeps,
  fakeMailSource,
  inStoreThreadItem,
  memoryPlanStore,
  readOf,
  type RecordedCall,
  summaryOf,
} from "./mail-fixtures.ts";
import { basicMailboxes, planMessageOf } from "./plan-fixtures.ts";

// ------------------------------------------------------------------ driving

const NOW = Date.parse("2026-10-30T14:05:12.345Z");
const CREATED_AT = "2026-10-30T14:05:12.345Z";
const STAMP = "20261030T140512345Z";
const CONVERSATION = "ConvA";
const OTHER_CONVERSATION = "ConvB";

/** Any text that repeats an agent value. */
const AGENT_VALUE = /sentinel/i;

type ToolName =
  | "mail_new"
  | "mail_read"
  | "mail_thread"
  | "mail_list"
  | "mail_report"
  | "mail_propose";

interface Outcome {
  readonly text: string;
  readonly isError: boolean;
}

/** A stub api naming `conversation`: the fields a mail tool reads. */
function apiFor(conversation: string): ToolExecutionApi {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- a stub of the fields a mail tool could read
  return { env: undefined, conversationId: conversation } as unknown as ToolExecutionApi;
}

/** The agent's value for a tag; the fake store's ids for the same mail carry no "Sentinel". */
const sid = (tag: string): string => `Sentinel${tag}`;

const ALICE = { name: "Alice Example", email: "alice@example.com" };
const RECEIVED = "2026-10-28T09:12:00Z";

/**
 * The store's mail for `tag`: id `Sentinel<tag>` (the agent names it so), a usable
 * Message-ID `<tag>@example.com` in the inbox. Overrides replace any field.
 */
function mailOf(tag: string, over: Partial<ReadData> = {}): ReadData {
  return readOf({
    id: sid(tag),
    message_id: [`${tag.toLowerCase()}@example.com`],
    mailbox_ids: ["mbx-inbox"],
    received_at: RECEIVED,
    subject: "Weekly report",
    from: [ALICE],
    cursor: `1793120280000:${sid(tag)}`,
    ...over,
  });
}

/**
 * Replies for a store holding `shown` (classified benign) and `withheld`
 * (unavailable, so withheld) mail, and the basic mailbox tree.
 */
function repliesFor(
  shown: readonly ReadData[],
  withheld: readonly ReadData[] = [],
  extra: FakeReplies = {},
): FakeReplies {
  const unavailable: Record<string, Unclassified> = Object.fromEntries(
    withheld.map(({ id }) => [id, "unavailable"]),
  );
  return {
    mailboxes: { items: basicMailboxes() },
    readById: Object.fromEntries([...shown, ...withheld].map((read) => [read.id, read])),
    classify: { ...classifyAll(shown), ...unavailable },
    ...extra,
  };
}

/** A mail_list reply showing `reads` as summaries. */
const listOf = (reads: readonly ReadData[]): FakeReplies => ({
  list: { limit: 20, offset: 0, items: reads.map((read) => summaryOf({ id: read.id })) },
});

/** One mail tool set over `replies`, and everything a test asserts on. */
interface World {
  readonly source: FakeMailSource;
  readonly deps: MailDeps;
  /** The journal lines the tools logged. */
  readonly journal: string[];
  /** The plans the store was given. */
  readonly written: Plan[];
  call(name: ToolName, args: Record<string, unknown>, conversation?: string): Promise<Outcome>;
  propose(args: Record<string, unknown>, conversation?: string): Promise<Outcome>;
  /** The port verbs called after the first `mark` calls. */
  verbsAfter(mark: number): RecordedCall["verb"][];
}

function world(replies: FakeReplies, overrides: Partial<MailDeps> = {}): World {
  const source = fakeMailSource(replies);
  const store = memoryPlanStore();
  const journal: string[] = [];
  const deps = fakeMailDeps({
    source,
    plans: store,
    now: () => NOW,
    log: (line) => journal.push(line),
    ...overrides,
  });
  const tools = mailTools(deps);
  const call = async (
    name: ToolName,
    args: Record<string, unknown>,
    conversation = CONVERSATION,
  ): Promise<Outcome> => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      throw new Error(`no tool ${name}`);
    }
    const result = await tool.execute(args, apiFor(conversation), BACKGROUND_CONTEXT);
    const [first, ...rest] = result.output ?? [];
    if (first?.type !== "text" || rest.length > 0) {
      throw new Error("expected exactly one text output");
    }
    return { text: first.text, isError: result.isError === true };
  };
  return {
    source,
    deps,
    journal,
    written: store.written,
    call,
    propose: (args, conversation) => call("mail_propose", args, conversation),
    verbsAfter: (mark) => source.calls.slice(mark).map(({ verb }) => verb),
  };
}

/** The one plan a world wrote. */
function onlyPlan(w: World): Plan {
  expect(w.written).toHaveLength(1);
  const [plan] = w.written;
  if (plan === undefined) {
    throw new Error("no plan written");
  }
  return plan;
}

/** One agent line as the model would send it. */
function lineOf(
  ids: readonly string[],
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ids, action: "mark_read", rationale: sid("Rationale"), ...over };
}

/** The message ids on `line`, in order. */
const idsOn = (line: PlanLine | undefined): string[] =>
  (line?.messages ?? []).map((message) => message.id);

// ================================================== VT-1: refusals store nothing

describe("VT-1 mail_propose refuses each input class and stores nothing (no such mailbox, no usable Message-ID, nothing to propose)", () => {
  const LINES = "mail_propose: lines must be an array of at most 20 lines";
  const IDS = "mail_propose: line 1: ids must be 1 or more mail ids";
  const MAILBOX = "mail_propose: line 1: mailbox is required for move and allowed only for move";
  const RATIONALE =
    "mail_propose: line 1: rationale must be one line of 1 to 280 bytes of plain text";
  const NO_MID = "mail_propose: line 1: a message has no usable Message-ID";

  const A = mailOf("A");
  const B = mailOf("B");

  interface Refusal {
    readonly name: string;
    readonly args: Record<string, unknown>;
    readonly message: string;
    readonly replies?: FakeReplies;
    /** The port verbs the call may make, in order; none by default. */
    readonly verbs?: RecordedCall["verb"][];
    /** Runs first, in the conversation, so the call sees what it showed. */
    readonly before?: (w: World) => Promise<unknown>;
  }

  const BAD_MESSAGE_IDS: [string, string[]][] = [
    ["no Message-ID", []],
    ["two Message-IDs", ["a@example.com", "b@example.com"]],
    ["an unusable Message-ID", ["<a@example.com>"]],
  ];

  const sameMid = { message_id: ["dup@example.com"] };
  const W = mailOf("W", sameMid);

  const SHAPE: Refusal[] = [
    { name: "lines is not an array", args: { lines: sid("Lines") }, message: LINES },
    { name: "lines is missing", args: {}, message: LINES },
    {
      name: "more than 20 lines",
      args: { lines: Array.from({ length: 21 }, (_, n) => lineOf([sid(`L${String(n)}`)])) },
      message: LINES,
    },
    { name: "an empty ids", args: { lines: [lineOf([])] }, message: IDS },
    {
      name: "an unknown action (line 2)",
      args: { lines: [lineOf([sid("A")]), lineOf([sid("B")], { action: sid("Action") })] },
      message:
        "mail_propose: line 2: action must be one of archive, move, mark_read, mark_unread, flag, unflag, delete",
    },
    {
      name: "mailbox missing for move",
      args: { lines: [lineOf([sid("A")], { action: "move" })] },
      message: MAILBOX,
    },
    {
      name: "mailbox present for another action",
      args: { lines: [lineOf([sid("A")], { action: "archive", mailbox: sid("Box") })] },
      message: MAILBOX,
    },
    {
      name: "an empty rationale",
      args: { lines: [lineOf([sid("A")], { rationale: "" })] },
      message: RATIONALE,
    },
    {
      name: "a rationale over 280 bytes",
      args: { lines: [lineOf([sid("A")], { rationale: sid("x".repeat(273)) })] },
      message: RATIONALE,
    },
    {
      name: "a rationale with a newline",
      args: { lines: [lineOf([sid("A")], { rationale: `${sid("One")}\n${sid("Two")}` })] },
      message: RATIONALE,
    },
    {
      name: "a rationale with a bidi override (U+202E)",
      args: { lines: [lineOf([sid("A")], { rationale: `${sid("One")}‮${sid("Two")}` })] },
      message: RATIONALE,
    },
    {
      name: "more than 100 messages",
      args: {
        lines: Array.from({ length: 6 }, (_, line) =>
          lineOf(Array.from({ length: 17 }, (_, n) => sid(`M${String(line)}x${String(n)}`))),
        ),
      },
      message: "mail_propose: at most 100 messages per plan",
    },
    {
      name: "an id on two lines",
      args: { lines: [lineOf([sid("A")]), lineOf([sid("A")])] },
      message: "mail_propose: line 2: a message is already on line 1",
    },
    {
      name: "an id twice on one line",
      args: { lines: [lineOf([sid("A"), sid("A")])] },
      message: "mail_propose: line 1: a message is already on line 1",
    },
  ];

  const RESOLUTION: Refusal[] = [
    {
      name: "an unknown mailbox",
      args: { lines: [lineOf([sid("A")], { action: "move", mailbox: sid("Box") })] },
      message: "mail_propose: line 1: no such mailbox",
      replies: repliesFor([A]),
      verbs: ["mailboxes"],
    },
    {
      name: "no archive role (line 2)",
      args: { lines: [lineOf([sid("B")]), lineOf([sid("A")], { action: "archive" })] },
      message: "mail_propose: line 2: no archive or trash role",
      replies: repliesFor([A, B], [], {
        mailboxes: { items: basicMailboxes().filter(({ role }) => role !== "archive") },
      }),
      verbs: ["mailboxes"],
    },
    {
      name: "no trash role",
      args: { lines: [lineOf([sid("A")], { action: "delete" })] },
      message: "mail_propose: line 1: no archive or trash role",
      replies: repliesFor([A], [], {
        mailboxes: { items: basicMailboxes().filter(({ role }) => role !== "trash") },
      }),
      verbs: ["mailboxes"],
    },
    {
      name: "an id screwtape does not know (line 2): the source's own words",
      args: { lines: [lineOf([sid("A")]), lineOf([sid("B")])] },
      message: "mail_propose: line 2: message not found",
      replies: repliesFor([A], [], {
        readById: { [sid("A")]: A, [sid("B")]: new MailSourceError("failed", "message not found") },
      }),
      verbs: ["mailboxes", "read", "read"],
    },
    ...BAD_MESSAGE_IDS.map(
      ([name, message_id]): Refusal => ({
        name: `a message with ${name}: later ids are not read`,
        args: { lines: [lineOf([sid("A")]), lineOf([sid("B")])] },
        message: NO_MID,
        replies: repliesFor([mailOf("A", { message_id }), B]),
        verbs: ["mailboxes", "read"],
      }),
    ),
    {
      name: "two messages on agent lines sharing a Message-ID",
      args: { lines: [lineOf([sid("A")]), lineOf([sid("B")])] },
      message: "mail_propose: line 2: a message shares its Message-ID with one on line 1",
      replies: repliesFor([mailOf("A", sameMid), mailOf("B", sameMid)]),
      verbs: ["mailboxes", "read", "read"],
    },
    {
      name: "two messages on one agent line sharing a Message-ID",
      args: { lines: [lineOf([sid("A"), sid("B")])] },
      message: "mail_propose: line 1: a message shares its Message-ID with one on line 1",
      replies: repliesFor([mailOf("A", sameMid), mailOf("B", sameMid)]),
      verbs: ["mailboxes", "read", "read"],
    },
    {
      name: "an agent line and the withheld line sharing a Message-ID",
      args: { lines: [lineOf([sid("A")])] },
      message: "mail_propose: line 2: a message shares its Message-ID with one on line 1",
      replies: { ...repliesFor([mailOf("A", sameMid)], [W]), ...listOf([W]) },
      before: (w) => w.call("mail_list", {}),
      verbs: ["mailboxes", "read", "read"],
    },
    {
      name: "nothing to propose: after the mailboxes call, before any classify",
      args: { lines: [] },
      message: "mail_propose: nothing to propose",
      replies: repliesFor([]),
      verbs: ["mailboxes"],
    },
  ];

  it.each([...SHAPE, ...RESOLUTION])("$name", async (refusal) => {
    const w = world(refusal.replies ?? {});
    await refusal.before?.(w);
    const mark = w.source.calls.length;
    const out = await w.propose(refusal.args);
    expect(out).toEqual({ text: MAIL_ERROR_PREFIX + refusal.message, isError: true });
    expect(out.text).not.toMatch(AGENT_VALUE);
    expect(w.written).toEqual([]);
    expect(w.journal).toEqual([]);
    expect(w.verbsAfter(mark)).toEqual(refusal.verbs ?? []);
  });

  it("a rationale of exactly 280 bytes is not refused (boundary control)", async () => {
    const w = world(repliesFor([A]));
    const rationale = sid("x".repeat(272));
    expect(Buffer.byteLength(rationale, "utf8")).toBe(280);
    const out = await w.propose({ lines: [lineOf([sid("A")], { rationale })] });
    expect(out.isError).toBe(false);
    expect(w.written).toHaveLength(1);
  });

  it("two withheld messages sharing a Message-ID are not a refusal: both are kept on the none line", async () => {
    const [W1, W2] = [mailOf("W1", sameMid), mailOf("W2", sameMid)];
    const w = world({ ...repliesFor([A], [W1, W2]), ...listOf([W1, W2]) });
    await w.call("mail_list", {});
    const out = await w.propose({ lines: [lineOf([sid("A")])] });
    expect(out.isError).toBe(false);
    const plan = onlyPlan(w);
    expect(idsOn(plan.lines.at(-1))).toEqual([W1.id, W2.id]);
  });

  describe("configuration and mail preconditions", () => {
    it("MALEBOLGE_MAIL_PLANS is not set: refused before the arguments are read, no port call", async () => {
      const w = world({}, { plans: undefined });
      const out = await w.propose({ lines: sid("NotAnArray") });
      expect(out).toEqual({
        text: `${MAIL_ERROR_PREFIX}mail_propose refused: MALEBOLGE_MAIL_PLANS is not set`,
        isError: true,
      });
      expect(out.text).not.toMatch(AGENT_VALUE);
      expect(w.source.calls).toEqual([]);
      expect(w.journal).toEqual([]);
    });

    it("the mail precondition refuses first, even with the plans directory unset", async () => {
      const w = world({}, { refusal: "mail is off for this test", plans: undefined });
      const out = await w.propose({ lines: [lineOf([sid("A")])] });
      expect(out).toEqual({ text: `${MAIL_ERROR_PREFIX}mail is off for this test`, isError: true });
      expect(w.source.calls).toEqual([]);
      expect(w.written).toEqual([]);
    });
  });
});

// ================================================== VT-2: a valid call

describe("VT-2 mail_propose writes one plan from the store's reads; replay unsafe", () => {
  const M1 = mailOf("M1", { is_seen: true });
  const M2 = mailOf("M2", {
    mailbox_ids: ["mbx-inbox", "mbx-family"],
    is_flagged: true,
    from: [],
    subject: null,
  });
  const M3 = mailOf("M3", { from: [{ name: null, email: "news@example.org" }] });
  const M4 = mailOf("M4");
  const HELD = mailOf("Held", { from: [{ name: "Prize Desk", email: "win@example.net" }] });

  // Extra fields on a line are the agent's attempt to supply what only the store knows.
  const FORGED = { subject: sid("Forged"), message_id: "forged@example.com", seen: true };
  const LINES = [
    lineOf([M1.id, M2.id], { action: "archive", rationale: sid("Why1"), ...FORGED }),
    lineOf([M3.id], { action: "move", mailbox: "mbx-fy15", rationale: sid("Why2") }),
    lineOf([HELD.id], { action: "delete", rationale: sid("Why3") }),
    lineOf([M4.id], { action: "flag", rationale: sid("Why4") }),
  ];
  const PLAN_ID = `${CONVERSATION}-${STAMP}`;
  const replies = (): FakeReplies => repliesFor([M1, M2, M3, M4], [HELD]);

  it("the plan's identities, targets, snapshots and pre-state come from the store and the listing, not the arguments", async () => {
    const w = world(replies());
    await w.propose({ lines: LINES });
    const expected: Plan = {
      format: "malebolge-mail-plan",
      version: 1,
      id: PLAN_ID,
      conversation: CONVERSATION,
      created_at: CREATED_AT,
      withheld_missing: 0,
      withheld_overflow: 0,
      lines: [
        {
          line: 1,
          action: "archive",
          target: { mailbox_id: "mbx-arch", imap_path: "Archive" },
          rationale: sid("Why1"),
          messages: [
            planMessageOf({ id: M1.id, message_id: "m1@example.com", seen: true }),
            planMessageOf({
              id: M2.id,
              message_id: "m2@example.com",
              mailboxes: ["INBOX", "INBOX/family"],
              flagged: true,
              from: null,
              subject: null,
            }),
          ],
        },
        {
          line: 2,
          action: "move",
          target: { mailbox_id: "mbx-fy15", imap_path: "deduction/fy15" },
          rationale: sid("Why2"),
          messages: [
            planMessageOf({
              id: M3.id,
              message_id: "m3@example.com",
              from: { name: null, email: "news@example.org" },
            }),
          ],
        },
        {
          line: 3,
          action: "delete",
          target: { mailbox_id: "mbx-trash", imap_path: "Trash" },
          rationale: sid("Why3"),
          messages: [
            planMessageOf({
              id: HELD.id,
              message_id: "held@example.com",
              withheld: { reason: "unclassified", detail: "unavailable" },
              from: { name: "Prize Desk", email: "win@example.net" },
            }),
          ],
        },
        {
          line: 4,
          action: "flag",
          target: null,
          rationale: sid("Why4"),
          messages: [planMessageOf({ id: M4.id, message_id: "m4@example.com" })],
        },
      ],
    };
    expect(onlyPlan(w)).toEqual(expected);
  });

  it("the result and the journal line name counts and the plan id, and hold no agent value", async () => {
    const w = world(replies());
    const out = await w.propose({ lines: LINES });
    expect(out).toEqual({
      text: `plan ${PLAN_ID}: 4 lines, 5 messages, 1 withheld`,
      isError: false,
    });
    expect(w.journal).toEqual([
      `mail_propose conversation=${CONVERSATION} plan=${PLAN_ID} lines=4 messages=5 withheld=1`,
    ]);
    // The sentinels did reach the plan, so their absence below is not vacuous.
    expect(JSON.stringify(onlyPlan(w))).toMatch(AGENT_VALUE);
    expect(out.text).not.toMatch(AGENT_VALUE);
    expect(w.journal.join("\n")).not.toMatch(AGENT_VALUE);
  });

  it("reads each agent id once with maxBytes 0, in line order; one mailboxes and one classify call", async () => {
    const w = world(replies());
    await w.propose({ lines: LINES });
    const { calls } = w.source;
    expect(calls.map(({ verb }) => verb)).toEqual([
      "mailboxes",
      "read",
      "read",
      "read",
      "read",
      "read",
      "classify",
    ]);
    const reads = calls.filter(({ verb }) => verb === "read").map(({ query }) => query);
    expect(reads).toEqual([M1, M2, M3, HELD, M4].map(({ id }) => ({ id, maxBytes: 0 })));
    const classify = calls.filter(({ verb }) => verb === "classify").map(({ query }) => query);
    // Every plan message, once, in plan order.
    expect(classify).toEqual([{ ids: [M1, M2, M3, HELD, M4].map(({ id }) => id) }]);
  });

  it("a message that was reported is withheld on its agent line", async () => {
    const w = world(repliesFor([M1]));
    w.deps.reported.set(M1.id, "phishing");
    await w.propose({ lines: [lineOf([M1.id])] });
    const [message] = onlyPlan(w).lines[0]?.messages ?? [];
    expect(message?.withheld).toEqual({ reason: "reported", detail: "phishing" });
  });

  it("a store write that fails is an error result with the store's words, and no journal line", async () => {
    const failure = new MailSourceError("failed", "plan store: EACCES");
    const w = world(replies(), { plans: memoryPlanStore(failure) });
    const out = await w.propose({ lines: LINES });
    expect(out).toEqual({ text: `${MAIL_ERROR_PREFIX}plan store: EACCES`, isError: true });
    expect(w.journal).toEqual([]);
  });

  it('mail_propose is replay: "unsafe"', () => {
    const tool = mailTools(fakeMailDeps()).find(({ name }) => name === "mail_propose");
    expect(tool?.replay).toBe("unsafe");
  });
});

// ================================================== VT-3: withheld mail

describe("VT-3 withheld mail shown in a conversation is added to its plan (shownWithheld, withheld_missing, withheld_overflow)", () => {
  const A = mailOf("A");
  const W = mailOf("W");
  const agentLine = lineOf([A.id]);
  const noneLine = (plan: Plan): PlanLine | undefined => plan.lines.at(-1);

  it("shown by mail_list in A: on the none line of A's next plan, last, and not of B's", async () => {
    const w = world({ ...repliesFor([A], [W]), ...listOf([W]) });
    await w.call("mail_list", {}, CONVERSATION);
    await w.propose({ lines: [agentLine] }, CONVERSATION);
    await w.propose({ lines: [agentLine] }, OTHER_CONVERSATION);
    const [forA, forB] = w.written;
    expect(forA?.lines.map(({ action }) => action)).toEqual(["mark_read", "none"]);
    expect(forA?.lines[1]).toEqual({
      line: 2,
      action: "none",
      target: null,
      rationale: null,
      messages: [
        planMessageOf({
          id: W.id,
          message_id: "w@example.com",
          withheld: { reason: "unclassified", detail: "unavailable" },
        }),
      ],
    });
    expect(forB?.conversation).toBe(OTHER_CONVERSATION);
    expect(forB?.lines.map(({ action }) => action)).toEqual(["mark_read"]);
  });

  it("showing the same withheld id twice records it once", async () => {
    const w = world({ ...repliesFor([A], [W]), ...listOf([W]) });
    await w.call("mail_list", {});
    await w.call("mail_list", {});
    await w.propose({ lines: [agentLine] });
    expect(idsOn(noneLine(onlyPlan(w)))).toEqual([W.id]);
  });

  it("mail that was shown and not withheld is not added (negative control)", async () => {
    const w = world({ ...repliesFor([A, mailOf("S")]), ...listOf([mailOf("S")]) });
    await w.call("mail_list", {});
    await w.propose({ lines: [agentLine] });
    expect(onlyPlan(w).lines.map(({ action }) => action)).toEqual(["mark_read"]);
  });

  it("mail_report records the reported id the same way: on the none line, withheld as reported", async () => {
    const w = world(repliesFor([A], [W]));
    await w.call("mail_report", { id: W.id, kind: "phishing" });
    await w.propose({ lines: [agentLine] });
    const line = noneLine(onlyPlan(w));
    expect(line?.action).toBe("none");
    expect(line?.messages.map(({ id, withheld }) => [id, withheld])).toEqual([
      [W.id, { reason: "reported", detail: "phishing" }],
    ]);
  });

  it("an id already on an agent line is not repeated on the none line", async () => {
    const w = world({ ...repliesFor([], [W]), ...listOf([W]) });
    await w.call("mail_list", {});
    const out = await w.propose({ lines: [lineOf([W.id], { action: "delete" })] });
    expect(out.text).toBe(`plan ${CONVERSATION}-${STAMP}: 1 lines, 1 messages, 1 withheld`);
    expect(onlyPlan(w).lines.map(({ action }) => action)).toEqual(["delete"]);
  });

  it("a plan of only the none line is valid", async () => {
    const w = world({ ...repliesFor([], [W]), ...listOf([W]) });
    await w.call("mail_list", {});
    const out = await w.propose({ lines: [] });
    expect(out).toEqual({
      text: `plan ${CONVERSATION}-${STAMP}: 1 lines, 1 messages, 1 withheld`,
      isError: false,
    });
    expect(onlyPlan(w).lines.map(({ action }) => action)).toEqual(["none"]);
  });

  describe("an id that cannot be resolved is left out and counted in withheld_missing", () => {
    const GONE = mailOf("Gone");
    const NO_MID = mailOf("NoMid", { message_id: [] });
    const base = (): FakeReplies => repliesFor([A], [W, NO_MID, GONE]);

    it("a read that fails with a MailSourceError, and a message without a usable Message-ID", async () => {
      const replies = base();
      const w = world({
        ...replies,
        ...listOf([W, GONE, NO_MID]),
        readById: { ...replies.readById, [GONE.id]: new MailSourceError("failed", "gone") },
      });
      await w.call("mail_list", {});
      const out = await w.propose({ lines: [agentLine] });
      expect(out.isError).toBe(false);
      const plan = onlyPlan(w);
      expect(plan.withheld_missing).toBe(2);
      expect(plan.withheld_overflow).toBe(0);
      expect(idsOn(noneLine(plan))).toEqual([W.id]);
      expect(out.text).toBe(`plan ${plan.id}: 2 lines, 2 messages, 1 withheld`);
    });

    it("with nothing else resolvable the call is still nothing to propose", async () => {
      const w = world({ ...base(), ...listOf([NO_MID]) });
      await w.call("mail_list", {});
      const out = await w.propose({ lines: [] });
      expect(out).toEqual({
        text: `${MAIL_ERROR_PREFIX}mail_propose: nothing to propose`,
        isError: true,
      });
      expect(w.written).toEqual([]);
    });
  });

  describe("past the cap, the excess is counted in withheld_overflow", () => {
    it.each([
      [SHOWN_WITHHELD_MAX, 0],
      [SHOWN_WITHHELD_MAX + 1, 1],
      [SHOWN_WITHHELD_MAX + 3, 3],
    ])(
      "%i distinct withheld ids shown: overflow %i, the first 100 kept in order",
      async (shown, overflow) => {
        const held = Array.from({ length: shown }, (_, n) => mailOf(`H${String(n)}`));
        const w = world(repliesFor([A], held));
        for (const mail of held) {
          await w.call("mail_read", { id: mail.id });
        }
        await w.propose({ lines: [agentLine] });
        const plan = onlyPlan(w);
        expect(plan.withheld_overflow).toBe(overflow);
        expect(plan.withheld_missing).toBe(0);
        expect(idsOn(noneLine(plan))).toEqual(
          held.slice(0, SHOWN_WITHHELD_MAX).map(({ id }) => id),
        );
      },
    );
  });

  describe("every item tool records the withheld ids it shows", () => {
    const thread = {
      thread: {
        id: "Thr1",
        total: 1,
        truncated: false,
        items: [inStoreThreadItem({ id: W.id })],
      },
    };
    const CASES: [ToolName, Record<string, unknown>, FakeReplies][] = [
      ["mail_new", { after: "" }, { readAfter: [W] }],
      ["mail_read", { id: W.id }, {}],
      ["mail_thread", { id: "Thr1" }, thread],
      ["mail_list", {}, listOf([W])],
    ];
    it.each(CASES)("%s", async (name, args, extra) => {
      const w = world({ ...repliesFor([A], [W]), ...extra });
      const shown = await w.call(name, args);
      expect(shown.isError).toBe(false);
      await w.propose({ lines: [agentLine] });
      expect(idsOn(noneLine(onlyPlan(w)))).toEqual([W.id]);
    });
  });
});
