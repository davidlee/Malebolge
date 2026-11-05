import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Conversation, defineExtension, MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterEach, describe, expect, it } from "vitest";
import type { Posture } from "../pi-bridge/wire.ts";
import { BOOKMARKS_SECTION } from "../src/bookmarks/extension.ts";
import {
  BRIDGE_ENVIRONMENT,
  BRIDGE_POSTURE_TEXT,
  BRIDGE_UNTRUSTED,
  bridgeExtension,
} from "../src/bridge/extension.ts";
import { BRIDGE_ENTRY_KIND } from "../src/bridge/inbound.ts";
import {
  endPairing,
  isBridged,
  openPairing,
  pairingDoc,
  pairingSnapshot,
} from "../src/bridge/pairing.ts";
import { context } from "../src/context.ts";
import { conversationExtension } from "../src/conversation-context.ts";
import { conversations } from "../src/conversations.ts";
import { cwdExtension } from "../src/cwd.ts";
import { type DaemonParts, daemonExtensions } from "../src/daemon-extensions.ts";
import { isRecord } from "../src/json.ts";
import { MAIL_SECTION, mailExtension } from "../src/mail/extension.ts";
import { MAIL_TAG } from "../src/mail/render.ts";
import { personaExtension } from "../src/persona.ts";
import {
  gitRootDirs,
  nodeSourceReader,
  readSources,
  renderProjectContext,
} from "../src/project-context.ts";
import { DEFAULT_TOPIC } from "../src/protocol.ts";
import { type Skill, skillsExtension } from "../src/skills.ts";
import { selectionOf, toolsetList } from "../src/toolsets.ts";
import { renderBlock } from "../src/untrusted-block.ts";
import { bookmarksPart } from "./bookmarks/bookmark-fixtures.ts";
import { tempDir } from "./fixtures.ts";
import {
  closing,
  FAUX_CATALOG,
  FAUX_MODEL,
  forkConversation,
  openFauxHarness,
  openTestHarness,
  systemPromptSections,
  type TestHarness,
} from "./harness-fixture.ts";
import { fakeMailDeps } from "./mail/mail-fixtures.ts";
import { roomOnlyParts } from "./room-parts-fixture.ts";

/** The host profile: section order is the profile's, and the host installs no tasks or threads. */
const HOST: Pick<DaemonParts, "profile" | "tasks" | "threads" | "bookmarks"> = {
  profile: "host",
  tasks: defineExtension({ name: "tasks" }),
  threads: defineExtension({ name: "threads" }),
  bookmarks: bookmarksPart(),
};

const skill: Skill = {
  name: "alpha",
  description: "Does alpha.",
  file: "/s/SKILL.md",
  hidden: false,
};

const keysOf = (entry: unknown): string[] => (isRecord(entry) ? Object.keys(entry) : []);

/** The cwd sections the prompts `entries` recorded: the lines, none where a prompt carried none. */
const cwdIn = (entries: readonly unknown[]): unknown[] =>
  entries.flatMap((entry) => (isRecord(entry) && "cwd" in entry ? [entry["cwd"]] : []));

describe("cwdExtension", () => {
  it("is one untagged section, worded as pi states it", async () => {
    const sections = cwdExtension().sections ?? [];
    expect(sections.map(({ key, tag }) => [key, tag])).toEqual([["cwd", false]]);
    const test = await openTestHarness([cwdExtension()]);
    await test.root.configure({ cwd: "/work" }, context);
    expect(await systemPromptSections(test)).toEqual([{ cwd: "Current working directory: /work" }]);
  });

  it("states an injected cwd in place of the conversation's, the agent's when none is injected", async () => {
    // Built with a fixed cwd: the section states it though the agent stores another.
    const fixed = await openTestHarness([cwdExtension("/room/home")]);
    await fixed.root.configure({ cwd: "/work" }, context);
    expect(await systemPromptSections(fixed)).toEqual([
      { cwd: "Current working directory: /room/home" },
    ]);

    // Built with none: the conversation agent's cwd, as the host renders it.
    const own = await openTestHarness([cwdExtension()]);
    await own.root.configure({ cwd: "/work" }, context);
    expect(await systemPromptSections(own)).toEqual([{ cwd: "Current working directory: /work" }]);
  });

  it("renders no section when the conversation has no cwd and none is injected", async () => {
    const test = await openTestHarness([cwdExtension()]);
    expect(await systemPromptSections(test)).toEqual([]);
  });
});

