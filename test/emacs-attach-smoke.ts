// End-to-end smoke (SL-001 PHASE-05, design §6): batch Emacs running
// `emacs/malebolge.el` over the real `malebolge-attach`, against a fake
// daemon on a unix socket. A plain node script, not a vitest file: it shells
// out to emacs, which `vitest run` should not do.
//
// Checks:
//   1. a multiline draft submitted DURING a streamed answer reaches the socket
//      as exactly one `input` with the exact content, and no `quit` follows;
//   2. reattaching to a snapshot of those turns shows each role heading once
//      and ends the answer with exactly one blank line;
//   3. terminal attach still runs its line commands locally;
//   4. (SL-002 PHASE-03) a prefix-argument attach asks the topic, then the action,
//      lists that topic conversations, picks one, and sends its argv;
//   5. (SL-010 PHASE-07, SL-013 PHASE-06) creating a conversation in a topic
//      sends --topic NAME --new;
//   6. (SL-013 PHASE-06) a `--emacs-v1' attach shows the answer in the
//      transcript, with no record envelope leaking into it;
//   7. the draft survives the send and clears only on the matching admission,
//      whose request id the wire carries in the negotiated grammar;
//   8. a queue frame fills `*malebolge-queue*' with both rows, controls escaped;
//   9. an executable that refuses `--emacs-v1' is reported as skew, draft kept;
//  10. (SL-013 PHASE-06) `C-c C-c' in the draft sends `mode: "steer"' and the host
//      context the attachment took from the invoking buffer's `default-directory';
//  11. `C-c C-f' sends the same draft as `mode: "followUp"' with that same context;
//  12. a context cleared with the context command's prefix argument crosses as JSON
//      `null' -- the key present and null, not omitted.
//
// Event order: like the real daemon, the fake echoes a draft submitted
// mid-answer only after the answer ends. pi-durable queues input to a busy
// conversation in its inbox (`Conversation.submit`), so the user turn's
// message_end lands at a boundary; render.test.ts covers the interleaved order.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { isRecord, type JsonRecord } from "../src/json.ts";
import { encodeLine, lineSplitter } from "../src/ndjson.ts";
import { serveUnix } from "../src/unix-socket.ts";
import { type Recorder, recorder, tempDir } from "./fixtures.ts";

/** Every failure throws this; `run` prints it and exits nonzero. */
class SmokeFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SmokeFailure";
  }
}

const REPO = new URL("..", import.meta.url).pathname;
const ATTACH = join(REPO, "src", "attach-main.ts");
const EMACS_DIR = join(REPO, "emacs");
/** The whole check; a hang must fail rather than block. */
const OVERALL_MS = 20_000;

/** The id the stubbed picker answers; not the first, so the listing was read. */
const CHOSEN = 7;
/** The conversation the fake creates for a `--topic … --new' attach. */
const NEW_ID = 1;
/** What the fake daemon says it holds: ids newest first, as the daemon sends them. */
const LISTED = [9, CHOSEN, 3];

/** The topic the new-conversation check chooses, among the names the fake reports. */
const TOPIC = "work";

/** The one grant a framed `--emacs-v1' connection asks for, and the fake must give back. */
const CAPABILITIES: readonly string[] = ["sl013-v1"];

/** The negotiated request id: a 32-hex nonce, a period, and a 64-hex SHA-256 digest. */
const REQUEST_ID = /^[0-9a-f]{32}\.[0-9a-f]{64}$/;

/** A startup failure, in either of the words the client may use for it. */
const STARTUP_FAILURE = /incompatible|did not start the framed protocol/;

/** The two rows the fake queue reports: a human steer and a follow-up, ids the view must show. */
const STEER_SUBMISSION = 4101;
const FOLLOW_SUBMISSION = 4202;
/**
 * The steer row's preview, spelled as the daemon spells it: `escapedControls` sends every
 * control as a visible `\uXXXX`, so this is 14 characters and the view shows the escape.
 */
const STEER_TEXT = "ring\\u0007bell";
const FOLLOW_TEXT = "and then this one";

/** The draft: leading spaces, an interior blank line, a slash line, trailing spaces. */
const DRAFT = "first line\n\n  /not a command\nlast  ";
const BEFORE = "Satan speaks first.";
/** The streamed answer, and its cut point: the head streams before the draft, the rest after. */
const AFTER_HEAD = "Then Satan ";
const AFTER_REST = "answers.";
const AFTER = AFTER_HEAD + AFTER_REST;
/**
 * The draft each wire-field check submits: the steer and the follow-up checks send the
 * same text, so what separates their frames is the mode, not the content.
 */
const WIRE_TEXT = "the same draft under either key";

/** `what` did not happen in time. */
const timeout = (what: string): SmokeFailure => new SmokeFailure(`timed out waiting for ${what}`);

/** `promise`, or a failure if it has not settled within `ms`. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(timeout(`${what} (${String(ms)}ms)`));
    }, ms);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve once `path` exists, or fail after `ms`.
 * The Emacs checkpoints below are files it writes at an assertion point, so waiting for
 * one is how a daemon's reply is ordered after that point rather than racing it.
 */
async function waitForFile(path: string, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        resolve();
      }, 20);
    });
  }
  throw timeout(what);
}

// ---------------------------------------------------------------------------
// The fake daemon's events, built as the daemon sends them.
// ---------------------------------------------------------------------------

const userEntry = (text: string, id: string): unknown => ({
  id,
  conversationId: 1,
  kind: "pi.user",
  model: [{ role: "user", content: text }],
});

const assistantEntry = (text: string, id: string): unknown => ({
  id,
  conversationId: 1,
  kind: "pi.assistant",
  model: [{ role: "assistant", content: [{ type: "text", text }] }],
});

const partial = (text: string): unknown => ({
  role: "assistant",
  content: [{ type: "text", text }],
});

/** Everything a snapshot event carries; the renderer reads `entries` and `generation`. */
const snapshotOf = (entries: unknown[]): Record<string, unknown> => ({
  type: "snapshot",
  entries,
  tools: [],
  nestedTools: [],
  compactions: [],
  inbox: [],
  agent: {},
  usage: {},
});

/** One streamed delta of the current assistant message. */
const textDelta = (delta: string): string =>
  encodeLine({
    type: "message_update",
    usage: {},
    changes: [{ type: "text_delta", contentIndex: 0, delta }],
  });

/** A fake daemon on `path`, and what it received. */
interface FakeSocket {
  path: string;
  received: Recorder<unknown>;
}

