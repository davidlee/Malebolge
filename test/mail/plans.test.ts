// SL-012 PHASE-02: the pure plan functions and the shared text rules.
// VT-1 the functions, VT-2 text-rules.json, VT-3 the mail-plans/basic.json golden.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import type { JsonRecord } from "../../src/json.ts";
import { MailInputError } from "../../src/mail/input.ts";
import {
  buildPlan,
  foreignLine,
  imapPathOf,
  messageIdUsable,
  PLAN_ACTIONS,
  planIdOf,
  planInputOf,
  planJson,
  snapshotOf,
  targetOf,
} from "../../src/mail/plans.ts";
import { WITHHOLD_POLICY } from "../../src/mail/policy.ts";
import { MailSourceError, type ReadData } from "../../src/mail/source.ts";
import { mailboxOf, readOf } from "./mail-fixtures.ts";
import { basicDraft, basicMailboxes } from "./plan-fixtures.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures");

// ------------------------------------------------------------- planInputOf

/** A valid agent line; `overrides` replace fields (an `undefined` value removes the key's effect). */
function lineOf(overrides: JsonRecord = {}): JsonRecord {
  return { ids: ["Msg1"], action: "archive", rationale: "Because.", ...overrides };
}

/** What planInputOf throws for `args`: asserted to be a MailInputError. */
function refusalOf(args: JsonRecord): string {
  try {
    planInputOf(args);
  } catch (error) {
    if (!(error instanceof MailInputError)) {
      throw error;
    }
    return error.message;
  }
  throw new Error("planInputOf did not refuse");
}

/** Ids `a0 … a(n-1)`, all distinct. */
const idsOf = (count: number, prefix = "a"): string[] =>
  Array.from({ length: count }, (_, n) => `${prefix}${String(n)}`);

const LINES_TEXT = "mail_propose: lines must be an array of at most 20 lines";
const IDS_TEXT = (n: number): string =>
  `mail_propose: line ${String(n)}: ids must be 1 or more mail ids`;
const ACTION_TEXT = (n: number): string =>
  `mail_propose: line ${String(n)}: action must be one of ${PLAN_ACTIONS.join(", ")}`;
const MAILBOX_TEXT = (n: number): string =>
  `mail_propose: line ${String(n)}: mailbox is required for move and allowed only for move`;
const RATIONALE_TEXT = (n: number): string =>
  `mail_propose: line ${String(n)}: rationale must be one line of 1 to 280 bytes of plain text`;
const TOTAL_TEXT = "mail_propose: at most 100 messages per plan";
const DUPLICATE_TEXT = (n: number, m: number): string =>
  `mail_propose: line ${String(n)}: a message is already on line ${String(m)}`;

describe("planInputOf: accepted shapes", () => {
  it("accepts an empty lines array (the tool refuses 'nothing to propose' later)", () => {
    expect(planInputOf({ lines: [] })).toEqual([]);
  });

  it("returns each line with mailbox null unless the action is move", () => {
    expect(
      planInputOf({
        lines: [
          lineOf({ ids: ["Msg1", "Msg2"] }),
          lineOf({ ids: ["Msg3"], action: "move", mailbox: "mbx-fy15", rationale: "Receipt." }),
        ],
      }),
    ).toEqual([
      { ids: ["Msg1", "Msg2"], action: "archive", mailbox: null, rationale: "Because." },
      { ids: ["Msg3"], action: "move", mailbox: "mbx-fy15", rationale: "Receipt." },
    ]);
  });

  it.each(PLAN_ACTIONS.filter((action) => action !== "move"))(
    "accepts %s without a mailbox",
    (action) => {
      expect(planInputOf({ lines: [lineOf({ action })] })[0]?.action).toBe(action);
    },
  );

  it("accepts 20 lines and 100 ids in all", () => {
    const lines = Array.from({ length: 20 }, (_, n) => lineOf({ ids: idsOf(5, `l${String(n)}x`) }));
    expect(planInputOf({ lines })).toHaveLength(20);
  });

  it("accepts a 280-byte rationale, counting UTF-8 bytes not characters", () => {
    expect(planInputOf({ lines: [lineOf({ rationale: "x".repeat(280) })] })).toHaveLength(1);
    expect(planInputOf({ lines: [lineOf({ rationale: "é".repeat(140) })] })).toHaveLength(1);
  });
});