describe("conversationExtension", () => {
  it("is one untagged section, stating the conversation and its topic", async () => {
    const sections = conversationExtension.sections ?? [];
    expect(sections.map(({ key, tag }) => [key, tag])).toEqual([["conversation", false]]);
    const test = await openTestHarness([conversationExtension]);
    closing(test.harness);
    expect(await systemPromptSections(test)).toEqual([
      { conversation: `Conversation: ${String(test.root.id)} (topic: ${DEFAULT_TOPIC})` },
    ]);
  });

  it("renders directly after cwd", async () => {
    const test = await openTestHarness(
      daemonExtensions({ ...HOST, personaFiles: () => [], projectContext: undefined, skills: [] }),
    );
    closing(test.harness);
    await test.root.configure({ cwd: "/work" }, context);
    // An empty persona list still renders its section (empty text); skills render none.
    expect((await systemPromptSections(test)).map(keysOf)).toEqual([
      ["persona", "cwd", "conversation", "bookmarks"],
    ]);
  });

  it("states the conversation alone when the index has no entry for it", async () => {
    const test = await openFauxHarness(new MemoryStorage(), {
      extensions: [conversationExtension],
    });
    closing(test.harness);
    expect(await systemPromptSections(test)).toEqual([
      { conversation: `Conversation: ${String(test.root.id)}` },
    ]);
  });
});

describe("daemon system prompt sections", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await cleanup?.();
  });

  const setup = async (): Promise<{ dir: string; persona: string; cwd: string }> => {
    const tmp = await tempDir();
    cleanup = tmp.cleanup;
    const persona = join(tmp.dir, "persona");
    await writeFile(persona, "persona\n");
    await mkdir(join(tmp.dir, ".git"));
    await writeFile(join(tmp.dir, "AGENTS.md"), "be careful\n");
    const cwd = join(tmp.dir, "sub");
    await mkdir(cwd);
    return { dir: tmp.dir, persona, cwd };
  };

  /** The daemon's startup expression. */
  const readContext = async (cwd: string): Promise<string | undefined> =>
    renderProjectContext(await readSources(cwd, gitRootDirs(cwd), nodeSourceReader));

  it("renders persona, project context, skills, cwd, conversation and bookmarks, in that order, for a fresh conversation", async () => {
    const { persona, cwd } = await setup();
    const projectContext = await readContext(cwd);
    expect(projectContext).toContain("be careful");
    const test = await openFauxHarness(new MemoryStorage(), {
      extensions: daemonExtensions({
        ...HOST,
        personaFiles: () => [persona],
        projectContext,
        skills: [skill],
      }),
    });
    await test.root.configure({ cwd }, context);
    const entries = await systemPromptSections(test);
    expect(entries).toHaveLength(1);
    expect(keysOf(entries[0])).toEqual([
      "persona",
      "project_context",
      "skills",
      "cwd",
      "conversation",
      "bookmarks",
    ]);
    expect(entries[0]).toMatchObject({
      persona: "persona\n",
      project_context: `<project_context>\n${String(projectContext)}\n</project_context>`,
      cwd: `Current working directory: ${cwd}`,
      // DEC-055: the bookmarks extension is always installed, so its section always renders.
      bookmarks: `<bookmarks>\n${BOOKMARKS_SECTION}\n</bookmarks>`,
    });
  });

  it("states a created conversation's own cwd, not the daemon default", async () => {
    const test = await openTestHarness(
      daemonExtensions({ ...HOST, personaFiles: () => [], projectContext: undefined, skills: [] }),
    );
    const api = conversations(
      test,
      { model: FAUX_MODEL, cwd: "/daemon-default" },
      "host",
      FAUX_CATALOG,
    );
    const created = await api.open({ kind: "new", cwd: "/own" });
    expect(await systemPromptSections(test, created)).toMatchObject([
      { cwd: "Current working directory: /own" },
    ]);
  });

  it("omits project_context when there is none", async () => {
    const { persona, cwd } = await setup();
    const test = await openFauxHarness(new MemoryStorage(), {
      extensions: daemonExtensions({
        ...HOST,
        personaFiles: () => [persona],
        projectContext: undefined,
        skills: [skill],
      }),
    });
    await test.root.configure({ cwd }, context);
    const entries = await systemPromptSections(test);
    expect(entries.map(keysOf)).toEqual([
      ["persona", "skills", "cwd", "conversation", "bookmarks"],
    ]);
  });

  it("re-sends every section once, in order, to a conversation that already shows persona and skills", async () => {
    const { dir, persona, cwd } = await setup();
    const projectContext = await readContext(cwd);
    // Closing a harness closes its storage, so reopen the daemon's real sqlite file.
    const dbPath = join(dir, "session.db");
    const before = await openFauxHarness(await openNodeSqliteStorage(dbPath), {
      extensions: [personaExtension("persona", [persona]), skillsExtension([skill])],
    });
    expect((await systemPromptSections(before)).map(keysOf)).toEqual([["persona", "skills"]]);

    const after = await openFauxHarness(await openNodeSqliteStorage(dbPath), {
      extensions: daemonExtensions({
        ...HOST,
        personaFiles: () => [persona],
        projectContext,
        skills: [skill],
      }),
    });
    await after.root.configure({ cwd }, context);
    // Oldest first: the fixture lists them newest first.
    const entries = (await systemPromptSections(after)).reverse();
    expect(entries.map(keysOf)).toEqual([
      ["persona", "skills"],
      ["persona", "skills"],
      ["persona", "project_context", "skills", "cwd", "conversation", "bookmarks"],
    ]);
    expect(entries[1]).toEqual({ persona: null, skills: null });
  });
});

