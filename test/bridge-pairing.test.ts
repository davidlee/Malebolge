// SL-009 PHASE-05 VT-4 (the pure pairing rules over plain values) and VT-1
// (`pair` through the real listener: topic, toolset, model, token); PHASE-07 VT-5
// adds the loop budget, refill, the operator hook and the spend's residual.
// Written red first against .doctrine/state/slice/009/briefs/phase-05-contract.md
// and .doctrine/state/slice/009/briefs/phase-07-contract.md.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, ConversationId } from "@earendil-works/pi-durable";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BRIDGE_BODY_MAX_BYTES, capHeadTail } from "../pi-bridge/wire.ts";
import { operatorRefill, submitInbound } from "../src/bridge/inbound.ts";
import type { BridgeHost } from "../src/bridge/listener.ts";
import {
  ackEntry,
  admitTurn,
  allocateShare,
  appendOutbox,
  BRIDGE_OUTBOX_CAP,
  BRIDGE_TURN_BUDGET,
  checkToken,
  endPairing,
  hashToken,
  isBridged,
  mintToken,
  openPairing,
  type PairingDoc,
  pairingDoc,
  pairingSnapshot,
  refill,
} from "../src/bridge/pairing.ts";
import { context } from "../src/context.ts";
import { conversations, isConversationKey } from "../src/conversations.ts";
import { serve } from "../src/daemon.ts";
import { bridgeHost, bridgeWorld } from "./bridge-fixture.ts";
import { lineClient, tempDir } from "./fixtures.ts";
import {
  createConversation,
  FAUX_CATALOG,
  FAUX_MODEL,
  forkConversation,
  openIndexedHarness,
  type TestHarness,
} from "./harness-fixture.ts";
import { WAIT } from "./wake-fixture.ts";

/** The document's initial value, as the contract spells it: no pairing. */
const initialDoc = (): PairingDoc => ({
  tokenHash: "",
  posture: "delegate",
  project: "",
  ended: false,
  nextSeq: 1,
  outbox: [],
  spent: 0,
});

/** A document with a pairing opened on `token`. */
function opened(token = "secret-token"): PairingDoc {
  const doc = initialDoc();
  openPairing(doc, "consult", "proj", token);
  return doc;
}

/** `doc` with `count` unacked entries, seqs 1..count. */
function withEntries(count: number): PairingDoc {
  const doc = opened();
  for (let i = 0; i < count; i++) {
    appendOutbox(doc, "note", `m${String(i + 1)}`);
  }
  return doc;
}

const seqsOf = (doc: PairingDoc): number[] => doc.outbox.map((entry) => entry.seq);
const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

