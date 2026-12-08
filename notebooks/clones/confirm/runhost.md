# Run-host duplicate pairs: ground truth

Context. Two hosts of the same run loop are EXPECTED. `runAgentLoop` (src/agent/agent-loop.ts) is the one shared loop body. It takes a dep-set. The worker host (src/agent/agent-host.ts `runBackgroundAgent`, called from src/sw/sw-run-host.ts:7) supplies delegating deps. The page host (src/ml/ml-agent-run.ts, entry `injected` via src/injected.ts:39) supplies inline deps. ml-agent-run.ts's own comment says "One loop body, two dep-sets". AGENTS.md says the loop is page-side for a site trusted to gate itself and worker-hosted otherwise. Both are live. ml-agent-run.ts is still used for worker-hosted runs: it starts them (START_RUN round trip), and its `resume` handler drives RESUME_RUN.

Note on line numbers: the judge's ml-agent-run.ts:351 / sw-run-host.ts:875 are the ToolMeta arrows (toolMetas); :226 / :1234 are the start-event `tools` arrows.

## 1. pushAssistant (agent-host.ts:190-194 vs ml-agent-run.ts:553-557) -- TRUE DUPLICATE, no behaviour difference
1. Both build `{role:"assistant", content: msg.content||"", tool_calls, ...(reasoning)}`. Thinking is kept only on a turn that called tools. Callers: the loop's `deps.pushAssistant`.
2. Both live (worker host / page host).
3. Differences: none in input -> output. Only the typing differs (named params vs a cast to NeutralMessage[]).
4. The copy is deliberate: the page one's comment says "as in agent-host", and tests/agent.test.js:1929-1936 says "as agent-host does". It is duplicated code, not drift.
5. Tests: agent.test.js:1929 pins the page side. Nothing pins the worker side directly (background.test.js:4790+ covers the FETCH_LLM wire, not the push). agent-loop.test.mjs uses fake deps.

## 2. pushToolImages (agent-host.ts:200-206 vs ml-agent-run.ts:570-574) -- TRUE DUPLICATE, identical
1. Both push `{role:"user", content: shotTurnMessage(labels.join(", "), n), images}`. `shotTurnMessage` is already shared from agent-loop.ts. The comment in agent-host says "Mirrors the page loop".
2. Both live.
3. Differences: none.
4. Intentional mirror.
5. Tests: agent-loop.test.mjs:347, :366 test the loop's call to the dep, not the dep bodies.

## 3. chatMeta (ml-agent-run.ts:581-602 vs sw-run-host.ts:2402-2427) -- SAME PURPOSE, REAL BEHAVIOURAL DRIFT; not copy-paste
1. Both resolve the model facts for the `chat_metadata` tool. The loop adds the live token counts. The page version reads mlApi (capabilities, ps, info) and asks the worker for USER_FOCUS. The worker version reads config, `modelCapabilities`, `residentModels`, `fetchOllamaInfo` and `focusLineFor` directly.
2. Both live.
3. Concrete differences, each visible to the model through chat_metadata:
   - `backend` string. Page: apiFormat "ollama" gives "Ollama (native)"; "openai" gives "OpenAI-compatible (e.g. OpenWebUI — server-side tools available)"; anything else gives null, so the "routed via" line is omitted (agent-loop.ts:274). Worker: "ollama" gives "Ollama (native)"; else a URL regex on /open-?webui|\/api\/chat\/completions/ gives "OpenWebUI (server-side tools available)"; else "OpenAI-compatible". The worker never gives null and uses different wording. The same run reads differently depending on its host.
   - Resident-model match. Page: exact `m.model === runModel`. Worker: also matches `.name` and strips `:latest`. A model named without `:latest` can miss in the page host (contextWindow and vramBytes null).
   - `vramBytes`. Worker: `size_vram` truthy, else null. Page: `lm?.vramBytes ?? null`, so 0 is kept (a zero-VRAM resident model). Slightly different.
   - `local`. Page: capabilities non-null gives true, model set but no caps gives false, no model gives null. Worker: no model returns early WITHOUT `local`, `vramBytes` or `capacity` keys (undefined); otherwise `caps !== null`.
   - Token estimate: page `s.length/4`, worker `String(s).length/4`. Equal for strings.
   - userFocus: page via a worker round trip (USER_FOCUS_REQUEST, tab-relative), worker via `focusLineFor(...,"coarse")`. Same data, different path.
4. No comment explains the backend or match differences. The wording differences look like drift. The structural split (page cannot read config/URL, so it asks mlApi) is intentional. The `/api/chat/completions` URL heuristic exists only in the worker.
5. Tests: agent-loop.test.mjs:250-308/653/675 test the loop with a fake chatMeta; background.test.js:2406 covers the worker per-model path. No test pins page chatMeta (no hit for "server-side tools available" in tests).