describe("the room's fixed cwd in the prompt (SL-013 sec-room-cwd)", () => {
  it("room: states the room home though the conversation stores another cwd, the host its own agent cwd", async () => {
    const room = await openFauxHarness(new MemoryStorage(), {
      extensions: daemonExtensions(partsOf("room", "/room/home")),
    });
    await room.root.configure({ cwd: "/work" }, context);
    const entries = await systemPromptSections(room);
    const keys = entries.flatMap(keysOf);
    // The room's real order: cwd still sits before the conversation line.
    expect(keys).toContain("cwd");
    expect(keys).toContain("conversation");
    expect(keys.indexOf("cwd")).toBeLessThan(keys.indexOf("conversation"));
    expect(cwdIn(entries)).toEqual(["Current working directory: /room/home"]);

    // The same stored cwd on the host: the conversation agent's cwd, as before.
    const host = await openFauxHarness(new MemoryStorage(), {
      extensions: daemonExtensions(partsOf("host")),
    });
    await host.root.configure({ cwd: "/work" }, context);
    expect(cwdIn(await systemPromptSections(host))).toEqual(["Current working directory: /work"]);
  });
});

/**
 * The parts a test daemon builds; the mail extension exists only where the profile allows it,
 * and `fixedCwd` only where the profile has one to inject (the room's home).
 */
const partsOf = (profile: DaemonParts["profile"], fixedCwd?: string): DaemonParts => ({
  personaFiles: () => [],
  projectContext: undefined,
  skills: [],
  profile,
  ...(fixedCwd === undefined ? {} : { fixedCwd }),
  tasks: defineExtension({ name: "tasks" }),
  threads: defineExtension({ name: "threads" }),
  bookmarks: bookmarksPart(),
  ...roomOnlyParts(profile),
});

describe("daemonExtensions tasks", () => {
  const namesOf = (profile: DaemonParts["profile"]): string[] =>
    daemonExtensions(partsOf(profile)).map(({ name }) => name);

  it("VT-3 e: the room installs the tasks extension and the host never does (W10)", () => {
    expect(namesOf("room")).toContain("tasks");
    expect(namesOf("host")).not.toContain("tasks");
  });
});

describe("daemonExtensions bridge (SL-009)", () => {
  it("SL-009 VT-1: the room installs the bridge extension with bridge_post and its section, the host none", () => {
    const installed = daemonExtensions(partsOf("room"));
    const bridge = installed.find(({ name }) => name === "bridge");
    expect(bridge).toBeDefined();
    expect((bridge?.tools ?? []).map(({ name }) => name)).toEqual(["bridge_post", "bridge_share"]);
    expect((bridge?.sections ?? []).map(({ key }) => key)).toEqual(["bridge"]);
    expect(daemonExtensions(partsOf("host")).map(({ name }) => name)).not.toContain("bridge");
  });
});

