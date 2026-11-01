import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { HOST_CONTEXT_KIND, hostContextNote } from "../src/conversation-context.ts";
import { isRecord } from "../src/json.ts";
import { encodeLine } from "../src/ndjson.ts";
import {
  FrameRefused,
  HOST_CONTEXT_BYTES,
  parseClientMessage,
  parseConnectionMessage,
  parseFirstLineFrame,
  requestIdOf,
  requestIdVerified,
  topicNameOf,
  type AdmissionMessage,
  type AdmissionStatus,
} from "../src/protocol.ts";
import { NAME_RULE } from "./harness-fixture.ts";

describe("parseClientMessage", () => {
  it.each([
    [{ type: "input", content: "hi" }],
    [{ type: "input", content: "hi", requestId: "r1" }],
    [{ type: "abort" }],
    [{ type: "compact" }],
    [{ type: "compact", instructions: "keep test names" }],
    [{ type: "orient" }],
  ])("accepts %j", (message) => {
    expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
  });

  it.each([
    ["not json", /JSON/],
    ['{"type":"input"}', /content/],
    ['{"type":"input","content":3}', /content/],
    ['{"type":"compact","instructions":1}', /instructions/],
    ['{"type":"warp"}', /warp/],
    ["[]", /object/],
  ])("rejects %s", (line, reason) => {
    expect(() => parseClientMessage(line)).toThrow(reason);
  });
});