/** What the fake does with one attached connection. */
type ServeSession = (socket: Socket) => Promise<void> | undefined;

/** `isRecord` and `type` is `type`; the receive side's frame predicate. */
const frameOf =
  (type: string) =>
  (value: unknown): boolean =>
    isRecord(value) && value["type"] === type;

/**
 * The fake daemon's answer to `{"type":"list","topics":true}': every topic's
 * name, as `--topics` prints them, `default` first.
 */
const topicsReply = (): Record<string, unknown> => ({
  type: "topics",
  profile: "room",
  topics: [{ name: "default" }, { name: TOPIC, cwd: "/tmp" }],
});

/**
 * The admission the fake daemon reports for the one operator input it admitted:
 * the same request id the input carried, the first revision of the connection.
 */
const admissionOf = (requestId: string): unknown => ({
  type: "admission",
  profile: "room",
  conversation: 1,
  requestId,
  status: "queued",
  revision: 1,
});

/**
 * The queue the fake daemon reports after that admission: a complete replacement
 * with one human steer and one follow-up, at the next revision of the connection.
 * The steer's preview carries an escaped control, as the daemon's own projection
 * escapes one before a frame.
 */
const queueOf = (): unknown => ({
  type: "queue",
  profile: "room",
  conversation: 1,
  revision: 2,
  state: "ok",
  rows: [
    {
      submission: STEER_SUBMISSION,
      mode: "steer",
      actor: "user",
      text: STEER_TEXT,
      textTruncated: false,
    },
    {
      submission: FOLLOW_SUBMISSION,
      mode: "followUp",
      actor: "user",
      text: FOLLOW_TEXT,
      textTruncated: false,
    },
  ],
  truncated: false,
});

/**
 * A fake daemon on `path`: answers the attach frame with `attachReply` then
 * runs `serve`, and answers a `list` frame before closing, as the daemon's own
 * clean close does: the topics for a `topics:true` listing, `LISTED` and its
 * summaries otherwise.  Records every frame the client sends.
 */
async function fakeDaemon(
  path: string,
  received: Recorder<unknown>,
  attachReply: Record<string, unknown>,
  serve: ServeSession,
): Promise<FakeSocket> {
  const server = await serveUnix(path, (socket) => {
    socket.on("error", () => socket.destroy());
    socket.on(
      "data",
      lineSplitter((line) => {
        const value: unknown = JSON.parse(line);
        received.push(value);
        if (isRecord(value) && value["type"] === "list") {
          socket.end(
            encodeLine(
              value["topics"] === true
                ? topicsReply()
                : {
                    type: "conversations",
                    conversations: LISTED,
                    truncated: false,
                    // SL-010: the chooser's lines are `id<TAB>topic<TAB>model`.
                    summaries: {
                      "9": { topic: "work", model: "faux/faux-2" },
                      [String(CHOSEN)]: { topic: "default", model: "faux/faux-1" },
                      "3": { topic: "default" },
                    },
                  },
            ),
          );
        }
        if (isRecord(value) && value["type"] === "attach") {
          socket.write(encodeLine(attachReply));
          // The session runs on after the exchange; its failures are the checks'.
          Promise.resolve(serve(socket)).catch(() => socket.destroy());
        }
      }),
    );
  });
  servers.push(server);
  return { path, received };
}

/** Every fake daemon started, closed once the checks end. */
const servers: { close: () => Promise<void> }[] = [];

// ---------------------------------------------------------------------------
// Emacs and node children.
// ---------------------------------------------------------------------------

interface Child {
  stdout: () => string;
  stderr: () => string;
  /** Resolves with the exit code once both streams have ended. */
  done: Promise<number>;
  kill: () => void;
}

