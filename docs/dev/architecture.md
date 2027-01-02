# The extension's architecture, in detail

The map is in AGENTS.md; this is the detail behind it, moved out of AGENTS.md on 2026-10-07 so that file stays
small enough to load into every session. Read the section you are about to change.

## The contract's modules

**The CONTRACT is one contract in eleven files.** `contract.ts` holds `MlApi` (the shape of `window.ml`
itself), `JsonSchema`, and a BARREL — `export * from "./contract-<theme>"` for each themed module. Everything
still imports from `./contract`, and that is not politeness: roughly a hundred references are written as the
inline type query `import("./contract").X`, which is a string no refactoring tool rewrites, and `gen-api-docs`
and `gen-export-schema` both start from this file by path. All of them follow an `export … from` out to the
real declaration, so the barrel is what makes the split invisible. **Run `node scripts/index.mjs '^contract-'
--kind file --word` for this list live**:

| Module | What it holds |
| --- | --- |
| `contract-agent.ts` | `MlTool` and the loop around one: `AgentOptions`, `ToolContext`, `ToolResult`, `AgentResult`, and the approval pair (a request describes what is ASKED; a grant records that a human answered) |
| `contract-messages.ts` | the wire: the three message-name unions and every payload that carries more than a string, plus `StoredSession` |
| `contract-config.ts` | `MlConfig`, `DEFAULT_CONFIG` (duplicated in popup.ts — keep in step), and `MlPublicConfig`, whose omissions are a security boundary |
| `contract-debug.ts` | the debug event stream: every `MlDebugEvent` four surfaces render and `run.json` carries |
| `contract-server.ts` | what the backend reports about itself, and the pure readings of it (`generatesText`, `backendStateFrom`, …) |
| `contract-chat.ts` | a model call and what came back: `NeutralMessage`, `ChatOptions`, `TokenUsage`, and `RunStats` — the one place a run's tok/s is computed |
| `contract-fetch.ts` | `FetchResult`, `ContentKind`, and the whole `TableLike` representation. No imports, so a parser can be pointed at it alone |
| `contract-render.ts` | `RenderDescriptor` and the vision shapes it is usually derived from |
| `contract-pointers.ts` | resolving a `@tool:<id>`, and the output cap that decides how much of one reaches the context |
| `contract-run.ts` | a run's identity and provenance: `shortHash`, the request hints, the background-run pair |

**Give a new module a blank line after its header comment.** A `//` run touching the first declaration is read
as that declaration's documentation by anything that parses comments by adjacency, and `gen-api-docs` duly
printed two module headers into the model-facing API reference. `tests/api-docs.test.mjs` fails on it now.

## The service worker's modules

`background.ts` is the message ROUTER + the print/nav spine. Every cohesive leaf
layer lives in its own `sw-*.ts` module it imports — all bundled back into
`dist/background.js` by esbuild, so the split is invisible at runtime and to the
tests, which load the bundle. **Run `node scripts/index.mjs '^sw-' --kind file
--word` for this list live**; it is here because you need it to know where to
look at all:

| Module | What it owns |
| --- | --- |
| `sw-llm.ts` | the per-format request builders `API_FORMATS`, `getConfig`, capability probes, `fetchLLM`/`streamLLM`/`streamAgentTurn` + `prepareRequest`, model-list / `setModel` / unload |
| `sw-fetch.ts` | the ml.fetch GET, the rendered background-tab fetch, the credentialed Sheets pull — the security-sensitive guards `SHEET_URL_OK` + the response-header safelist |
| `sw-cdp.ts` | the `chrome.debugger`/CDP layer: attach lifecycle + `cdpClick`/`cdpClickAimed`/`cdpEval`/`cdpScreenshot`/`cdpShadowResolve`/`cdpKeyType` |
| `sw-consent.ts` | WHO IS ALLOWED TO ASK: the pending approval gates, the per-tab grant ledgers, `senderTrust` |
| `sw-runs.ts` | WHAT THE WORKER KNOWS ABOUT A RUN: `bgRuns`/`activeRuns`, the storage snapshot + rehydration, the replay buffer, the session pointer store |
| `sw-values.ts` | the value store's worker side: what is stored, who holds it, when it goes, how large it may grow |
| `sw-events.ts` | ONE connection to the fork's `/api/events`, fanned to every open resource panel |
| `sw-sessions.ts` | the background's session index, as the chat page's local host sees it |
| `sw-hub.ts` | this browser as a runtime on a hub: the connection (`hub-runtime.ts`) started from the keyring, its state for Settings |
| `sw-attention.ts` | what needs someone's hand on this runtime, as the codes `capabilities.attention` carries |
| `sw-tools.ts` | running ONE OpenWebUI-configured tool ourselves, in our own loop, with arguments we chose |
| `sw-housekeeping.ts` | the one housekeeping log and its two messages |
| `sw-debug.ts` | the DevTools panel's copy of the page's debug stream: one ring buffer per inspected tab, fanned to every panel on it |
| `sw-run-host.ts` | HOSTING one background run: the design-A loop, every tool delegated back to the page that built the toolset, approval gated through the sidebar |
| `sw-python.ts` | the offscreen Pyodide host: every cell's hardened worker and approval path, and the live stdout relay back to whoever awaits it |