describe("planInputOf: refusals", () => {
  it.each([
    ["missing", {}],
    ["a string", { lines: "x" }],
    ["an object", { lines: {} }],
    ["null", { lines: null }],
    ["21 lines", { lines: Array.from({ length: 21 }, () => lineOf()) }],
  ])("refuses lines that are %s", (_label, args) => {
    expect(refusalOf(args)).toBe(LINES_TEXT);
  });

  it("refuses 21 lines before any line is checked", () => {
    const lines = Array.from({ length: 21 }, () => lineOf({ ids: [] }));
    expect(refusalOf({ lines })).toBe(LINES_TEXT);
  });

  it.each([
    ["missing", undefined],
    ["empty", []],
    ["a string", "Msg1"],
    ["a non-id element", ["Msg1", 7]],
    ["an id with a space", ["Msg 1"]],
    ["an id starting with a dash", ["-Msg1"]],
    ["an empty id", [""]],
    ["a 256-character id", ["x".repeat(256)]],
  ])("refuses ids that are %s, naming the line", (_label, ids) => {
    expect(refusalOf({ lines: [lineOf(), lineOf({ ids })] })).toBe(IDS_TEXT(2));
  });

  it("refuses a line that is not an object at its first check (ids)", () => {
    expect(refusalOf({ lines: [42] })).toBe(IDS_TEXT(1));
    expect(refusalOf({ lines: [lineOf(), null] })).toBe(IDS_TEXT(2));
  });

  it.each([
    ["missing", undefined],
    ["unknown", "purge"],
    ["none (malebolge's own)", "none"],
    ["not a string", 3],
  ])("refuses an action that is %s", (_label, action) => {
    expect(refusalOf({ lines: [lineOf({ action })] })).toBe(ACTION_TEXT(1));
  });

  it.each([
    ["move without a mailbox", { action: "move" }],
    ["move with an undefined mailbox", { action: "move", mailbox: undefined }],
    ["move with a null mailbox", { action: "move", mailbox: null }],
    ["move with a non-id mailbox", { action: "move", mailbox: "-inbox" }],
    ["move with a mailbox that is not a string", { action: "move", mailbox: 7 }],
    ["archive with a mailbox", { action: "archive", mailbox: "mbx-arch" }],
    ["flag with a null mailbox", { action: "flag", mailbox: null }],
    ["delete with an empty mailbox", { action: "delete", mailbox: "" }],
  ])("refuses %s", (_label, overrides) => {
    expect(refusalOf({ lines: [lineOf(overrides)] })).toBe(MAILBOX_TEXT(1));
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["not a string", 12],
    ["281 bytes", "x".repeat(281)],
    ["282 bytes of two-byte characters", "é".repeat(141)],
    ["holding a newline", "one\ntwo"],
    ["holding a tab", "one\ttwo"],
    ["holding NUL", "one\u0000two"],
    ["holding a bidi override (Cf)", "one‮two"],
    ["holding a zero-width space (Cf)", "one​two"],
  ])("refuses a rationale that is %s", (_label, rationale) => {
    expect(refusalOf({ lines: [lineOf({ rationale })] })).toBe(RATIONALE_TEXT(1));
  });

  it("runs the checks of one line in order: ids, action, mailbox, rationale", () => {
    const bad = { ids: [], action: "purge", mailbox: "x y", rationale: "" };
    expect(refusalOf({ lines: [bad] })).toBe(IDS_TEXT(1));
    expect(refusalOf({ lines: [{ ...bad, ids: ["a"] }] })).toBe(ACTION_TEXT(1));
    expect(refusalOf({ lines: [{ ...bad, ids: ["a"], action: "flag" }] })).toBe(MAILBOX_TEXT(1));
    expect(refusalOf({ lines: [{ ...bad, ids: ["a"], action: "flag", mailbox: undefined }] })).toBe(
      RATIONALE_TEXT(1),
    );
  });

  it("checks lines one by one, reporting the first bad line", () => {
    const lines = [lineOf(), lineOf({ action: "purge" }), lineOf({ ids: [] })];
    expect(refusalOf({ lines })).toBe(ACTION_TEXT(2));
  });

  it("refuses more than 100 ids in all, but not 100", () => {
    const over = [lineOf({ ids: idsOf(60, "p") }), lineOf({ ids: idsOf(41, "q") })];
    expect(refusalOf({ lines: over })).toBe(TOTAL_TEXT);
  });

  it("checks every line's shape before the total", () => {
    const lines = [
      lineOf({ ids: idsOf(60, "p") }),
      lineOf({ ids: idsOf(41, "q") }),
      lineOf({ ids: [] }),
    ];
    expect(refusalOf({ lines })).toBe(IDS_TEXT(3));
  });

  it("checks the total before duplicates", () => {
    const lines = [lineOf({ ids: [...idsOf(100, "p"), "p0"] })];
    expect(refusalOf({ lines })).toBe(TOTAL_TEXT);
  });

  it("refuses an id on two lines, naming both", () => {
    const lines = [
      lineOf({ ids: ["a", "b"] }),
      lineOf({ ids: ["c"] }),
      lineOf({ ids: ["d", "b"] }),
    ];
    expect(refusalOf({ lines })).toBe(DUPLICATE_TEXT(3, 1));
  });

  it("refuses an id twice on one line, naming that line twice", () => {
    expect(refusalOf({ lines: [lineOf(), lineOf({ ids: ["x", "y", "x"] })] })).toBe(
      DUPLICATE_TEXT(2, 2),
    );
  });

  it("reports the first repeated id in scan order", () => {
    const lines = [lineOf({ ids: ["a", "b"] }), lineOf({ ids: ["b", "a"] })];
    expect(refusalOf({ lines })).toBe(DUPLICATE_TEXT(2, 1));
  });

  it("never repeats an agent-supplied value (negative control)", () => {
    const evil = [
      { lines: [lineOf({ ids: ["EVIL ID"] })] },
      { lines: [lineOf({ action: "EVIL-ACTION" })] },
      { lines: [lineOf({ mailbox: "EVIL-MBX" })] },
      { lines: [lineOf({ action: "move", mailbox: "EVIL MBX" })] },
      { lines: [lineOf({ rationale: "EVIL-RATIONALE‮" })] },
      { lines: [lineOf({ ids: ["EVIL-DUP", "EVIL-DUP"] })] },
      { lines: [lineOf({ ids: ["EVIL-DUP"] }), lineOf({ ids: ["EVIL-DUP"] })] },
      { lines: "EVIL-LINES" },
    ];
    for (const args of evil) {
      expect(refusalOf(args)).not.toContain("EVIL");
    }
  });
});

