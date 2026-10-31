// Shared by the plan tests: a fixed plan input covering every action, and the
// mailbox tree it was made from. Messages are written out literally, not built
// by snapshotOf, so the golden file (test/fixtures/mail-plans/basic.json) does
// not depend on the function under test. Later phases reuse both.

import type { Mailbox } from "../../src/mail/source.ts";
import type { PlanDraft, PlanDraftLine, PlanMessage, PlanTarget } from "../../src/mail/plans.ts";
import { mailboxOf } from "./mail-fixtures.ts";

/**
 * A mailbox listing covering sec-3's four IMAP path rows and both role targets:
 * Inbox (INBOX) with child family (INBOX/family), deduction with child fy15
 * (deduction/fy15), tax invoice (a name with a space), Archive and Trash.
 */
export function basicMailboxes(): Mailbox[] {
  return [
    mailboxOf({ id: "mbx-inbox", name: "Inbox", parent_id: null, role: "inbox" }),
    mailboxOf({ id: "mbx-family", name: "family", parent_id: "mbx-inbox", role: null }),
    mailboxOf({ id: "mbx-ded", name: "deduction", parent_id: null, role: null }),
    mailboxOf({ id: "mbx-fy15", name: "fy15", parent_id: "mbx-ded", role: null }),
    mailboxOf({ id: "mbx-tax", name: "tax invoice", parent_id: null, role: null }),
    mailboxOf({ id: "mbx-arch", name: "Archive", parent_id: null, role: "archive" }),
    mailboxOf({ id: "mbx-trash", name: "Trash", parent_id: null, role: "trash" }),
  ];
}

/** A PlanMessage: the id and Message-ID are required, the rest default to an unremarkable inbox message. */
export function planMessageOf({
  id,
  message_id,
  ...fields
}: Pick<PlanMessage, "id" | "message_id"> & Partial<PlanMessage>): PlanMessage {
  // id and message_id first: design sec-3's key order, which is the file's byte order.
  return {
    id,
    message_id,
    mailboxes: ["INBOX"],
    seen: false,
    flagged: false,
    withheld: null,
    from: { name: "Alice Example", email: "alice@example.com" },
    subject: "Weekly report",
    date: "2026-10-28T09:12:00Z",
    ...fields,
  };
}

const ARCHIVE: PlanTarget = { mailbox_id: "mbx-arch", imap_path: "Archive" };
const FY15: PlanTarget = { mailbox_id: "mbx-fy15", imap_path: "deduction/fy15" };
const TRASH: PlanTarget = { mailbox_id: "mbx-trash", imap_path: "Trash" };

/**
 * One line per action in PLAN_ACTIONS order, then a withheld message for the none line.
 * Covers: a message in two mailboxes, a null `from`, a null `from.name`, a null subject,
 * org-looking subject text, and a withheld message on an agent line.
 */
export function basicDraft(): PlanDraft {
  const lines: PlanDraftLine[] = [
    {
      action: "archive",
      target: ARCHIVE,
      rationale: "Read, nothing to do.",
      messages: [
        planMessageOf({ id: "Msg1", message_id: "m1@example.com" }),
        planMessageOf({
          id: "Msg2",
          message_id: "m2@example.com",
          mailboxes: ["INBOX", "deduction/fy15"],
          seen: true,
          subject: "Re: [[x]] | *y",
        }),
      ],
    },
    {
      action: "move",
      target: FY15,
      rationale: "Tax deduction receipt.",
      messages: [
        planMessageOf({
          id: "Msg3",
          message_id: "m3@example.com",
          from: null,
          subject: "Receipt",
        }),
      ],
    },
    {
      action: "mark_read",
      target: null,
      rationale: "Newsletters.",
      messages: [
        planMessageOf({
          id: "Msg4",
          message_id: "m4@example.org",
          from: { name: null, email: "news@example.org" },
          subject: null,
        }),
      ],
    },
    {
      action: "mark_unread",
      target: null,
      rationale: "Needs a reply.",
      messages: [planMessageOf({ id: "Msg5", message_id: "m5@example.com", seen: true })],
    },
    {
      action: "flag",
      target: null,
      rationale: "Deadline on Friday.",
      messages: [planMessageOf({ id: "Msg6", message_id: "m6@example.com" })],
    },
    {
      action: "unflag",
      target: null,
      rationale: "Dealt with.",
      messages: [planMessageOf({ id: "Msg7", message_id: "m7@example.com", flagged: true })],
    },
    {
      action: "delete",
      target: TRASH,
      rationale: "Phishing: impersonates the bank's security team.",
      messages: [
        planMessageOf({
          id: "Msg8",
          message_id: "e81f.alert@anz-secure.co",
          withheld: { reason: "hostile", detail: "deception_cues" },
          from: { name: "ANZ Security", email: "alert@anz-secure.co" },
          subject: "Verify your account",
        }),
      ],
    },
  ];
  return {
    conversation: "01JC8Z",
    now: new Date("2026-10-30T14:05:12.345Z"),
    lines,
    withheld: [
      planMessageOf({
        id: "Msg9",
        message_id: "m9@example.net",
        withheld: { reason: "reported", detail: "phishing" },
        from: { name: "Prize Desk", email: "win@example.net" },
        subject: "You have won",
      }),
    ],
    withheldMissing: 1,
    withheldOverflow: 0,
  };
}