A privileged handler CONSULTS `sw-consent.ts` and MUTATES `sw-runs.ts`, which is
why neither belongs in the router.

## Message types beyond the three-file pattern

The three-file types (AGENTS.md, "The message contract") include `FETCH_LLM`, `LIST_MODELS`, `GET_MODEL`,
`GET_CONFIG`, `SET_MODEL`, `MODEL_CAPS`, `LIST_SERVER_TOOLS`, `OLLAMA_PS`, `OLLAMA_UNLOAD`, `FETCH_IMAGE_B64`,
`CAPTURE_TAB`, `SAVE_SESSION`, `GET_SESSION`, `PYTHON_EXEC` and `FETCH_SHEET`; `HANDLE_MAP` (`page-relay.ts`) is the
live list. `GET_CONFIG` returns the NON-SECRET subset only: the URL and API key never reach the page. `MODEL_CAPS`
returns `null` when it cannot tell: "unknown", never "no".

**`ABORT_TASK`** (cancel an in-flight task by requestId; the page posts `ABORT_REQUEST`,
`content.js` relays it) and the streaming `LLM_STREAM_*` port — both handled outside HANDLE_MAP.

**Resume (`ml.resumeChat(hash)`).** Continue a chat by its session hash.
Same-tab sessions resume from an in-memory `sessionRegistry` (every `createChat`
registers itself by hash); across reloads/tabs only `{ save: true }` sessions
survive — each turn persists via `SAVE_SESSION` → `chrome.storage.local`
(`ml_session_<hash>`), and `resumeChat` rehydrates via `GET_SESSION`, rebuilding a
history from the stored messages + createChat options (no secrets in a session).
The main world can't touch storage, hence the round-trip. A saved session is
readable by any page that knows its (random 128-bit) hash — fine for chat history,
which holds no credentials.

`GET_CONFIG` (`ml.config()`) returns the **non-secret** config subset: the keys `publicConfig()`
(`contract-config.ts`) returns, which `docs/API.md` lists —
the URL and API key are never exposed to the page. `ml.agent` uses it to
auto-wire a vision (`look`) tool. The `vision` option: `null` (default) **probes** the
agent's model then the OCR model, adding `look` only on a positive Ollama capability (native
if the agent's own model sees, else delegated to the reader) — unknown/cloud never qualifies;
**`true` FORCES NATIVE** on the agent's own model (bypasses the probe — for a cloud/non-Ollama
model you know sees, e.g. minimax/gpt-4o); a model-id string forces a **delegated** `look` on
that model; `false` disables it.

`MODEL_CAPS` (`ml.capabilities(model)`) reads Ollama `/api/show` capabilities
(`["completion","tools","vision","thinking"]`); `modelSupportsVision` is derived
from it. Returns `null` when undeterminable (cloud model, old Ollama) — treat as
"unknown", never "no".

**`ML_CALL`** (one `ml` call as a message) is not page-started and not in HANDLE_MAP. `sw-ml-wire.ts` serves it for
clients the worker itself opened (the Pyodide cell today), answering only when the handle and the browser-set sender
both match. How it is bound and what the tests hold: `docs/dev/site-access.md`, "The `ml` wire"; the contract:
`docs/spec/ML_WIRE.md`.

## Streaming (`onToken`)