// -------------------------------------------------------------- imapPathOf

describe("imapPathOf", () => {
  const mailboxes = basicMailboxes();

  it.each([
    ["Inbox (role inbox)", "mbx-inbox", "INBOX"],
    ["deduction > fy15", "mbx-fy15", "deduction/fy15"],
    ["tax invoice (a name with a space)", "mbx-tax", "tax invoice"],
    ["Inbox > family", "mbx-family", "INBOX/family"],
  ])("sec-3 row: %s", (_label, id, path) => {
    expect(imapPathOf(mailboxes, id)).toBe(path);
  });

  it("spells a role-inbox mailbox INBOX wherever it sits in the chain", () => {
    const nested = [
      mailboxOf({ id: "top", name: "Mail", parent_id: null, role: null }),
      mailboxOf({ id: "in", name: "Posteingang", parent_id: "top", role: "inbox" }),
      mailboxOf({ id: "leaf", name: "x", parent_id: "in", role: null }),
    ];
    expect(imapPathOf(nested, "leaf")).toBe("Mail/INBOX/x");
  });

  it("keeps the name of a mailbox called Inbox that has no inbox role", () => {
    expect(imapPathOf([mailboxOf({ id: "m", name: "Inbox", role: null })], "m")).toBe("Inbox");
  });

  it.each([
    ["a missing parent", [mailboxOf({ id: "a", name: "a", parent_id: "gone", role: null })], "a"],
    ["an unlisted id", basicMailboxes(), "nope"],
  ])("throws a contract MailSourceError for %s", (_label, listing, id) => {
    expect(() => imapPathOf(listing, id)).toThrow(
      expect.objectContaining({
        name: "MailSourceError",
        failure: "contract",
        message: "mailboxes: a mailbox's parent is missing",
      }),
    );
    expect(() => imapPathOf(listing, id)).toThrow(MailSourceError);
  });

  it.each([
    [
      "a two-mailbox cycle",
      [
        mailboxOf({ id: "a", name: "a", parent_id: "b", role: null }),
        mailboxOf({ id: "b", name: "b", parent_id: "a", role: null }),
      ],
    ],
    [
      "a mailbox that is its own parent",
      [mailboxOf({ id: "a", name: "a", parent_id: "a", role: null })],
    ],
  ])("throws a contract MailSourceError for %s", (_label, listing) => {
    expect(() => imapPathOf(listing, "a")).toThrow(MailSourceError);
    expect(() => imapPathOf(listing, "a")).toThrow(
      expect.objectContaining({
        failure: "contract",
        message: "mailboxes: the mailbox tree has a cycle",
      }),
    );
  });
});