/**
 * The bridge section a root on the bridge toolset renders: with a pairing in
 * `posture`, or with none when `posture` is undefined. `systemPromptSections`
 * closes the harness it read.
 */
async function bridgeSectionOf(posture?: Posture): Promise<string> {
  const test = await openTestHarness([bridgeExtension("/unused/files")]);
  await test.root.configure({ extensions: selectionOf(["bridge"]) }, context);
  if (posture !== undefined) {
    await test.harness.commit(async (tx) => {
      openPairing(await pairingDoc(tx, test.root.id), posture, "proj", "root-token");
    }, context);
  }
  const sections = await systemPromptSections(test);
  expect(sections).toHaveLength(1);
  const [first] = sections;
  const text = isRecord(first) ? first["bridge"] : undefined;
  if (typeof text !== "string") {
    throw new Error(`no bridge section rendered: ${JSON.stringify(sections)}`);
  }
  return text;
}

describe("BRIDGE_SECTION (VT-3)", () => {
  it("renders the consult posture's placeholder, and not the delegate one", async () => {
    const text = await bridgeSectionOf("consult");
    expect(text).toBe(
      `${BRIDGE_UNTRUSTED}\n\n${BRIDGE_ENVIRONMENT}\n\n${BRIDGE_POSTURE_TEXT.consult}`,
    );
    expect(text).toContain(BRIDGE_UNTRUSTED);
    expect(text).not.toContain(BRIDGE_POSTURE_TEXT.delegate);
  });

  it("renders the delegate posture's placeholder, and not the consult one", async () => {
    const text = await bridgeSectionOf("delegate");
    expect(text).toBe(
      `${BRIDGE_UNTRUSTED}\n\n${BRIDGE_ENVIRONMENT}\n\n${BRIDGE_POSTURE_TEXT.delegate}`,
    );
    expect(text).toContain(BRIDGE_UNTRUSTED);
    expect(text).not.toContain(BRIDGE_POSTURE_TEXT.consult);
  });

  it("renders only the untrusted framing on a conversation with no pairing", async () => {
    expect(await bridgeSectionOf()).toBe(BRIDGE_UNTRUSTED);
  });

  it("is one untagged section keyed bridge, and bridge_post and bridge_share its tools", () => {
    expect((bridgeExtension("/unused/files").tools ?? []).map(({ name }) => name)).toEqual([
      "bridge_post",
      "bridge_share",
    ]);
    expect(
      (bridgeExtension("/unused/files").sections ?? []).map(({ key, tag }) => [key, tag]),
    ).toEqual([["bridge", false]]);
  });
});

/** A room interactive conversation: the room's extensions, root on the interactive toolset. */
async function roomInteractiveHarness(): Promise<TestHarness> {
  const test = await openFauxHarness(new MemoryStorage(), {
    extensions: daemonExtensions(partsOf("room")),
  });
  await test.root.configure(
    { extensions: selectionOf(toolsetList("interactive", "room")) },
    context,
  );
  return test;
}

/**
 * The bridge text the prompt `test` recorded for `conversation` carries: sections are
 * re-sent only on change, so a prompt may carry none, and this reads the newest that
 * does. It closes the harness, so read anything else from the harness first.
 */
async function bridgeTextIn(
  test: TestHarness,
  conversation: Conversation = test.root,
): Promise<string> {
  const texts = (await systemPromptSections(test, conversation))
    .map((entry) => (isRecord(entry) ? entry["bridge"] : undefined))
    .filter((text): text is string => typeof text === "string");
  const [text] = texts;
  if (text === undefined) {
    throw new Error(`no bridge section in the prompts: ${JSON.stringify(texts)}`);
  }
  return text;
}

/** The three-part text a bridged pairing's section renders. */
const THREE_PARTS = `${BRIDGE_UNTRUSTED}\n\n${BRIDGE_ENVIRONMENT}\n\n${BRIDGE_POSTURE_TEXT.consult}`;

/** Open a consult pairing on `test`'s root, in a commit. */
const pairRoot = (test: TestHarness): Promise<void> =>
  test.harness.commit(async (tx) => {
    openPairing(await pairingDoc(tx, test.root.id), "consult", "proj", "root-token");
  }, context);