## 4. toolMetas arrow (ml-agent-run.ts:351 vs sw-run-host.ts:875) -- the judge is right about coercion; harmless for the gate
1. Both build `ToolMeta[]` for `runAgentLoop`. Page: `requiresApproval: !!t.requiresApproval`. Worker: `t.requiresApproval` raw.
2. Both live.
3. Difference: the page's MlTool has an OPTIONAL `requiresApproval`, so `!!` produces a boolean. The worker's `p.tools[].requiresApproval` is typed `boolean`, so it is already boolean for tools built by `toolDescriptors` (run-assembly.ts:546 does `!!`), and `pageStartPayload` forces `true` for GATED_TOOL_NAMES/remote (sw-run-host.ts:438). The one place raw undefined can appear is a page-sent descriptor that omits it. The only consumer of ToolMeta.requiresApproval is agent-loop.ts:1099 (`else if (meta.requiresApproval)`), which is a truthiness test: undefined and false behave the same, and a non-boolean truthy value would gate either way. No consumer distinguishes them. A defensive `!!` would only matter for the JSON of a stored payload.
4. Not documented. Mild drift, harmless today.
5. Tests: tests/redteam-page-run-builtby.test.mjs:263/281 pin that a page cannot un-gate a privileged tool via requiresApproval:false and that a page's own unnamed tool keeps what it sent.

## 5. start-event tools arrow (ml-agent-run.ts:226 vs sw-run-host.ts:1234)
1. Both build the `tools` list in the "agent" start / config event for the sidebar and export.
2. Both live.
3. Differences: (a) page uses `!!t.requiresApproval`, worker raw; the event type `requiresApproval: boolean` is satisfied at compile time on the worker only because `p.tools` is typed so. (b) page `vision: !!(t.capabilities && t.capabilities.includes("vision"))`, worker `t.capabilities.includes("vision")`. If a page-built START_RUN payload omits `capabilities`, the worker THROWS a TypeError at 1234 (it would not throw at 875, which just passes undefined along). `toolDescriptors` always sets `capabilities || []`, so only a hostile or old payload hits it. Nothing in pageStartPayload normalises capabilities. That is a latent robustness gap, not a live bug. The judge's "strict boolean vs truthiness" is true for (a) and has no consequence beyond JSON key presence (undefined drops the key from a serialised event).
4. Drift, no explanation.
5. Tests: none pin either arrow.

## 6. resume + agent-result finalisation -- TRUE near-copies, with real differences
Sites: ml-agent-handle.ts:164-176 (`_adoptRun`'s agentRegistry resume, for a run re-adopted on a new document after navigation), ml-agent-run.ts:260-283 (the resume of a run this page started in the worker), ml-agent-run.ts ~323-343 (the START path), ~630 (the page-hosted path, which uses `answerSet`, not `runAnswer`).
1. Each does: endRun, strip `tokenRenders`, `runAnswer`, `resolveOutputs`, emit `agent-result`, return `{...resClean, elements, answerMedia?, answer?, outputs?, hash}`.
2. All live. The handle copy is reached only for a run NOT built by the worker (it returns early for builtBy "worker").
3. Differences:
   - ml-agent-handle resume has NO catch and does not pass `signal` to `makeBackgroundTaskPromise` (a resume after navigation cannot be cancelled by a caller signal; there is none in scope). A failed resume rejects with no `agent-result` error event, so the card can hang as "running". ml-agent-run's resume and start paths emit a "Cancelled by the caller" or an error `agent-result` and rethrow.
   - The ~630 copy takes the answer from the page `answerSet` (`finalizeAnswer`), not `runAnswer(run)`; its elements are `answerSet.elements()`.
   - ml-agent-handle's body also has a mis-indented `outputs` line (cosmetic).
4. Not documented; the handle's missing error path looks like drift (ml-agent-run's comment says "Mirror the START path"). Whether a navigated run needs a signal is unclear; the lacking `agent-result` on error is the substantive gap.
5. Tests: tests/agent.test.js (createAgent / resume sections, ~1786+); background.test.js:2735 / :2772 for the worker side of RESUME_RUN. No test for `_adoptRun`'s resume failing.

## 7. read (page-run-state.ts:74-80 vs sw-runs.ts:642-647, and :56-59 vs :612-616) -- NOT a duplicate in the harmful sense; same declaration, different realm state
1. Each is the `read` of a `defineState` with the SAME id, one in the page's registry and one in the worker's. page-run-state.ts's header says so: "The ids match the worker's on purpose... same members of the same kind of run." The worker accepts the page's answer for an id only for a run its index says the page hosts.
2. Both live: a run is page-hosted or worker-hosted, never both.
3. Differences:
   - `run.meta` / `run.current` (:56-59 vs :612-616): same shape `(runId ? REG.get(runId)?.().meta : undefined)`, different map (`pageHosted.get(id)?.context` vs `contextByRun.get(id)`).
   - `run.pointers` (:74-80 vs :642-647): page reads `r.control.tokens?.all()` and `r.context?.().messages ?? r.control.messages`; worker reads `tokensByRun`, and the text via `contextText()` from `contextByRun ?? bgRuns.messages`, which may be null. The page's text is always non-null while the run is tracked. Otherwise the body is `all.map(v => pointerRow(v, text))` in both, with `contextTextOf` and `pointerRow` already shared from state-rows.ts.