// ---------------------------------------------------------------- targetOf

describe("targetOf", () => {
  const mailboxes = basicMailboxes();

  it("resolves move to the named mailbox", () => {
    expect(targetOf("move", "mbx-family", mailboxes)).toEqual({
      mailbox_id: "mbx-family",
      imap_path: "INBOX/family",
    });
    expect(targetOf("move", "mbx-fy15", mailboxes)).toEqual({
      mailbox_id: "mbx-fy15",
      imap_path: "deduction/fy15",
    });
  });

  it("resolves archive and delete to the mailbox holding the role", () => {
    expect(targetOf("archive", null, mailboxes)).toEqual({
      mailbox_id: "mbx-arch",
      imap_path: "Archive",
    });
    expect(targetOf("delete", null, mailboxes)).toEqual({
      mailbox_id: "mbx-trash",
      imap_path: "Trash",
    });
  });

  it.each(["mark_read", "mark_unread", "flag", "unflag"] as const)(
    "gives %s no target",
    (action) => {
      expect(targetOf(action, null, mailboxes)).toBeNull();
    },
  );

  it("reports a move to a mailbox that is not listed", () => {
    expect(targetOf("move", "unlisted", mailboxes)).toEqual({ miss: "no such mailbox" });
  });

  it.each(["archive", "delete"] as const)("reports %s when no mailbox holds the role", (action) => {
    const without = mailboxes.filter((box) => box.role !== "archive" && box.role !== "trash");
    expect(targetOf(action, null, without)).toEqual({ miss: "no archive or trash role" });
  });

  it.each([
    ["archive", "archive"],
    ["delete", "trash"],
  ] as const)("reports %s when two mailboxes hold the role", (action, role) => {
    const two = [...mailboxes, mailboxOf({ id: "dup", name: "Second", parent_id: null, role })];
    expect(targetOf(action, null, two)).toEqual({ miss: "no archive or trash role" });
  });
});

// -------------------------------------------------------------- snapshotOf