/** The message `read` throws; "" when it throws nothing. */
function errorOf(read: () => unknown): string {
  try {
    read();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

describe("parseConnectionMessage", () => {
  it.each([
    [{ type: "attach" }, { kind: "root" }],
    [
      { type: "attach", conversation: 3 },
      { kind: "existing", id: 3 },
    ],
    [{ type: "attach", new: true }, { kind: "new" }],
    [
      { type: "attach", new: true, cwd: "/tmp/work" },
      { kind: "new", cwd: "/tmp/work" },
    ],
    [
      { type: "attach", new: true, cwd: "" },
      { kind: "new", cwd: "" },
    ],
    [
      { type: "attach", new: true, cwd: "  /tmp/work  " },
      { kind: "new", cwd: "  /tmp/work  " },
    ],
    [
      { type: "attach", topic: "work" },
      { kind: "topic", name: "work", new: false },
    ],
    [
      { type: "attach", topic: "default" },
      { kind: "topic", name: "default", new: false },
    ],
    [
      { type: "attach", topic: "work", new: true },
      { kind: "topic", name: "work", new: true },
    ],
    [
      { type: "attach", topic: "work", new: true, cwd: "/tmp/work" },
      { kind: "topic", name: "work", new: true, cwd: "/tmp/work" },
    ],
  ])("accepts %j", (message, target) => {
    expect(parseConnectionMessage(JSON.stringify(message))).toEqual({ type: "attach", target });
  });

  it.each([
    [{ type: "attach", conversation: 1, new: true }],
    [{ type: "attach", cwd: "/tmp" }],
    [{ type: "attach", conversation: 1, cwd: "/tmp" }],
    [{ type: "attach", new: false }],
    [{ type: "attach", new: 1 }],
    [{ type: "attach", new: "true" }],
    [{ type: "attach", new: null }],
    [{ type: "attach", conversation: 0 }],
    [{ type: "attach", conversation: -1 }],
    [{ type: "attach", conversation: 1.5 }],
    [{ type: "attach", conversation: 2 ** 53 }],
    [{ type: "attach", conversation: "3" }],
    [{ type: "attach", conversation: null }],
    [{ type: "attach", new: true, cwd: 1 }],
    [{ type: "attach", new: true, cwd: null }],
    [{ type: "attach", new: true, cwd: true }],
    [{ type: "attach", conversation: 1, topic: "work" }],
    [{ type: "attach", topic: "work", cwd: "/tmp" }],
    [{ type: "attach", topic: "work", new: false }],
    [{ type: "attach", topic: "work", new: true, cwd: 1 }],
    [{ type: "attach", topic: "work", new: true, cwd: null }],
  ])("refuses %j", (message) => {
    expect(() => parseConnectionMessage(JSON.stringify(message))).toThrow(FrameRefused);
  });

  const CONTROL_REFUSAL = "topic: cwd must not contain a control character";
  const TOOLSET_CONTROL_REFUSAL = "topic: toolset must not contain a control character";
  const MODEL_CONTROL_REFUSAL = "topic: model must not contain a control character";

  /** Every refusal of the widened frames, in design sec-4's words (PHASE-03 EX-1). */
  it.each([
    ['{"type":"attach","conversation":0}', "attach: conversation must be a positive integer"],
    ['{"type":"attach","topic":"A"}', `attach: ${NAME_RULE}`],
    [
      '{"type":"attach","topic":"work","conversation":1}',
      "attach: conversation and topic are exclusive",
    ],
    ['{"type":"attach","topic":"work","cwd":"/tmp"}', "attach: cwd needs new"],
    ['{"type":"attach","topic":"work","new":false}', "attach: new must be true"],
    ['{"type":"attach","topic":"work","new":true,"cwd":1}', "attach: cwd must be a string"],
    ['{"type":"list","topic":"work","topics":true}', "list: topic and topics are exclusive"],
    ['{"type":"list","topics":false}', "list: topics must be true"],
    ['{"type":"list","topics":"yes"}', "list: topics must be true"],
    // `models` is read exactly as `topics`: it must be the boolean `true` (PHASE-06 VT-1).
    ['{"type":"list","models":false}', "list: models must be true"],
    ['{"type":"list","models":"yes"}', "list: models must be true"],
    ['{"type":"list","topic":"A"}', `list: ${NAME_RULE}`],
    ['{"type":"list","page":2}', "list: unknown key page"],
    ['{"type":"list","conversation":3}', "list: unknown key conversation"],
    ['{"type":"topic","name":"default"}', "topic: default is reserved"],
    ['{"type":"topic","name":"default","cwd":"/tmp"}', "topic: default is reserved"],
    ['{"type":"topic","name":"work","cwd":1}', "topic: cwd must be a string or null"],
    ['{"type":"topic","name":"work","cwd":false}', "topic: cwd must be a string or null"],
    // A directory is one field of a `--topics` line: no tab, newline or other control.
    ['{"type":"topic","name":"work","cwd":"/a\\tb"}', CONTROL_REFUSAL],
    ['{"type":"topic","name":"work","cwd":"/a\\nb"}', CONTROL_REFUSAL],
    ['{"type":"topic","name":"work","cwd":"/a\\u007fb"}', CONTROL_REFUSAL],
    // A toolset is one field of a `--topics` line too: no tab, newline or other control.
    // The frame does not judge the name itself: the profile's policy does, in setTopic.
    ['{"type":"topic","name":"work","toolset":1}', "topic: toolset must be a string or null"],
    ['{"type":"topic","name":"work","toolset":false}', "topic: toolset must be a string or null"],
    [
      '{"type":"topic","name":"work","toolset":["mail"]}',
      "topic: toolset must be a string or null",
    ],
    ['{"type":"topic","name":"work","toolset":"mai\\tl"}', TOOLSET_CONTROL_REFUSAL],
    ['{"type":"topic","name":"work","toolset":"mai\\nl"}', TOOLSET_CONTROL_REFUSAL],
    ['{"type":"topic","name":"work","toolset":"mai\\u007fl"}', TOOLSET_CONTROL_REFUSAL],
    // A model is one field of a prospective `--topics` line too (SL-010 PHASE-02 VT-3).
    // The frame does not judge the ref itself: the catalog does, in setTopic.
    ['{"type":"topic","name":"work","model":1}', "topic: model must be a string or null"],
    ['{"type":"topic","name":"work","model":false}', "topic: model must be a string or null"],
    [
      '{"type":"topic","name":"work","model":["gateway/x"]}',
      "topic: model must be a string or null",
    ],
    ['{"type":"topic","name":"work","model":"gate\\tway/x"}', MODEL_CONTROL_REFUSAL],
    ['{"type":"topic","name":"work","model":"gate\\nway/x"}', MODEL_CONTROL_REFUSAL],
    ['{"type":"topic","name":"work","model":"gate\\u007fway/x"}', MODEL_CONTROL_REFUSAL],
    ['{"type":"topic","name":"A"}', `topic: ${NAME_RULE}`],
    ['{"type":"topic"}', `topic: ${NAME_RULE}`],
    ['{"type":"topic","name":"work","conversation":3}', "topic: unknown key conversation"],
  ])("names the frame that refused %s", (line, message) => {
    expect(errorOf(() => parseConnectionMessage(line))).toBe(message);
  });

  // VT-1: `models` is a third question, so any two of `topic`, `topics` and
  // `models` are a refusal that names the clash (the pair's wording is free).
  it.each([
    '{"type":"list","models":true,"topic":"work"}',
    '{"type":"list","models":true,"topics":true}',
  ])("refuses the exclusive pair %s, naming the clash", (line) => {
    const message = errorOf(() => parseConnectionMessage(line));
    expect(message).toMatch(/^list: [a-z-]+ and [a-z-]+ are exclusive$/);
    expect(message).toMatch(/models/);
    expect(message).toMatch(/topics?/);
  });

  // All three at once is still one refusal: naming the pair it names is enough.
  it("refuses every question at once, naming the clash", () => {
    expect(
      errorOf(() =>
        parseConnectionMessage('{"type":"list","topic":"work","models":true,"topics":true}'),
      ),
    ).toMatch(/^list: [a-z-]+ and [a-z-]+ are exclusive$/);
  });

  it.each([
    [{ type: "list" }, { type: "list", query: { kind: "all" } }],
    [
      { type: "list", topic: "work" },
      { type: "list", query: { kind: "topic", name: "work" } },
    ],
    [
      { type: "list", topics: true },
      { type: "list", query: { kind: "topics" } },
    ],
    // The catalog's chat-model refs are a third question, its own query kind (VT-1).
    [
      { type: "list", models: true },
      { type: "list", query: { kind: "models" } },
    ],
    [
      { type: "topic", name: "work" },
      { type: "topic", name: "work" },
    ],
    [
      { type: "topic", name: "work", cwd: "/tmp" },
      { type: "topic", name: "work", cwd: "/tmp" },
    ],
    [
      { type: "topic", name: "work", cwd: null },
      { type: "topic", name: "work", cwd: null },
    ],
    [
      { type: "topic", name: "work", cwd: "" },
      { type: "topic", name: "work", cwd: "" },
    ],
    // `toolset` is parsed exactly as `cwd`: a string sets it, `null` clears it (PHASE-04 VT-1).
    [
      { type: "topic", name: "work", toolset: "mail" },
      { type: "topic", name: "work", toolset: "mail" },
    ],
    [
      { type: "topic", name: "work", toolset: null },
      { type: "topic", name: "work", toolset: null },
    ],
    [
      { type: "topic", name: "work", toolset: "" },
      { type: "topic", name: "work", toolset: "" },
    ],
    [
      { type: "topic", name: "work", cwd: "/tmp", toolset: "mail" },
      { type: "topic", name: "work", cwd: "/tmp", toolset: "mail" },
    ],
    // `model` is parsed exactly as `cwd` and `toolset`: a string sets it, `null` clears it (VT-3).
    [
      { type: "topic", name: "work", model: "gateway/openai-david/gpt-6.1-terra" },
      { type: "topic", name: "work", model: "gateway/openai-david/gpt-6.1-terra" },
    ],
    [
      { type: "topic", name: "work", model: null },
      { type: "topic", name: "work", model: null },
    ],
    [
      { type: "topic", name: "work", cwd: "/tmp", toolset: "mail", model: "gateway/x" },
      { type: "topic", name: "work", cwd: "/tmp", toolset: "mail", model: "gateway/x" },
    ],
  ])("parses %j as the frame it is", (message, frame) => {
    expect(parseConnectionMessage(JSON.stringify(message))).toEqual(frame);
  });

  it("leaves toolset and model out of a frame that left them out, so absent stays absent (VT-1, VT-3)", () => {
    const frame = parseConnectionMessage('{"type":"topic","name":"work","cwd":"/tmp"}');
    expect(Object.hasOwn(frame, "toolset")).toBe(false);
    expect(Object.hasOwn(frame, "model")).toBe(false);
  });

  it.each([
    [{ type: "input", content: "hi" }],
    [{ type: "input", content: "hi", requestId: "r1" }],
    [{ type: "abort" }],
    [{ type: "compact" }],
    [{ type: "compact", instructions: "keep test names" }],
    [{ type: "orient" }],
  ])("parses %j as parseClientMessage does", (message) => {
    const line = JSON.stringify(message);
    expect(parseConnectionMessage(line)).toEqual(parseClientMessage(line));
  });

  it.each([
    "not json",
    "[]",
    '{"type":"input"}',
    '{"type":"input","content":3}',
    '{"type":"warp"}',
  ])("keeps parseClientMessage's error for %s", (line) => {
    expect(errorOf(() => parseConnectionMessage(line))).toBe(
      errorOf(() => parseClientMessage(line)),
    );
  });

  it("reports a non-frame parse error, not a FrameRefused", () => {
    let thrown: unknown;
    try {
      parseConnectionMessage('{"type":"warp"}');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(FrameRefused);
  });

  it("leaves parseClientMessage unaware of the first-line frames", () => {
    expect(() => parseClientMessage('{"type":"attach"}')).toThrow('unknown message type "attach"');
    expect(() => parseClientMessage('{"type":"list"}')).toThrow('unknown message type "list"');
    expect(() => parseClientMessage('{"type":"topic","name":"work"}')).toThrow(
      'unknown message type "topic"',
    );
  });
});

/** The name rule: one validator for the parser and the client (PHASE-03 EX-7, VT-4). */
describe("topicNameOf", () => {
  it.each(["a", "0", "a.b_c-d", "default", "a".repeat(64)])("accepts %j", (name) => {
    expect(topicNameOf(name)).toBe(name);
  });

  it.each([
    "",
    "a".repeat(65),
    "A",
    "Work",
    ".work",
    "-work",
    "_work",
    "work ",
    " work",
    "work/x",
    "work:x",
    "wörk",
    "work\n",
  ])("refuses %j: topic must match the rule", (name) => {
    expect(() => topicNameOf(name)).toThrow(NAME_RULE);
  });

  it.each([[undefined], [null], [3], [true], [[]], [{}]])("refuses the non-name %j", (name) => {
    expect(() => topicNameOf(name)).toThrow(NAME_RULE);
  });
});

/** The daemon's dispatch table has one row per frame here (SL-003 PHASE-02, design sec-4). */
describe("parseFirstLineFrame", () => {
  it.each([
    [{ type: "attach" }, { kind: "root" }],
    [
      { type: "attach", conversation: 3 },
      { kind: "existing", id: 3 },
    ],
    [
      { type: "attach", new: true, cwd: "/tmp/work" },
      { kind: "new", cwd: "/tmp/work" },
    ],
  ])("parses the attach frame %j", (message, target) => {
    expect(parseFirstLineFrame(message)).toEqual({ type: "attach", target });
  });

  it("parses the list frame", () => {
    expect(parseFirstLineFrame({ type: "list" })).toEqual({
      type: "list",
      query: { kind: "all" },
    });
  });

  it("parses the topic frame into a TopicMessage", () => {
    expect(parseFirstLineFrame({ type: "topic", name: "work" })).toEqual({
      type: "topic",
      name: "work",
    });
  });

  it.each([[{ type: "input", content: "hi" }], [{ type: "abort" }], [{ type: "warp" }], [{}]])(
    "leaves %j to the client parser",
    (message) => {
      expect(parseFirstLineFrame(message)).toBeUndefined();
    },
  );

  // parseConnectionMessage's table covers every refusal; this proves the path is shared.
  it("refuses a malformed first-line frame strictly rather than leaving it to the client", () => {
    expect(errorOf(() => parseFirstLineFrame({ type: "list", page: 2 }))).toBe(
      "list: unknown key page",
    );
  });
});

// ---------------------------------------------------------------------------
// SL-013 PHASE-02 (VT-1): capability negotiation, negotiated input fields and
// the canonical request identity. The parser is the strict boundary: malformed
// capabilities and negotiated fields are refused before a daemon can act on
// them. Request ids stay opaque to legacy connections, so the canonical helper
// is the place the exact 97-byte nonce.digest spelling is asserted.
// ---------------------------------------------------------------------------

const CAPABILITY = "sl013-v1";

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

/** The digest input design sec-6 fixes: `SL013/1\n`, then content, mode and context fields. */
const canonicalDigest = (input: {
  content: string;
  mode?: string;
  hostContext?: string | null;
}): string => {
  const mode = input.mode ?? "followUp";
  const payload = Buffer.concat([
    Buffer.from("SL013/1\n"),
    canonicalField(Buffer.from(input.content, "utf8")),
    canonicalField(Buffer.from(mode, "utf8")),
    canonicalField(canonicalContext(input.hostContext)),
  ]);
  return createHash("sha256").update(payload).digest("hex");
};

const NONCE = "0123456789abcdef0123456789abcdef";
const requestIdFor = (input: {
  content: string;
  mode?: string;
  hostContext?: string | null;
}): string => `${NONCE}.${canonicalDigest(input)}`;

describe("SL-013 PHASE-02: attach capabilities", () => {
  it.each([
    [
      { type: "attach", capabilities: [CAPABILITY] },
      { type: "attach", target: { kind: "root" }, capabilities: [CAPABILITY] },
    ],
    [
      { type: "attach", conversation: 3, capabilities: [CAPABILITY] },
      { type: "attach", target: { kind: "existing", id: 3 }, capabilities: [CAPABILITY] },
    ],
    [
      { type: "attach", new: true, cwd: "/tmp/w", capabilities: [CAPABILITY] },
      {
        type: "attach",
        target: { kind: "new", cwd: "/tmp/w" },
        capabilities: [CAPABILITY],
      },
    ],
  ])("parses the exact requested grant on %j", (message, frame) => {
    expect(parseConnectionMessage(JSON.stringify(message))).toEqual(frame);
  });

  it("leaves the capability key absent when the client did not ask (legacy)", () => {
    const frame = parseConnectionMessage('{"type":"attach"}');
    expect(Object.hasOwn(frame, "capabilities")).toBe(false);
  });

  it.each([
    { capabilities: CAPABILITY },
    { capabilities: null },
    { capabilities: ["sl013-v2"] },
    { capabilities: [CAPABILITY, "sl013-v2"] },
    { capabilities: [1] },
    { capabilities: [] },
  ])("refuses the malformed or unknown request %j", (extra) => {
    expect(() => parseConnectionMessage(JSON.stringify({ type: "attach", ...extra }))).toThrow(
      FrameRefused,
    );
  });

  it("refuses an unknown capability by name, not by attaching root", () => {
    expect(() => parseConnectionMessage('{"type":"attach","capabilities":["sl013-v2"]}')).toThrow(
      /capabilit/,
    );
  });
});

describe("SL-013 PHASE-02: negotiated input fields", () => {
  it("parses mode and each three-way host context shape", () => {
    const modes = [
      ["steer", "/tmp/S:work"],
      ["followUp", null],
    ] as const;
    for (const [mode, hostContext] of modes) {
      const message = {
        type: "input",
        content: "  exact content\n",
        requestId: requestIdFor({ content: "  exact content\n", mode, hostContext }),
        mode,
        hostContext,
      };
      expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
    }

    const omitted = {
      type: "input",
      content: "hi",
      requestId: requestIdFor({ content: "hi", mode: "followUp" }),
      mode: "followUp",
    };
    const parsed = parseClientMessage(JSON.stringify(omitted));
    expect(parsed).toEqual(omitted);
    expect(Object.hasOwn(parsed, "hostContext")).toBe(false);
  });

  it("keeps a string context verbatim, including controls and marker-leading paths", () => {
    for (const hostContext of ["", "/tmp/a\u0000b", "A", "N", "S/tmp/work", "w\u00f6rk/\u65e5"]) {
      const message = {
        type: "input",
        content: "hi",
        requestId: requestIdFor({ content: "hi", mode: "followUp", hostContext }),
        mode: "followUp",
        hostContext,
      };
      expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
    }
  });

  it.each([
    { mode: "Steer" },
    { mode: "followup" },
    { mode: "" },
    { mode: null },
    { mode: 1 },
    { hostContext: 1 },
    { hostContext: true },
    { hostContext: [] },
    { hostContext: {} },
  ])("refuses the invalid negotiated field %j", (extra) => {
    expect(() =>
      parseClientMessage(JSON.stringify({ type: "input", content: "hi", ...extra })),
    ).toThrow(/mode|hostContext|context/);
  });

  it("accepts exactly 4096 UTF-8 bytes and refuses 4097", () => {
    const atLimit = "\u00e9".repeat(2048);
    expect(Buffer.byteLength(atLimit, "utf8")).toBe(4096);
    const accepted = {
      type: "input",
      content: "hi",
      requestId: requestIdFor({ content: "hi", mode: "followUp", hostContext: atLimit }),
      mode: "followUp",
      hostContext: atLimit,
    };
    expect(parseClientMessage(JSON.stringify(accepted))).toEqual(accepted);

    const overLimit = `${atLimit}a`;
    expect(Buffer.byteLength(overLimit, "utf8")).toBe(4097);
    expect(() =>
      parseClientMessage(
        JSON.stringify({
          type: "input",
          content: "hi",
          requestId: requestIdFor({ content: "hi", mode: "followUp", hostContext: overLimit }),
          mode: "followUp",
          hostContext: overLimit,
        }),
      ),
    ).toThrow(/hostContext|4096|bytes/);
  });
});

describe("SL-013 PHASE-02: canonical request identity", () => {
  // Byte-level vectors from design sec-6. `hi` absent context normalizes the
  // omitted mode to followUp; explicit followUp must hash identically.
  const VECTORS = [
    [
      "omitted mode and absent context",
      { content: "hi" },
      "11f86fb58b6a4beadd97fa9ac24ab9ffa5b3f74434cc65bbf6ca2a6266e7abe8",
    ],
    [
      "explicit followUp",
      { content: "hi", mode: "followUp" },
      "11f86fb58b6a4beadd97fa9ac24ab9ffa5b3f74434cc65bbf6ca2a6266e7abe8",
    ],
    [
      "steer",
      { content: "hi", mode: "steer" },
      "84b1d354ec87b605bfeff8035642825431d8932baa322b6afc35092ce3a62644",
    ],
    [
      "explicit null",
      { content: "hi", hostContext: null },
      "adf436deb913ed6bebe4a86e335e1b05d8e82e87cddb760a2013784240d73a21",
    ],
    [
      "string",
      { content: "hi", hostContext: "/tmp/x" },
      "b88b4ee34f0bb9781b6f6b0d0bbff20433029a6529322052e6cd4abf9bbfdc45",
    ],
    [
      "S marker",
      { content: "hi", hostContext: "S/tmp/x" },
      "ff4d9b1e38b584784579b70532d3a3f931531bc4d8c818bfc2b5b247072a4c40",
    ],
    [
      "multibyte content and context",
      { content: "h\u00e9llo", hostContext: "/tmp/\u65e5\u672c" },
      "36b5dcbc728e585da8ae18153d5c77d5ecf6e6b67a68b56597e676a53090fe75",
    ],
  ] as const;

  it.each(VECTORS)("hashes %s to the exact 97-byte id", (_name, input, digest) => {
    const id = requestIdOf(NONCE, input);
    expect(id).toBe(`${NONCE}.${digest}`);
    expect(id).toHaveLength(97);
    expect(id).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}$/);
  });

  it("keeps absent, null and string context distinct", () => {
    const ids = [
      requestIdOf(NONCE, { content: "hi", mode: "followUp" }),
      requestIdOf(NONCE, { content: "hi", mode: "followUp", hostContext: null }),
      requestIdOf(NONCE, { content: "hi", mode: "followUp", hostContext: "" }),
      requestIdOf(NONCE, { content: "hi", mode: "followUp", hostContext: "S" }),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ---------------------------------------------------------------------------
// SL-013 PHASE-04 (VT-2): the host-context note's encoding and the admission
// frame. A note is a separate durable write whose value is JSON, so its
// representation is asserted on its own: quotes, delimiters, the context
// markers, newlines, controls and multibyte text stay data, and the size bound
// stays the frame's.
// ---------------------------------------------------------------------------

describe("SL-013 PHASE-04: the host-context note", () => {
  it("names its kind and encodes the host namespace explicitly", () => {
    expect(HOST_CONTEXT_KIND).toBe("malebolge.host-context");
    const note = hostContextNote("/tmp/work");
    expect(note.data).toEqual({ host: { path: "/tmp/work" } });
    expect(JSON.parse(note.content)).toEqual({ host: { path: "/tmp/work" } });
  });

  it("encodes a clear as an explicit null path", () => {
    const note = hostContextNote(null);
    expect(note.data).toEqual({ host: { path: null } });
    expect(JSON.parse(note.content)).toEqual({ host: { path: null } });
  });

  it.each([
    ["quotes", '"quoted"'],
    ["a JSON-looking value", "{host:{path:1}}"],
    ["a backslash", "back\\slash"],
    ["a newline", "line\nbreak"],
    ["control characters", "\u0000\u001f"],
    ["the absent marker", "A"],
    ["the null marker", "N"],
    ["the string marker", "S/tmp/work"],
    ["a bare marker", "S"],
    ["multibyte text", "w\u00f6rk/\u65e5"],
  ])("keeps %s as data", (_name, path) => {
    const note = hostContextNote(path);
    expect(note.data).toEqual({ host: { path } });
    expect(JSON.parse(note.content)).toEqual({ host: { path } });
    // JSON escaping, not raw bytes: a note never carries a line break or a raw control.
    expect(note.content).not.toMatch(/[\u0000-\u001f]/u);
  });

  it("accepts a 4096-byte path and refuses 4097 at the frame", () => {
    const atLimit = "a".repeat(HOST_CONTEXT_BYTES);
    expect(Buffer.byteLength(atLimit, "utf8")).toBe(4096);
    const note = hostContextNote(atLimit);
    expect(JSON.parse(note.content)).toEqual({ host: { path: atLimit } });
    // The note is bounded by the path it carries plus its own short JSON envelope.
    expect(Buffer.byteLength(note.content, "utf8")).toBeLessThanOrEqual(HOST_CONTEXT_BYTES + 64);

    const overLimit = `${atLimit}a`;
    expect(Buffer.byteLength(overLimit, "utf8")).toBe(4097);
    const requestId = requestIdFor({ content: "hi", mode: "followUp", hostContext: overLimit });
    expect(() =>
      parseClientMessage(
        JSON.stringify({
          type: "input",
          content: "hi",
          mode: "followUp",
          hostContext: overLimit,
          requestId,
        }),
      ),
    ).toThrow(/hostContext|4096|bytes/);
  });
});

describe("SL-013 PHASE-04: the request id still binds the three-way context", () => {
  const THREE_WAY = [
    ["absent", undefined],
    ["null", null],
    ["string", "/tmp/x"],
  ] as const;

  /** The payload of `hi`, with the context key present only when the sender supplied one. */
  const payload = (
    hostContext: string | null | undefined,
  ): {
    content: string;
    mode: "followUp";
    hostContext?: string | null;
  } =>
    hostContext === undefined
      ? { content: "hi", mode: "followUp" }
      : { content: "hi", mode: "followUp", hostContext };

  it.each(THREE_WAY)(
    "accepts the identical %s context and refuses the other two",
    (_name, hostContext) => {
      const input = payload(hostContext);
      const id = requestIdFor(input);
      expect(requestIdVerified(id, input)).toBe(id);
      for (const [other, value] of THREE_WAY) {
        if (other === _name) {
          continue;
        }
        expect(() => requestIdVerified(id, payload(value))).toThrow(/digest|hostContext|SL013/);
      }
    },
  );
});

describe("SL-013 PHASE-04: the admission frame", () => {
  const STATUSES: readonly AdmissionStatus[] = [
    "refused",
    "queued",
    "placed",
    "done",
    "unanswered-before-placement",
    "unanswered-after-placement",
    "unknown",
  ];

  it("has exactly the seven admission statuses", () => {
    // Exhaustive by construction: a status renamed or added is a compile error here.
    const every: Record<AdmissionStatus, true> = {
      refused: true,
      queued: true,
      placed: true,
      done: true,
      "unanswered-before-placement": true,
      "unanswered-after-placement": true,
      unknown: true,
    };
    expect(Object.keys(every).sort()).toEqual([...STATUSES].sort());
  });

  it("decodes a written frame to the same admission", () => {
    const admission: AdmissionMessage = {
      type: "admission",
      profile: "room",
      conversation: 12,
      requestId: requestIdFor({ content: "hi", hostContext: "/tmp/x" }),
      status: "unanswered-after-placement",
      revision: 3,
    };
    const line = encodeLine(admission);
    expect(line.endsWith("\n")).toBe(true);

    const decoded: unknown = JSON.parse(line);
    expect(decoded).toEqual(admission);
    if (!isRecord(decoded)) {
      throw new Error(`not a record: ${line}`);
    }
    const { type, profile, conversation, requestId, status, revision } = decoded;
    expect(type).toBe("admission");
    expect(profile).toBe("room");
    expect(conversation).toBe(12);
    expect(requestId).toHaveLength(97);
    expect(STATUSES).toContain(status);
    expect(status).toBe("unanswered-after-placement");
    expect(Number.isInteger(revision)).toBe(true);
    expect(Number(revision)).toBeGreaterThanOrEqual(1);
  });
});