describe("tokens (VT-4)", () => {
  it("hashToken is sha256 hex", () => {
    expect(hashToken("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
    expect(hashToken("abc")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("mintToken is 32 random bytes as base64url, and two mints differ", () => {
    const [a, b] = [mintToken(), mintToken()];
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});

describe("openPairing and isBridged (VT-4)", () => {
  it("the initial value is not bridged", () => {
    expect(isBridged(initialDoc())).toBe(false);
  });

  it("opens a bridged, unended pairing and keeps only the token's hash", () => {
    const doc = opened("secret-token");
    expect(isBridged(doc)).toBe(true);
    expect(doc).toMatchObject({
      tokenHash: hashToken("secret-token"),
      posture: "consult",
      project: "proj",
      ended: false,
      nextSeq: 1,
      outbox: [],
      spent: 0,
    });
    expect(JSON.stringify(doc)).not.toContain("secret-token");
  });

  it("resets a used document to a fresh pairing and keeps nextSeq", () => {
    const doc = withEntries(3);
    doc.spent = 4;
    endPairing(doc);
    openPairing(doc, "delegate", "other", "next-token");
    expect(doc).toEqual({
      tokenHash: hashToken("next-token"),
      posture: "delegate",
      project: "other",
      ended: false,
      nextSeq: 4,
      outbox: [],
      spent: 0,
    });
  });
});

describe("checkToken (VT-4)", () => {
  it("accepts the right token", () => {
    expect(checkToken(opened("t1"), "t1")).toEqual({ ok: true });
  });

  it("refuses the initial value as not a bridged conversation, whatever the token", () => {
    expect(checkToken(initialDoc(), "")).toEqual({
      ok: false,
      reason: "not a bridged conversation",
    });
    expect(checkToken(initialDoc(), "t1")).toEqual({
      ok: false,
      reason: "not a bridged conversation",
    });
  });

  it("refuses a wrong token as bad token", () => {
    expect(checkToken(opened("t1"), "t2")).toEqual({ ok: false, reason: "bad token" });
  });

  it("tells pairing ended only to the holder of the right token", () => {
    const doc = opened("t1");
    endPairing(doc);
    expect(checkToken(doc, "t1")).toEqual({ ok: false, reason: "pairing ended" });
    expect(checkToken(doc, "t2")).toEqual({ ok: false, reason: "bad token" });
  });
});

describe("appendOutbox (VT-4)", () => {
  it("allocates seqs from 1 upward and stores kind and text", () => {
    const doc = opened();
    expect(appendOutbox(doc, "turn", "first")).toEqual({ ok: true, seq: 1, unread: 0 });
    expect(appendOutbox(doc, "note", "second")).toEqual({ ok: true, seq: 2, unread: 1 });
    expect(doc.outbox).toEqual([
      { seq: 1, kind: "turn", text: "first" },
      { seq: 2, kind: "note", text: "second" },
    ]);
    expect(doc.nextSeq).toBe(3);
  });

  it("VT-1: unread counts every unacked entry, notes included", () => {
    const doc = opened();
    expect(appendOutbox(doc, "turn", "ask")).toEqual({ ok: true, seq: 1, unread: 0 });
    expect(appendOutbox(doc, "note", "aside")).toEqual({ ok: true, seq: 2, unread: 1 });
    expect(appendOutbox(doc, "turn", "again")).toEqual({ ok: true, seq: 3, unread: 2 });
  });

  it("VT-1: unread follows entries, not seq arithmetic", () => {
    const doc = opened();
    appendOutbox(doc, "turn", "one");
    // A share burns seq 2 and adds no entry; acking seq 1 leaves one entry.
    expect(allocateShare(doc)).toEqual({ ok: true, id: 2 });
    appendOutbox(doc, "note", "two");
    ackEntry(doc, 1);
    expect(appendOutbox(doc, "turn", "three")).toEqual({ ok: true, seq: 4, unread: 1 });
  });

  it("refuses at the cap, leaving the document unchanged", () => {
    const doc = withEntries(BRIDGE_OUTBOX_CAP);
    const before = structuredClone(doc);
    expect(appendOutbox(doc, "turn", "one too many")).toEqual({
      ok: false,
      reason: "outbox full, pi is not draining",
    });
    expect(doc).toEqual(before);
  });

  it("accepts again once an ack makes room", () => {
    const doc = withEntries(BRIDGE_OUTBOX_CAP);
    ackEntry(doc, 1);
    expect(appendOutbox(doc, "turn", "fits")).toEqual({
      ok: true,
      seq: BRIDGE_OUTBOX_CAP + 1,
      unread: BRIDGE_OUTBOX_CAP - 1,
    });
  });

  it("refuses an unbridged document as not a bridged conversation, ahead of ended", () => {
    const doc = initialDoc();
    endPairing(doc);
    const before = structuredClone(doc);
    expect(appendOutbox(doc, "turn", "nobody is listening")).toEqual({
      ok: false,
      reason: "not a bridged conversation",
    });
    expect(doc).toEqual(before);
  });

  it("refuses an ended pairing, ahead of a full outbox", () => {
    const doc = withEntries(BRIDGE_OUTBOX_CAP);
    endPairing(doc);
    const before = structuredClone(doc);
    expect(appendOutbox(doc, "turn", "late")).toEqual({ ok: false, reason: "pairing ended" });
    expect(doc).toEqual(before);
  });

  it("stores an over-long text head-and-tail capped within the body cap", () => {
    const doc = opened();
    const long = `${"head ".repeat(BRIDGE_BODY_MAX_BYTES)}tail`;
    appendOutbox(doc, "turn", long);
    const stored = doc.outbox[0]?.text ?? "";
    expect(bytes(stored)).toBeLessThanOrEqual(BRIDGE_BODY_MAX_BYTES);
    expect(stored).toBe(capHeadTail(long, BRIDGE_BODY_MAX_BYTES));
    expect(stored.startsWith("head ")).toBe(true);
    expect(stored.endsWith("tail")).toBe(true);
  });

  it("stores a text within the cap as it is", () => {
    const doc = opened();
    const exact = "x".repeat(BRIDGE_BODY_MAX_BYTES);
    appendOutbox(doc, "note", exact);
    expect(doc.outbox[0]?.text).toBe(exact);
  });
});

describe("allocateShare (SL-014 PHASE-01 VT-1)", () => {
  it("hands out increasing ids from nextSeq", () => {
    const doc = opened();
    expect(allocateShare(doc)).toEqual({ ok: true, id: 1 });
    expect(allocateShare(doc)).toEqual({ ok: true, id: 2 });
    expect(doc.nextSeq).toBe(3);
  });

  it("interleaves with appendOutbox's seqs", () => {
    const doc = opened();
    expect(allocateShare(doc)).toEqual({ ok: true, id: 1 });
    expect(appendOutbox(doc, "note", "between")).toEqual({ ok: true, seq: 2, unread: 0 });
    expect(allocateShare(doc)).toEqual({ ok: true, id: 3 });
  });

  it("leaves the outbox untouched", () => {
    const doc = withEntries(2);
    const before = structuredClone(doc.outbox);
    expect(allocateShare(doc)).toEqual({ ok: true, id: 3 });
    expect(doc.outbox).toEqual(before);
    expect(seqsOf(doc)).toEqual([1, 2]);
  });

  it("continues the ids across a re-pair", () => {
    const doc = withEntries(2);
    expect(allocateShare(doc)).toEqual({ ok: true, id: 3 });
    openPairing(doc, "delegate", "other", "next-token");
    expect(allocateShare(doc)).toEqual({ ok: true, id: 4 });
  });

  it("still allocates when the outbox is at the cap: it delivers nothing", () => {
    const doc = withEntries(BRIDGE_OUTBOX_CAP);
    expect(allocateShare(doc)).toEqual({ ok: true, id: BRIDGE_OUTBOX_CAP + 1 });
    expect(doc.outbox).toHaveLength(BRIDGE_OUTBOX_CAP);
  });

  it("refuses an unbridged document as not a bridged conversation, ahead of ended", () => {
    const doc = initialDoc();
    endPairing(doc);
    const before = structuredClone(doc);
    expect(allocateShare(doc)).toEqual({ ok: false, reason: "not a bridged conversation" });
    expect(doc).toEqual(before);
  });

  it("refuses an ended pairing, leaving the document unchanged", () => {
    const doc = withEntries(2);
    endPairing(doc);
    const before = structuredClone(doc);
    expect(allocateShare(doc)).toEqual({ ok: false, reason: "pairing ended" });
    expect(doc).toEqual(before);
  });
});

describe("ackEntry (VT-4)", () => {
  it("removes exactly the entry with that seq", () => {
    const doc = withEntries(3);
    expect(ackEntry(doc, 2)).toBe(true);
    expect(seqsOf(doc)).toEqual([1, 3]);
  });

  it.each([
    ["an unknown seq", 99],
    ["a seq past the allocator", 4],
    ["seq 0", 0],
  ])("%s is a no-op that answers false", (_, seq) => {
    const doc = withEntries(3);
    const before = structuredClone(doc);
    expect(ackEntry(doc, seq)).toBe(false);
    expect(doc).toEqual(before);
  });

  it("a repeated ack is a no-op that answers false", () => {
    const doc = withEntries(3);
    ackEntry(doc, 2);
    const before = structuredClone(doc);
    expect(ackEntry(doc, 2)).toBe(false);
    expect(doc).toEqual(before);
  });

  it("never reuses a seq after an ack", () => {
    const doc = withEntries(2);
    ackEntry(doc, 1);
    ackEntry(doc, 2);
    expect(appendOutbox(doc, "turn", "later")).toEqual({ ok: true, seq: 3, unread: 0 });
    expect(seqsOf(doc)).toEqual([3]);
  });
});

describe("the turn budget (VT-4)", () => {
  it("is ten turns", () => {
    expect(BRIDGE_TURN_BUDGET).toBe(10);
  });

  it("admits the budget, then refuses without spending more", () => {
    const doc = opened();
    for (let i = 1; i <= BRIDGE_TURN_BUDGET; i++) {
      expect(admitTurn(doc)).toEqual({ ok: true });
      expect(doc.spent).toBe(i);
    }
    expect(admitTurn(doc)).toEqual({
      ok: false,
      reason: "budget exhausted, waiting on the operator",
    });
    expect(doc.spent).toBe(BRIDGE_TURN_BUDGET);
  });

  it("refill resets spent, and turns are admitted again", () => {
    const doc = opened();
    for (let i = 0; i < BRIDGE_TURN_BUDGET; i++) {
      admitTurn(doc);
    }
    refill(doc);
    expect(doc.spent).toBe(0);
    expect(admitTurn(doc)).toEqual({ ok: true });
    expect(doc.spent).toBe(1);
  });

  it("refill leaves the rest of the document alone", () => {
    const doc = withEntries(2);
    doc.spent = 5;
    const before = structuredClone(doc);
    refill(doc);
    expect(doc).toEqual({ ...before, spent: 0 });
  });
});

describe("endPairing (VT-4)", () => {
  it("ends the pairing, idempotently", () => {
    const doc = opened();
    endPairing(doc);
    endPairing(doc);
    expect(doc.ended).toBe(true);
  });
});

describe("the pairing document's scope (VT-4)", () => {
  it("a plain conversation holds the initial value, so it is not bridged", async () => {
    const world = await bridgeWorld();
    const plain = await world.plainConversation();
    expect(await world.pairingOf(plain)).toEqual(initialDoc());
    expect(isBridged(await world.pairingOf(plain))).toBe(false);
  });

  it("a fork of a bridged conversation is not bridged and inherits no token hash", async () => {
    const world = await bridgeWorld();
    const { conversation } = await world.pair("delegate", "alpha");
    const fork = await forkConversation(world.test.harness, await world.openDurable(conversation));
    const doc = await world.pairingOf(String(fork.id));
    expect(isBridged(doc)).toBe(false);
    expect(doc.tokenHash).toBe("");
  });
});

/** A fresh ownerless conversation with a pairing opened on `token`, `spent` turns already spent. */
async function bridgedConversation(test: TestHarness, spent = 0): Promise<Conversation> {
  const conversation = await createConversation(test.harness);
  await test.harness.commit(async (tx) => {
    const doc = await pairingDoc(tx, conversation.id);
    openPairing(doc, "delegate", "proj", "token");
    for (let i = 0; i < spent; i++) {
      admitTurn(doc);
    }
  }, context);
  return conversation;
}

/** The conversation's committed budget, read in a commit. */
const spentOf = (test: TestHarness, conversation: ConversationId): Promise<number> =>
  test.harness.commit(async (tx) => (await pairingDoc(tx, conversation)).spent, context);

/** A daemon frame as the identity decode hands it back. */
const sameFrame = (value: unknown): unknown => value;

/** A conversation key as the wire carries it, through a guard: pi-durable's ids are opaque. */
const conversationIdOf = (conversation: string): ConversationId => {
  const id = Number(conversation);
  if (!isConversationKey(id)) {
    throw new Error(`not a conversation id: ${conversation}`);
  }
  return id;
};

describe("the loop budget (VT-5)", () => {
  it("refuses the 11th turn as budget exhausted, waiting on the operator, and lets notes through", async () => {
    const world = await bridgeWorld();
    world.test.faux.setResponses(
      Array.from({ length: BRIDGE_TURN_BUDGET + 2 }, () => fauxAssistantMessage([fauxText("ok")])),
    );
    const { client, conversation } = await world.pair("delegate", "proj");

    for (let i = 1; i <= BRIDGE_TURN_BUDGET; i++) {
      await client.send({
        type: "post",
        id: `t${String(i)}`,
        kind: "turn",
        text: `turn ${String(i)}`,
      });
      expect(await client.next()).toEqual({ type: "accepted", id: `t${String(i)}` });
    }
    await client.send({ type: "post", id: "t11", kind: "turn", text: "one too many" });
    expect(await client.next()).toEqual({
      type: "refused",
      id: "t11",
      reason: "budget exhausted, waiting on the operator",
    });
    expect((await world.pairingOf(conversation)).spent).toBe(BRIDGE_TURN_BUDGET);

    // A note is not a turn: the exhausted budget does not refuse it.
    await client.send({ type: "post", id: "n1", kind: "note", text: "a note" });
    expect(await client.next()).toEqual({ type: "accepted", id: "n1" });

    // refill answers nothing; the next frame is the next post's own answer.
    await client.send({ type: "refill" });
    await client.send({ type: "post", id: "t12", kind: "turn", text: "after the refill" });
    expect(await client.next()).toEqual({ type: "accepted", id: "t12" });
    expect((await world.pairingOf(conversation)).spent).toBe(1);
  });

  it("operatorRefill restores the budget, and a plain conversation gains no pairing document", async () => {
    const { test, host, conversations: made } = await bridgeHost();
    const bridged = await bridgedConversation(test, BRIDGE_TURN_BUDGET);
    expect(await spentOf(test, bridged.id)).toBe(BRIDGE_TURN_BUDGET);

    await operatorRefill(Promise.resolve(host))(bridged.id);
    expect(await spentOf(test, bridged.id)).toBe(0);

    const plain = await made.open({ kind: "new" });
    await operatorRefill(Promise.resolve(host))(plain.id);
    expect(await pairingSnapshot(test.harness, plain.id)).toBeUndefined();
  });

  it("a submit that throws after the admit leaves the spend incremented (DEC-078)", async () => {
    const { test, host } = await bridgeHost();
    const bridged = await bridgedConversation(test);
    const harness = new Proxy(test.harness, {
      get(target, property, receiver): unknown {
        if (property === "conversation") {
          return (): Promise<never> => Promise.reject(new Error("the submit exploded"));
        }
        // The session's methods brand-check their receiver, so the unwrapped target has
        // to be the one called; only `conversation` is overridden here.
        const member: unknown = Reflect.get(target, property, receiver);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const failing: BridgeHost = { ...host, session: { ...host.session, harness } };

    const check = await submitInbound({ host: failing, watches: new Map() }, bridged.id, {
      kind: "turn",
      text: "hello",
      id: "e1",
    });
    expect(check).toEqual({ ok: false, reason: "the submit exploded" });
    expect(await spentOf(test, bridged.id)).toBe(1);
  });

  it("a duplicate post spends nothing", async () => {
    const world = await bridgeWorld();
    world.test.faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
    const { conversation } = await world.pair("delegate", "proj");
    const inbound = { host: world.host, watches: new Map() };
    const conversationId = conversationIdOf(conversation);

    expect(
      await submitInbound(inbound, conversationId, { kind: "turn", text: "hello", id: "dup" }),
    ).toEqual({ ok: true });
    expect(
      await submitInbound(inbound, conversationId, { kind: "turn", text: "hello", id: "dup" }),
    ).toEqual({ ok: true });
    expect((await world.pairingOf(conversation)).spent).toBe(1);
    // The one turn runs to its end; a second submit would have run a second time.
    await vi.waitFor(async () => {
      const record = await world.test.harness.commit(
        (tx) => tx.submissionByRequest(conversationId, `bridge:${conversation}:dup`),
        context,
      );
      expect(record?.status).toBe("done");
    });
    expect(world.test.faux.state.callCount).toBe(1);
  });
});

describe("the daemon's operator hook (VT-5)", () => {
  it("calls onOperatorInput once per input line, and not for an orient line", async () => {
    const test = await openIndexedHarness([]);
    test.faux.setResponses(Array.from({ length: 3 }, () => fauxAssistantMessage([fauxText("ok")])));
    const { dir, cleanup } = await tempDir();
    onTestFinished(cleanup);
    const socketPath = join(dir, "daemon.sock");
    const onOperatorInput = vi.fn(() => Promise.resolve());
    const server = await serve({
      socketPath,
      conversations: Promise.resolve(
        conversations(test, { model: FAUX_MODEL, cwd: process.cwd() }, "host", FAUX_CATALOG),
      ),
      beforeInput: () => Promise.resolve(),
      orientation: () => Promise.resolve("fresh orientation"),
      modelRefs: () => FAUX_CATALOG.refs(),
      onOperatorInput,
    });
    onTestFinished(server.close);
    const client = await lineClient(socketPath, sameFrame);
    onTestFinished(client.close);

    client.send({ type: "input", content: "hello" });
    await vi.waitFor(() => {
      expect(onOperatorInput).toHaveBeenCalledTimes(1);
    }, WAIT);
    expect(onOperatorInput).toHaveBeenCalledWith(test.root.id);

    // An orient line submits daemon-built content: the operator did not type it.
    client.send({ type: "orient" });
    await vi.waitFor(() => {
      expect(test.faux.state.callCount).toBe(2);
    }, WAIT);
    expect(onOperatorInput).toHaveBeenCalledTimes(1);
  });
});