describe("snapshotOf", () => {
  const mailboxes = basicMailboxes();
  const question = WITHHOLD_POLICY[0].question;

  /** A read whose Message-ID is usable (the fixture default is bracketed, hence unusable). */
  const readWith = (overrides: Partial<ReadData> = {}): ReadData =>
    readOf({ message_id: ["m1@example.com"], mailbox_ids: ["mbx-inbox"], ...overrides });

  it("maps the read's fields into a PlanMessage", () => {
    const read = readWith({
      id: "Msg7",
      mailbox_ids: ["mbx-inbox", "mbx-fy15"],
      is_seen: true,
      is_flagged: true,
      from: [{ name: "Alice", email: "alice@example.com" }],
      subject: "Hello",
      received_at: "2026-10-27T16:58:00Z",
    });
    expect(snapshotOf(read, mailboxes, undefined)).toEqual({
      id: "Msg7",
      message_id: "m1@example.com",
      mailboxes: ["INBOX", "deduction/fy15"],
      seen: true,
      flagged: true,
      withheld: null,
      from: { name: "Alice", email: "alice@example.com" },
      subject: "Hello",
      date: "2026-10-27T16:58:00Z",
    });
  });

  it("applies foreignLine with caps 128, 254 and 200", () => {
    const snapshot = snapshotOf(
      readWith({
        from: [{ name: "n".repeat(300), email: "e".repeat(300) }],
        subject: "s".repeat(300),
      }),
      mailboxes,
      undefined,
    );
    const lengthOf = (text: string | null | undefined): number => (text ?? "").length; // ASCII input
    expect(snapshot?.from).toEqual({
      name: foreignLine("n".repeat(300), 128),
      email: foreignLine("e".repeat(300), 254),
    });
    expect(snapshot?.subject).toBe(foreignLine("s".repeat(300), 200));
    expect(lengthOf(snapshot?.from?.name)).toBe(128);
    expect(lengthOf(snapshot?.from?.email)).toBe(254);
    expect(lengthOf(snapshot?.subject)).toBe(200);
  });

  it("cleans controls and bidi overrides out of header text", () => {
    const snapshot = snapshotOf(
      readWith({
        from: [{ name: "A‮B", email: "a@b\nc" }],
        subject: "Re:\tHi there",
      }),
      mailboxes,
      undefined,
    );
    expect(snapshot?.from).toEqual({ name: "A B", email: "a@b c" });
    expect(snapshot?.subject).toBe("Re: Hi there");
  });

  it("uses the first from address only", () => {
    const snapshot = snapshotOf(
      readWith({
        from: [
          { name: "First", email: "first@example.com" },
          { name: "Second", email: "second@example.com" },
        ],
      }),
      mailboxes,
      undefined,
    );
    expect(snapshot?.from).toEqual({ name: "First", email: "first@example.com" });
  });

  it("gives from null when the read has no from address", () => {
    expect(snapshotOf(readWith({ from: [] }), mailboxes, undefined)?.from).toBeNull();
  });

  it("keeps a null from name null", () => {
    const snapshot = snapshotOf(
      readWith({ from: [{ name: null, email: "a@b.example" }] }),
      mailboxes,
      undefined,
    );
    expect(snapshot?.from).toEqual({ name: null, email: "a@b.example" });
  });

  it("keeps a null subject null", () => {
    expect(snapshotOf(readWith({ subject: null }), mailboxes, undefined)?.subject).toBeNull();
  });

  it("returns undefined unless message_id is exactly one usable id", () => {
    for (const message_id of [[], ["a@b", "c@d"], ["a b"], ["<a@b>"], ["/a@b"], [""]]) {
      expect(snapshotOf(readWith({ message_id }), mailboxes, undefined)).toBeUndefined();
    }
  });

  it("stringifies the withheld detail and drops the hostile score", () => {
    const snapshot = snapshotOf(readWith(), mailboxes, {
      reason: "hostile",
      detail: question,
      score: 0.97,
    });
    expect(snapshot?.withheld).toEqual({ reason: "hostile", detail: question });
    expect(snapshot?.withheld).not.toHaveProperty("score");
  });

  it("carries a reported withheld as reason and detail", () => {
    const snapshot = snapshotOf(readWith(), mailboxes, { reason: "reported", detail: "phishing" });
    expect(snapshot?.withheld).toEqual({ reason: "reported", detail: "phishing" });
  });

  it("propagates the contract error of an unlisted mailbox id", () => {
    expect(() => snapshotOf(readWith({ mailbox_ids: ["unlisted"] }), mailboxes, undefined)).toThrow(
      MailSourceError,
    );
  });
});

// --------------------------------------------------------------- buildPlan

describe("buildPlan", () => {
  it("numbers the agent's lines from 1 and puts the none line last", () => {
    const plan = buildPlan(basicDraft());
    expect(plan.lines.map((line) => line.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(plan.lines.map((line) => line.action)).toEqual([...PLAN_ACTIONS, "none"]);
    expect(plan.lines.at(-1)).toMatchObject({
      line: 8,
      action: "none",
      target: null,
      rationale: null,
      messages: basicDraft().withheld,
    });
  });

  it("adds no none line when nothing is withheld", () => {
    const plan = buildPlan({ ...basicDraft(), withheld: [] });
    expect(plan.lines).toHaveLength(7);
    expect(plan.lines.some((line) => line.action === "none")).toBe(false);
  });

  it("builds a plan with only a none line", () => {
    const draft = basicDraft();
    const plan = buildPlan({ ...draft, lines: [] });
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0]).toMatchObject({ line: 1, action: "none" });
  });

  it("fills the header from the draft", () => {
    const plan = buildPlan(basicDraft());
    expect(plan).toMatchObject({
      format: "malebolge-mail-plan",
      version: 1,
      id: "01JC8Z-20261030T140512345Z",
      conversation: "01JC8Z",
      created_at: "2026-10-30T14:05:12.345Z",
      withheld_missing: 1,
      withheld_overflow: 0,
    });
  });

  it("keeps the agent lines' targets, rationales and messages", () => {
    const draft = basicDraft();
    const plan = buildPlan(draft);
    draft.lines.forEach((expected, index) => {
      expect(plan.lines[index]).toMatchObject({
        action: expected.action,
        target: expected.target,
        rationale: expected.rationale,
        messages: expected.messages,
      });
    });
  });

  it("orders keys as the plan file does (design sec-3)", () => {
    const plan = buildPlan(basicDraft());
    expect(Object.keys(plan)).toEqual([
      "format",
      "version",
      "id",
      "conversation",
      "created_at",
      "withheld_missing",
      "withheld_overflow",
      "lines",
    ]);
    for (const line of plan.lines) {
      expect(Object.keys(line)).toEqual(["line", "action", "target", "rationale", "messages"]);
    }
  });
});

