// SL-012 PHASE-02: the pure plan functions and the shared text rules (design
// sec-2, sec-3, sec-5). Nothing here does I/O: the tool reads the store and
// hands the values in. Every refusal is in malebolge's own words and never
// repeats an agent value (DEC-061, DEC-108).

import { isRecord, type JsonRecord } from "../json.ts";
import { isMailId, MailInputError } from "./input.ts";
import type { Withheld } from "./policy.ts";
import { MailSourceError, type Mailbox, type ReadData } from "./source.ts";

// ------------------------------------------------------------------ actions

/** What an agent may propose; `none` is malebolge's own and never an input. */
export const PLAN_ACTIONS = [
  "archive",
  "move",
  "mark_read",
  "mark_unread",
  "flag",
  "unflag",
  "delete",
] as const;

export type PlanAction = (typeof PLAN_ACTIONS)[number];

/** What a stored line carries: the agent's actions, plus malebolge's own `none`. */
export type LineAction = PlanAction | "none";

/** The most lines one plan may hold. */
export const PLAN_MAX_LINES = 20;

/** The most messages the agent's lines may name all told. */
export const PLAN_MAX_MESSAGES = 100;

/** A rationale's limit, in UTF-8 bytes. */
export const RATIONALE_MAX_BYTES = 280;

/** The most withheld ids per conversation that are remembered (DEC-117). */
export const SHOWN_WITHHELD_MAX = 100;

/** `from.name`'s cap, in code points. */
export const FROM_NAME_MAX = 128;

/** `from.email`'s cap, in code points. */
export const FROM_EMAIL_MAX = 254;

/** `subject`'s cap, in code points. */
export const SUBJECT_MAX = 200;

// -------------------------------------------------------------- plan types

/** Where a line's action applies. */
export interface PlanTarget {
  readonly mailbox_id: string;
  readonly imap_path: string;
}

/** One message as a plan file records it: identity from the store, nothing from the agent. */
export interface PlanMessage {
  readonly id: string;
  readonly message_id: string;
  readonly mailboxes: readonly string[];
  readonly seen: boolean;
  readonly flagged: boolean;
  readonly withheld: { readonly reason: Withheld["reason"]; readonly detail: string } | null;
  readonly from: { readonly name: string | null; readonly email: string } | null;
  readonly subject: string | null;
  readonly date: string;
}

/** One stored line: the agent's batch in its order, or the none line (last). */
export interface PlanLine {
  readonly line: number;
  readonly action: LineAction;
  readonly target: PlanTarget | null;
  readonly rationale: string | null;
  readonly messages: readonly PlanMessage[];
}

/** A whole plan: what planJson writes, in the file's key order (design sec-3). */
export interface Plan {
  readonly format: "malebolge-mail-plan";
  readonly version: 1;
  readonly id: string;
  readonly conversation: string;
  readonly created_at: string;
  readonly withheld_missing: number;
  readonly withheld_overflow: number;
  readonly lines: readonly PlanLine[];
}

/** One validated agent line. */
export interface PlanInputLine {
  readonly ids: readonly string[];
  readonly action: PlanAction;
  /** Non-null exactly when the action is `move`. */
  readonly mailbox: string | null;
  readonly rationale: string;
}

export type TargetMiss = "no such mailbox" | "no archive or trash role";

/** One agent line as the tool hands it to buildPlan, resolved. */
export interface PlanDraftLine {
  readonly action: PlanAction;
  readonly target: PlanTarget | null;
  readonly rationale: string;
  readonly messages: readonly PlanMessage[];
}

/** Everything buildPlan needs: the resolved lines and the withheld counts (DEC-117). */
export interface PlanDraft {
  readonly conversation: string;
  readonly now: Date;
  readonly lines: readonly PlanDraftLine[];
  readonly withheld: readonly PlanMessage[];
  readonly withheldMissing: number;
  readonly withheldOverflow: number;
}

// -------------------------------------------------------------- plan input

// Design sec-2's refusal texts, in check order; none names an agent value.
const LINES_REFUSAL = "lines must be an array of at most 20 lines";
const TOTAL_REFUSAL = "at most 100 messages per plan";