4. Intentional (realm-specific sources); the shared logic is already factored (`state-rows.ts`). Only the lookup differs. Worth leaving.
5. Tests: test-index for "run.messages|page-run-state|pageHosted" finds nothing; state inspector coverage is elsewhere (docs/spec/STATE_INSPECTOR.md). Not pinned by name.

## 8. subcallUsage (bus.ts:77-81) vs snapSub (sw-run-host.ts:597-601) -- same snapshot SHAPE, different state; partial duplicate
1. Both flatten a tally (`prompt/completion/calls` + `byModel` Map + `calls_` array) into a `SubcallUsage`. bus.ts is the PAGE meter, a module-level tally reset per session. The worker keeps a per-run closure tally (`subTally`, `subByModel`, `subCalls`), seeded from the resumed run's stored `priorSub`, because the worker cannot read the page's bus.
2. Both live.
3. Differences: `subcallUsage` returns `...subUsage` and `calls_: subCalls` BY REFERENCE (the array itself; the elements are shared), while `snapSub` deep-copies each call (`subCalls.map(c => ({...c}))`), because its output is persisted/emitted repeatedly. A page consumer that mutates the returned `calls_` would change the live tally. The sole consumers (run-delegation.ts:47-49, ml-tool-factories.ts:319/332, ml-agent-run.ts:391) read deltas only, so this has no visible effect today.
4. snapSub's comment says "fresh objects → safe to store/emit repeatedly" (intentional); the bus version is the older/lazier one.
5. Tests: tests/bus.test.mjs:34 (reset); background.test.js:2406 (per-model sub-call breakdown, worker side).

## Differences ranked by consequence
| Rank | Pair | Difference | Consequence |
| --- | --- | --- | --- |
| 1 | resume (ml-agent-handle:164) | no catch and no `agent-result` error/cancel event, no signal; ml-agent-run emits both | A failed resume of a re-adopted run can leave the card "running"; the others surface the error. Real drift. |
| 2 | chatMeta | `backend` wording and null vs always set; resident-model match (`:latest`, `.name`); `vramBytes` 0 | The model sees different "routed via" text and may lose contextWindow/VRAM on the page host. Real drift. |
| 3 | start-event arrow | `t.capabilities.includes` unguarded in the worker | A page-built payload with no `capabilities` throws at sw-run-host.ts:1234. Latent. |
| 4 | toolMetas / start-event | `!!requiresApproval` vs raw | None for the gate (truthiness at agent-loop.ts:1099); only key presence in a serialised event. |
| 5 | subcallUsage vs snapSub | `calls_` by reference vs copied | None today (delta readers). |
| 6 | run-state `read` | realm-specific sources | Intentional. |
| 7 | pushAssistant, pushToolImages | none | Pure duplicates of ~5 and ~6 lines. |

## Shared module question
A shared module already exists: src/agent/ (agent-loop.ts, run-assembly.ts, approval.ts, auto-approve.ts, state-rows.ts, run-delegation.ts, ...). Both hosts import from it: ml-agent-run.ts imports agent-loop, run-assembly, auto-approve; agent-host.ts imports agent-loop and run-assembly (`firstUserTurn`); sw-run-host.ts imports agent-host, auto-approve, run-assembly, output-clip. agent-loop.ts imports only pure modules (contract, pointers, table, resource), no chrome and no DOM, and agent-host.ts's header says "chrome/DOM-free".

No realm blocker. build.mjs bundles each entry independently as an IIFE with esbuild (`bundle: true`, `format: "iife"`, injected and background are separate entries). A module imported by both entries is simply included in both bundles, as agent-loop.ts already is. The only boundary is what a module imports: src/bus.ts (page-only: window.postMessage, the debug emitter) and mlApi/DOM cannot be imported by the worker.

Candidates that would move cleanly into src/agent/ as pure functions:
- `assistantMessage(msg)`, `toolImagesMessage(images)` (pairs 1 and 2). These sit next to `shotTurnMessage`.
- A `snapshotSubUsage(tally, byModel, calls)` builder (pair 8).
- An `agentResultEvent` / `finalizeAgentResult(res, run)` for the four finalisation sites (pair 6); it would take `emitDebug` as a parameter.
- A `describeBackend(apiFormat, url)` and `matchResident(list, model)` used by both chatMeta bodies (pair 3), which would also remove the wording drift. Fetching the facts stays host-specific.
- `toolMeta(t)` / `startEventTool(t)` normaliser (pairs 4, 5).
Run-state reads (pair 7) should stay separate.

## Correction (2026-12-06, while writing the fix)

The `t.capabilities.includes` call at `src/sw/sw-run-host.ts:1234` is NOT a latent throw from a page message:
`START_RUN` validates the payload first and refuses a tool without `capabilities` or a boolean `requiresApproval`
(`src/sw/run-payload-check.ts`, "START_RUN refused: tools[0].capabilities is missing"). The `requiresApproval`
coercion difference is moot for the same reason. No fix PR was opened for it.
