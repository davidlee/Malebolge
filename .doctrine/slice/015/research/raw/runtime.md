## 1. `sendMessage` on an idle agent, twice in one tick

**`triggerTurn:false`, idle → synchronous append.** `sendCustomMessage` is declared `async` (`pi-coding-agent/dist/core/agent-session.js:1844`) but with no `deliverAs`, `isStreaming` false, and no `triggerTurn` it falls to the last branch (`:1879-1880`):

```js
else { this._appendCustomMessage(appMessage); }
```

`_appendCustomMessage` appends the `custom_message` entry, refreshes the agent's message array, and emits start/end (`:1883-1888`). No `await` precedes it, so the entry is in the session *before `sendMessage` returns*. The runtime wrapper discards the promise (`:2765-2774`, `.catch(... runner.emitError)`), so the caller cannot observe an error. `_refreshFinalizedContext` sets `this.agent.state.messages = projection.messages` (`:570-577`).

**`triggerTurn:true`, same tick.** `_isAgentRunActive = true` is the first statement of `_startRun` (`:1424`), and `isStreaming` is exactly that flag (`:1068-1070`). So the second call takes `else if (options?.triggerTurn)` → `await this._startRun({messageType:"custom", message: appMessage})` (`:1865-1870`). `_prepareRun` builds `messages = [trigger.message]` (`:1497-1499`); the earlier entry is already in `agent.state.messages`, and `agent.prompt(messages)` snapshots that context (`pi-agent-core/dist/agent.js:295-297`, `:300-305`). **Code shows:** the run sees the earlier custom message as its own context message, earlier in order. **Inference:** no coalescing, no reordering, no dropping — context order *is* session-projection order, and both messages convert independently.

**Race.** Because the flag is synchronous, a third call is never misclassified as idle. If it is `triggerTurn:false` it goes to `_pendingCustomMessages` (`:1872-1877`) and is flushed in `_startRun` before the prompt — the comment says it plainly: "Messages held while the run was starting go before its starting messages" (`:1435-1440`). If it is `triggerTurn:true` (or a steer), it is queued via `agent.steer` (`:1857-1863`) and delivered at the loop's first poll (`pi-agent-core/dist/agent-loop.js:90`), i.e. *after* the trigger message. So the only ordering hazard is between option kinds, not a lost update. A real window exists during `agent_settled` emission: `_isEmittingAgentSettled` makes a `triggerTurn:true` send return immediately having started nothing, deferring to `_deferredSettledActions` (`:1866-1868`, replayed at `:695-700`). Note the asymmetry: `triggerTurn:false` is **not** deferred there, because that guard sits only inside the `triggerTurn` branch.

## 2. Limits and rendering

**Code shows:** no cap on count or size of custom messages in pi; the loop simply prepends all `pendingMessages` (`agent-loop.js:113-119`). Bounds are: queue mode — `steeringMode`/`followUpMode` default `"one-at-a-time"` (`dist/core/settings-defaults.js:6-7`), implemented by `PendingMessageQueue.peek` returning `messages.slice()` only when `mode === "all"` (`pi-agent-core/dist/agent.js:72-82`); and the context window, bounded by compaction (`settings-defaults.js:8-10`, `reserveTokens: 16384`). SATAN-bound bodies are capped at 32 KiB head/tail by `BRIDGE_BODY_MAX_BYTES` (`pi-bridge/wire.ts:9`, `capHeadTail` `:333`) and applied in `src/bridge/inbound.ts:44`.

**Rendering:** content goes to the model verbatim, as `role: "user"`: `const content = typeof m.content === "string" ? [{type:"text",text:m.content}] : m.content;` → `{ role: "user", content }` (`dist/core/messages.js:89-96`). `display` is never read by `convertToLlm`; it only gates UI drawing (`dist/modes/interactive/interactive-mode.js:2748`). `details` never reaches the model.

## 3. pi → SATAN follow-ups at a busy durable conversation

**Code shows — one per run by default.** `applyBoundary`'s `pick` is

```js
return queueMode === "all" ? indexes : indexes.slice(0, 1);
```

(`pi-durable/dist/harness/inbox.js:40-42`), used as `[...pick("steer", steeringMode), ...(final ? pick("followUp", followUpMode) : [])]` (`:45`), with defaults `"one-at-a-time"` (`dist/harness/agent.js:54-55`). The answer boundary places one follow-up, ends the run, and starts the next for it: `endRun(...); if (users.length > 0) await startRun(tx, conversationId, live, users);` (`dist/harness/generation.js:481-483`). The rest stay in `pi.inbox` — removed only positionally for selected items (`inbox.js:69-71`). Follow-ups are *not* picked at `postTools` (`generation.js:567`, `final` false), so each needs a run to end.

**Yes — same shape as `flushOf`.** `flushOf` cuts at the first `turn` (`pi-bridge/state.ts:540-548`), one seam per run; durable cuts one follow-up per `final` boundary. Same one-per-run policy, different granularity of "the rest" (durable re-picks at the next boundary; the bridge re-flushes at the next `agent_settled`, `state.ts:549-583`).

**A note differs.** `noteDraft` carries `model` (`src/bridge/inbound.ts:110-121`), so `isDisplayOnly` is false (`inbox.js:88-90`) and it takes the inbox path (`submissions.js:183-186`). Writes are then placed unconditionally at *every* boundary — all of them, in ID order, before user items (`inbox.js:39,45-66`) — including mid-run at `postTools` (`generation.js:567`). Writes never appear in `users`, so a note **starts no run and is never answered**; a display-only write lands immediately even while busy (`submissions.js:158-167`).

## 4. How a run settles

**Once per run.** `agent_settled` is emitted in the `finally` of `_startRun` (`agent-session.js:1469-1471`), i.e. after the whole loop including retries, compaction continuations and `agent_before_settle` (`:1452-1466`). `_emitAgentSettled` emits the extension event, then the public event, then runs deferred actions (`:683-705`).

**Between two injects of one flush — no.** `dispatch`/`drain` call `perform` synchronously in order (`pi-bridge/shell.ts:205-215`, `:245-247`), and `injectEffect` calls `sendMessage` without awaiting (`:361-374`). The `triggerTurn:false` inject appends synchronously; the `triggerTurn:true` inject sets `_isAgentRunActive` synchronously and suspends only inside `_prepareRun` — no run can end, so `agent_settled` cannot be emitted in between. The one caveat: if the flush itself runs inside the `agent_settled` emission (it does — `shell.ts:480-486`), the `triggerTurn:true` send is *deferred* (`agent-session.js:1866-1868`), so the run starts after emission returns while `state.ts:563` has already recorded `running: true`.

**Could not determine:** whether a throw inside a deferred settled action (which skips the remaining deferred actions) is surfaced to the bridge — the code path at `:697-704` only resolves the idle waiter; pi's `sendMessage` error channel (`:2765-2774`) discards it. Also unverified: any provider-side rejection of many adjacent same-role `user` messages produced by a large custom-message flush.