const idsRefusal = (line: number): string => `line ${String(line)}: ids must be 1 or more mail ids`;

const actionRefusal = (line: number): string =>
  `line ${String(line)}: action must be one of ${PLAN_ACTIONS.join(", ")}`;

const mailboxRefusal = (line: number): string =>
  `line ${String(line)}: mailbox is required for move and allowed only for move`;

const rationaleRefusal = (line: number): string =>
  `line ${String(line)}: rationale must be one line of 1 to ${String(RATIONALE_MAX_BYTES)} bytes of plain text`;

const duplicateRefusal = (line: number, first: number): string =>
  `line ${String(line)}: a message is already on line ${String(first)}`;

/** The input error for one refusal of design sec-2's table. */
function refuse(detail: string): MailInputError {
  return new MailInputError(`mail_propose: ${detail}`);
}

/** Whether `value` is a JSON array; elements stay `unknown`, never `any`. */
function isTuple(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/** Whether `value` is a non-empty array of mail ids. */
function isIdArray(value: unknown): value is readonly string[] {
  return isTuple(value) && value.length > 0 && value.every((id) => isMailId(id));
}

/** Whether `value` is one of PLAN_ACTIONS. */
function isPlanAction(value: unknown): value is PlanAction {
  return typeof value === "string" && PLAN_ACTIONS.some((action) => action === value);
}

/** Control and format characters, which a one-line rationale may not hold. */
const LINE_BREAKERS = /[\p{Cc}\p{Cf}]/u;

/** Whether `value` is 1..280 UTF-8 bytes of text with no control or format character. */
function isRationale(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value, "utf8") <= RATIONALE_MAX_BYTES &&
    !LINE_BREAKERS.test(value)
  );
}

/** The line's move target: its mailbox id for `move`, null for every other action. */
function moveTargetOf(line: JsonRecord, action: PlanAction, lineNumber: number): string | null {
  const { mailbox } = line;
  if (action !== "move") {
    if (mailbox !== undefined) {
      throw refuse(mailboxRefusal(lineNumber));
    }
    return null;
  }
  if (!isMailId(mailbox)) {
    throw refuse(mailboxRefusal(lineNumber));
  }
  return mailbox;
}

/** One line's checks, in design sec-2's order: ids, action, mailbox, rationale. */
function lineOf(raw: unknown, lineNumber: number): PlanInputLine {
  if (!isRecord(raw)) {
    throw refuse(idsRefusal(lineNumber));
  }
  const { ids, action, rationale } = raw;
  if (!isIdArray(ids)) {
    throw refuse(idsRefusal(lineNumber));
  }
  if (!isPlanAction(action)) {
    throw refuse(actionRefusal(lineNumber));
  }
  const mailbox = moveTargetOf(raw, action, lineNumber);
  if (!isRationale(rationale)) {
    throw refuse(rationaleRefusal(lineNumber));
  }
  return { ids, action, mailbox, rationale };
}

/** How many ids the lines name all told. */
const totalOf = (lines: readonly PlanInputLine[]): number =>
  lines.reduce((total, line) => total + line.ids.length, 0);

/** Throws for the first id already seen, naming the current line and the first one. */
function assertNoDuplicates(lines: readonly PlanInputLine[]): void {
  const seen = new Map<string, number>();
  lines.forEach((line, index) => {
    for (const id of line.ids) {
      const first = seen.get(id);
      if (first !== undefined) {
        throw refuse(duplicateRefusal(index + 1, first));
      }
      seen.set(id, index + 1);
    }
  });
}

/**
 * EX-1: the plan tool's arguments as validated lines, in the agent's order.
 * Throws a MailInputError naming the line and no agent value.
 */
export function planInputOf(args: JsonRecord): readonly PlanInputLine[] {
  const raw = args["lines"];
  if (!isTuple(raw) || raw.length > PLAN_MAX_LINES) {
    throw refuse(LINES_REFUSAL);
  }
  const lines = raw.map((line, index) => lineOf(line, index + 1));
  if (totalOf(lines) > PLAN_MAX_MESSAGES) {
    throw refuse(TOTAL_REFUSAL);
  }
  assertNoDuplicates(lines);
  return lines;
}