/** Spawn `command` with `args`, collecting its output. */
function startChild(
  command: string,
  args: string[],
  options: { env: Record<string, string>; stdin?: string },
): Child {
  const child = spawn(command, args, {
    env: { ...process.env, ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    out += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    err += chunk;
  });
  child.stdin.on("error", () => undefined);
  if (options.stdin !== undefined) {
    child.stdin.end(options.stdin);
  }
  return {
    stdout: () => out,
    stderr: () => err,
    done: within(
      new Promise<number>((resolve) => {
        child.on("close", (code) => {
          resolve(code ?? 1);
        });
      }),
      OVERALL_MS / 2,
      `${command} exiting`,
    ),
    kill: (): void => {
      child.kill("SIGKILL");
    },
  };
}

/** The answer's last word: a draft cut in mid-stream splits the rest under a continuation cue. */
const AFTER_TAIL = AFTER_REST;

/** An elisp regexp: the transcript ends with the completed answer and its blank line. */
const ANSWER_DONE = `(concat (regexp-quote ${JSON.stringify(AFTER_TAIL)}) "\n\n\\\\'")`;

/** An elisp regexp: the transcript ends with the draft's echo as a user turn. */
const ECHOED = `(concat (regexp-quote ${JSON.stringify(`You:\n${DRAFT}\n`)}) "\\\\'")`;

/** An elisp regexp matching the head delta once the renderer has shown it. */
const STREAMING = `(regexp-quote ${JSON.stringify(AFTER_HEAD)})`;

/** Elisp helpers both sessions share: wait for transcript text, and read it. */
const smokeHelpers = (totalMs: number): string => `
(defun mlb-smoke-text ()
  (with-current-buffer malebolge-buffer-name
    (buffer-substring-no-properties (point-min) (point-max))))

(defun mlb-smoke-wait (want)
  (let ((deadline (+ (float-time) ${String(totalMs / 1000)})))
    (while (and (not (string-match-p want (mlb-smoke-text)))
                (< (float-time) deadline))
      (accept-process-output nil 0.05))
    (string-match-p want (mlb-smoke-text))))

(defun mlb-smoke-fail (why out-file)
  (write-region (mlb-smoke-text) nil out-file)
  (princ (format "smoke: %s\\n" why) #'external-debugging-output)
  (kill-emacs 2))

(defun mlb-smoke-finish (out-file)
  (accept-process-output nil 0.2)
  (write-region (mlb-smoke-text) nil out-file)
  (kill-emacs 0))
`;

/**
 * Elisp helpers the framed checks need beyond the transcript's: any buffer's text,
 * a bounded wait for a literal substring in one, the draft's emptiness, and a file.
 */
const framedHelpers = (totalMs: number): string => `
(defun mlb-smoke-buffer-text (name)
  (let ((buffer (get-buffer name)))
    (if buffer
        (with-current-buffer buffer
          (buffer-substring-no-properties (point-min) (point-max)))
      "")))

(defun mlb-smoke-wait-text (name want)
  (let ((deadline (+ (float-time) ${String(totalMs / 1000)})))
    (while (and (not (string-match-p (regexp-quote want) (mlb-smoke-buffer-text name)))
                (< (float-time) deadline))
      (accept-process-output nil 0.05))
    (when (string-match-p (regexp-quote want) (mlb-smoke-buffer-text name)) t)))

(defun mlb-smoke-wait-draft-empty ()
  (let ((deadline (+ (float-time) ${String(totalMs / 1000)})))
    (while (and (not (string-empty-p (mlb-smoke-buffer-text malebolge-draft-buffer-name)))
                (< (float-time) deadline))
      (accept-process-output nil 0.05))
    (string-empty-p (mlb-smoke-buffer-text malebolge-draft-buffer-name))))

(defun mlb-smoke-write (text file)
  (with-temp-file file (insert text)))
`;

/** Attach, submit a multiline draft while the answer streams, detach, and save the transcript. */
const draftDuringStreamElisp = (outFile: string): string => `
(malebolge-attach)
(unless (mlb-smoke-wait ${STREAMING})
  (mlb-smoke-fail "the answer never started streaming" ${JSON.stringify(outFile)}))
(when (string-match-p ${ANSWER_DONE} (mlb-smoke-text))
  (mlb-smoke-fail "the answer completed before the draft was submitted" ${JSON.stringify(outFile)}))
(with-current-buffer (get-buffer malebolge-draft-buffer-name)
  (goto-char (point-max))
  (insert ${JSON.stringify(DRAFT)}))
(malebolge-submit)
(unless (mlb-smoke-wait ${ECHOED})
  (mlb-smoke-fail "the draft was never echoed after the answer" ${JSON.stringify(outFile)}))
(malebolge-quit)
(unless (mlb-smoke-wait (regexp-quote "[status] detached"))
  (mlb-smoke-fail "the client never detached" ${JSON.stringify(outFile)}))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/** Attach, let the process die, reattach in the same Emacs, and save the transcript. */
const reattachElisp = (outFile: string): string => `
(malebolge-attach)
(unless (mlb-smoke-wait ${ANSWER_DONE})
  (mlb-smoke-fail "the first snapshot never arrived" ${JSON.stringify(outFile)}))
(delete-process (get-buffer-process malebolge-buffer-name))
;; Let comint's sentinel write its "Process malebolge …" line before reattaching.
(accept-process-output nil 0.1)
(malebolge-attach)
(unless (mlb-smoke-wait ${ANSWER_DONE})
  (mlb-smoke-fail "the second snapshot never arrived" ${JSON.stringify(outFile)}))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/** Attach under a prefix argument, the picker answering CHOSEN, and save the transcript.
 * SL-013: the picker is topic-first, so the first prompt is the topic's and the second
 * is the action on it; `choose a conversation' is what still lists the store. */
const targetedElisp = (outFile: string): string => `
(require 'cl-lib)
(cl-letf (((symbol-function 'completing-read)
           (lambda (prompt collection &rest _)
             (cond
              ((string-prefix-p "Topic: " prompt)
               (unless (member "default" collection)
                 (mlb-smoke-fail "the topic prompt never offered default"
                                 ${JSON.stringify(outFile)}))
               "default")
              ((string-prefix-p "Action on topic " prompt)
               (unless (member "choose a conversation" collection)
                 (mlb-smoke-fail "the action prompt never offered the listing"
                                 ${JSON.stringify(outFile)}))
               "choose a conversation")
              (t
               ;; SL-010: each candidate is a whole line: id<TAB>topic<TAB>model.
               (let ((line (cl-find-if
                            (lambda (candidate)
                              (equal (malebolge--candidate-id candidate)
                                     ${JSON.stringify(String(CHOSEN))}))
                            collection)))
                 (unless line
                   (mlb-smoke-fail "the listing never offered the chosen id"
                                   ${JSON.stringify(outFile)}))
                 line))))))
  (malebolge-attach t))
(unless (mlb-smoke-wait ${ANSWER_DONE})
  (mlb-smoke-fail "the chosen conversation's snapshot never arrived"
                  ${JSON.stringify(outFile)}))
(malebolge-quit)
(unless (mlb-smoke-wait (regexp-quote "[status] detached"))
  (mlb-smoke-fail "the client never detached" ${JSON.stringify(outFile)}))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/**
 * Attach under a prefix argument, TOPIC at the topic prompt and `create a
 * conversation' at the action prompt, then save the transcript.  The topic prompt
 * must be offered the daemon's names: an Emacs that never asks fails here, not
 * silently.
 */
const newInTopicElisp = (outFile: string): string => `
(require 'cl-lib)
(cl-letf (((symbol-function 'completing-read)
           (lambda (prompt collection &rest _)
             (if (string-prefix-p "Topic: " prompt)
                 (progn
                   (unless (member ${JSON.stringify(TOPIC)} collection)
                     (mlb-smoke-fail "the topic prompt never offered the topic"
                                     ${JSON.stringify(outFile)}))
                   ${JSON.stringify(TOPIC)})
               (unless (member "create a conversation" collection)
                 (mlb-smoke-fail "the action prompt never offered creating one"
                                 ${JSON.stringify(outFile)}))
               "create a conversation"))))
  (malebolge-attach t))
(unless (mlb-smoke-wait ${ANSWER_DONE})
  (mlb-smoke-fail "the new conversation's snapshot never arrived"
                  ${JSON.stringify(outFile)}))
(malebolge-quit)
(unless (mlb-smoke-wait (regexp-quote "[status] detached"))
  (mlb-smoke-fail "the client never detached" ${JSON.stringify(outFile)}))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/** The env the Emacs-side attach child needs: the fake socket, and `node`'s own flags. */
const attachEnv = (socketPath: string): Record<string, string> => ({
  MALEBOLGE_SOCKET: socketPath,
  ...(process.execArgv.length > 0 ? { NODE_OPTIONS: process.execArgv.join(" ") } : {}),
});

/**
 * 6: attach framed, submit a multiline draft while the answer streams, and save
 * the transcript.  The daemon's own answer text is the only thing that may reach it.
 */
const framedStreamElisp = (outFile: string): string => `
(malebolge-attach)
(unless (mlb-smoke-wait ${STREAMING})
  (mlb-smoke-fail "the framed answer never started streaming" ${JSON.stringify(outFile)}))
(with-current-buffer (get-buffer malebolge-draft-buffer-name)
  (goto-char (point-max))
  (insert ${JSON.stringify(DRAFT)}))
(malebolge-submit)
(unless (mlb-smoke-wait ${ANSWER_DONE})
  (mlb-smoke-fail "the framed answer never completed" ${JSON.stringify(outFile)}))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/**
 * 7: submit once, then hold the draft.  The checkpoint it writes right after the
 * send is what releases the fake daemon's admission, so "still holding it" is a
 * happens-before fact; only the matching admission may then empty the draft.
 */
const acknowledgedDraftElisp = (
  outFile: string,
  checkpointFile: string,
  draftFile: string,
): string => `
${framedHelpers(OVERALL_MS / 8)}
(malebolge-attach)
(unless (mlb-smoke-wait (regexp-quote ${JSON.stringify(BEFORE)}))
  (mlb-smoke-fail "the framed snapshot never arrived" ${JSON.stringify(outFile)}))
(with-current-buffer (get-buffer malebolge-draft-buffer-name)
  (goto-char (point-max))
  (insert ${JSON.stringify(DRAFT)}))
(malebolge-submit)
(unless (equal (mlb-smoke-buffer-text malebolge-draft-buffer-name) ${JSON.stringify(DRAFT)})
  (mlb-smoke-fail "the draft was cleared before any acknowledgement arrived"
                  ${JSON.stringify(outFile)}))
(mlb-smoke-write (mlb-smoke-buffer-text malebolge-draft-buffer-name)
                 ${JSON.stringify(checkpointFile)})
(unless (mlb-smoke-wait-draft-empty)
  (mlb-smoke-write (mlb-smoke-buffer-text malebolge-draft-buffer-name)
                   ${JSON.stringify(draftFile)})
  (mlb-smoke-fail "the draft was never cleared after the matching admission"
                  ${JSON.stringify(outFile)}))
(mlb-smoke-write (mlb-smoke-buffer-text malebolge-draft-buffer-name)
                 ${JSON.stringify(draftFile)})
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/**
 * 8: the same submission, then the queue frame the daemon sends after it.  The
 * queue buffer is saved whatever happened, so a view that never filled is
 * reported with what it held rather than only as a timeout.
 */
const queueViewElisp = (outFile: string, checkpointFile: string, queueFile: string): string => `
${framedHelpers(OVERALL_MS / 8)}
(malebolge-attach)
(unless (mlb-smoke-wait (regexp-quote ${JSON.stringify(BEFORE)}))
  (mlb-smoke-fail "the framed snapshot never arrived" ${JSON.stringify(outFile)}))
(with-current-buffer (get-buffer malebolge-draft-buffer-name)
  (goto-char (point-max))
  (insert ${JSON.stringify(DRAFT)}))
(malebolge-submit)
(unless (equal (mlb-smoke-buffer-text malebolge-draft-buffer-name) ${JSON.stringify(DRAFT)})
  (mlb-smoke-fail "the draft was cleared before any acknowledgement arrived"
                  ${JSON.stringify(outFile)}))
(mlb-smoke-write (mlb-smoke-buffer-text malebolge-draft-buffer-name)
                 ${JSON.stringify(checkpointFile)})
(let ((filled (mlb-smoke-wait-text malebolge-queue-buffer-name "waits for a boundary")))
  (mlb-smoke-write (mlb-smoke-buffer-text malebolge-queue-buffer-name)
                   ${JSON.stringify(queueFile)})
  (unless filled
    (mlb-smoke-fail "the queue view never showed the steer row"
                    ${JSON.stringify(outFile)})))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/**
 * 9: an attach whose executable is too old to know `--emacs-v1'.  The draft is
 * written before attaching, so its survival is what the check reads afterwards.
 */
const startupSkewElisp = (outFile: string, draftFile: string): string => `
${framedHelpers(OVERALL_MS / 8)}
(with-current-buffer (get-buffer-create malebolge-draft-buffer-name)
  (insert ${JSON.stringify(DRAFT)}))
(malebolge-attach)
(unless (mlb-smoke-wait-text malebolge-buffer-name "[status] ")
  (mlb-smoke-fail "the startup failure was never reported in the transcript"
                  ${JSON.stringify(outFile)}))
(mlb-smoke-write (mlb-smoke-buffer-text malebolge-draft-buffer-name)
                 ${JSON.stringify(draftFile)})
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/**
 * 10-12: one draft submitted through a bound key in the draft buffer, attached from a
 * buffer whose `default-directory' is `origin'.  `clear' presses the context command
 * with a prefix argument first, so the submission carries a cleared selection rather
 * than the origin's.  The fake admits the frame and the draft's clearing is what proves
 * the frame got there: `kill-emacs' would end the client mid-write otherwise.
 *
 * The clear is a block of its own because `execute-kbd-macro' redisplays after each
 * command, and a redisplay can leave the selected window's buffer current -- the
 * transcript, which is read-only.  Re-entering the draft for the insert and the submit
 * keeps the text where the operator would put it.
 */
const wireFieldsElisp = (outFile: string, origin: string, keys: string, clear: boolean): string => `
${framedHelpers(OVERALL_MS / 8)}
(setq default-directory ${JSON.stringify(origin)})
(malebolge-attach)
(unless (mlb-smoke-wait-text malebolge-buffer-name ${JSON.stringify(BEFORE)})
  (mlb-smoke-fail "the framed snapshot never arrived" ${JSON.stringify(outFile)}))
${
  clear
    ? `(with-current-buffer (get-buffer malebolge-draft-buffer-name)
  (execute-kbd-macro (kbd "C-u C-c C-d")))
`
    : ""
}(with-current-buffer (get-buffer malebolge-draft-buffer-name)
  (goto-char (point-max))
  (insert ${JSON.stringify(WIRE_TEXT)})
  (execute-kbd-macro (kbd ${JSON.stringify(keys)})))
(unless (mlb-smoke-wait-draft-empty)
  (mlb-smoke-fail "the draft was never cleared after the matching admission"
                  ${JSON.stringify(outFile)}))
(mlb-smoke-finish ${JSON.stringify(outFile)})
`;

/**
 * A legacy executable: it does not know `--emacs-v1', so it refuses it the way the
 * old binary did -- usage on stderr, exit 2, nothing on stdout -- and never opens a
 * socket.  It records the argv it was handed, so the check also proves that this
 * Emacs asks for the framed mode instead of falling back to the old one.
 */
const legacyExecutable = (argvFile: string): string => `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(argvFile)},
  process.argv.slice(2).join(" ") + "\\n");
process.stderr.write("usage: malebolge-attach [--list | --topics | --conversation N] [--emacs]\\n");
process.exit(2);
`;

/**
 * Run one batch Emacs session against `socketPath`, writing its transcript to `outFile`.
 * `attachCommand` is the program and arguments Emacs launches: the real client unless a
 * check points it at a fake executable.
 */
function emacsSession(
  socketPath: string,
  session: string,
  attachCommand: readonly string[] = ["node", ATTACH],
): Child {
  const elisp = `(progn
(setq malebolge-attach-command (list ${attachCommand.map((word) => JSON.stringify(word)).join(" ")}))
${smokeHelpers(OVERALL_MS / 4)}
${session})`;
  // The attach child inherits Emacs's environment, so the fake socket rides along.
  return startChild(
    "emacs",
    ["--batch", "-Q", "-L", EMACS_DIR, "-l", "malebolge", "--eval", elisp],
    {
      env: attachEnv(socketPath),
      stdin: "",
    },
  );
}
// ---------------------------------------------------------------------------
// Checks.
// ---------------------------------------------------------------------------

/** `lines` that are a frame of `type`. */
const framesOf = (lines: readonly unknown[], type: string): unknown[] =>
  lines.filter((line) => isRecord(line) && line["type"] === type);

const expect = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new SmokeFailure(message);
  }
};