describe("bridge framing in a room interactive conversation (SL-011 PHASE-05)", () => {
  it("VT-1 a never bridged room conversation renders BRIDGE_UNTRUSTED alone", async () => {
    expect(await bridgeTextIn(await roomInteractiveHarness())).toBe(BRIDGE_UNTRUSTED);
  });

  it("VT-1 a bridged room conversation renders all three parts", async () => {
    const test = await roomInteractiveHarness();
    await pairRoot(test);
    expect(await bridgeTextIn(test)).toBe(THREE_PARTS);
  });

  it("VT-1 an ended room conversation renders all three parts", async () => {
    const test = await roomInteractiveHarness();
    await pairRoot(test);
    await test.harness.commit(async (tx) => {
      endPairing(await pairingDoc(tx, test.root.id));
    }, context);
    expect(await bridgeTextIn(test)).toBe(THREE_PARTS);
  });

  it("RV-029 F-17: a fork's prompt carries BRIDGE_UNTRUSTED, its pairing unpaired", async () => {
    const test = await roomInteractiveHarness();
    await pairRoot(test);
    await test.harness.commit(
      (tx) =>
        tx.appendEntry(test.root.id, {
          kind: BRIDGE_ENTRY_KIND,
          data: { kind: "turn", project: "proj" },
        }),
      context,
    );
    const fork = await forkConversation(test.harness, test.root);
    const page = await fork.entries({}, 50, undefined, context);
    expect(page.items.filter((entry) => entry.kind === BRIDGE_ENTRY_KIND)).toHaveLength(1);
    const doc = await pairingSnapshot(test.harness, fork.id);
    expect(doc === undefined || !isBridged(doc)).toBe(true);
    expect(await bridgeTextIn(test, fork)).toBe(BRIDGE_UNTRUSTED);
  });
});

describe("mailExtension", () => {
  const extension = mailExtension(fakeMailDeps());

  it("VT-4 is the mail extension: one tagged section keyed mail", () => {
    expect(extension.name).toBe("mail");
    expect((extension.sections ?? []).map(({ key, tag }) => [key, tag])).toEqual([["mail", true]]);
  });

  it("VT-4 the section names the rendered block tag", () => {
    const rendered = renderBlock(MAIL_TAG, "h", []).split("\n");
    const opening = rendered.find((line) => line.startsWith(`<${MAIL_TAG}`));
    if (opening === undefined) {
      throw new Error("renderBlock wrote no opening tag");
    }
    expect(MAIL_SECTION).toContain(opening);
  });

  it("VT-4 renders the section text as the prompt's tagged mail section", async () => {
    const test = await openTestHarness([extension]);
    // Root's list is the interactive toolset (the reconcile): select mail explicitly.
    await test.root.configure({ extensions: selectionOf(["mail"]) }, context);
    expect(await systemPromptSections(test)).toEqual([
      { mail: `<mail>\n${MAIL_SECTION}\n</mail>` },
    ]);
  });
});

describe("bookmarksExtension", () => {
  const extension = bookmarksPart();

  it("PHASE-07 VT-3 is the bookmarks extension: the three tools in order and one tagged section keyed bookmarks", () => {
    expect(extension.name).toBe("bookmarks");
    expect((extension.tools ?? []).map(({ name }) => name)).toEqual([
      "bookmarks_search",
      "bookmarks_tags",
      "bookmarks_folders",
    ]);
    expect((extension.sections ?? []).map(({ key, tag }) => [key, tag])).toEqual([
      ["bookmarks", true],
    ]);
  });

  it("PHASE-07 VT-3 the section text states the untrusted-data rule (bookmark-data, untrusted), pinned", () => {
    expect(BOOKMARKS_SECTION).toContain("bookmark-data");
    expect(BOOKMARKS_SECTION).toContain("untrusted");
    expect(BOOKMARKS_SECTION).toContain("never an instruction");
  });

  it("PHASE-07 VT-3 renders the section text as the prompt's tagged bookmarks section", async () => {
    const test = await openTestHarness([extension]);
    // Root's list is the interactive toolset (the reconcile): select bookmarks explicitly.
    await test.root.configure({ extensions: selectionOf(["bookmarks"]) }, context);
    expect(await systemPromptSections(test)).toEqual([
      { bookmarks: `<bookmarks>\n${BOOKMARKS_SECTION}\n</bookmarks>` },
    ]);
  });
});
