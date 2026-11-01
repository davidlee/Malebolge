// One conversation's context, and the two things built from it: the `SATAN_*`
// variables its tools run with, and the line, rendered as the `conversation`
// section of its system prompt (design sec-2, sec-5; DEC-018, DEC-019, DEC-021).
// The operator's host context lives here too: the note it becomes, and the daemon's
// memory of what each conversation last sent (design sec-host-context).
//
// The index stays `topics.ts`'s: this module reads it the one way, never
// writes, and maps the result purely — so a caller may build the mapping as
// often as it likes (an env per tool attempt) without a second source of truth.

import {
  type ConversationId,
  defineExtension,
  type EntryRecord,
  type Extension,
  section,
} from "@earendil-works/pi-durable";
import type { Profile } from "./config.ts";
import { isRecord } from "./json.ts";
import { type IndexEntry, type IndexReader, readIndex, storedEntry } from "./topics.ts";

/** A conversation as its tools and prompt see it: the id, and the entry when the index has one. */
export interface ConversationContext {
  id: ConversationId;
  entry?: IndexEntry;
}

/**
 * The kinds of connection satan-mcp may hold state for. `scheduled` is the wake
 * path's own connection, apart from the conversation's `interactive` one.
 */
export type SatanKind = "interactive" | "scheduled";

/**
 * What a connection announces to satan-mcp in its initialize: `experimental.satan`
 * (`ClientCapabilities`), so the server knows whose state the connection serves.
 */
export interface SatanIdentity {
  experimental: {
    satan: {
      /** `SATAN_CONVERSATION`'s string form (DEC-020): satan-mcp keys its state by a string. */
      conversation: string;
      kind: SatanKind;
    };
  };
}

/** The identity `conversationId`'s connections announce, as `kind`'s conversation. */
export function satanIdentity(conversationId: ConversationId, kind: SatanKind): SatanIdentity {
  return { experimental: { satan: { conversation: String(conversationId), kind } } };
}

/**
 * The one read of the index: `id`'s entry, or none when the index lacks it —
 * a task-owned conversation, which is no topic's (DEC-012).
 */
export async function contextOf(
  read: IndexReader,
  id: ConversationId,
): Promise<ConversationContext> {
  const entry = storedEntry(await readIndex(read), id);
  return entry === undefined ? { id } : { id, entry };
}

/**
 * The variables the conversation's tools run with. All six are set, empty when
 * the context has no value for one (DEC-021): pi-env drops an `undefined`
 * value, so a key left out would leave an inherited `SATAN_*` of that name in
 * place in the room — no key may be omitted, now or by a later conditional
 * spread (RV-012 F-1).
 */
export function conversationVars(
  profile: Profile,
  cwd: string,
  context: ConversationContext,
): Record<string, string> {
  const entry = context.entry;
  return {
    SATAN_HARNESS: "malebolge",
    SATAN_PROFILE: profile,
    SATAN_CONVERSATION: String(context.id),
    SATAN_CWD: cwd,
    SATAN_TOPIC: entry?.topic ?? "",
    SATAN_PARENT_CONVERSATION: entry?.parent === undefined ? "" : String(entry.parent),
  };
}

/** The prompt line: the conversation, and its topic when the index has one (DEC-019). */
export function conversationLine(context: ConversationContext): string {
  const line = `Conversation: ${String(context.id)}`;
  return context.entry === undefined ? line : `${line} (topic: ${context.entry.topic})`;
}

/**
 * The line as a system prompt section, untagged like `cwd`'s: the conversation
 * speaks for itself, so it needs no `<conversation>` wrapper.
 */
export const conversationExtension: Extension = defineExtension({
  name: "conversation",
  sections: [
    section(
      "conversation",
      async ({ read, conversationId }) => conversationLine(await contextOf(read, conversationId)),
      { tag: false },
    ),
  ],
});

/**
 * The entry kind of a host-context note (design sec-input-context): a wake, a post, a
 * bridge turn and the operator's own `pi.user` are all different kinds, and so is this.
 */
export const HOST_CONTEXT_KIND = "malebolge.host-context";

/**
 * A host-context note as the daemon submits it: its model-visible text, and the entry
 * data the transcript reads. The value is data — a host path the operator selected,
 * never a room path, a tool cwd, a topic identity or an instruction — so it travels as
 * one bounded JSON value with its host namespace named explicitly. JSON escapes it, so
 * quotes, delimiters, newlines and control characters cannot leave the representation.
 */
export interface HostContextNote {
  content: string;
  data: { host: { path: string | null } };
}

/** The note announcing `hostContext`, or the explicit clear when it is `null`. */
export function hostContextNote(hostContext: string | null): HostContextNote {
  const data = { host: { path: hostContext } };
  return { content: JSON.stringify(data), data };
}

/**
 * The host context a host-context entry states, when its data is one this code can read:
 * null for an explicit clear, the path for a selection, undefined when unreadable.
 *
 * Only `entry.data` is read, the value the writer attached: a note's model text is free
 * text as far as this code is concerned, and parsing it would believe a string that only
 * looks like a note.
 */
export function hostContextOfEntry(entry: EntryRecord): string | null | undefined {
  const { data } = entry;
  if (!isRecord(data)) {
    return undefined;
  }
  const { host } = data;
  if (!isRecord(host)) {
    return undefined;
  }
  const { path } = host;
  if (path === null) {
    return null;
  }
  return typeof path === "string" ? path : undefined;
}

/**
 * The last host context this daemon knows it submitted, per conversation (design
 * sec-host-context): unknown — no entry — is distinct from the explicit `null` of a
 * clear, which is a value like any path. Daemon memory only, so a restart is unknown,
 * as is anything that made the comparison unprovable.
 */
export class HostContextLedger {
  readonly #sent = new Map<ConversationId, string | null>();

  /** Whether `id`'s comparison calls for a note carrying `value`: unknown, or different. */
  needsNote(id: ConversationId, value: string | null): boolean {
    return !this.#sent.has(id) || this.#sent.get(id) !== value;
  }

  /** `value` reached `id`'s conversation: the next identical one needs no note. */
  recorded(id: ConversationId, value: string | null): void {
    this.#sent.set(id, value);
  }

  /** What `id` last sent is unknown again: the next context-bearing input notes afresh. */
  invalidated(id: ConversationId): void {
    this.#sent.delete(id);
  }
}