const equal = (actual: unknown, wanted: unknown, what: string): void => {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new SmokeFailure(
      `${what}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`,
    );
  }
};

/** What a wire assertion prints when it fails: the frame at fault, and the client's own words. */
interface WireEvidence {
  stderr: string;
  transcript: string;
}

/**
 * `frame`'s KEY, asserted present and WANTED.  Presence is part of the assertion: a
 * cleared host context must cross as the key holding `null', never as a missing key, so
 * a field that was never sent fails here as loudly as one that was sent wrong.
 */
const expectField = (
  frame: JsonRecord,
  key: string,
  wanted: unknown,
  what: string,
  evidence: WireEvidence,
): void => {
  if (!Object.hasOwn(frame, key)) {
    throw new SmokeFailure(
      `${what}: no ${key} key crossed (frame: ${JSON.stringify(frame)}; stderr: ${evidence.stderr}; transcript: ${JSON.stringify(evidence.transcript)})`,
    );
  }
  const actual = frame[key];
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new SmokeFailure(
      `${what}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)} (frame: ${JSON.stringify(frame)}; stderr: ${evidence.stderr}; transcript: ${JSON.stringify(evidence.transcript)})`,
    );
  }
};

/** Count non-overlapping occurrences of `needle` in `text`. */
const countOf = (text: string, needle: string): number => text.split(needle).length - 1;