// ---------------------------------------------------------------- planIdOf

describe("planIdOf", () => {
  it("formats <conversation>-<YYYYMMDD>T<HHMMSSmmm>Z", () => {
    expect(planIdOf("01JC8Z", new Date("2026-10-30T14:05:12.345Z"))).toBe(
      "01JC8Z-20261030T140512345Z",
    );
    expect(planIdOf("c", new Date("2026-01-02T03:04:05.006Z"))).toBe("c-20260102T030405006Z");
  });

  it("uses UTC, whatever offset the instant was written with", () => {
    expect(planIdOf("c", new Date("2026-12-31T23:59:59.999-05:00"))).toBe("c-20270101T045959999Z");
  });

  it("accepts the whole conversation alphabet", () => {
    expect(planIdOf("aZ09_-", new Date(0))).toBe("aZ09_--19700101T000000000Z");
  });

  it.each(["", "a/b", "a.b", "a b", "a\n", "é"])(
    "throws on the conversation %j",
    (conversation) => {
      expect(() => planIdOf(conversation, new Date(0))).toThrow(Error);
    },
  );
});

// ---------------------------------------- foreignLine / messageIdUsable (VT-2)

const TextRulesSchema = Type.Object({
  foreign_line: Type.Array(
    Type.Object({ input: Type.String(), max: Type.Integer(), output: Type.String() }),
  ),
  message_id: Type.Array(Type.Object({ input: Type.String(), usable: Type.Boolean() })),
});

const RULES = Value.Parse(
  TextRulesSchema,
  JSON.parse(readFileSync(join(FIXTURES, "text-rules.json"), "utf8")),
);

/** A short, readable title for an invisible-character-laden input. */
const showing = (text: string): string =>
  JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);

describe("foreignLine over test/fixtures/text-rules.json", () => {
  it("has cases", () => {
    expect(RULES.foreign_line.length).toBeGreaterThan(30);
  });

  it.each(RULES.foreign_line.map((rule) => [showing(rule.input), rule] as const))(
    "foreignLine %s",
    (_title, { input, max, output }) => {
      expect(foreignLine(input, max)).toBe(output);
    },
  );
});

describe("messageIdUsable over test/fixtures/text-rules.json", () => {
  it("has cases", () => {
    expect(RULES.message_id.length).toBeGreaterThan(20);
  });

  it.each(RULES.message_id.map((rule) => [showing(rule.input), rule] as const))(
    "messageIdUsable %s",
    (_title, { input, usable }) => {
      expect(messageIdUsable(input)).toBe(usable);
    },
  );
});

// --------------------------------------------------- golden file (VT-3)

describe("buildPlan against test/fixtures/mail-plans/basic.json", () => {
  const golden = readFileSync(join(FIXTURES, "mail-plans", "basic.json"), "utf8");

  it("planJson(buildPlan(basicDraft())) equals the golden file byte for byte", () => {
    expect(planJson(buildPlan(basicDraft()))).toBe(golden);
  });

  it("is two-space-indented JSON ending in one newline", () => {
    expect(golden.endsWith("}\n")).toBe(true);
    expect(JSON.stringify(JSON.parse(golden), null, 2) + "\n").toBe(golden);
  });
});