// ------------------------------------------------------------- IMAP paths

/** The contract error for a mailbox listing the tree walk cannot trust. */
function contractError(message: string): MailSourceError {
  return new MailSourceError("contract", message);
}

/** How a mailbox is spelled in an IMAP path: the inbox role is `INBOX`, whatever its name. */
function pathNameOf(box: Mailbox): string {
  return box.role === "inbox" ? "INBOX" : box.name;
}

/**
 * EX-2: `id`'s IMAP path, walked to the root and joined with `/`, root first.
 * Throws a contract MailSourceError for a missing parent or a cycle.
 */
export function imapPathOf(mailboxes: readonly Mailbox[], id: string): string {
  const byId = new Map(mailboxes.map((box) => [box.id, box]));
  const names: string[] = [];
  const visited = new Set<string>();
  for (let at: string | null = id; at !== null; ) {
    const box = byId.get(at);
    if (box === undefined) {
      throw contractError("mailboxes: a mailbox's parent is missing");
    }
    if (visited.has(at)) {
      throw contractError("mailboxes: the mailbox tree has a cycle");
    }
    visited.add(at);
    names.unshift(pathNameOf(box));
    at = box.parent_id;
  }
  return names.join("/");
}

/** The target for a listed mailbox: its id and IMAP path. */
function targetAt(mailboxes: readonly Mailbox[], mailboxId: string): PlanTarget {
  return { mailbox_id: mailboxId, imap_path: imapPathOf(mailboxes, mailboxId) };
}

/** The target of the one mailbox holding `role`, or the miss when zero or several do. */
function roleTargetOf(
  mailboxes: readonly Mailbox[],
  role: "archive" | "trash",
): PlanTarget | { readonly miss: TargetMiss } {
  const holders = mailboxes.filter((box) => box.role === role);
  const only = holders.length === 1 ? holders[0] : undefined;
  return only === undefined ? { miss: "no archive or trash role" } : targetAt(mailboxes, only.id);
}

/**
 * EX-7: where `action` applies, null for the actions that need no target, or
 * the reason no target is available.
 */
export function targetOf(
  action: PlanAction,
  mailbox: string | null,
  mailboxes: readonly Mailbox[],
): PlanTarget | null | { readonly miss: TargetMiss } {
  if (action === "move") {
    const found = mailboxes.find((box) => box.id === mailbox);
    return found === undefined ? { miss: "no such mailbox" } : targetAt(mailboxes, found.id);
  }
  if (action === "archive") {
    return roleTargetOf(mailboxes, "archive");
  }
  if (action === "delete") {
    return roleTargetOf(mailboxes, "trash");
  }
  return null;
}

// -------------------------------------------------------------- text rules

/** Cc, Cf, Zl, Zp and Zs: each run becomes one space (design sec-5). */
const FOREIGN_RUN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}]+/gu;

/** U+0020 at either end, once the runs above are single spaces. */
const EDGE_SPACES = /^ +| +$/g;

/** The ellipsis a shortened line ends in. */
const ELLIPSIS = "…";

/**
 * EX-3: sender-written text on one line, to at most `max` code points. A run of
 * control, format, separator or space characters becomes one space; the ends are
 * trimmed; a longer line keeps `max - 1` code points and an ellipsis.
 */
export function foreignLine(text: string, max: number): string {
  const line = text.replace(FOREIGN_RUN, " ").replace(EDGE_SPACES, "");
  const points = Array.from(line);
  return points.length > max ? `${points.slice(0, max - 1).join("")}${ELLIPSIS}` : line;
}

/** ASCII printable, no space: the reader's first Message-ID rule (design sec-5). */
const MESSAGE_ID = /^[!-~]{1,998}$/;