/** The one `input` frame the socket saw, or a failure naming what it saw instead. */
const inputFrameOf = (received: Recorder<unknown>): JsonRecord => {
  const inputs = framesOf(received.items, "input");
  equal(inputs.length, 1, "input frames reaching the socket");
  const [frame] = inputs;
  if (!isRecord(frame)) {
    throw new SmokeFailure(`the input frame is not a record: ${JSON.stringify(frame)}`);
  }
  return frame;
};

/** The request id that frame carried: the negotiated grammar's opaque id, or a failure. */
const requestIdOf = (received: Recorder<unknown>): string => {
  const frame = inputFrameOf(received);
  const requestId = frame["requestId"];
  if (typeof requestId !== "string") {
    throw new SmokeFailure(`the input frame carries no requestId: ${JSON.stringify(frame)}`);
  }
  return requestId;
};

/** 1: a draft submitted during a streamed answer, over batch Emacs and the real attach. */
async function checkDraftDuringStream(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "live.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(
        encodeLine(snapshotOf([userEntry(BEFORE, "u-0"), assistantEntry(BEFORE, "a-0")])),
      );
      socket.write(encodeLine({ type: "message_start", message: partial("") }));
      socket.write(textDelta(AFTER_HEAD));
      // The draft arrives mid-answer: the rest streams only once it is received.
      // The waiter is fed by the data handler, so this is event-driven, not a poll.
      const input = await received.next(frameOf("input"));
      socket.write(textDelta(AFTER_REST));
      socket.write(encodeLine({ type: "message_end", entry: assistantEntry(AFTER, "a-answer") }));
      // The queued input enters the conversation at the boundary, after the answer.
      const content = isRecord(input) ? String(input["content"]) : "";
      socket.write(encodeLine({ type: "message_end", entry: userEntry(content, "u-live") }));
    },
  );
  const transcriptFile = join(dir, "live.txt");
  const emacs = emacsSession(fake.path, draftDuringStreamElisp(transcriptFile));
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    equal(
      code,
      0,
      `batch emacs exit (stderr: ${emacs.stderr()}; transcript: ${JSON.stringify(transcript)})`,
    );
    // A granted connection's operator input carries the negotiated id — the daemon
    // refuses an id-less input on one — so the frame is the content plus a request id
    // in the wire grammar, not the legacy content-only frame.
    equal(inputFrameOf(received)["content"], DRAFT, "the draft the socket saw");
    const requestId = requestIdOf(received);
    expect(REQUEST_ID.test(requestId), `the input carries the negotiated id: ${requestId}`);
    equal(framesOf(received.items, "input").length, 1, "input frames reaching the socket");
    equal(framesOf(received.items, "quit"), [], "quit frames reaching the socket");
    expect(
      countOf(transcript, `You:\n${DRAFT}\n`) === 1,
      `transcript echoes the draft once under "You:": ${JSON.stringify(transcript)}`,
    );
    expect(
      transcript.includes(`Satan:\n${AFTER}\n\nYou:\n${DRAFT}\n[status] detached\n`),
      `the answer completes with one blank line, the draft follows as one user turn, then detaches: ${JSON.stringify(transcript)}`,
    );
  } finally {
    emacs.kill();
  }
}