Streaming is the **one path that bypasses `HANDLE_MAP`/`sendMessage`** — the
one-shot `sendResponse` can't emit many tokens. Instead it rides a **Port**:
`ml.chat(prompt, { onToken })` → `injected.js` `makeStreamingTaskPromise` posts
`LLM_STREAM_REQUEST` → `content.js` opens `chrome.runtime.connect({ name:
"LLM_STREAM" })` and relays each port message back as `LLM_STREAM_CHUNK` /
`_DONE` / `_ERROR` → `background.js` `onConnect` runs `streamLLM`, pushing
`{ type: "chunk", delta }` then `{ type: "done", content }`. `fetchLLM` and
`streamLLM` share `prepareRequest` (setup + `send(body, stream)`); each format
has a `streamChunk(line)` parser (OpenAI SSE vs Ollama NDJSON). Streaming is
text-only (skipped when `schema` set) but supports `toolIds` — it streams each
`SERVER_TOOL_MODES` attempt, and a handed-back attempt emits no content, so
nothing reaches the caller before the retry. The call still resolves to the
full string, so history behaves exactly as non-streaming. **Cancel** (`ml.chat({ onToken,
signal })`): the Port IS the cancel channel — on abort `makeStreamingTaskPromise` posts
`ABORT_REQUEST`, `content.js` **disconnects the matching Port** (tracked in `streamPorts` by
requestId), and `background.js` `onConnect`'s `port.onDisconnect` aborts the streaming fetch (a
`closed` guard stops posting to the dead port). Non-streaming `ml.chat`/`ml.step` cancel the same
way but via `ABORT_TASK` → the `inflight` `FETCH_LLM` controller (no port). Both kill the fetch.

**How a stream ends.** A body read to its end is judged by `streamEnd` (`sw-llm.ts`) before its text is an answer.
Each wire has an end marker: SSE a `finish_reason` or `data: [DONE]` (either one, since a proxy may drop the sentinel),
Ollama's NDJSON `done: true`, protobuf the `End` frame. NDJSON and protobuf define their end, so a body that closes
without it, after at least one byte, fails as `StreamEndedEarly`. SSE is held to its marker only for a `chatUrl` and model
that have ended a stream with one before (`ml_stream_end_seen` in `chrome.storage.local`, at most 64 pairs with the
first seen dropped, declared as `llm.streamEndSeen`): one OpenWebUI URL fronts many models and upstreams, and a marker
from one says nothing about another. So a server that never sends either is never failed. The limit: the first answer
an unseen pair closes early is accepted as before, and so is one from a pair dropped at the bound. `StreamEndedEarly` is a `StreamCut`: a run fails, stores and retries it exactly as
a connection cut mid-answer. A cancel is never judged, a body with no bytes keeps its own handling, and the
protobuf marker was not measured on a real server, being ours by definition.

Measured on mlbox (2026-12-08; qwen3.5:2b; ollama b614c130, llama.cpp 99696f48c, open-webui 594c1297b), a marker was
seen on all four routes: Ollama `/api/chat` and OpenWebUI's `/ollama/api/chat` end on `"done": true`; Ollama
`/v1/chat/completions` sends a `finish_reason` chunk, a usage-only chunk (`choices: []`), then `[DONE]`; OpenWebUI's
`/api/chat/completions` sends one `finish_reason` chunk carrying the usage, then `[DONE]`. Every end measured was
`length` (an 8-token cap): a natural stop, a tool-call end and an error mid-stream were not, so the SSE rule stays
"after a marker was seen" rather than "always".

## Tools (ml.step / toolIds) and cancellation