/** Characters that could break out of a search query or a header field. */
const MESSAGE_ID_FORBIDDEN = /[<>"\\]/;

/** EX-3: whether a sender-written Message-ID is one the plan reader accepts. */
export function messageIdUsable(text: string): boolean {
  return MESSAGE_ID.test(text) && !MESSAGE_ID_FORBIDDEN.test(text) && !text.startsWith("/");
}

/** The read's one usable Message-ID, or undefined for zero, two or an unusable one. */
export function usableMessageIdOf(ids: readonly string[]): string | undefined {
  const [only, ...rest] = ids;
  if (only === undefined || rest.length > 0 || !messageIdUsable(only)) {
    return undefined;
  }
  return only;
}

/** The stored withheld reason and its detail as a string; a hostile score is dropped. */
function withheldOf(withheld: Withheld | undefined): PlanMessage["withheld"] {
  return withheld === undefined ? null : { reason: withheld.reason, detail: withheld.detail };
}

/** The read's first from address with foreign text, or null when it has none. */
function fromOf(addresses: ReadData["from"]): PlanMessage["from"] {
  const [first] = addresses;
  if (first === undefined) {
    return null;
  }
  return {
    name: first.name === null ? null : foreignLine(first.name, FROM_NAME_MAX),
    email: foreignLine(first.email, FROM_EMAIL_MAX),
  };
}

// --------------------------------------------------------------- snapshots

/**
 * EX-4: the plan's snapshot of one read, or undefined when the read has no one
 * usable Message-ID (the tool refuses or counts a withheld message).
 */
export function snapshotOf(
  read: ReadData,
  mailboxes: readonly Mailbox[],
  withheld: Withheld | undefined,
): PlanMessage | undefined {
  const messageId = usableMessageIdOf(read.message_id);
  if (messageId === undefined) {
    return undefined;
  }
  return {
    id: read.id,
    message_id: messageId,
    mailboxes: read.mailbox_ids.map((id) => imapPathOf(mailboxes, id)),
    seen: read.is_seen,
    flagged: read.is_flagged,
    withheld: withheldOf(withheld),
    from: fromOf(read.from),
    subject: read.subject === null ? null : foreignLine(read.subject, SUBJECT_MAX),
    date: read.received_at,
  };
}

// ---------------------------------------------------------------- the plan

/** The conversation alphabet, which is also the plan id's (design sec-3). */
const CONVERSATION = /^[A-Za-z0-9_-]{1,255}$/;

/** EX-6: `<conversation>-<YYYYMMDD>T<HHMMSSmmm>Z` in UTC. Throws on a bad conversation. */
export function planIdOf(conversation: string, now: Date): string {
  if (!CONVERSATION.test(conversation)) {
    throw new Error("planIdOf: a conversation id is 1 to 255 of [A-Za-z0-9_-]");
  }
  return `${conversation}-${now.toISOString().replace(/[-:.]/g, "")}`;
}

/** One agent draft line as a stored line, numbered from 1. */
function planLineOf(draft: PlanDraftLine, line: number): PlanLine {
  return {
    line,
    action: draft.action,
    target: draft.target,
    rationale: draft.rationale,
    messages: draft.messages,
  };
}

/** The none line: what malebolge withheld from the agent, staged by nobody. */
function withheldLineOf(line: number, messages: readonly PlanMessage[]): PlanLine {
  return {
    line,
    action: "none",
    target: null,
    rationale: null,
    messages,
  };
}

/** EX-4, EX-6: the plan a draft describes, in the file's key order. */
export function buildPlan(draft: PlanDraft): Plan {
  const lines = draft.lines.map((line, index) => planLineOf(line, index + 1));
  if (draft.withheld.length > 0) {
    lines.push(withheldLineOf(lines.length + 1, draft.withheld));
  }
  return {
    format: "malebolge-mail-plan",
    version: 1,
    id: planIdOf(draft.conversation, draft.now),
    conversation: draft.conversation,
    created_at: draft.now.toISOString(),
    withheld_missing: draft.withheldMissing,
    withheld_overflow: draft.withheldOverflow,
    lines,
  };
}

/** The bytes a plan file holds: two-space-indented JSON and a newline. */
export function planJson(plan: Plan): string {
  return `${JSON.stringify(plan, null, 2)}\n`;
}