/** 2: reattaching to those turns shows each heading once and one blank line before EOF. */
async function checkReattach(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "reattach.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    (socket) => {
      socket.write(
        encodeLine(
          snapshotOf([
            userEntry(BEFORE, "u-0"),
            assistantEntry(BEFORE, "a-0"),
            userEntry(DRAFT, "u-1"),
            assistantEntry(AFTER, "a-1"),
          ]),
        ),
      );
    },
  );
  const transcriptFile = join(dir, "reattach.txt");
  const emacs = emacsSession(fake.path, reattachElisp(transcriptFile));
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    equal(
      code,
      0,
      `reattach emacs exit (stderr: ${emacs.stderr()}; transcript: ${JSON.stringify(transcript)})`,
    );
    equal(countOf(transcript, "You:"), 2, "user headings in the reattached transcript");
    equal(countOf(transcript, "Satan:"), 2, "assistant headings in the reattached transcript");
    expect(
      transcript.includes(DRAFT),
      `the earlier draft is shown verbatim: ${JSON.stringify(transcript)}`,
    );
    expect(
      transcript.endsWith("\n\n"),
      `the answer ends in one blank line: ${JSON.stringify(transcript.slice(-20))}`,
    );
    expect(
      !transcript.includes("Process malebolge"),
      `no comint process message survives reattach: ${JSON.stringify(transcript)}`,
    );
  } finally {
    emacs.kill();
  }
}

/** 3: terminal attach keeps its line commands, and `/quit` stays local. */
async function checkTerminal(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "terminal.sock"),
    received,
    { type: "attached", conversation: 1 },
    () => undefined,
  );
  const child = startChild(process.execPath, [ATTACH], {
    env: attachEnv(fake.path),
    stdin: "hello\n/abort\n/quit\n",
  });
  try {
    const code = await child.done;
    equal(code, 0, `terminal attach exit (stderr: ${child.stderr()})`);
    equal(
      framesOf(received.items, "input"),
      [{ type: "input", content: "hello" }],
      "terminal input frames",
    );
    equal(framesOf(received.items, "abort"), [{ type: "abort" }], "terminal abort frames");
    equal(framesOf(received.items, "quit"), [], "quit frames reaching the socket");
    expect(
      child.stdout().includes("[detached]"),
      `terminal attach prints the detach: ${JSON.stringify(child.stdout())}`,
    );
  } finally {
    child.kill();
  }
}

/**
 * 4: a prefix-argument attach asks the topic, then the action, lists that topic
 * conversations, picks one, and sends the chosen target argv.  The fake list
 * reply carries summaries, so the picker sees
 * `id<TAB>topic<TAB>model` lines and must answer a whole one.  The argv is
 * `--conversation CHOSEN`, so the socket must see the attach frame naming it --
 * the argument reaching the client is what the picker got right, not the frame
 * the fake happened to expect.
 */
async function checkTargetedAttach(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "targeted.sock"),
    received,
    { type: "attached", conversation: CHOSEN, capabilities: CAPABILITIES },
    (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(AFTER, "a-target")])));
    },
  );
  const transcriptFile = join(dir, "targeted.txt");
  const emacs = emacsSession(fake.path, targetedElisp(transcriptFile));
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    equal(
      code,
      0,
      `targeted emacs exit (stderr: ${emacs.stderr()}; transcript: ${JSON.stringify(transcript)})`,
    );
    equal(
      framesOf(received.items, "list"),
      // SL-013: topic-first, so the topic names come before that topic's conversations.
      [
        { type: "list", topics: true },
        { type: "list", topic: "default" },
      ],
      "the topic names, then the conversation listing the action asked for",
    );
    equal(
      framesOf(received.items, "attach"),
      // The client negotiates on every attachment, so the frame carries the grant it asks
      // for as well as the target the picker chose.
      [{ type: "attach", conversation: CHOSEN, capabilities: CAPABILITIES }],
      "the argv the picker chose",
    );
    expect(
      transcript.includes(`attached to conversation ${String(CHOSEN)}`),
      `the transcript names the conversation: ${JSON.stringify(transcript)}`,
    );
  } finally {
    emacs.kill();
  }
}

/**
 * 5: `new' asks for a topic, and the client sends `--topic NAME --new'.
 * The fake answers the topics question, so the picker's prompt is offered real
 * names; the argv the client builds is what reaches the socket, so the attach
 * frame naming the topic is the check, not a frame the fake happened to expect.
 */
async function checkNewInTopic(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "new-topic.sock"),
    received,
    { type: "attached", conversation: NEW_ID, capabilities: CAPABILITIES },
    (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(AFTER, "a-topic")])));
    },
  );
  const transcriptFile = join(dir, "new-topic.txt");
  const emacs = emacsSession(fake.path, newInTopicElisp(transcriptFile));
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    equal(
      code,
      0,
      `new-in-topic emacs exit (stderr: ${emacs.stderr()}; transcript: ${JSON.stringify(transcript)})`,
    );
    equal(
      framesOf(received.items, "list"),
      // SL-013: the topic prompt is the only listing a create needs.
      [{ type: "list", topics: true }],
      "the topic names the prompt offered",
    );
    equal(
      framesOf(received.items, "attach"),
      [{ type: "attach", topic: TOPIC, new: true, capabilities: CAPABILITIES }],
      "the argv the topic choice named",
    );
    expect(
      transcript.includes(`attached to conversation ${String(NEW_ID)}`),
      `the transcript names the new conversation: ${JSON.stringify(transcript)}`,
    );
  } finally {
    emacs.kill();
  }
}

/**
 * 6: an attach that launches the framed `--emacs-v1' mode shows the daemon's answer
 * as transcript and nothing else.  The fake grants the capability the framed client
 * asks for: a client that did not ask for it would receive no `text' records, and one
 * not granted would stop before sending the draft, so the grant is part of the fixture.
 */
async function checkFramedTranscript(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "framed.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(BEFORE, "a-0")])));
      socket.write(encodeLine({ type: "message_start", message: partial("") }));
      socket.write(textDelta(AFTER_HEAD));
      // The draft arrives mid-answer: the rest streams only once it is received.
      await received.next(frameOf("input"));
      socket.write(textDelta(AFTER_REST));
      socket.write(encodeLine({ type: "message_end", entry: assistantEntry(AFTER, "a-answer") }));
    },
  );
  const transcriptFile = join(dir, "framed.txt");
  const emacs = emacsSession(fake.path, framedStreamElisp(transcriptFile));
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    equal(
      code,
      0,
      `framed emacs exit (stderr: ${emacs.stderr()}; transcript: ${JSON.stringify(transcript)})`,
    );
    equal(
      framesOf(received.items, "attach"),
      [{ type: "attach", capabilities: CAPABILITIES }],
      "the framed attach frame asks for the negotiated grant",
    );
    equal(inputFrameOf(received)["content"], DRAFT, "the draft the input frame carries");
    equal(
      countOf(transcript, AFTER),
      1,
      `the answer in the transcript, once: ${JSON.stringify(transcript)}`,
    );
    expect(
      !transcript.includes('"type":"hello"'),
      `no hello record leaks into the transcript: ${JSON.stringify(transcript)}`,
    );
    expect(
      !transcript.includes('"type":"text"'),
      `no text record leaks into the transcript: ${JSON.stringify(transcript)}`,
    );
  } finally {
    emacs.kill();
  }
}