`FETCH_LLM` payload gained `tools` (client-side defs → `body.tools`), `toolIds`
(OpenWebUI server-side tools → `body.tool_ids`, rejected on the `ollama`
format), `raw` (return `{ content, tool_calls }` instead of the content
string, skipping the null-content error), `extend` (`"utility"` resolves the
utility model + its `num_ctx`/`num_gpu` in `prepareRequest`, right beside the
`ocr`/default model resolution; validated client-side in `injected.ts`), and
`numCtx`/`numGpu` (placed per-format by `applyRuntimeOptions`: an `options`
object on the ollama route; a `params` object on openai — OpenWebUI's
`apply_params_to_form_data` reads `params` and maps it into Ollama's options for
ollama-owned models, the same channel as `function_calling`; a direct `options`
object on that route is overwritten and top-level fields dropped. Explicit values
override the `extend` profile). Sending `toolIds` forces
`body.params.function_calling` to OpenWebUI's server-side execution loop so it
runs the tool and returns finished content; without it, the `native` mode
(OpenWebUI's default since v0.10.0) hands back an unexecuted `tool_call` (empty
`content`, `finish_reason: "tool_calls"`) that the page can't run. That loop's
label is version-dependent (`legacy` on v0.10.0+, `default` on older builds), so
instead of sniffing the version `fetchLLM` **probes `SERVER_TOOL_MODES` in
order** — send, check `isHandedBack`, retry with the next label, and throw a
clear error if every mode still hands the call back. `tool_calls` are normalized to
`{ id, name, arguments }` — OpenAI gives string args + real ids; Ollama gives
object args + no ids (`buildMessage` drops `tool_call_id` for Ollama tool
results). The **agent loop lives client-side** (`ml.step` in `injected.js`);
the extension deliberately ships no loop/whitelist/overseer — callers compose
those, keeping `window.ml` a primitive. **`ml.agent({ signal })`** takes an
`AbortSignal`: checked at each step boundary (before the model call, and after it
before running a tool), an abort stops the loop and **resolves** `{ cancelled: true }`
with the partial transcript (mirroring `hitCap`, not a reject). It also **kills the
in-flight request**: the signal threads `ml.step` → `makeBackgroundTaskPromise`, which
on abort posts an **`ABORT_REQUEST`** (→ `content.js` → **`ABORT_TASK`**) so the
background aborts the fetch keyed by that requestId (a per-request `AbortController` in
an `inflight` map — `FETCH_LLM` is the only registered honorer today), AND rejects the
page-side promise immediately so the loop's try/catch converts it to the same clean
cancel — no waiting on a slow local generation. A TOOL call running when Stop lands is not
waited for either: the loop races each call against the signal (`orStopped`), ends the step
saying so, and a read-only survey's interpreter is halted where it runs
(docs/dev/readonly-exec.md, "Stopped by the run").
A call that was stopped writes nothing after its stop. One that answered in the turn of its stop has
finished: its answer is its step's, and nothing more is done for it. The one exception is a count: what a call's own model
calls spent is added to the run's total whenever it arrives, also after the turn has ended. A spend whose reply never
reached the worker is not counted. The run's total is the sum of its calls' reports (`callSpend`, `subcall-tally.ts`; on the
page `takeSubcallUsage`, `bus.ts`): `docs/spec/ASYNC_CALLS.md`, "What a call's sub-calls cost".

A late spend reaches the surfaces as `agent-spend` (`contract-debug.ts`): the run's whole total, never the part that was
added. It starts no turn, changes no state of the run and draws no row; the panel and the chat page put it on the run's
last step, where the total is read (`debug-reducer.ts`). Only the worker writes one (`event-admission.ts`).

The step of such a call says it was stopped (`stoppedMidCall`) and keeps the lines the call had printed (`streamOutput`),
masked again over the whole text (`forKeptOutput`, sw-scrub.ts); a tab covered before the step ended keeps none. The
person saw those lines and the model was not given them, so the panel and both exports draw them apart from what the
model read. After the abort `emitStep` (sw-run-host.ts) lets through one end for a step already shown as running or as
waiting, and nothing else. The call itself may still be running: a real result that comes later is DROPPED, and the step
keeps the stopped line. A step stored before 2026-12-26 has neither the mark nor a result and is drawn as it was.
`tests/stopped-call-step.test.mjs`.

## The cut call

A worker-hosted run is snapshotted to `ml_bgrun_<runId>` as it goes (`persistRun`), so a worker evicted mid-run (MV3,
~30 s idle) or a browser restart can resume it. A step can be cut anywhere: after the model's reply and before its first
call, while a call runs, between two calls. The rule the resume keeps: **what the model is sent never holds a tool call
without a result after it**, and the model is never told a call ran when it may not have.