/**
 * 7: writing bytes to the subprocess is not an acknowledgement.  Emacs holds the
 * draft after the send; the fake daemon sends the admission only once Emacs has
 * written the draft it still holds to a checkpoint file, and that matching
 * admission -- same request id -- is what empties the draft.  The id on the wire
 * must be the negotiated one: 32 hex nonce, a period, 64 hex digest.
 */
async function checkAdmissionClearsDraft(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const checkpointFile = join(dir, "ack-checkpoint.txt");
  const fake = await fakeDaemon(
    join(dir, "ack.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(BEFORE, "a-0")])));
      await received.next(frameOf("input"));
      await waitForFile(checkpointFile, OVERALL_MS / 8, "the draft Emacs kept after sending it");
      socket.write(encodeLine(admissionOf(requestIdOf(received))));
    },
  );
  const transcriptFile = join(dir, "ack.txt");
  const draftFile = join(dir, "ack-draft.txt");
  const emacs = emacsSession(
    fake.path,
    acknowledgedDraftElisp(transcriptFile, checkpointFile, draftFile),
  );
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    const draft = await readFile(draftFile, "utf8").catch(() => "<no draft file>");
    const kept = await readFile(checkpointFile, "utf8").catch(() => "<no checkpoint>");
    equal(
      code,
      0,
      `acknowledged emacs exit (stderr: ${emacs.stderr()}; draft: ${JSON.stringify(draft)}; transcript: ${JSON.stringify(transcript)})`,
    );
    equal(kept, DRAFT, "the draft Emacs still held after sending it");
    const requestId = requestIdOf(received);
    expect(REQUEST_ID.test(requestId), `the request id is the negotiated grammar: ${requestId}`);
    equal(draft, "", "the draft after the matching admission");
    expect(
      !transcript.includes('"type":"admission"'),
      `the admission is a control record, not transcript: ${JSON.stringify(transcript)}`,
    );
  } finally {
    emacs.kill();
  }
}

/**
 * 8: the queue is its own view.  After the admission the fake sends one complete
 * queue replacement, a human steer and a follow-up; `*malebolge-queue*' must list
 * both ids, show the steer as waiting for a boundary, and carry the row's control
 * as the escape the daemon sent rather than as a raw control character.
 */
async function checkQueueView(dir: string): Promise<void> {
  const received = recorder<unknown>();
  const checkpointFile = join(dir, "queue-checkpoint.txt");
  const fake = await fakeDaemon(
    join(dir, "queue.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(BEFORE, "a-0")])));
      await received.next(frameOf("input"));
      await waitForFile(checkpointFile, OVERALL_MS / 8, "the draft Emacs kept after sending it");
      socket.write(encodeLine(admissionOf(requestIdOf(received))));
      socket.write(encodeLine(queueOf()));
    },
  );
  const transcriptFile = join(dir, "queue.txt");
  const queueFile = join(dir, "queue-view.txt");
  const emacs = emacsSession(fake.path, queueViewElisp(transcriptFile, checkpointFile, queueFile));
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    const queue = await readFile(queueFile, "utf8").catch(() => "<no queue file>");
    equal(
      code,
      0,
      `queue-view emacs exit (stderr: ${emacs.stderr()}; queue: ${JSON.stringify(queue)}; transcript: ${JSON.stringify(transcript)})`,
    );
    expect(
      queue.includes(String(STEER_SUBMISSION)),
      `the queue view lists the steer's submission id: ${JSON.stringify(queue)}`,
    );
    expect(
      queue.includes(String(FOLLOW_SUBMISSION)),
      `the queue view lists the follow-up's submission id: ${JSON.stringify(queue)}`,
    );
    expect(
      queue.includes("steer (waits for a boundary)"),
      `the steer row says it waits for a boundary: ${JSON.stringify(queue)}`,
    );
    expect(
      queue.includes(FOLLOW_TEXT),
      `the follow-up row shows its preview: ${JSON.stringify(queue)}`,
    );
    expect(
      queue.includes(STEER_TEXT),
      `the steer row shows the escaped control as sent: ${JSON.stringify(queue)}`,
    );
    expect(
      !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(queue),
      `no raw control character reaches the queue view: ${JSON.stringify(queue)}`,
    );
    expect(
      !queue.includes('"type":"queue"') && !transcript.includes('"type":"queue"'),
      `the queue is a control record, not transcript: ${JSON.stringify(queue)}`,
    );
  } finally {
    emacs.kill();
  }
}

/**
 * 9: the other direction of version skew.  Emacs launches a legacy executable that
 * does not know `--emacs-v1': it prints usage on stderr, exits 2 and never opens a
 * socket.  The transcript must say the framed protocol did not start -- a `[status]'
 * line, not silence and not legacy text parsed as records -- and the draft survives.
 */
async function checkExecutableSkew(dir: string): Promise<void> {
  const argvFile = join(dir, "legacy-argv.txt");
  const executable = join(dir, "legacy-attach.cjs");
  await writeFile(executable, legacyExecutable(argvFile), "utf8");
  const transcriptFile = join(dir, "skew.txt");
  const draftFile = join(dir, "skew-draft.txt");
  const emacs = emacsSession(join(dir, "skew.sock"), startupSkewElisp(transcriptFile, draftFile), [
    "node",
    executable,
  ]);
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    const draft = await readFile(draftFile, "utf8").catch(() => "<no draft file>");
    const argv = await readFile(argvFile, "utf8").catch(() => "<never ran>");
    equal(
      code,
      0,
      `skew emacs exit (stderr: ${emacs.stderr()}; argv: ${JSON.stringify(argv)}; transcript: ${JSON.stringify(transcript)})`,
    );
    expect(
      argv.trim().split(/\s+/).includes("--emacs-v1"),
      `Emacs asked the executable for the framed mode: ${JSON.stringify(argv)}`,
    );
    expect(
      transcript
        .split("\n")
        .some((line) => line.startsWith("[status] ") && STARTUP_FAILURE.test(line)),
      `the transcript reports the startup failure: ${JSON.stringify(transcript)}`,
    );
    equal(draft, DRAFT, "the draft preserved across the failed startup");
  } finally {
    emacs.kill();
  }
}

/**
 * 10: `C-c C-c' in the draft submits a steer.  Two things are new on the frame: the
 * mode the key means, and the host context the attachment took from the invoking
 * buffer's `default-directory' -- that directory string exactly as Emacs holds it, its
 * trailing slash included, because the daemon compares paths and never guesses one.
 */
async function checkSteerFrame(dir: string): Promise<void> {
  const origin = join(dir, "steer-origin");
  await mkdir(origin, { recursive: true });
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "steer-mode.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(BEFORE, "a-0")])));
      await received.next(frameOf("input"));
      socket.write(encodeLine(admissionOf(requestIdOf(received))));
    },
  );
  const transcriptFile = join(dir, "steer-mode.txt");
  const emacs = emacsSession(
    fake.path,
    wireFieldsElisp(transcriptFile, `${origin}/`, "C-c C-c", false),
  );
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    const evidence: WireEvidence = { stderr: emacs.stderr(), transcript };
    equal(
      code,
      0,
      `steer-mode emacs exit (stderr: ${evidence.stderr}; transcript: ${JSON.stringify(transcript)})`,
    );
    const frame = inputFrameOf(received);
    expectField(frame, "content", WIRE_TEXT, "the steer frame's content", evidence);
    expectField(frame, "mode", "steer", "the steer frame's mode", evidence);
    expectField(frame, "hostContext", `${origin}/`, "the steer frame's hostContext", evidence);
  } finally {
    emacs.kill();
  }
}

/**
 * 11: `C-c C-f' submits the same draft as a follow-up.  Only the mode differs from the
 * steer's frame, so a client that sent steer for both keys, or dropped the context on
 * the new path, fails here and not in check 10.
 */
async function checkFollowUpFrame(dir: string): Promise<void> {
  const origin = join(dir, "follow-up-origin");
  await mkdir(origin, { recursive: true });
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "follow-up-mode.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(BEFORE, "a-0")])));
      await received.next(frameOf("input"));
      socket.write(encodeLine(admissionOf(requestIdOf(received))));
    },
  );
  const transcriptFile = join(dir, "follow-up-mode.txt");
  const emacs = emacsSession(
    fake.path,
    wireFieldsElisp(transcriptFile, `${origin}/`, "C-c C-f", false),
  );
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    const evidence: WireEvidence = { stderr: emacs.stderr(), transcript };
    equal(
      code,
      0,
      `follow-up-mode emacs exit (stderr: ${evidence.stderr}; transcript: ${JSON.stringify(transcript)})`,
    );
    const frame = inputFrameOf(received);
    expectField(frame, "content", WIRE_TEXT, "the follow-up frame's content", evidence);
    expectField(frame, "mode", "followUp", "the follow-up frame's mode", evidence);
    expectField(frame, "hostContext", `${origin}/`, "the follow-up frame's hostContext", evidence);
  } finally {
    emacs.kill();
  }
}

/**
 * 12: a context cleared through the context command's prefix argument crosses as JSON
 * `null'.  The three-way encoding is the point: an omitted key tells the daemon this
 * client supplies no context update, while `null' tells it the operator cleared one, so
 * this check asserts the key is present *and* null rather than merely falsy.
 */
async function checkClearedContext(dir: string): Promise<void> {
  const origin = join(dir, "cleared-origin");
  await mkdir(origin, { recursive: true });
  const received = recorder<unknown>();
  const fake = await fakeDaemon(
    join(dir, "cleared-context.sock"),
    received,
    { type: "attached", conversation: 1, capabilities: CAPABILITIES },
    async (socket) => {
      socket.write(encodeLine(snapshotOf([assistantEntry(BEFORE, "a-0")])));
      await received.next(frameOf("input"));
      socket.write(encodeLine(admissionOf(requestIdOf(received))));
    },
  );
  const transcriptFile = join(dir, "cleared-context.txt");
  const emacs = emacsSession(
    fake.path,
    wireFieldsElisp(transcriptFile, `${origin}/`, "C-c C-c", true),
  );
  try {
    const code = await emacs.done;
    const transcript = await readFile(transcriptFile, "utf8").catch(() => "");
    const evidence: WireEvidence = { stderr: emacs.stderr(), transcript };
    equal(
      code,
      0,
      `cleared-context emacs exit (stderr: ${evidence.stderr}; transcript: ${JSON.stringify(transcript)})`,
    );
    const frame = inputFrameOf(received);
    expectField(frame, "content", WIRE_TEXT, "the cleared frame's content", evidence);
    expectField(frame, "mode", "steer", "the cleared frame's mode", evidence);
    expectField(frame, "hostContext", null, "the cleared context on the wire", evidence);
  } finally {
    emacs.kill();
  }
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

/** The checks, in order; the transcript files live in one temp directory. */
async function run(): Promise<void> {
  const { dir, cleanup } = await tempDir();
  const started = Date.now();
  try {
    const checks: [string, (d: string) => Promise<void>][] = [
      ["draft submitted during a streamed answer", checkDraftDuringStream],
      ["reattach shows role cues and spacing", checkReattach],
      ["terminal attach line commands", checkTerminal],
      ["prefix-argument attach sends the chosen target", checkTargetedAttach],
      ["new in a topic sends --topic and --new", checkNewInTopic],
      ["framed attach shows the answer, not its records", checkFramedTranscript],
      ["the draft clears only on the matching admission", checkAdmissionClearsDraft],
      ["a queue frame fills the queue view", checkQueueView],
      ["an executable without --emacs-v1 is reported", checkExecutableSkew],
      ["a steer frame carries its mode and the origin's context", checkSteerFrame],
      ["a follow-up frame carries its mode and that context", checkFollowUpFrame],
      ["a cleared host context crosses as null", checkClearedContext],
    ];
    for (const [name, check] of checks) {
      await within(check(dir), OVERALL_MS, name);
      process.stdout.write(`ok - ${name}\n`);
    }
    process.stdout.write(`smoke passed in ${String(Date.now() - started)}ms\n`);
  } finally {
    await cleanup();
  }
}

try {
  // Twelve checks, each Emacs session bounded on its own: the whole run needs
  // room for all of them, not just one.
  await within(run(), OVERALL_MS * 8, "the smoke check");
  for (const server of servers) {
    await server.close().catch(() => undefined);
  }
  process.exit(0);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`smoke FAILED: ${message}\n`);
  process.exit(1);
}