- **When the snapshot is written** (`checkpoint`, agent-host.ts): at the turn's start, with the turn's own message as
  the model is sent it (`turnUserMessage`; the page's re-adopt brings an empty task, so a message missing here is lost)
  and without a first turn's system prompt, which a resume builds anew; at a step's thought; as each
  call starts to run with `inFlight` (the call's tool name, never its arguments, and the step and seq its START was
  emitted under), and after each result is in the history (`pushToolResult`). The mark is written in `runTool`, past the
  gate: a call waiting at its approval card or refused there cannot have taken effect, so a cut there leaves it out as never
  started. A read-only try is marked in flight from its first effect outside itself (`TryCall.firstEffect`, cut-call.ts), and
  that effect waits for the write: a survey's first `ml.sh.run`, before its judge, so the mark stands also when the
  judge then refuses or a card waits, and the resume's text says "may or may not". A try with no such effect is never
  marked. Not on a START, a DONE or a stream delta: the
  result is not in the history yet at any of them. The in-flight write is the snapshot alone (the saved session's history does not change); the
  others also write the saved session's history (`saveRunHistory`). Before, every emit that was not pending checkpointed
  both, the DONE (which lacked the result) and each streamed-output chunk included. A step with text and one call now
  writes three snapshots and two histories, against two and two plus two per streamed chunk.
- **A snapshot with no history** (one an older build stored before a first turn's reply) runs its stored task and images
  again only when the worker itself resumes it with no message and no image (`unsent`, sw-run-host.ts); a site's task
  keeps its marker as the page's message. A resume a page relays never runs the stored task: it would be told as what
  that page, or the person in it, says now.
- **The step and seq a snapshot carries** are past every step and seq the turn has emitted so far (`reachedP`,
  sw-run-host.ts). With the turn-start bases, a resurrected turn numbered its steps over the cut turn's, and the reducer,
  which patches a row by seq, overwrote them.
- **The call in flight** (`repairCut`, cut-call.ts): on a RESUME_RUN whose snapshot names a call (checked with
  `isInFlightCall`: storage gives it back), and that call is the first unanswered one of the last reply with the same
  tool, the resume APPENDS a result for it, `CUT_RESULT`: "no result: this call was in flight when the run stopped and may
  or may not have taken effect: check before repeating it". The model keeps the call's arguments, so it can check. The
  turn-start snapshot then stores the repaired history without the mark, so the result is written once.
- **The calls that never started** stay in the history as written and are left out of what the model is sent by a
  projection, `sendable` (cut-call.ts): a call with no result after it is dropped, and a reply left with no call keeps
  its text (without its thinking) or is dropped when it has none. A pure function that builds new objects, so every
  later turn, resume and fork sends the same thing. It runs in `prepareRequest` (sw-llm.ts), the one point every model
  request passes (`fetchLLM`, `streamLLM`, `streamAgentTurn`; a page's `ml.step` too), and not in the agent loop: the
  worker's `callModel` edits the history in place (the secret scrub, the archive and moved notes), and a copy taken
  before it would lose those edits. A chat's tool calls stay inside one turn, so a chat is never cut between them.
- **What a person sees**: the cut call's row is re-emitted under its own step and seq with `result: CUT_RESULT` and
  `resumeResult: true`, and the calls that never started are named on it (`neverStarted`). With no call in flight, a
  resurrected run names them on a row of its own (no seq). Both exports carry both fields.
- **Not covered**: a saved session resumed from its stored history after its snapshot is gone has no mark, so no result
  is written; its unanswered calls are only left out. The images a call returns (`pushToolImages`) are snapshotted at the
  next thought.

## A browser restart

The rule and what the model reads: TABLESS_RUN.md, "A run live when the browser restarted".

- **The mark** (`browserSession`, browser-session.ts): `ml_sessions_browser_seen` in `chrome.storage.session`, read
  and set once per worker, one promise for every caller: `{ fresh, unread }`. A failed read is `fresh`; a failed set
  is not retried. Privacy mode's `privacyModeSession` is a separate mark on purpose (state.md).
- **Hydrate** (`hydratePersistedRuns`, sw-runs.ts): when `fresh`, a snapshot becomes `{ ...snap, tabId: NO_TAB,
  restarted: true }`, written back with its original `ts`, and is neither tracked against a tab nor added to
  `hydratedRuns`.
- **The resume** (`resumeDetached`, sw-sessions.ts): a held run with `restarted`, no controller and no inbox continues
  from its snapshot, which keeps `inFlight` for the cut-call repair; `restarted` is cleared once resumed. With no
  stored history, `session-commands.ts` takes the snapshot's payload through the `restartHeld` dep, and an empty
  `messages` starts the turn from `[{ role: "user", content: p.task }]`. The note is `resumedNoTabNote` with
  `restarted` (no-tab.ts); its URL goes through `urlCovered` like today's form.
- **An unlisted one** (`dropUnlistedRestart`, sw-sessions.ts): after the index is restored, a `restarted` run no saved
  row lists is deleted (`deleteRun`) with `run-state/drop`, reason `restarted`.

## Rate-limit backoff

- **Rate-limit backoff (`prepareRequest`'s `send`, `background.ts`).** A 429 with a `Retry-After`
  header or a "try again in Xs" body hint is **paced and retried** (bounded by `RATE_LIMIT_RETRIES`
  / `RATE_LIMIT_MAX_WAIT_MS`, abort-aware) rather than failing the run — so a free/shared backend
  degrades to slow-but-successful. `rateLimitWaitMs` is pure/unit-tested; the retry-then-succeed and
  give-up-after-cap behaviour is in `tests/background.test.js`. Harmless on a local backend (Ollama
  never 429s).

## Model-access filter

- **Model-access filter (`modelFilter`, a regex whitelist, default empty).** When set,
  the wrapper only calls models whose id matches — enforced on the RESOLVED model in
  `prepareRequest` (main/ocr/grounding/utility all pass through) and in `setModel`, and
  `LIST_MODELS` filters its response so a page's `ml.models()` never even sees an excluded
  (e.g. cloud) model. Invalid regex fails **open** (a typo can't brick every call; settings
  flags it). `modelFilterAllows` (contract-config.ts, pure) is the single source shared by the
  background enforcement and the settings row/datalist markers. `modelFilter` is NOT in the
  `GET_CONFIG` public subset — the page can't read the filter.
- The background's cross-origin fetches rely on `<all_urls>` host permission,
  which "On click" site access withholds for third-party hosts (e.g. image
  CDNs) — a known limitation, not a bug. The popup's **Permissions → "Enable
  Google Sheets access"** requests just the Google origins at runtime
  (`chrome.permissions.request`), a narrower grant than "On all sites".

## API formats

`API_FORMATS` (`sw-llm.ts`) maps each backend to `{ buildMessage, extractContent, extractToolCalls, expectedShape,
applyFormat, streamChunk }`. `openai` uses `choices[0].message.*` + `response_format`; `ollama` uses `message.*` +
`format`. Messages travel in a neutral `{ role, content, images?, tool_calls?, tool_call_id? }` shape; each format
converts to its wire form.

## Traps: backend gotchas

Learned against real servers.

- OpenWebUI has **no root `/v1/chat/completions`** (tested 0.9.5, 0.10.2) —
  external clients use `/api/chat/completions`. Unknown routes return the SPA
  HTML, so a non-JSON body means "wrong route."
- OpenWebUI **0.9.5** 400s external chat calls (`NoneType ... startswith`,
  issue #24550); fixed in 0.10.x. Workaround was the `/ollama/api/chat` passthrough.
- `think` is Ollama's param; sent only when a boolean. Cloud (non-Ollama) models
  may reject it — pass `{ think: null }` to omit.
- Vision fail-fast reads Ollama `/api/show`; for non-Ollama models it returns
  "unknown" and the request is sent anyway (degrades gracefully).
- Cross-origin `<img>` without CORS **taints the canvas**, so pixel readback
  fails even for already-rendered images — hence image fetching goes through the
  background worker, not a canvas.
- `sampling` placement (`applySampling`; `samplingIssue` (contract-chat.ts) refuses an unknown key, a wrong type or a
  value out of range, on the page in `ml.chat`/`createChat`/`ml.step`/`ml.agent`, in `prepareRequest` and in the
  START_RUN payload check, so a bad value is never sent as the server's default while reported as set): the ollama route puts all six in `options` (`temperature`, `top_k`, `top_p`, `min_p`, `seed`,
  `repeat_penalty`). The openai route puts all six in `params`, the channel `num_ctx` and `think` use: OpenWebUI's
  `apply_params_to_form_data` moves `params` into `options` for a model it serves from Ollama (where a top-level
  `temperature`, `top_p` or `seed` is dropped by `convert_payload_openai_to_ollama`), and copies each to the top level
  for any other connection. Checked on the box (2026-12-01, gemma4:31b): temperature 0 and seed 42 in `params` gave
  the same reply twice; the same two top-level gave two different replies. It travels `ml.chat`/`createChat`/`ml.step`/`ml.agent` -> the payload's
  `sampling` (absent when none, so a request without it is byte-identical to before) -> `prepareRequest`.
- `think` placement: Like `num_ctx`, OpenWebUI's OpenAI route reads `think` from the request-body **`params`**
  object, not top-level — a top-level `think:false` is silently dropped (reasoning keeps coming). `applyThink`
  places it per format: `params.think` (openai) vs a top-level `think` (ollama native).
