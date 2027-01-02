// sidebar-settings.test.js — the settings view (model fields, their probes, testing each role), the
// server-tool browser, the housekeeping log, and how a dead box reads in both surfaces.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNode, sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadBackground, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, openRun, openSettings } = require("./sidebar-helpers");

// Close every jsdom window after the file — the VRAM panel's setInterval keeps a
// window's timers alive, which would otherwise hang the runner after all pass.
after(closeSidebarWorlds);

const agentFail = (hash, error, steps = 0) => ({ kind: "agent-result", id: hash, ts: Date.now() + 100, save: false, session: { hash, turn: steps }, summary: "", steps, hitCap: false, error });

const UNREACHABLE = "Couldn't reach the server at http://gpubox:11434 (Failed to fetch). Is OpenWebUI / Ollama running there?";

const HK = (t, subsystem, kind, extra = {}) => ({ t, subsystem, kind, origin: "worker", ...extra });

const openHousekeeping = async (w) => {
    const more = w.shadow.querySelector('[aria-label="More panels"]');
    assert.ok(more, "the header has a More panels menu");
    more.click();
    await w.flush();
    const items = [...w.shadow.querySelectorAll('.sb-head-menu [role="menuitem"]')];
    assert.match(items[0]?.textContent || "", /^Housekeeping log/, "the housekeeping log is the menu's first panel");
    items[0].click();
    await w.flush();
    // The log is READ on open, asynchronously: wait until it has arrived (a line, or the empty log's sentence) rather
    // than for one flush. One flush was enough on a laptop and not on CI's runners, where the chips were still [].
    // Bounded, so a view that never loads still fails here instead of hanging the run.
    for (let i = 0; i < 60; i++) {
        const v = w.shadow.querySelector(".hk-view");
        if (v && (v.querySelector(".r-ts-line") || /Nothing recorded/.test(v.textContent || ""))) return;
        await new Promise((r) => setTimeout(r, 25));
        await w.flush();
    }
};

// --- a dead box, read at a glance in both surfaces -------------------------------------------------------

test("backend offline (panel): an unreachable run failure shows a top banner; a later success clears it", async () => {
    // The proactive health probe (LIST_MODELS) independently sets/clears backendError, so make it AGREE with
    // each phase (down, then up) — else it races the run-driven banner (a flaky CI red). `flush` lets it settle.
    let reachable = false;
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:11434" }, listModels: () => reachable ? { data: ["m"] } : { error: "Failed to fetch" } });
    await w.dispatch(agentStart("bo1", "do a thing"));
    await w.dispatch(agentFail("bo1", UNREACHABLE));
    await w.flush();
    const banner = w.shadow.querySelector(".backend-offline");
    assert.ok(banner, "the offline banner appears in the panel");
    assert.match(banner.textContent, /Backend unreachable/);
    assert.match(banner.textContent, /gpubox/, "shows the configured server URL");
    // A subsequent successful run means the box answered → clear it (the probe now agrees it's reachable).
    reachable = true;
    await w.dispatch(agentStart("bo2", "another"));
    await w.dispatch(agentResult("bo2", "done", 1));
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".backend-offline"), null, "a successful run clears the banner");
});

test("backend offline (panel): a hanging request during a LOAD is not a dead box", async () => {
    // THE BUG. Measured on the box during a 64-second load of a 142 GB model: `/api/ps` answered every poll
    // in 0.4-0.8 ms with zero failures and every endpoint stayed under 17 ms, while the request that TRIGGERED
    // the load produced no bytes at all — not even headers — for the whole minute. From that one hanging
    // request the panel concluded the box was down and told the user to go and check their Server URL.
    //
    // `/api/ps` is answering here (the world's OLLAMA_PS mock returns a resident set), which is the evidence
    // that must veto the claim. The failure message is the genuine network-level shape, unchanged — what was
    // wrong was never the classification of the message, it was the conclusion drawn from it alone.
    const w = await loadSidebarWorld({
        sync: { chatUrl: "http://gpubox:11434" },
        vram: [{ model: "qwen3:235b", state: "loading" }],
        // The CHAT backend is what hangs — `listModels` goes to IT, so it fails here exactly as the real
        // request did, while `/api/ps` answers normally. That asymmetry IS the incident, and it is also what
        // makes this test discriminating: with a healthy probe the probe itself clears the banner a moment
        // later, so the assertion would pass with the fix reverted and prove nothing.
        listModels: () => ({ error: "Failed to fetch" }),
    });
    // The panel OPEN, because that is what polls `/api/ps` — and the name of what is loading can only come
    // from there. With it closed the fix still holds (no false alarm) but the panel has nothing to name, which
    // is the honest outcome rather than a guess.
    await w.raw({ __mlSidebarOpen: true });                     // shell reports slid-open → polling allowed
    w.shadow.querySelector('[aria-label="VRAM monitor"]').click();
    await w.flush();
    await w.flush();
    await w.dispatch(agentStart("bl1", "ask the big model something"));
    await w.dispatch(agentFail("bl1", UNREACHABLE));
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".backend-offline"), null,
        "a box answering /api/ps in under a millisecond is not unreachable");
    // …and the panel says the true thing instead of nothing, because the silence is what sent the user to
    // Settings in the first place.
    const loading = w.shadow.querySelector(".backend-loading");
    assert.ok(loading, "the panel says a model is loading");
    assert.match(loading.textContent, /qwen3:235b/, "and names it");
    assert.doesNotMatch(loading.textContent, /unreachable/i);
});

test("backend offline (panel): an HTTP-status failure does NOT show the banner (the box answered)", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("bo3", "x"));
    await w.dispatch(agentFail("bo3", "HTTP 500 from http://x: boom"));
    await w.tick();
    sameNodeLoose(w.shadow.querySelector(".backend-offline"), null, "an HTTP error is not 'unreachable'");
});

test("backend offline (HUD card): an unreachable failure shows a distinct 'Backend unreachable' card", async () => {
    // The box is down, so the health probe must AGREE (error), else it clears the run-set backendError → flake.
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:11434" }, listModels: () => ({ error: "Failed to fetch" }) });
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("boc", "do a thing"));
    await w.dispatch(agentFail("boc", UNREACHABLE));
    await w.flush();
    assert.ok(w.shadow.querySelector(".card-error-offline"), "the HUD card uses the offline error variant");
    assert.match(w.shadow.querySelector(".card-app, .card-body, body").textContent, /Backend unreachable/, "the card headline says the box is unreachable");
});

// The PROACTIVE path: the health probe (LIST_MODELS) flags a dead box even when NO run runs (or a run hangs
// silently with no error event — the reported "stuck on Starting…" bug). This is what makes the offline state
// appear without drilling into a failed run.
test("backend offline (proactive): the health probe flags an unreachable backend with NO run at all", async () => {
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:11434" }, listModels: () => ({ error: "/api/models: Failed to fetch" }) });
    await w.flush();   // let the on-mount health probe run
    const banner = w.shadow.querySelector(".backend-offline");
    assert.ok(banner, "the banner appears from the probe — no run needed");
    assert.match(banner.textContent, /Backend unreachable/);
    assert.match(banner.textContent, /gpubox/);
});

test("backend offline (proactive): an HTTP / 'no models installed' probe error is NOT flagged (the box answered)", async () => {
    const w = await loadSidebarWorld({ listModels: () => ({ error: "The server is reachable but has no models installed." }) });
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".backend-offline"), null, "a reachable-but-empty server is not 'offline'");
});

test("backend offline (proactive): a healthy probe leaves no banner", async () => {
    const w = await loadSidebarWorld({ listModels: () => ({ data: ["m1", "m2"] }) });
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".backend-offline"), null);
});

test("backend offline (HUD card, proactive): a dead box shows an offline card even with no run event", async () => {
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:11434" }, listModels: () => ({ error: "Failed to fetch" }) });
    await w.raw({ __mlSidebarSurface: "card" });
    await w.flush();
    assert.match(w.shadow.querySelector("body").textContent, /Backend (unreachable|down)/i, "the HUD reflects the dead box instead of a silent/stuck card");
});

test("backend offline (mid-run): a server that dies MID-run flags offline AND keeps the completed steps", async () => {
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:11434" }, listModels: () => ({ error: "Failed to fetch" }) });
    await w.dispatch(agentStart("mid", "a multi-step task"));
    await w.dispatch(agentStep("mid", 1, { seq: 1, tool: "findByText", arguments: { text: "x" }, result: "found: x" }));
    // …the box dies on the NEXT model call → the loop errors with an unreachable message.
    await w.dispatch(agentFail("mid", UNREACHABLE, 1));
    await w.tick();
    assert.ok(w.shadow.querySelector(".backend-offline"), "a mid-run death raises the offline banner");
    // The progress so far is NOT lost — the completed step is still in the run's detail.
    w.shadow.querySelector(".row").click();
    await w.tick();
    assert.match(w.shadow.querySelector(".view").textContent, /found: x/, "the step that completed before the death survives");
});

test("backend offline (mid-run, HUD card): a mid-run death shows the offline card, not a stuck 'Working…'", async () => {
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:11434" }, listModels: () => ({ error: "Failed to fetch" }) });
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("midc", "a multi-step task"));
    await w.dispatch(agentStep("midc", 1, { seq: 1, tool: "findByText", arguments: { text: "x" }, result: "found: x" }));
    await w.dispatch(agentFail("midc", UNREACHABLE, 1));
    await w.tick();
    assert.ok(w.shadow.querySelector(".card-error-offline"), "the HUD card flags the mid-run death as unreachable");
});

// --- the settings view: model fields, their probes, and testing each role --------------------------------

test("settings: the font-size stepper scales --fs and persists it", async () => {
    const w = await loadSidebarWorld();
    const html = w.window.document.documentElement;
    await openSettings(w, "Appearance");                                  // font size lives under Appearance
    assert.ok(w.shadow.querySelector(".settings"), "settings panel opens");

    w.shadow.querySelectorAll(".stepper button")[1].click();   // the "+" button
    await w.tick();
    assert.equal(html.style.getPropertyValue("--fs"), "13.20px", "12 × 1.1");
    assert.equal(w.localStore.ml_debug_fontscale, 1.1, "persisted");
    assert.match(w.shadow.querySelector(".set-val").textContent, /110%/);
});

test("settings: a saved font scale is applied on mount", async () => {
    const w = await loadSidebarWorld({ local: { ml_debug_fontscale: 1.3 } });
    const html = w.window.document.documentElement;
    assert.equal(html.style.getPropertyValue("--fs"), "15.60px", "12 × 1.3 applied from storage");
});

test("settings view: loads config, populates the model datalist, gates + persists utility fields", async () => {
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://host/api" }, models: ["qwen3:14b", "qwen3.5:0.8b"] });
    await openSettings(w, "Connection");

    assert.equal(w.shadow.querySelector('input[type="text"]').value, "http://host/api", "chatUrl loaded from storage.sync");

    [...w.shadow.querySelectorAll(".set-tab")].find(b => b.textContent.trim() === "Models").click();   // model pickers + utility live under Models
    await w.tick();
    // The model picker drops the full server list on its caret (not a native datalist that hides non-matches).
    w.shadow.querySelector(".model-pick .model-pick-caret").click();
    await w.tick();
    assert.equal(w.shadow.querySelectorAll(".model-pick-menu .model-pick-opt").length, 2, "picker menu populated from LIST_MODELS");
    // The utility model's context field (num_ctx, in steps of 512): Defaults above it has a number field of its own.
    const utilCtx = () => w.shadow.querySelector('input[type="number"][min="512"]');
    assert.ok(utilCtx().disabled, "utility context disabled until a utility model is set");

    const util = w.shadow.querySelector('input[placeholder="blank = use main model"]');
    util.value = "qwen3.5:0.8b";
    util.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    util.dispatchEvent(new w.window.Event("change", { bubbles: true }));
    await w.tick();
    assert.equal(w.syncStore.utilityModel, "qwen3.5:0.8b", "utility model persisted to storage.sync");
    assert.ok(!utilCtx().disabled, "utility context enabled once a model is set");
});

test("settings: the 'vision capable?' override is DISABLED (locked to Auto) for an Ollama default model", async () => {
    // caps non-null (an array) ⇒ the model is Ollama-probeable ⇒ detection wins ⇒ the manual override is moot.
    const w = await loadSidebarWorld({ sync: { model: "llava", defaultModelVision: "yes" }, models: ["llava"], caps: ["completion", "vision"] });
    await openSettings(w, "Models");
    const sel = [...w.shadow.querySelectorAll("select")].find(s => [...s.options].some(o => /Auto-detect/.test(o.textContent)));
    assert.ok(sel, "the vision-capable select is present");
    await new Promise(r => w.window.setTimeout(r, 450));   // the vision probe is debounced 400ms
    await w.tick();
    assert.ok(sel.disabled, "an Ollama model locks the override (auto-detected)");
    assert.equal(sel.value, "", "and it visually reads as Auto-detect, not the stored 'yes'");
    assert.ok([...w.shadow.querySelectorAll(".set-moot")].some(m => /auto-detected/i.test(m.textContent)), "a note explains the lock");
});

test("settings: the 'vision capable?' override stays ENABLED for a cloud (unprobeable) default model", async () => {
    const w = await loadSidebarWorld({ sync: { model: "gpt-4o", defaultModelVision: "yes" }, models: ["gpt-4o"], caps: null });   // caps null ⇒ can't probe ⇒ cloud
    await openSettings(w, "Models");
    const sel = [...w.shadow.querySelectorAll("select")].find(s => [...s.options].some(o => /Auto-detect/.test(o.textContent)));
    await new Promise(r => w.window.setTimeout(r, 450));
    await w.tick();
    assert.ok(!sel.disabled, "a cloud model keeps the manual override selectable");
    assert.equal(sel.value, "yes", "and shows the stored override value");
});

test("settings: Test models runs a per-model liveness check (set models pass, unset stays '—')", async () => {
    const w = await loadSidebarWorld({ sync: { model: "qwen3:14b", utilityModel: "gemma:2b" }, models: ["qwen3:14b"] });
    await openSettings(w, "Models");
    // One row per role: default, OCR, utility, grounding, embedding.
    assert.equal(w.shadow.querySelectorAll(".test-row").length, 5, "one row per model role");
    const roles = [...w.shadow.querySelectorAll(".test-row .role")].map((e) => e.textContent);
    assert.deepEqual(roles, ["Default", "OCR", "Utility", "Grounding", "Embedding"]);

    w.shadow.querySelector(".test-btn").click();
    await w.tick();
    assert.equal(w.shadow.querySelectorAll(".test-ic.ok").length, 2, "the two set models pass");
    assert.equal(w.shadow.querySelectorAll(".test-ic.unset").length, 3, "unset OCR, grounding + embedding stay not-set");
});

test("settings: Test models unloads only the models it freshly loaded (leaves already-warm ones)", async () => {
    const w = await loadSidebarWorld({
        sync: { model: "gemma4:31b", ocrModel: "qwen2.5vl:7b" },
        models: ["gemma4:31b", "qwen2.5vl:7b"],
        vram: [{ model: "gemma4:31b", vramGB: 20, sizeGB: 20, expiresAt: null }],   // default already resident
        caps: () => ["completion", "vision"],
    });
    await openSettings(w, "Models");
    w.shadow.querySelector(".test-btn").click();
    await w.tick(); await w.tick(); await w.tick();
    const unloaded = w.unloadCalls.map(c => c.model);
    assert.ok(unloaded.includes("qwen2.5vl:7b"), "the freshly-loaded OCR model was unloaded");
    assert.ok(!unloaded.includes("gemma4:31b"), "the already-warm default model was left resident");
});

test("settings: a failing model test shows the error", async () => {
    const w = await loadSidebarWorld({ sync: { model: "badmodel" }, fetchLlm: () => ({ error: "model not found" }) });
    await openSettings(w, "Models");
    w.shadow.querySelector(".test-btn").click();
    await w.tick();
    assert.ok(w.shadow.querySelector(".test-ic.err"), "error icon shown");
    // The error is prefixed with the role label so you can tell which model failed.
    assert.match(w.shadow.querySelector(".test-err").textContent, /Default:.*model not found/);
});

test("settings: grounding checkbox + model field persist, and the field is gated on the checkbox", async () => {
    const w = await loadSidebarWorld({ models: ["qwen2.5vl:7b"] });
    await openSettings(w, "Models");
    const field = () => w.shadow.querySelector('.model-pick input[placeholder*="qwen2.5vl:7b"]');
    // Placeholder auto-detects the qwen on the server; field disabled until enabled.
    assert.ok(field(), "grounding field shows the auto-detected qwen as its placeholder");
    assert.ok(field().disabled, "grounding model field disabled while grounding is off");

    const check = [...w.shadow.querySelectorAll(".set-check")].find(l => /grounding model/i.test(l.textContent)).querySelector("input");
    check.click();
    await w.tick();
    assert.equal(w.syncStore.groundingEnabled, true, "enable persisted");
    assert.ok(!field().disabled, "field enabled once grounding is on");

    field().value = "qwen2.5vl:3b";
    field().dispatchEvent(new w.window.Event("change", { bubbles: true }));
    await w.tick();
    assert.equal(w.syncStore.groundingModel, "qwen2.5vl:3b", "grounding model persisted");
});

test("settings: grounding enabled + blank field tests the auto-detected model (not skipped)", async () => {
    const w = await loadSidebarWorld({
        sync: { groundingEnabled: true }, models: ["qwen2.5vl:7b"],
        caps: () => ["completion", "vision"], fetchLlm: () => ({ data: "250,750" }),
    });
    await openSettings(w, "Models");
    const gRow = () => [...w.shadow.querySelectorAll(".test-row")].find(r => /Grounding/.test(r.textContent));
    assert.match(gRow().textContent, /qwen2.5vl:7b/, "status row shows the auto-detected effective model");
    w.shadow.querySelector(".test-btn").click();
    await w.tick(); await w.tick();
    assert.ok(gRow().querySelector(".test-ic.ok"), "the auto-detected grounding model got tested, not left unset");
});

test("settings: editing a model invalidates its stale test result", async () => {
    const w = await loadSidebarWorld({ sync: { model: "qwen3:14b" }, models: ["qwen3:14b", "llama3:8b"] });
    await openSettings(w, "Models");
    w.shadow.querySelector(".test-btn").click();
    await w.tick(); await w.tick();
    const defRow = () => [...w.shadow.querySelectorAll(".test-row")].find(r => /Default/.test(r.textContent));
    assert.ok(defRow().querySelector(".test-ic.ok"), "default model passes after Test");

    const field = w.shadow.querySelector('input[placeholder="e.g. qwen3:14b"]');
    field.value = "llama3:8b";
    field.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    await w.tick();
    assert.ok(!defRow().querySelector(".test-ic.ok"), "editing the model clears the stale pass");
    assert.match(defRow().textContent, /llama3:8b/, "row shows the new model");
});

test("settings: the default-model vision probe is DEBOUNCED — no per-keystroke MODEL_CAPS (keeps the datalist alive)", async () => {
    // Regression: probing on every keystroke fired an async setState mid-typing that dismissed the native
    // <datalist> autocomplete popup ("the dropdown broke"). The probe must debounce until typing settles.
    const probes = [];
    const w = await loadSidebarWorld({ sync: { model: "" }, models: ["gemma3", "gemma4:31b"], caps: (m) => { probes.push(m); return ["completion", "vision"]; } });
    await openSettings(w, "Models");
    const field = w.shadow.querySelector('input[placeholder="e.g. qwen3:14b"]');
    for (const v of ["g", "ge", "gem", "gemm", "gemma3"]) {
        field.value = v;
        field.dispatchEvent(new w.window.Event("input", { bubbles: true }));
        await w.tick();
    }
    assert.equal(probes.length, 0, "no MODEL_CAPS probe fires WHILE typing (debounced) — the datalist stays open");
    // Once typing settles, exactly ONE probe fires — for the final value only.
    await new Promise(r => w.window.setTimeout(r, 500));
    await w.flush();
    assert.deepEqual(probes, ["gemma3"], "one probe after settling, for the final model");
});

test("settings: the model picker shows the FULL list on its caret even when the typed text matches nothing", async () => {
    // Regression: the native <datalist> hid every option when the typed text matched none, so a non-matching
    // entry looked like a broken/empty dropdown. The picker always lets you browse the whole server list.
    const w = await loadSidebarWorld({ sync: { model: "this matches nothing" }, models: ["gemma3", "qwen3:14b"] });
    await openSettings(w, "Models");
    const pick = w.shadow.querySelector(".model-pick");
    pick.querySelector(".model-pick-caret").click();
    await w.tick();
    assert.ok(pick.querySelector(".model-pick-none"), "a non-matching entry shows the 'used as typed' note, not an empty popup");
    // Clear the field → the whole server list is browsable.
    const input = pick.querySelector("input");
    input.value = "";
    input.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    await w.tick();
    assert.equal(pick.querySelectorAll(".model-pick-opt").length, 2, "cleared → the full list shows");
    // Picking an option fills + persists the field.
    pick.querySelectorAll(".model-pick-opt")[1].click();
    await w.tick();
    assert.equal(w.syncStore.model, "qwen3:14b", "picking an option persists it");
    assert.ok(!w.shadow.querySelector(".model-pick-menu"), "the menu closes after picking");
});

test("settings: a vision-required role (OCR) fails RED when the model lacks vision capability", async () => {
    const w = await loadSidebarWorld({
        sync: { ocrModel: "text-only" },
        caps: (m) => m === "text-only" ? ["completion"] : null,   // no "vision"
        fetchLlm: () => ({ data: "OK" }),   // functional test would pass — but the cap gate stops it first
    });
    await openSettings(w, "Models");
    w.shadow.querySelector(".test-btn").click();
    await w.tick(); await w.tick();
    assert.ok(w.shadow.querySelector(".test-ic.err"), "OCR flagged failed");
    assert.match(w.shadow.querySelector(".test-err").textContent, /doesn't report vision capability/);
});

test("settings: the vision (OCR) field reds INLINE when a KNOWN local model lacks vision — and NOT for unknown caps", async () => {
    // Known local text-only model → the field itself flags red (debounced probe, no Test click).
    const bad = await loadSidebarWorld({ sync: { ocrModel: "text-only" }, caps: (m) => m === "text-only" ? ["completion"] : null });
    await openSettings(bad, "Models");
    await new Promise(r => bad.window.setTimeout(r, 500)); await bad.flush();
    const badInput = bad.shadow.querySelector('.model-pick input[placeholder="e.g. qwen2.5vl"]');
    assert.ok(badInput && badInput.classList.contains("err"), "a known non-vision model reds the field");
    assert.ok([...bad.shadow.querySelectorAll(".set-err")].some(e => /doesn't report vision capability/.test(e.textContent)), "with an inline explanation");

    // Cloud / undeterminable caps → NOT flagged (unknown ≠ no).
    const cloud = await loadSidebarWorld({ sync: { ocrModel: "gpt-4o" }, caps: () => null });
    await openSettings(cloud, "Models");
    await new Promise(r => cloud.window.setTimeout(r, 500)); await cloud.flush();
    const cloudInput = cloud.shadow.querySelector('.model-pick input[placeholder="e.g. qwen2.5vl"]');
    assert.ok(cloudInput && !cloudInput.classList.contains("err"), "unknown caps are not flagged");
});

test("settings: a configured model the model-filter excludes is flagged RED up front (no test needed)", async () => {
    const w = await loadSidebarWorld({
        sync: { model: "qwen3:14b", ocrModel: "gpt-4o-cloud", modelFilter: "^qwen" },
        models: ["qwen3:14b", "gpt-4o-cloud"],
    });
    await openSettings(w, "Models");
    await w.tick();
    const rows = [...w.shadow.querySelectorAll(".test-row")];
    const ocrRow = rows.find(r => r.querySelector(".role").textContent === "OCR");
    const defRow = rows.find(r => r.querySelector(".role").textContent === "Default");
    // gpt-4o-cloud fails /^qwen/ → RED with the filter reason, statically (no Test click).
    assert.ok(ocrRow.querySelector(".test-ic.err"), "excluded OCR model flagged RED");
    assert.match(ocrRow.querySelector(".tt-pop").textContent, /Excluded by the model access filter/);
    // qwen3:14b matches → not flagged.
    assert.ok(!defRow.querySelector(".test-ic.err"), "a matching model is not flagged");
    // The input FIELD holding the excluded model is red-bordered where you're looking,
    // not only the status row far below.
    // Match by the stable placeholder, not the label text (which the UI copy may rename).
    const ocrInput = w.shadow.querySelector('.model-pick input[placeholder="e.g. qwen2.5vl"]');
    assert.ok(ocrInput && ocrInput.classList.contains("err"), "excluded OCR/vision input red-bordered");
    const defInput = [...w.shadow.querySelectorAll(".set-field")]
        .find(f => /Default model/.test(f.textContent))?.querySelector("input");
    assert.ok(defInput && !defInput.classList.contains("err"), "matching Default input not flagged");
    // The picker menu hides the excluded ids so the dropdown matches ml.models().
    const defPick = [...w.shadow.querySelectorAll(".set-field")].find(f => /Default model/.test(f.textContent))?.querySelector(".model-pick");
    defPick.querySelector(".model-pick-caret").click();
    await w.tick();
    const opts = [...defPick.querySelectorAll(".model-pick-opt")].map(o => o.textContent);
    assert.ok(opts.includes("qwen3:14b"), "picker keeps a matching model");
    assert.ok(!opts.includes("gpt-4o-cloud"), "picker hides an excluded model");
});

test("settings: unknown caps (cloud/non-Ollama) do NOT red a vision role — fall through to the functional test", async () => {
    const w = await loadSidebarWorld({
        sync: { ocrModel: "cloud-vlm" },
        caps: () => null,   // unknown → must not block
        fetchLlm: (p) => ({ data: p.messages[0].content.match(/[A-Z0-9]{4}/) ? "n/a" : "OK" }),
    });
    await openSettings(w, "Models");
    w.shadow.querySelector(".test-btn").click();
    await w.tick(); await w.tick();
    // It got PAST the cap gate to the OCR image test (which fails on our stub reply),
    // proving unknown caps didn't short-circuit to a capability error.
    assert.doesNotMatch(w.shadow.querySelector(".test-err")?.textContent || "", /vision capability/);
});

test("settings view live-syncs a config change made elsewhere (e.g. the popup)", async () => {
    const w = await loadSidebarWorld();
    await openSettings(w, "Models");
    w.window.chrome.storage.sync.set({ model: "llama3:70b" });   // popup edit → storage.onChanged
    await w.tick();
    assert.equal(w.shadow.querySelector('input[placeholder="e.g. qwen3:14b"]').value, "llama3:70b");
});

// Settings copy must stay attached to the control it describes: inserting a new toggle between a select and
// its explanatory note orphans the note under the wrong control (which is exactly what happened once).
test("settings (Appearance): each explanatory note stays under its own control", async () => {
    const w = await loadSidebarWorld();
    await openSettings(w, "Appearance");
    const texts = [...w.shadow.querySelectorAll(".set-field > span, .set-check span, .set-note")].map(e => e.textContent || "");
    const at = (re) => texts.findIndex(t => re.test(t));
    const heightCtl = at(/Tool output height/);
    const heightNote = at(/How tall ANY tool/);
    const stampsCtl = at(/Timestamp streamed output lines/);
    const stampsNote = at(/gutter beside it/);
    assert.ok(heightCtl >= 0 && heightNote >= 0 && stampsCtl >= 0 && stampsNote >= 0, "all four are rendered");
    assert.ok(heightCtl < heightNote, "the height note follows the height control");
    assert.ok(heightNote < stampsCtl, "…and comes BEFORE the next control (not orphaned under it)");
    assert.ok(stampsCtl < stampsNote, "the timestamp note follows the timestamp toggle");
});

// The embedding role cannot be liveness-checked the way the others are: it can't answer a chat ping, and
// reading its capability list only says what the server CLAIMS. So it is tested by actually embedding —
// which also reports the DIMENSIONS, the fact that matters most, since vectors from two different models
// cannot be compared and that failure is silent.
test("settings: the embedding model is tested by EMBEDDING, and reports its dimensions", async () => {
    let embedded = null;
    const w = await loadSidebarWorld({
        sync: { model: "qwen3:14b", embeddingModel: "embeddinggemma:300m" },
        models: ["qwen3:14b"],
        embed: (payload) => { embedded = payload; return { data: { model: payload.model, vectors: [Array(768).fill(0.1)] } }; },
    });
    await openSettings(w, "Models");
    w.shadow.querySelector(".test-btn").click();
    await w.tick();

    assert.ok(embedded, "it embedded rather than sending a chat ping");
    assert.equal(embedded.model, "embeddinggemma:300m", "against the configured model");
    const row = [...w.shadow.querySelectorAll(".test-row")].find((r) => r.querySelector(".role")?.textContent === "Embedding");
    assert.ok(row.querySelector(".test-ic.ok"), "a real vector came back, so it passes");
    assert.match(row.querySelector('[role="tooltip"]').textContent, /768 dimensions/, "and says which geometry");});

// A SETTING THAT SILENTLY DOES NOTHING is what this warning exists to prevent. The protobuf encoder lives on
// the ollama PASSTHROUGH route; OpenWebUI's own `/api/chat/completions` re-encodes the model's stream as SSE,
// so on that URL the header goes out, SSE comes back, everything works exactly as before — and a control
// saying "on" implies otherwise. Measured on a real box: /api/chat/completions → text/event-stream,
// /ollama/v1/chat/completions → application/protobuf; delimited=varint.
//
// ON ONLY, which is what the third state buys. Under AUTO — the default, so this is most people most of the
// time — the same URL is not a mistake to warn about: asking costs one header and the SSE answer is the
// expected other branch. Warning there would put a permanent caveat under a setting nobody chose, which is
// the noise that teaches people to skip the times it means something.
test("settings: protobuf streaming SAYS when the configured URL has no encoder behind it", async () => {
    // A ROUTE WITH NO ENCODER. Both chat routes have one now (OpenWebUI's own, on the patched build, and the
    // ollama passthrough), so the warning is for a URL that is neither.
    const onOther = await loadSidebarWorld({
        sync: { protoStream: "on", chatUrl: "http://gpubox:3000/v1/chat/completions" },
    });
    await openSettings(onOther, "Advanced");
    await onOther.flush();
    const warn = [...onOther.shadow.querySelectorAll(".set-warn")].map((e) => e.textContent).join(" ");
    assert.match(warn, /serves no protobuf encoder/, "it says the URL cannot do it");
    assert.match(warn, /\/ollama\/v1\/chat\/completions/, "…and names the ones that can");
    assert.match(warn, /a stock one answers SSE/i, "…and that OpenWebUI's own route needs the patched build");

    // On a route that DOES serve it, no warning — an unconditional caveat is noise that undermines the times
    // it is true. Both of them now.
    for (const chatUrl of ["http://gpubox:3000/ollama/v1/chat/completions", "http://gpubox:3000/api/chat/completions"]) {
        const w = await loadSidebarWorld({ sync: { protoStream: "on", chatUrl } });
        await openSettings(w, "Advanced");
        await w.flush();
        assert.doesNotMatch([...w.shadow.querySelectorAll(".set-warn")].map((e) => e.textContent).join(" "),
            /serves no protobuf encoder/, chatUrl);
    }

    // …and none at all while the feature is OFF, whatever the URL is.
    const off = await loadSidebarWorld({ sync: { protoStream: "off", chatUrl: "http://gpubox:3000/api/chat/completions" } });
    await openSettings(off, "Advanced");
    await off.flush();
    assert.doesNotMatch([...off.shadow.querySelectorAll(".set-warn")].map((e) => e.textContent).join(" "),
        /serves no protobuf encoder/);

    // …nor under AUTO, which is the DEFAULT — so a fresh profile on OpenWebUI's own route, the commonest
    // setup there is, must not open Settings to a warning about a preference it never expressed.
    const auto = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:3000/api/chat/completions" } });
    await openSettings(auto, "Advanced");
    await auto.flush();
    assert.doesNotMatch([...auto.shadow.querySelectorAll(".set-warn")].map((e) => e.textContent).join(" "),
        /serves no protobuf encoder/);
});

test("settings: the wire format is a THREE-state control, defaulting to auto", async () => {
    // A checkbox cannot express this: "ask" and "insist" send the identical request and differ only in what a
    // miss MEANS, so the third state is the whole feature rather than a nicety.
    const w = await loadSidebarWorld({ sync: { chatUrl: "http://gpubox:3000/ollama/v1/chat/completions" } });
    await openSettings(w, "Advanced");
    await w.flush();
    const sel = [...w.shadow.querySelectorAll("select")]
        .find((e) => [...e.options].some((o) => o.value === "auto") && [...e.options].some((o) => o.value === "on"));
    assert.ok(sel, "there is a wire-format picker");
    assert.deepEqual([...sel.options].map((o) => o.value), ["auto", "on", "off"], "auto first: it is the default");
    assert.equal(sel.value, "auto", "…and it is what an untouched profile shows");

    // Choosing one WRITES the string, not a boolean — the storage key is read by the background on every
    // streamed turn, so a control that wrote the old type would silently mean something else there.
    sel.value = "on";
    sel.dispatchEvent(new w.window.Event("change", { bubbles: true }));
    await w.flush();
    assert.equal(w.syncStore.protoStream, "on");
});

// UPGRADE: a stored labelMatch no build offers (a dropped metric, a hand edit) matches none of the select's
// options, which leaves it showing a blank row. It shows the default the run will use instead.
test("settings: label matching shows hybrid for a stored metric no build offers, and choosing one writes it", async () => {
    const w = await loadSidebarWorld({ sync: { labelMatch: "levenshtein" } });
    await openSettings(w, "Advanced");
    await w.flush();
    const sel = [...w.shadow.querySelectorAll("select")].find((e) => [...e.options].some((o) => o.value === "tokenset"));
    assert.ok(sel, "there is a label-matching picker");
    assert.equal(sel.value, "hybrid", "the default is what a stale value shows");
    sel.value = "trigram";
    sel.dispatchEvent(new w.window.Event("change", { bubbles: true }));
    await w.flush();
    assert.equal(w.syncStore.labelMatch, "trigram");
    assert.equal(sel.value, "trigram");
});

// --- the sections an address may name: PANEL_LAYOUT against what each tab draws ----------------------------

test("settings: PANEL_SECTIONS names every section the view defines, once, and nothing else", async () => {
    const { PANEL_SECTIONS } = await import("../src/contract/contract-config.ts");
    const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../src/sidebar/settings/settings.tsx"), "utf8");
    const defined = [...src.matchAll(/<Section id="([^"]+)"/g)].map((m) => m[1]).sort();
    const listed = Object.values(PANEL_SECTIONS).flat().sort();
    assert.ok(defined.length > 20, `the scan found the sections (${defined.length})`);
    assert.deepEqual(listed, defined, "a section added to the view needs its row in PANEL_LAYOUT (contract-config.ts), and a removed one leaves it");
});

test("settings: each tab draws the sections PANEL_SECTIONS lists for it, in order, so a section address opens the right tab", async () => {
    const { PANEL_SECTIONS, PANEL_TABS } = await import("../src/contract/contract-config.ts");
    const w = await loadSidebarWorld();
    await openSettings(w);
    const buttons = [...w.shadow.querySelectorAll(".set-tab")];
    assert.equal(buttons.length, PANEL_TABS.length, "one tab button per panel tab");
    for (const [i, tab] of PANEL_TABS.entries()) {
        if (tab === "permissions") continue;   // drawn only once its data loads: the next test
        buttons[i].click();
        await w.tick();
        const drawn = [...w.shadow.querySelectorAll("details.set-section[data-section]")].map((d) => d.dataset.section);
        assert.deepEqual(drawn, [...PANEL_SECTIONS[tab]], `${tab} (${buttons[i].textContent.trim()})`);
    }
});

test("settings: Permissions draws the sections PANEL_SECTIONS lists for it, in order, once a site waits and its lists, policies and host grants have loaded", async () => {
    const { PANEL_SECTIONS } = await import("../src/contract/contract-config.ts");
    const waiting = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: 1, state: "pending", asks: 1, allowed: false };
    const w = await loadSidebarWorld({
        siteLists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] },
        accessRequests: () => ({ data: { requests: [waiting] } }),
    });
    const real = w.window.chrome.runtime.sendMessage;
    w.window.chrome.runtime.sendMessage = (msg, cb) => {
        if (msg && msg.type === "POLICIES") { cb({ data: { global: [], runs: [], builtin: { label: "built-in default", source: "(c) => false" }, broken: {} } }); return; }
        return real(msg, cb);
    };
    w.window.chrome.permissions = { ...w.window.chrome.permissions, getAll: (cb) => cb({ origins: [] }) };
    await openSettings(w, "Permissions");
    await w.flush(); await w.flush();
    const drawn = [...w.shadow.querySelectorAll("details.set-section[data-section]")].map((d) => d.dataset.section);
    assert.deepEqual(drawn, [...PANEL_SECTIONS.permissions]);
});

// --- the ml.sh lists: a box drawn before the config has loaded, and a save only for an edit -----------------

const SHELL_LISTS = [["shellRoots", ".shell-roots", "/home/me/src/site"], ["shellPath", ".shell-path", "/opt/tools/bin"], ["shellRevealsAllow", ".shell-reveals", "ps"]];

/** The tab with the ml.sh section drawn while the config read is still out, with `key` stored: its box, every write, and `arrive()`. */
async function shellBox(key, sel, stored) {
    let release;
    const w = await loadSidebarWorld({ sync: { [key]: [stored] }, holdSync: new Promise((r) => { release = r; }) });
    const writes = [];
    w.changeListeners.push((ch) => { if (key in ch) writes.push([...ch[key].newValue]); });
    await openSettings(w, "Advanced");
    const box = () => w.shadow.querySelector(sel);
    assert.equal(box().value, "", "drawn before the config arrived");
    return {
        box, writes, stored: () => [...w.syncStore[key]],
        arrive: async () => { release(); await w.tick(); },
        type: async (v) => { box().value = v; box().dispatchEvent(new w.window.Event("input", { bubbles: true })); await w.tick(); },
        visit: async (edit) => { box().dispatchEvent(new w.window.FocusEvent("focus")); if (edit) await edit(); box().dispatchEvent(new w.window.FocusEvent("blur")); await w.tick(); },
    };
}

for (const [key, sel, stored] of SHELL_LISTS) {
    test(`settings, ${key}: a box drawn before the config arrives shows the stored list once it does`, async () => {
        const b = await shellBox(key, sel, stored);
        await b.arrive();
        assert.equal(b.box().value, stored);
    });

    test(`settings, ${key}: focus and blur with no edit writes nothing, before the config arrives and after`, async () => {
        const b = await shellBox(key, sel, stored);
        await b.visit();
        assert.deepEqual([b.writes, b.stored()], [[], [stored]]);
        await b.arrive();
        await b.visit();
        assert.deepEqual([b.writes, b.stored()], [[], [stored]]);
    });

    test(`settings, ${key}: an edit made before the config arrives is kept when it does, and saves on blur`, async () => {
        const b = await shellBox(key, sel, stored);
        await b.visit(async () => {
            await b.type("typed");
            await b.arrive();
            assert.equal(b.box().value, "typed");
            assert.deepEqual(b.writes, [], "nothing is saved before the blur");
        });
        assert.deepEqual([b.writes, b.stored(), b.box().value], [[["typed"]], ["typed"], "typed"]);
    });

    test(`settings, ${key}: text typed before the config arrives and taken back after it writes nothing`, async () => {
        const b = await shellBox(key, sel, stored);
        await b.visit(async () => {
            await b.type("x");
            await b.arrive();
            await b.type("");
            assert.equal(b.box().value, stored, "the box shows the stored list again");
        });
        assert.deepEqual([b.writes, b.stored(), b.box().value], [[], [stored], stored]);
    });

    test(`settings, ${key}: an edit then blur saves once, an emptied box included; text typed and taken back does not`, async () => {
        const b = await shellBox(key, sel, stored);
        await b.visit(async () => { await b.type("x"); await b.type(""); });
        assert.deepEqual([b.writes, b.stored()], [[], [stored]], "typed and taken back before the config arrived");
        await b.arrive();
        await b.visit(() => b.type(`${stored}\n  second \n\n`));
        assert.deepEqual([b.writes, b.box().value], [[[stored, "second"]], `${stored}\nsecond`]);
        await b.visit();
        assert.equal(b.writes.length, 1, "a later visit with no edit writes nothing");
        await b.visit(async () => {
            await b.type("");
            assert.equal(b.box().value, "", "the emptied box stays empty until it is left");
        });
        assert.deepEqual([b.writes.at(-1), b.stored()], [[], []]);
    });
}

// --- what the backend exposes: the server-tool browser and the wire format -------------------------------

// Reuses the SAME ToolDefsView an agent run's "agent options" block uses for its local toolset, so a remote
// tool and a local one read the same way rather than in two dialects.

test("server tools: listed on demand, one entry per FUNCTION", async () => {
    const w = await loadSidebarWorld({ serverTools: [{
        id: "searxng_web_search", name: "SearXNG", description: "Web search.", kind: "local",
        functions: [{ name: "search_web", description: "Search the web.", parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } }],
    }, {
        id: "web_page_fetch_summarize", name: "Fetch", description: "Read a page.", kind: "local",
        functions: [{ name: "fetch_page", description: "Fetch one page.", parameters: { type: "object", properties: { url: { type: "string" } } } }],
    }] });
    await openSettings(w, "Advanced");

    // Fetched on EXPAND, not on mount: a settings panel opening should not call the backend for a section
    // nobody looked at.
    const btn = [...w.shadow.querySelectorAll(".disc-head")].find(b => /server tools/i.test(b.textContent));
    assert.ok(btn, `the section offers to open them — sections: ${[...w.shadow.querySelectorAll(".disc-head")].map(b => b.textContent.trim()).join(" | ")} — has heading: ${/server-side tools/i.test(w.shadow.textContent)}`);
    btn.click();
    await w.flush();

    // One per function, named the way ml.agent({serverTools}) would expose it — so what you read here is
    // what a run would actually be given, not a bundle summary to unpack.
    const html = w.shadow.body.innerHTML;
    assert.ok(/searxng_web_search__search_web/.test(html), "bundle__function");
    assert.ok(/web_page_fetch_summarize__fetch_page/.test(html));
    assert.match(html, /2 bundles, 2 functions/);
});

test("server tools: an EMPTY list explains itself instead of reading as an error", async () => {
    // A bare-Ollama backend has no such concept and a stock OpenWebUI has none configured — neither is a
    // failure, and a blank panel would look like one.
    const w = await loadSidebarWorld({ serverTools: [] });
    await openSettings(w, "Advanced");
    const b2 = [...w.shadow.querySelectorAll(".disc-head")].find(b => /server tools/i.test(b.textContent));
    assert.ok(b2, `no section — sections: ${[...w.shadow.querySelectorAll(".disc-head")].map(b => b.textContent.trim()).join(" | ")}`);
    b2.click();
    await w.flush();
    assert.match(w.shadow.body.innerHTML, /no server-side tools configured/i);
});

test("server tools: an unreachable backend says so, and does not look empty", async () => {
    const w = await loadSidebarWorld({ serverTools: () => { throw new Error("Failed to fetch"); } });
    await openSettings(w, "Advanced");
    const b3 = [...w.shadow.querySelectorAll(".disc-head")].find(b => /server tools/i.test(b.textContent));
    assert.ok(b3, "no list button");
    b3.click();
    await w.flush();
    assert.match(w.shadow.body.innerHTML, /could not reach the backend/i);
});

// The rows a person ticks: names and descriptions are the server's text.
/** Open Settings' server tools over these bundles; `words` writes each outside text. */
async function curating(words) {
    const fn = { name: words("fn"), description: words("desc"), parameters: { type: "object", properties: {} } };
    const bundles = [
        { id: words("first"), name: words("bundle"), description: "d", kind: "local", functions: [fn] },
        { id: words("noname"), description: "d", kind: "local", functions: [{ ...fn, name: "g" }] },
    ];
    const w = await loadSidebarWorld({ serverTools: bundles });
    await openSettings(w, "Advanced");
    [...w.shadow.querySelectorAll(".disc-head")].find(b => /server tools/i.test(b.textContent)).click();
    await w.flush();
    const [first, second] = w.shadow.querySelectorAll(".srv-bundle");
    return { w, bundles, first, second };
}
const rowTexts = ({ first, second }) => [
    ["bundle", first.querySelector(".srv-bundle-name")],
    ["noname", second.querySelector(".srv-bundle-name")],
    ["fn", first.querySelector(".srv-fn code")],
    ["desc", first.querySelector(".srv-fn .hint")],
];
const badText = (tag) => `${tag}\u202ex\u200bz`;

for (const [tag, what] of [["bundle", "a bundle's name"], ["noname", "the id of a bundle with no name"], ["fn", "a function's name"], ["desc", "a function's description"]]) {
    test(`server tools: ${what} beside its checkbox shows control and direction characters visibly`, async () => {
        const el = rowTexts(await curating(badText)).find(([t]) => t === tag)[1];
        assert.ok(!/[\u202e\u200b]/.test(el.textContent), `no raw character: ${JSON.stringify(el.textContent)}`);
        assert.strictEqual(el.textContent, `${tag}⟨U+202E⟩x⟨U+200B⟩z`);
        assert.strictEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent).join(), "⟨U+202E⟩,⟨U+200B⟩");
    });
}

test("server tools: ticking a box beside such a name stores the exact id and name", async () => {
    const { w, bundles, first } = await curating(badText);
    first.querySelector(".srv-bundle-head input").click();
    await w.flush();
    first.querySelector(".srv-fn input").click();
    await w.flush();
    const safe = (x) => x.replace(/[^A-Za-z0-9_]/g, "_");   // the name a run sees, as the settings build it
    assert.strictEqual(JSON.stringify(w.syncStore.commanderServerTools), JSON.stringify([bundles[0].id]));
    assert.strictEqual(JSON.stringify(w.syncStore.serverToolsOff), JSON.stringify([`${safe(bundles[0].id)}__${safe(bundles[0].functions[0].name)}`]));
});

test("server tools: names and descriptions draw ordinary words as they are", async () => {
    const words = (tag) => `${tag} ⟨U+202E⟩ ⟨U+200B⟩ end`;
    for (const [tag, el] of rowTexts(await curating(words))) {
        assert.strictEqual(el.textContent, words(tag));
        sameNode(el.querySelector(".ctl-mark"), null, tag);
    }
});

// --- the housekeeping log: what the system decided on its own --------------------------------------------

test("housekeeping log: read on open, drawn in the output cell with a timestamp gutter, page reports marked", async () => {
    const now = Date.now();
    const w = await loadSidebarWorld({ housekeeping: [
        HK(now - 3000, "sw", "start"),
        HK(now - 2000, "pyodide", "cold-start", { reason: "prewarm", ms: 1850, origin: "offscreen" }),
        HK(now - 1000, "fetch-cache", "evict", { reason: "budget", bytes: 41_000_000, key: "https://x.example/a.csv", origin: "page", tab: 7 }),
    ] });
    await w.flush();
    assert.equal(w.hkCalls.length, 0, "nothing is read until the view opens");
    await openHousekeeping(w);
    assert.equal(w.hkCalls.length, 1);
    assert.match(w.shadow.querySelector(".head b")?.textContent || "", /Housekeeping log/);
    const cell = w.shadow.querySelector(".hk-view .r-outcell.fill");
    assert.ok(cell, "the log renders into the shared output cell (find, grip, tail-follow)");
    const rows = [...cell.querySelectorAll(".r-ts-row")].map(r => r.querySelector(".r-ts-line").textContent);
    assert.equal(rows.length, 3, "one line per event, oldest first");
    assert.match(rows[1], /cold-start \(prewarm\).*1\.85s.*\[offscreen\]/);
    assert.match(rows[2], /evict \(budget\).*https:\/\/x\.example\/a\.csv.*\[page tab 7\]/);
    assert.ok(!/\[worker\]/.test(rows[0]), "the worker's own events carry no reporter tag");
    assert.ok(cell.querySelector(".r-ts").textContent, "the gutter shows when each event happened");
    assert.match(w.shadow.body.innerHTML, /3 events/);
});

test("housekeeping log: subsystem chips filter the lines, and a storage change updates the open log", async () => {
    const now = Date.now();
    const w = await loadSidebarWorld({ housekeeping: [HK(now - 2000, "sw", "start"), HK(now - 1000, "pyodide", "kill", { reason: "timeout", origin: "offscreen" })] });
    await openHousekeeping(w);
    const chips = () => [...w.shadow.querySelectorAll(".hk-view .rc-lane-chip")];
    assert.deepEqual(chips().map(c => c.textContent), ["sw 1", "pyodide 1"]);
    chips().find(c => c.textContent.startsWith("sw")).click();
    await w.flush();
    let lines = [...w.shadow.querySelectorAll(".hk-view .r-ts-line")].map(l => l.textContent);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^pyodide/);
    w.setHousekeeping([HK(now - 2000, "sw", "start"), HK(now - 1000, "pyodide", "kill", { reason: "timeout", origin: "offscreen" }), HK(now, "pyodide", "cold-start", { reason: "run", ms: 900, origin: "offscreen" })]);
    await w.flush();
    lines = [...w.shadow.querySelectorAll(".hk-view .r-ts-line")].map(l => l.textContent);
    assert.equal(lines.length, 2, "the new event arrived without reopening, and the sw filter still holds");
    assert.equal(w.hkCalls.length, 1, "live updates come from storage, not from re-asking the worker");
});

test("housekeeping log: an empty log says so, and clear asks the worker (a cleared log shows its marker)", async () => {
    const w = await loadSidebarWorld({ housekeeping: [] });
    await openHousekeeping(w);
    assert.match(w.shadow.body.innerHTML, /Nothing recorded since the browser started/);
    w.setHousekeeping([HK(Date.now(), "sw", "start")]);
    await w.flush();
    [...w.shadow.querySelectorAll(".hk-view .raw-btn")].find(b => b.textContent === "clear").click();
    await w.flush();
    assert.deepEqual(w.hkCalls.at(-1), { clear: true });
    w.setHousekeeping([HK(Date.now(), "log", "clear")]);
    await w.flush();
    const lines = [...w.shadow.querySelectorAll(".hk-view .r-ts-line")].map(l => l.textContent);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^log\s+clear$/, "a cleared log reads differently from an empty one");
});

test("housekeeping log: ‹ returns to the view it replaced, and the header's panel buttons step aside meanwhile", async () => {
    const w = await loadSidebarWorld({ housekeeping: [HK(Date.now(), "sw", "start")] });
    await w.flush();
    await openHousekeeping(w);
    sameNodeLoose(w.shadow.querySelector('[aria-label="More panels"]'), null, "no menu while a replacing view is up");
    sameNodeLoose(w.shadow.querySelector('[aria-label="Settings"]'), null);
    w.shadow.querySelector(".head .nav").click();
    await w.flush();
    assert.match(w.shadow.querySelector(".head b")?.textContent || "", /^Sessions/);
    assert.ok(w.shadow.querySelector('[aria-label="More panels"]'));
    sameNodeLoose(w.shadow.querySelector(".hk-view"), null);
});

// --- the header's one ⋮: the session's options and the rarely opened panels -----------------------------

/** A sidebar world whose sessions port lists one finished agent run with a background task, on this browser. */
async function loadListedSession() {
    const w = await loadSidebarWorld({ housekeeping: [HK(Date.now(), "sw", "start")] });
    const row = { id: { runtime: "local", hash: "ab12cd34" }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, title: "A session", background: { running: 1, waiting: 0 } };
    w.window.chrome.runtime.connect = () => {
        const hear = [];
        const say = (m) => queueMicrotask(() => hear.forEach((f) => f(m)));
        return {
            onMessage: { addListener: (f) => hear.push(f) }, onDisconnect: { addListener() {} }, disconnect() {},
            postMessage: (m) => {
                if (m.type !== "sessions") return;
                say({ type: "runtime", runtime: { id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: { chat: true, agent: true, persistence: true }, grants: [{ scope: "view" }, { scope: "drive" }] } });
                say({ type: "index", update: { type: "snapshot", runtime: "local", sessions: [row] } });
            },
        };
    };
    await w.dispatch(agentStart("ab12cd34", "task"));
    await w.dispatch(agentResult("ab12cd34", "done", 1));
    await w.flush();
    return w;
}
/** The header's `⋮` buttons: every menu button in the row but Export's. */
const dots = (w) => [...w.shadow.querySelectorAll('.head button[aria-haspopup="menu"]')].filter((b) => b.getAttribute("aria-label") !== "Export log");
/** The one `⋮`, which is also the header's last button. */
const oneDots = (w, label) => {
    const found = dots(w);
    assert.equal(found.length, 1, "exactly one ⋮ in the header");
    sameNode(found[0], [...w.shadow.querySelectorAll(".head button")].filter((b) => !b.closest('[role="menu"]')).at(-1), "the ⋮ is the header's last button");
    assert.equal(found[0].getAttribute("aria-label"), label);
    return found[0];
};
const rows = (w) => [...w.shadow.querySelectorAll('.sb-head-menu [role="menuitem"]')].map((i) => i.querySelector(".chat-menu-label").firstChild.textContent);

test("header ⋮: one button, the last in the row, on the list and on a session, and named for what it holds", async () => {
    const w = await loadListedSession();
    oneDots(w, "More panels").click();
    await w.flush();
    assert.deepEqual(rows(w), ["Housekeeping log"], "the list has the panels alone");
    await openRun(w);
    await w.flush();
    oneDots(w, "Session options and panels");
});

test("header ⋮ on a session: the session's rows, a divider, then the panels; Escape and a press outside close it", async () => {
    const w = await loadListedSession();
    await openRun(w);
    await w.flush();
    oneDots(w, "Session options and panels").click();
    await w.flush();
    assert.deepEqual(rows(w), ["Summary", "Open current tab", "Pin to the top", "Rename…", "Copy session id", "Delete…", "Housekeeping log"]);
    const rules = w.shadow.querySelectorAll('.sb-head-menu [role="separator"]');
    assert.equal(rules.length, 4, "three between the session's groups, one before the panels");
    const rule = rules[3];
    const items = [...w.shadow.querySelectorAll('.sb-head-menu [role="menuitem"]')];
    sameNode(rule.previousElementSibling, items.at(-2), "the divider follows the session's last row");
    sameNode(rule.nextElementSibling, items.at(-1), "and the panels follow the divider");
    const shut = () => !w.shadow.querySelector(".sb-head-menu:not(.leaving)");
    w.shadow.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await w.flush();
    assert.ok(shut(), "Escape closes it");
    oneDots(w, "Session options and panels").click();
    await w.flush();
    w.shadow.body.dispatchEvent(new w.window.PointerEvent("pointerdown", { bubbles: true }));
    await w.flush();
    assert.ok(shut(), "a press outside closes it");
});

test("header ⋮: an Escape before the menu's first frame has passed closes it", async () => {
    const w = await loadListedSession();
    await openRun(w);
    await w.flush();
    oneDots(w, "Session options and panels").click();
    // Preact draws the change in a microtask; its passive effects wait for a frame, which has not come yet.
    await Promise.resolve(); await Promise.resolve();
    assert.ok(w.shadow.querySelector(".sb-head-menu:not(.leaving)"), "the menu is drawn");
    w.shadow.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await w.flush();
    assert.ok(!w.shadow.querySelector(".sb-head-menu:not(.leaving)"), "that Escape closed it");
});

test("header ⋮: Housekeeping log opens from a session too, and ‹ returns to that session", async () => {
    const w = await loadListedSession();
    await openRun(w);
    await w.flush();
    oneDots(w, "Session options and panels").click();
    await w.flush();
    [...w.shadow.querySelectorAll('.sb-head-menu [role="menuitem"]')].at(-1).click();
    await w.flush();
    assert.ok(w.shadow.querySelector(".hk-view"), "the log is up");
    assert.equal(dots(w).length, 0, "no ⋮ while a replacing view is up");
    w.shadow.querySelector(".head .nav").click();
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".hk-view"), null);
    oneDots(w, "Session options and panels");
});

test("header ⋮: the session's dialogs are mounted while the menu is closed (the Tasks pill opens one)", async () => {
    const w = await loadListedSession();
    await openRun(w);
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".sb-head-menu"), null);
    w.shadow.querySelector(".tasks-pill").click();
    await w.flush();
    assert.ok(w.shadow.querySelector('[role="dialog"]'), "the summary dialog, with no menu ever opened");
});

// --- what the header ⋮'s commands change in the sidebar: the list, and the note that says a refusal -----------

/**
 * A sidebar world over a sessions port whose index, command answers and open state a row controls. Sessions are
 * reduced oldest first, so the list's own order (newest first) is the reverse of `ids`.
 */
async function loadPortWorld(ids, { index = {}, unknown = [], answer = () => ({ ok: true, data: {} }), stored = null, hold = false } = {}) {
    const w = await loadSidebarWorld();
    if (stored) Object.defineProperty(w.window, "localStorage", { configurable: true, value: { getItem: (k) => (k === "wml-chat:view.pinned" ? JSON.stringify(stored) : null), setItem() {} } });
    const port = { opened: 0, closed: 0, sent: [] };
    const row = (hash) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, page: { tabId: 7 }, ...index[hash] });
    let held = [];
    w.window.chrome.runtime.connect = () => {
        let index = false;   // other views open a port of their own for one question; only the session store asks for the index
        const hear = [];
        const say = (m) => queueMicrotask(() => hear.forEach((f) => f(m)));
        port.say = say;
        return {
            onMessage: { addListener: (f) => hear.push(f) }, onDisconnect: { addListener() {} }, disconnect() { if (index) port.closed++; },
            postMessage: (m) => {
                if (m.type === "cmd") {
                    port.sent.push(m.command);
                    say({ type: "result", id: m.id, result: answer(m.command, say) });
                }
                if (m.type !== "sessions") return;
                index = true;
                port.opened++;
                const send = () => {
                    say({ type: "runtime", runtime: { id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: { chat: true, agent: true, tabs: true, persistence: true, screenshots: true }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "screen" }] } });
                    say({ type: "index", update: { type: "snapshot", runtime: "local", sessions: ids.filter((h) => !unknown.includes(h)).map(row) } });
                };
                if (hold) held.push(send); else send();
            },
        };
    };
    let ts = Date.now();
    for (const h of ids) {
        await w.dispatch({ ...agentStart(h, `task ${h}`), ts: ts++ });
        await w.dispatch({ ...agentResult(h, "done", 1), ts: ts++ });
    }
    w.port = port;
    w.release = async () => { hold = false; for (const send of held.splice(0)) send(); await w.flush(); };
    w.open = async (on) => { await w.raw({ __mlSidebarOpen: on }); await w.flush(); };
    return w;
}
/** The list's rows, top to bottom: each one's title, and whether it carries the pin mark. */
const listed = (w) => [...w.shadow.querySelectorAll(".view .row")].map((r) => `${r.querySelector(".row-title").textContent}${r.querySelector('.chat-row-pin[aria-label="Pinned"]') ? " (pinned)" : ""}`);
/** Open the listed session with this title, then its ⋮, and press the row with this label. */
async function pickFor(w, title, label) {
    [...w.shadow.querySelectorAll(".view .row")].find((r) => r.querySelector(".row-title").textContent === title).click();
    await w.flush();
    oneDots(w, "Session options and panels").click();
    await w.flush();
    [...w.shadow.querySelectorAll('.sb-head-menu:not(.leaving) [role="menuitem"]')].find((i) => i.querySelector(".chat-menu-label").firstChild.textContent === label).click();
    await w.flush();
}
/** Press the confirmation's Delete. */
async function confirmDelete(w) {
    [...w.shadow.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === "Delete").click();
    await w.flush();
    await w.flush();
}
/** The plain note's sentences, the chat page's own (`.chat-notice`). */
const notes = (w) => [...w.shadow.querySelectorAll(".chat-notice.error > span")].map((e) => e.textContent);

test("header ⋮ Delete, accepted: the session leaves the list and its view goes to the list; an unindexed row stays", async () => {
    const w = await loadPortWorld(["aa000001", "aa000002", "aa000003"], {
        unknown: ["aa000001"],
        answer: (c, say) => {
            if (c.type === "session.delete") say({ type: "index", update: { type: "remove", id: c.session } });
            return { ok: true, data: {} };
        },
    });
    await w.open(true);
    await pickFor(w, "task aa000002", "Delete…");
    await confirmDelete(w);
    assert.deepEqual(w.port.sent.map((c) => c.type), ["session.delete"]);
    sameNodeLoose(w.shadow.querySelector(".composer"), null, "the view left the deleted session");
    assert.deepEqual(listed(w), ["task aa000003", "task aa000001"]);
});

test("header ⋮ Delete, refused: the view and the list are unchanged, and a note says why", async () => {
    const w = await loadPortWorld(["bb000001", "bb000002"], { answer: () => ({ ok: false, error: { code: "conflict", message: "stop the session before deleting it" } }) });
    await w.open(true);
    await pickFor(w, "task bb000001", "Delete…");
    await confirmDelete(w);
    assert.ok(w.shadow.querySelector(".composer"), "still on the session");
    assert.match(notes(w).join(), /stop the session before deleting it/);
    w.shadow.querySelector(".head .nav").click();
    await w.flush();
    assert.deepEqual(listed(w), ["task bb000002", "task bb000001"]);
});

test("header ⋮ Open current tab, refused: the plain note shows the runtime's sentence, and its × takes it away", async () => {
    const w = await loadPortWorld(["cc000001"], { answer: (c) => (c.type === "tab.focus" ? { ok: false, error: { code: "not-found", message: "that tab has closed" } } : { ok: true, data: {} }) });
    await w.open(true);
    await pickFor(w, "task cc000001", "Open current tab");
    assert.deepEqual(w.port.sent.map((c) => c.type), ["tab.focus"]);
    assert.match(notes(w).join(), /that tab has closed/);
    w.shadow.querySelector(".chat-notice-x").click();
    await w.flush();
    assert.deepEqual(notes(w), []);
});

test("sidebar list: a person's title from the index replaces the task; a generated one in the index does not", async () => {
    const long = "A name a person typed for this run";
    const w = await loadPortWorld(["dd000001", "dd000002"], { index: { dd000001: { title: long, renamed: true }, dd000002: { title: "a generated title" } } });
    await w.open(true);
    assert.deepEqual(listed(w), ["task dd000002", long]);
});

test("sidebar list: pinned sessions first with the pin mark, in the chat page's pin order; the rest keep theirs", async () => {
    const ids = ["ee000001", "ee000002", "ee000003", "ee000004", "ee000005"];
    const w = await loadPortWorld(ids, {
        unknown: ["ee000005"],
        index: { ee000001: { pinned: true }, ee000003: { pinned: true } },
        stored: ["local:ee000001", "local:ee000003"],
    });
    await w.open(true);
    assert.deepEqual(listed(w), ["task ee000001 (pinned)", "task ee000003 (pinned)", "task ee000005", "task ee000004", "task ee000002"]);
});

test("sidebar list: the sessions port is held only while the sidebar is open, and rows are drawn before the index answers", async () => {
    const w = await loadPortWorld(["ff000001", "ff000002"], { index: { ff000001: { pinned: true } }, hold: true });
    assert.equal(w.port.opened, 0, "a closed sidebar opens none");
    await w.open(true);
    assert.equal(w.port.opened, 1);
    assert.deepEqual(listed(w), ["task ff000002", "task ff000001"], "drawn from the sidebar's own sessions");
    await w.release();
    assert.deepEqual(listed(w), ["task ff000001 (pinned)", "task ff000002"]);
    [...w.shadow.querySelectorAll(".view .row")][0].click();
    await w.flush();
    w.shadow.querySelector(".head .nav").click();
    await w.flush();
    assert.deepEqual([w.port.opened, w.port.closed], [1, 0], "the list takes the detail view's port over");
    await w.open(false);
    assert.deepEqual([w.port.opened, w.port.closed], [1, 1], "closed with the sidebar");
    assert.deepEqual(listed(w), ["task ff000001 (pinned)", "task ff000002"], "and nothing reorders as it slides shut");
});

test("sidebar list: a session opened and left before the next frame gives its hold on the port back", async () => {
    const w = await loadPortWorld(["ff000003", "ff000004"]);
    await w.open(true);
    // No frame comes, nor the timer Preact runs an effect by when none does, until the row lets them.
    const late = [], { setTimeout: set, requestAnimationFrame: frame } = w.window;
    w.window.requestAnimationFrame = (f) => late.push(f);
    w.window.setTimeout = (f, ms, ...a) => (ms === 35 ? late.push(f) : set.call(w.window, f, ms, ...a));
    [...w.shadow.querySelectorAll(".view .row")][0].click();
    await w.flush();
    assert.ok(w.shadow.querySelector(".head .nav"), "the session is open");
    assert.ok(late.length, "control: an effect waits for the frame");
    w.shadow.querySelector(".head .nav").click();
    await w.flush();
    assert.equal(listed(w).length, 2, "and left again");
    Object.assign(w.window, { setTimeout: set, requestAnimationFrame: frame });
    for (const f of late.splice(0)) f();
    await w.open(false);
    assert.deepEqual([w.port.opened, w.port.closed], [1, 1]);
});

// --- searching every setting, across the tabs --------------------------------------------------------------

test("settings search: finds a flag on another tab by what it does, and clearing it gives the tabs back", async () => {
    const w = await loadSidebarWorld();
    await openSettings(w, "Appearance");
    // Collapse a section yourself first: the search opens every section, and must not remember that as your choice.
    const hud = () => [...w.shadow.querySelectorAll("details.set-section")].find((d) => /Agent HUD/.test(d.querySelector("summary").textContent));
    hud().open = false;
    hud().dispatchEvent(new w.window.Event("toggle"));
    await w.flush();
    assert.equal(hud().open, false);
    const box = w.shadow.querySelector(".settings .set-search");
    assert.ok(box, "a search box sits above the tabs");
    const type = async (v) => { box.value = v; box.dispatchEvent(new w.window.Event("input", { bubbles: true })); await w.flush(); };
    const visible = (sel) => [...w.shadow.querySelectorAll(sel)].filter((e) => !e.closest(".set-miss"));

    // "has done nothing" is in the RETENTION field's help text, on the Appearance tab, not in any label.
    await type("has done nothing");
    sameNodeLoose(w.shadow.querySelector(".set-tab"), null, "while searching there are no tabs: every tab is drawn");
    const fields = visible(".set-field").map((f) => f.textContent);
    assert.equal(fields.length, 1, `one row: ${fields.join(" | ")}`);
    assert.match(fields[0], /Keep unpinned sessions for \(days\)/);
    assert.deepEqual(visible(".set-search-tab").map((h) => h.textContent), ["Appearance"], "headed by the tab it lives on");
    assert.equal(hud().open, true, "every section is open while searching, a collapsed one included");
    assert.ok(w.shadow.querySelectorAll(".set-field.set-miss").length > 10, "the rest of every tab is hidden, not removed");

    // A row that a component draws LATER, on its own (async state), arrives under the search and must be filtered too.
    const late = w.window.document.createElement("label");
    late.className = "set-field";
    late.textContent = "A row that arrived after the search";
    hud().appendChild(late);
    await new Promise((r) => setTimeout(r, 20));
    await w.flush();
    assert.ok(late.classList.contains("set-miss"), "a row drawn after the search ran is filtered as it arrives");

    await type("zebra crossing");
    assert.match(w.shadow.querySelector(".set-search-none")?.textContent || "", /No setting matches “zebra crossing”/);

    await type("");
    assert.ok(w.shadow.querySelector(".set-tab.on"), "an empty box gives the tabs back");
    assert.match(w.shadow.querySelector(".set-tab.on").textContent, /Appearance/, "on the tab you were on");
    sameNodeLoose(w.shadow.querySelector(".set-miss"), null, "and nothing stays hidden");
    assert.equal(hud().open, false, "the section you collapsed is collapsed again: the search opening it was not you");
});

test("settings search: Escape in the box clears it", async () => {
    const w = await loadSidebarWorld();
    await openSettings(w);
    const box = w.shadow.querySelector(".settings .set-search");
    box.value = "api key";
    box.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    await w.flush();
    sameNodeLoose(w.shadow.querySelector(".set-tab"), null);
    box.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await w.flush();
    assert.ok(w.shadow.querySelector(".set-tab"), "the tabs are back");
    assert.equal(w.shadow.querySelector(".settings .set-search").value, "");
});

// --- the site lists: one row per allowed origin, its agent level, and the sites that approve their own actions ---

/** A worker over `storage` (the old layout or the new), and a Settings world whose SITE_ACCESS it answers. */
async function settingsOverWorker({ config = {}, local = {}, sync = {} } = {}) {
    const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ...config }, local, siteGate: true, siteAgents: null });
    const w = await loadSidebarWorld({ sync, siteAccess: (payload) => bg.send({ type: "SITE_ACCESS", payload }, { url: "chrome-extension://test/sidebar.html" }) });
    // One browser's storage: what the worker writes reaches every open extension page's storage.onChanged, as Chrome does.
    bg.context.chrome.storage.onChanged.addListener((changes, area) => { for (const fn of [...w.changeListeners]) fn(JSON.parse(JSON.stringify(changes)), area); });
    await openSettings(w, "Permissions");
    await w.flush(); await w.flush();
    return { bg, w };
}

/** The section titled `title`. */
const section = (w, title) => [...w.shadow.querySelectorAll("details.set-section")].find((d) => d.querySelector("summary")?.textContent.trim() === title);

/** "Sites that may use window.ml" as a person reads it: each row's origin, scope, agent level, and whether it has a revoke. A locked control reads null. */
const siteRows = (w) => [...section(w, "Sites that may use window.ml").querySelectorAll(".perm-row")].map((r) => ({
    origin: r.querySelector(".perm-host").textContent,
    use: r.querySelector("select.perm-scope")?.value ?? null,
    agents: r.querySelector("select.perm-agents-select")?.value ?? null,
    revoke: !!r.querySelector(`button.perm-x[aria-label="Revoke ${r.dataset.origin}"]`),
}));

/** The self-approval section's parts: its add box, its chips' text, and a chip's remove button by entry. */
const whitelistParts = (w) => {
    const sec = section(w, "Sites that approve their own actions");
    const input = sec.querySelector("input.perm-input");
    const chips = [...sec.querySelectorAll(".perm-list .perm-chip .perm-host")].filter((e) => !e.closest(".set-warn")).map((e) => e.textContent);
    const add = [...sec.querySelectorAll("button.test-btn")].find((b) => b.textContent.trim() === "Add" && !b.closest(".perm-chip"));
    const remove = (entry) => sec.querySelector(`.perm-x[aria-label="Remove ${entry}"]`);
    return { input, sec, chips, add, remove };
};

test("UPGRADE (Settings): the old lists render as rows: a and b allowed with agents 'Ask each time', c denied, x.test self-approving with agents Always", async () => {
    // Storage as the build before slice 3 wrote it, migrated by the real worker; Settings draws what it answers.
    const { w } = await settingsOverWorker({ config: { pageApprovalDomains: ["x.test"] }, local: { ml_site_always: ["https://a.test", "http://b.test"], ml_site_denied: ["https://c.test"] } });
    assert.deepEqual(siteRows(w), [
        { origin: "http://b.test", use: "always", agents: "ask", revoke: true },
        { origin: "https://a.test", use: "always", agents: "ask", revoke: true },
        { origin: "https://x.test", use: null, agents: null, revoke: true },
    ]);
    const sites = section(w, "Sites that may use window.ml");
    assert.deepEqual([...sites.querySelectorAll(".perm-list .perm-host")].map((e) => e.textContent), ["https://c.test"], "c is listed as denied");
    assert.equal(sites.querySelector('.perm-row[data-origin="https://x.test"] .perm-locked').textContent, 'Always allowed, and starts agents without asking, because it approves its own actions. Change that in "Sites that approve their own actions".', "self-approval sets both; they are changed in its own section");
    const self = whitelistParts(w);
    assert.deepEqual([...self.sec.querySelectorAll(".perm-chip .perm-host")].map((e) => e.textContent), ["https://x.test"]);
    // The one-time notice, dismissable.
    const notice = self.sec.querySelector(".perm-upgrade");
    assert.match(notice.textContent, /Sites on this list now match one origin each\. Each host you had became its https:\/\/ origin\./);
    [...notice.querySelectorAll("button")].find((b) => b.textContent === "Dismiss").click();
    await w.flush(); await w.flush();
    sameNodeLoose(whitelistParts(w).sec.querySelector(".perm-upgrade"), null, "dismissed");
});

test("Settings rows: the agents select sets the level, a site allowed fresh starts Off, and a revoke drops it", async () => {
    const { bg, w } = await settingsOverWorker({ local: { ml_site_schema: 2, ml_site_always: ["https://a.test"] } });
    assert.deepEqual(siteRows(w), [{ origin: "https://a.test", use: "always", agents: "off", revoke: true }]);
    const pick = async (origin, cls, value) => {
        const sel = section(w, "Sites that may use window.ml").querySelector(`.perm-row[data-origin="${origin}"] select.${cls}`);
        sel.value = value;
        sel.dispatchEvent(new w.window.Event("change", { bubbles: true }));
        await w.flush(); await w.flush();
    };
    await pick("https://a.test", "perm-agents-select", "ask");
    assert.deepEqual(bg.localStore.ml_site_agents, { "https://a.test": "ask" });
    await pick("https://a.test", "perm-scope", "session");
    assert.deepEqual(siteRows(w), [{ origin: "https://a.test", use: "session", agents: "ask", revoke: true }]);
    assert.deepEqual([bg.localStore.ml_site_agents, bg.sessionStore.ml_site_agents], [{}, { "https://a.test": "ask" }], "a session approval keeps its level in the session area");
    section(w, "Sites that may use window.ml").querySelector('button.perm-x[aria-label="Revoke https://a.test"]').click();
    await w.flush(); await w.flush();
    assert.deepEqual(siteRows(w), []);
    assert.deepEqual(bg.sessionStore.ml_site_agents, {});
    // The rows' explanatory text: the note names the separate permission; no em-dash in anything this section adds.
    assert.match(section(w, "Sites that may use window.ml").querySelector(".set-note").textContent, /Starting an agent is a separate permission\. A site can use window\.ml without it\./);
});

test("self-approval list: an origin is added as typed, a bare host as its https origin, removed exactly, and stored in local by the worker", async () => {
    const { bg, w } = await settingsOverWorker({ local: { ml_site_schema: 2, ml_site_selfapprove: ["http://127.0.0.1:5123", "https://127.0.0.1", "https://docs.example"] } });
    const typeAndAdd = async (text) => {
        const p = whitelistParts(w);
        p.input.value = text;
        p.input.dispatchEvent(new w.window.Event("input", { bubbles: true }));
        await w.flush();
        whitelistParts(w).add.click();
        await w.flush(); await w.flush();
    };
    assert.deepEqual(whitelistParts(w).chips, ["http://127.0.0.1:5123", "https://127.0.0.1", "https://docs.example"]);
    await typeAndAdd("http://127.0.0.1:5124/some/page");
    await typeAndAdd("Other.Example");
    assert.deepEqual(bg.localStore.ml_site_selfapprove, ["http://127.0.0.1:5123", "http://127.0.0.1:5124", "https://127.0.0.1", "https://docs.example", "https://other.example"]);
    whitelistParts(w).remove("http://127.0.0.1:5123").click();
    await w.flush(); await w.flush();
    assert.deepEqual(bg.localStore.ml_site_selfapprove, ["http://127.0.0.1:5124", "https://127.0.0.1", "https://docs.example", "https://other.example"]);
    assert.deepEqual(whitelistParts(w).chips, bg.localStore.ml_site_selfapprove);
    // Something that is not a site is refused with the section's error, and nothing is stored.
    const p = whitelistParts(w);
    p.input.value = "not a host";
    p.input.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    await w.flush();
    assert.equal(whitelistParts(w).sec.querySelector(".set-err").textContent, "Enter a site, e.g. https://docs.google.com.");
    assert.equal(whitelistParts(w).add.disabled, true);
    assert.equal("pageApprovalDomains" in w.syncStore, false, "Settings no longer writes the old sync whitelist");
});

test("self-approval list: empty says so; an allowed http origin of a self-approving https host is listed with an Add that trusts exactly it", async () => {
    const empty = await settingsOverWorker({ local: { ml_site_schema: 2 } });
    assert.match(whitelistParts(empty.w).sec.textContent, /No site approves its own actions\. Every site's privileged agent calls go through the extension's approval card\./);
    const { bg, w } = await settingsOverWorker({ config: { pageApprovalDomains: ["localhost", "mlbox.lan"] }, local: { ml_site_always: ["http://localhost:3000", "http://mlbox.lan:8080"] } });
    const note = () => whitelistParts(w).sec.querySelector(".set-warn:not(.perm-upgrade)");
    assert.deepEqual([...note().querySelectorAll(".perm-host")].map((e) => e.textContent), ["http://localhost:3000", "http://mlbox.lan:8080"]);
    note().querySelector('button[aria-label="Trust http://localhost:3000 to approve its own actions"]').click();
    await w.flush(); await w.flush();
    assert.deepEqual([...note().querySelectorAll(".perm-host")].map((e) => e.textContent), ["http://mlbox.lan:8080"], "an added origin leaves the notice");
    assert.deepEqual(bg.localStore.ml_site_selfapprove, ["http://localhost:3000", "https://localhost", "https://mlbox.lan"]);
});

test("Settings: revoking a self-approving site's row takes its self-approval too, and the site is no longer allowed", async () => {
    const { bg, w } = await settingsOverWorker({ local: { ml_site_schema: 2, ml_site_selfapprove: ["https://x.test"] } });
    section(w, "Sites that may use window.ml").querySelector('button.perm-x[aria-label="Revoke https://x.test"]').click();
    await w.flush(); await w.flush();
    assert.deepEqual(siteRows(w), []);
    assert.deepEqual(bg.localStore.ml_site_selfapprove, []);
    assert.deepEqual(whitelistParts(w).chips, []);
});

test("UPGRADE (Settings): the notice names the whitelist entries that could not be carried over, also when none could", async () => {
    const { w } = await settingsOverWorker({ config: { pageApprovalDomains: ["*.x.test", "y.test:8443"] } });
    const notice = whitelistParts(w).sec.querySelector(".perm-upgrade");
    assert.ok(notice, "the notice shows although nothing was carried over");
    assert.deepEqual([...notice.querySelectorAll(".perm-host")].map((e) => e.textContent), ["*.x.test", "y.test:8443"]);
    assert.doesNotMatch(notice.textContent, /—/);
});

// --- the policy page: a row per global and per run policy, broken ones say why, and edits reach the worker ---

const policy = (id, extra = {}) => ({ id, scope: "global", consumer: "fetch", effect: "allow", source: `(c) => c.host === "${id}.test"`, label: `label ${id}`, origin: "person", created: 1, ...extra });

/** A Settings world whose `POLICIES` is answered from `view` (edits are recorded in `calls`, and answer the same view). */
async function settingsWithPolicies(view) {
    const w = await loadSidebarWorld();
    const calls = [];
    const real = w.window.chrome.runtime.sendMessage;
    w.window.chrome.runtime.sendMessage = (msg, cb) => {
        if (msg && msg.type === "POLICIES") { calls.push(msg); cb({ data: JSON.parse(JSON.stringify(view)) }); return; }
        return real(msg, cb);
    };
    await openSettings(w, "Permissions");
    await w.flush(); await w.flush();
    return { w, calls };
}
const policyView = (over = {}) => ({
    global: [policy("a"), policy("b", { effect: "deny", consumer: "sh" })],
    runs: [{ hash: "abc1234", policies: [policy("c", { scope: "run", origin: "card" })] }],
    builtin: { label: "built-in default", source: "(c) => false" },
    broken: { b: "unknown member c.kind" },
    ...over,
});
const fire = (w, el, type) => el.dispatchEvent(new w.window.Event(type, { bubbles: true }));
/** The open policy dialog, and the control under one of its labels. */
const dialog = (w) => w.shadow.querySelector(".chat-dialog");
const field = (w, label) => [...dialog(w).querySelectorAll(".pol-field")].find((l) => l.querySelector("span").textContent === label).querySelector("select, input, textarea");
const press = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent === text).click();

test("policy page: one row per global and per run policy, with its effect, tags and the built-in default", async () => {
    const { w } = await settingsWithPolicies(policyView());
    const sec = section(w, "Policies");
    const rows = [...sec.querySelectorAll(".pol-row[data-policy-id]")];
    assert.deepEqual(rows.map((r) => r.dataset.policyId), ["a", "b", "c"]);
    assert.deepEqual(rows.map((r) => r.querySelector(".pol-effect").textContent), ["allows", "refuses", "allows"]);
    assert.match(rows[1].textContent, /sh/, "a non-fetch consumer is named");
    assert.match(rows[2].textContent, /from a card/);
    assert.equal(sec.querySelector('.pol-run[data-run="abc1234"] .pol-row').dataset.policyId, "c", "the run's policy sits under its session hash");
    assert.match(sec.querySelector(".pol-builtin").textContent, /built-in default/);
});

test("policy page: an sh policy that reads an api resource says nothing enforces it, and no other policy says so", async () => {
    const api = `(c) => c.effects.writes.every((r) => r.kind === "api" && r.target === "o/r")`;
    const { w } = await settingsWithPolicies(policyView({
        global: [
            policy("api", { consumer: "sh", source: api }),
            policy("plain", { consumer: "sh", source: `(c) => c.argv[0] === "gh"` }),
            policy("other", { consumer: "fetch", source: api }),
        ], runs: [], broken: {},
    }));
    const rows = [...section(w, "Policies").querySelectorAll(".pol-row[data-policy-id]")];
    assert.deepEqual(rows.map((r) => [r.dataset.policyId, r.textContent.includes("Decided here, not enforced by the sandbox or the credential")]),
        [["api", true], ["plain", false], ["other", false]]);
});

test("policy page: a broken policy shows its reason and that it decides nothing", async () => {
    const { w } = await settingsWithPolicies(policyView());
    const rows = section(w, "Policies").querySelectorAll(".pol-row[data-policy-id]");
    sameNodeLoose(rows[0].querySelector(".pol-broken"), null);
    assert.match(rows[1].querySelector(".pol-broken").textContent, /Broken: unknown member c\.kind\. It decides nothing until fixed\./);
});

test("policy page: a policy whose time has passed says when it ended, one still running or broken does not", async () => {
    const { w } = await settingsWithPolicies(policyView({ ends: { a: "2020-01-31T18:00:00Z", b: "2020-01-31T18:00:00Z", c: "2999-01-31T18:00:00Z" } }));
    const rows = [...section(w, "Policies").querySelectorAll(".pol-row[data-policy-id]")];
    assert.match(rows[0].querySelector(".pol-ended").textContent, /^No longer holds \(ended (31 Jan|1 Feb) 2020, \d\d:\d\d\)\.$/);
    assert.deepEqual(rows.map((r) => r.querySelector(".pol-effect").classList.contains("pol-past")), [true, false, false], "its effect is said in grey, the word unchanged");
    sameNodeLoose(rows[1].querySelector(".pol-ended"), null, "broken: its own card says it");
    sameNodeLoose(rows[2].querySelector(".pol-ended"), null, "still to come");
    assert.ok(rows[0].querySelector("button.perm-x"), "it can be removed");
});

test("policy page: Remove sends op remove with the id", async () => {
    const { w, calls } = await settingsWithPolicies(policyView());
    section(w, "Policies").querySelector('.pol-row[data-policy-id="a"] button.perm-x').click();
    await w.flush();
    assert.deepEqual(calls.at(-1), { type: "POLICIES", payload: { op: "remove", id: "a" } });
});

test("policy page: Edit then Save sends op edit with only the changed fields", async () => {
    const { w, calls } = await settingsWithPolicies(policyView());
    press(section(w, "Policies").querySelector('.pol-row[data-policy-id="a"]'), "Edit");
    await w.flush();
    const sel = field(w, "What it does"); sel.value = "deny"; fire(w, sel, "change");
    const src = field(w, "Rule"); src.value = '(c) => c.host === "z.test"'; fire(w, src, "input");
    await w.flush();
    press(dialog(w), "Save");
    await w.flush();
    assert.deepEqual(calls.at(-1), { type: "POLICIES", payload: { op: "edit", id: "a", effect: "deny", source: '(c) => c.host === "z.test"' } });
});

test("policy page: an ask policy reads \"asks\", both effect selectors offer it, and Add and Edit send it", async () => {
    const { w, calls } = await settingsWithPolicies(policyView({ global: [policy("a", { effect: "ask" })], runs: [], broken: {} }));
    const sec = () => section(w, "Policies");
    assert.equal(sec().querySelector('.pol-row[data-policy-id="a"] .pol-effect').textContent, "asks");
    assert.ok(sec().querySelector('.pol-row[data-policy-id="a"] .pol-effect').classList.contains("pol-ask"));
    press(sec(), "Add policy");
    await w.flush();
    const eff = field(w, "What it does");
    assert.deepEqual([...eff.options].map((o) => o.value), ["allow", "ask", "deny"]);
    eff.value = "ask"; fire(w, eff, "change");
    const lab = field(w, "Label"); lab.value = "check rm"; fire(w, lab, "input");
    await w.flush();
    press(dialog(w), "Add");
    await w.flush(); await w.flush();
    assert.equal(calls.at(-1).payload.effect, "ask");
    press(sec().querySelector('.pol-row[data-policy-id="a"]'), "Edit");
    await w.flush();
    const sel = field(w, "What it does");
    assert.equal(sel.value, "ask", "the editor starts at the stored effect");
    sel.value = "allow"; fire(w, sel, "change");
    await w.flush();
    press(dialog(w), "Save");
    await w.flush();
    assert.deepEqual(calls.at(-1), { type: "POLICIES", payload: { op: "edit", id: "a", effect: "allow" } });
});

test("policy page: Add sends op add with the effect, label and source typed", async () => {
    const { w, calls } = await settingsWithPolicies(policyView());
    press(section(w, "Policies"), "Add policy");
    await w.flush();
    assert.equal(field(w, "What it does").value, "allow", "the form defaults to allow");
    assert.match(field(w, "Rule").value, /c\.host === "example\.com"/, "pre-filled with the starter");
    const eff = field(w, "What it does"); eff.value = "deny"; fire(w, eff, "change");
    const lab = field(w, "Label"); lab.value = "no tracker"; fire(w, lab, "input");
    await w.flush();
    press(dialog(w), "Add");
    await w.flush(); await w.flush();
    assert.deepEqual(calls.at(-1), { type: "POLICIES", payload: { op: "add", consumer: "fetch", effect: "deny", label: "no tracker", source: '(c) => c.kind === "fetch" && c.host === "example.com"' } });
    sameNodeLoose(dialog(w), null, "an add the worker took closes the dialog");
});

/** A Policies page whose `edit` is answered by `reply`, the rest by the stored view; its edit dialog open on policy a, with a new label typed. */
async function editingPolicy(reply) {
    const w = await loadSidebarWorld();
    const real = w.window.chrome.runtime.sendMessage;
    w.window.chrome.runtime.sendMessage = (msg, cb) => {
        if (!msg || msg.type !== "POLICIES") return real(msg, cb);
        cb(msg.payload?.op === "edit" ? reply : { data: policyView() });
    };
    await openSettings(w, "Permissions");
    await w.flush(); await w.flush();
    const row = () => section(w, "Policies").querySelector('.pol-row[data-policy-id="a"]');
    press(row(), "Edit");
    await w.flush();
    const label = field(w, "Label"); label.value = "typed"; fire(w, label, "input");
    await w.flush();
    return { w, row };
}

test("policy page: an edit that gets no answer keeps the dialog open and says the extension could not be reached", async () => {
    const { w } = await editingPolicy(undefined);
    press(dialog(w), "Save");
    await w.flush(); await w.flush();
    assert.match(dialog(w)?.textContent ?? "", /The extension could not be reached\./);
    assert.equal(field(w, "Label").value, "typed", "what was typed is still there");
});

test("policy page: an edit the worker took updates the row from its answer and closes the dialog", async () => {
    const view = policyView();
    view.global[0].label = "as the worker stored it";
    const { w, row } = await editingPolicy({ data: view });
    press(dialog(w), "Save");
    await w.flush(); await w.flush();
    assert.match(row().textContent, /as the worker stored it/);
    sameNodeLoose(dialog(w), null);
});

// The dialog holds no focus trap, so a keyboard reaches the row's Edit button behind it.
test("policy page: Edit pressed again behind an open dialog starts the form afresh from the stored policy", async () => {
    const { w, row } = await editingPolicy(undefined);
    press(row(), "Edit");
    await w.flush();
    assert.equal(field(w, "Label").value, "label a");
});

// --- the approval card of a broken policy (ruling 108): which policy, why in plain words, and an edit that opens it ---

const BROKEN_WHY = {
    line: 'Asking because the policy "label a" is broken: it reads a field the call does not have (\'hostt\'). It may have been meant to refuse calls like this. Edit it to fix it.',
    detail: 'Asked the person because the policy "label a" is broken (it reads a field the call does not have (\'hostt\')) and could not be checked. Nothing is wrong with the call.',
    cause: "broken-policy", policy: "label a", policyId: "a",
};

test("a broken-policy card names the policy, says why, offers no remember, and its Edit policy opens that policy's editor on the policy page", async () => {
    const view = policyView({ global: [policy("a", { effect: "deny", source: "(c) => c.hostt === 1" }), policy("b")], runs: [], broken: { a: "not allowed in a policy: the call has no field 'hostt'" } });
    const { w } = await settingsWithPolicies(view);
    await w.dispatch(agentStart("brk1", "read the site"));
    await w.dispatch(agentStep("brk1", 1, { seq: 0, pending: true, awaitingApproval: true, tool: "fetch_url", arguments: { url: "https://other.example/" }, askWhy: BROKEN_WHY }));
    w.shadow.querySelector(".back, [aria-label=\"Back\"], .hdr-back")?.click();
    await w.flush();
    const row = [...w.shadow.querySelectorAll(".row")].find((r) => /read the site/.test(r.textContent));
    row?.click();
    await w.flush();
    const line = w.shadow.querySelector(".appr-askwhy");
    assert.ok(line, "the card says why it asks");
    assert.equal(line.querySelector("span").textContent, BROKEN_WHY.line);
    assert.match(line.textContent, /"label a" is broken: it reads a field the call does not have/);
    sameNodeLoose(w.shadow.querySelector(".appr-btn.remember, .appr-grant"), null, "no remember on a broken-policy card");
    const edit = [...line.querySelectorAll("button")].find((b) => b.textContent === "Edit policy");
    assert.ok(edit, "an action opens the policy");
    edit.click();
    await w.flush(); await w.flush();
    assert.ok(dialog(w), "the policy is open for editing");
    assert.equal(field(w, "Rule").value, "(c) => c.hostt === 1");
    assert.equal(w.shadow.querySelectorAll(".chat-dialog").length, 1, "and no other");
});

// --- "Waiting for an answer": the sites asking for access, for every site, the popup's rows in Settings ---

/** A waiting request as ACCESS_REQUESTS lists one. */
const req = (o) => ({ domain: "site.example", agents: false, at: Date.now() - 60000, state: "pending", asks: 1, allowed: false, ...o });

/** Settings → Permissions over a fake ACCESS_REQUESTS: `waiting` is the list (a decision empties it), `decisions` what was sent. */
async function settingsWithRequests(waiting) {
    const decisions = [];
    let list = waiting;
    const w = await loadSidebarWorld({
        siteLists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] },
        accessRequests: (payload) => { if (payload.decision) { decisions.push(payload); list = []; } return { data: { requests: list } }; },
    });
    await openSettings(w, "Permissions");
    await w.flush(); await w.flush();
    return { w, decisions };
}
const waitingSection = (w) => section(w, "Waiting for an answer");
const waitButtons = (w) => [...waitingSection(w).querySelectorAll(".req-buttons button")].map((b) => b.textContent);
const clickWait = async (w, text) => {
    [...waitingSection(w).querySelectorAll(".req-buttons button")].find((b) => b.textContent === text).click();
    await w.flush(); await w.flush();
};

test("Settings: nothing waiting shows no 'Waiting for an answer' section", async () => {
    const { w } = await settingsWithRequests([]);
    sameNodeLoose(waitingSection(w), undefined);
    assert.ok(section(w, "Sites that may use window.ml"), "the site lists are still there");
});

test("Settings: a site asking for access is a row above the site lists; its reason stays text, and agents asked is an unticked box", async () => {
    const r = req({ origin: "https://asker.example", kind: "access", agents: true, reason: "<b>trust me</b>" });
    const { w } = await settingsWithRequests([r]);
    const titles = [...w.shadow.querySelectorAll("details.set-section > summary")].map((s) => s.textContent.trim());
    assert.ok(titles.indexOf("Waiting for an answer") >= 0 && titles.indexOf("Waiting for an answer") < titles.indexOf("Sites that may use window.ml"));
    const row = waitingSection(w).querySelector(".req-row");
    assert.equal(row.querySelector(".set-hint").textContent, "https://asker.example asks to use window.ml and to start agents.");
    assert.equal(row.querySelector(".req-says").textContent, "The site says: “<b>trust me</b>”");
    sameNodeLoose(row.querySelector(".req-says b"), null, "the site's words never become markup");
    assert.equal(row.querySelector(".req-check input").checked, false);
    assert.match(row.querySelector(".req-age").textContent, /^Asked 1 minute ago · expires in 7 days$/);
    assert.deepEqual(waitButtons(w), ["Allow until browser restarts", "Always allow", "Deny"]);
    const plain = await settingsWithRequests([req({ origin: "https://b.example", kind: "access" })]);
    assert.equal(waitingSection(plain.w).querySelector(".set-hint").textContent, "https://b.example asks to use window.ml.");
    sameNodeLoose(waitingSection(plain.w).querySelector(".req-check"), null);
});

test("Settings: Allow until browser restarts, Always allow (with the agents box) and Deny each send that decision for the request's origin, and the section goes", async () => {
    const r = req({ origin: "https://asker.example", kind: "access", agents: true });
    const click = async (text, tick = false) => {
        const { w, decisions } = await settingsWithRequests([r]);
        if (tick) { const box = waitingSection(w).querySelector(".req-check input"); box.checked = true; box.dispatchEvent(new w.window.Event("change", { bubbles: true })); await w.flush(); }
        await clickWait(w, text);
        sameNodeLoose(waitingSection(w), undefined, `${text}: answered, the section empties`);
        return decisions;
    };
    assert.deepEqual(await click("Allow until browser restarts"), [{ origin: "https://asker.example", decision: { kind: "access", answer: "session", agents: false } }]);
    assert.deepEqual(await click("Always allow", true), [{ origin: "https://asker.example", decision: { kind: "access", answer: "always", agents: true } }]);
    assert.deepEqual(await click("Deny"), [{ origin: "https://asker.example", decision: { kind: "access", answer: "deny" } }]);
});

test("Settings: a site already allowed that asks for agents gets Let it start agents and Deny, with no box", async () => {
    const { w, decisions } = await settingsWithRequests([req({ origin: "https://asker.example", kind: "access", agents: true, allowed: true })]);
    sameNodeLoose(waitingSection(w).querySelector(".req-check"), null);
    assert.deepEqual(waitButtons(w), ["Let it start agents", "Deny"]);
    await clickWait(w, "Let it start agents");
    assert.deepEqual(decisions, [{ origin: "https://asker.example", decision: { kind: "access", answer: "agents" } }]);
});

test("Settings: self-approval is never one click: Review… opens a confirmation whose Allow is disabled at first, and opening decides nothing", async () => {
    const { w, decisions } = await settingsWithRequests([req({ origin: "https://asker.example", kind: "selfApprove", allowed: true, reason: "my own tool" })]);
    assert.equal(waitingSection(w).querySelector(".set-hint").textContent, "https://asker.example asks to approve its own actions.");
    assert.deepEqual(waitButtons(w), ["Review…"]);
    sameNodeLoose(waitingSection(w).querySelector(".req-confirm"), null);
    await clickWait(w, "Review…");
    const dlg = waitingSection(w).querySelector(".req-confirm");
    assert.equal(dlg.querySelector("b").textContent, "https://asker.example wants to approve its own actions.");
    assert.match(dlg.textContent, /Only allow this for a site you control or fully trust\./);
    assert.equal(dlg.querySelector(".req-says").textContent, "The site says: “my own tool”");
    const allow = dlg.querySelector(".req-allow");
    assert.equal(allow.disabled, true, "Allow is held as the confirmation opens");
    allow.click();
    await w.flush();
    assert.deepEqual(decisions, [], "opening it, and a click on the held Allow, decide nothing");
    await new Promise((r) => setTimeout(r, 1100));
    await w.flush();
    assert.equal(waitingSection(w).querySelector(".req-allow").disabled, false, "enabled after a second");
    waitingSection(w).querySelector(".req-allow").click();
    await w.flush(); await w.flush();
    assert.deepEqual(decisions, [{ origin: "https://asker.example", decision: { kind: "selfApprove", answer: "allow" } }]);
});

test("Settings: Deny in the self-approval confirmation sends the deny", async () => {
    const r = req({ origin: "https://asker.example", kind: "selfApprove", allowed: true });
    const { w, decisions } = await settingsWithRequests([r]);
    await clickWait(w, "Review…");
    waitingSection(w).querySelector(".req-deny").click();
    await w.flush(); await w.flush();
    assert.deepEqual(decisions, [{ origin: "https://asker.example", decision: { kind: "selfApprove", answer: "deny" } }]);
    sameNodeLoose(waitingSection(w), undefined);
});

// --- Settings: Let sites ask for access, and the origins marked visible (docs/spec/SITE_PRESENCE.md) ---

const askToggle = (w) => [...section(w, "Sites that may use window.ml").querySelectorAll("label.set-check")].find((l) => /Let sites ask for access/.test(l.textContent))?.querySelector("input");

test("Settings: Let sites ask for access is OFF by default, and its box reads and writes siteRequests", async () => {
    const { w } = await settingsOverWorker();
    const box = askToggle(w);
    assert.ok(box, "the toggle is in the site access section");
    assert.equal(box.checked, false, "default off");
    assert.match(section(w, "Sites that may use window.ml").textContent, /Off: a site sees nothing of window\.ml until you allow it, or let it ask from the toolbar button\./);
    box.checked = true;
    box.dispatchEvent(new w.window.Event("change", { bubbles: true }));
    await w.flush();
    assert.equal(w.syncStore.siteRequests, true, "written to sync");
});

test("Settings: a stored siteRequests:true shows the box on", async () => {
    const { w } = await settingsOverWorker({ sync: { siteRequests: true } });
    assert.equal(askToggle(w).checked, true);
});

test("Settings: origins marked visible are listed with an unmark, and unmarking sends visible on:false", async () => {
    const { bg, w } = await settingsOverWorker({ local: { ml_site_schema: 2, ml_site_always: ["https://a.test"], ml_site_visible: ["https://m.test"] } });
    const chips = [...section(w, "Sites that may use window.ml").querySelectorAll(".perm-chip[data-visible]")];
    assert.deepEqual(chips.map((c) => c.querySelector(".perm-host").textContent), ["https://m.test"]);
    chips[0].querySelector('button.perm-x[aria-label="Hide window.ml from https://m.test"]').click();
    await w.flush(); await w.flush();
    assert.deepEqual(bg.localStore.ml_site_visible, []);
    sameNodeLoose(section(w, "Sites that may use window.ml").querySelector(".perm-chip[data-visible]"), null);
});

// --- a policy's name, and "Edit policy": one route into Settings, showing that one policy ---

/** Two policies sharing one label, and a session's card naming the second as broken. */
const twins = () => policyView({ global: [policy("a", { label: "same", effect: "deny" }), policy("b", { label: "same", effect: "deny", source: "(c) => c.hostt === 1" })], runs: [], broken: { b: "not allowed in a policy: the call has no field 'hostt'" } });
const whyOf = (id) => ({ ...BROKEN_WHY, line: BROKEN_WHY.line.replace("label a", "same"), policy: "same", policyId: id });

/** A session whose approval card says the policy `id` is broken, open in the panel. */
async function brokenCard(view, id) {
    const { w } = await settingsWithPolicies(view);
    await w.dispatch(agentStart("brk2", "read the site"));
    await w.dispatch(agentStep("brk2", 1, { seq: 0, pending: true, awaitingApproval: true, tool: "fetch_url", arguments: { url: "https://other.example/" }, askWhy: whyOf(id) }));
    const open = async () => {
        w.shadow.querySelector("[aria-label=\"Back\"], .back, .hdr-back")?.click();
        await w.flush();
        [...w.shadow.querySelectorAll(".row")].find((r) => /read the site/.test(r.textContent))?.click();
        await w.flush();
    };
    await open();
    const line = () => w.shadow.querySelector(".appr-askwhy");
    const click = async (el) => { el.click(); await w.flush(); await w.flush(); await w.flush(); };
    return { w, open, line, click };
}
const shownIds = (w) => [...section(w, "Policies").querySelectorAll(".pol-row[data-policy-id]")].map((r) => r.dataset.policyId);
const allButton = (w) => [...section(w, "Policies").querySelectorAll("button")].find((b) => b.textContent === "Show all policies");

test("a policy's name opens Settings on that one policy, by its id and not its label, with no editor and a way back to all", async () => {
    const { w, line, click } = await brokenCard(twins(), "b");
    const name = line().querySelector("button.policy-name");
    assert.ok(name, "the name is a button");
    assert.equal(name.textContent, "same");
    await click(name);
    assert.deepEqual(shownIds(w), ["b"]);
    sameNodeLoose(dialog(w), null, "reading opens no editor");
    await click(allButton(w));
    assert.deepEqual(shownIds(w), ["a", "b"]);
    sameNodeLoose(allButton(w), undefined);
});

test("Edit policy takes the same route and opens the editor on the one policy shown", async () => {
    const { w, line, click } = await brokenCard(twins(), "b");
    await click([...line().querySelectorAll("button")].find((b) => b.textContent === "Edit policy"));
    assert.deepEqual(shownIds(w), ["b"]);
    assert.equal(field(w, "Rule").value, "(c) => c.hostt === 1");
    assert.ok(allButton(w), "the way back is there");
});

test("a named policy that was deleted says so in place, from the name and from Edit policy, with the way back", async () => {
    for (const press of ["button.policy-name", "button.appr-askwhy-edit"]) {
        const { w, line, click } = await brokenCard(twins(), "gone");
        await click(line().querySelector(press));
        assert.deepEqual(shownIds(w), [], press);
        assert.match(section(w, "Policies").textContent, /This policy no longer exists\./, press);
        sameNodeLoose(dialog(w), null, press);
        await click(allButton(w));
        assert.deepEqual(shownIds(w), ["a", "b"], press);
    }
});

test("leaving Settings drops the one-policy filter", async () => {
    const { w, open, line, click } = await brokenCard(twins(), "b");
    await click(line().querySelector("button.policy-name"));
    await open();
    await openSettings(w, "Permissions");
    await w.flush(); await w.flush();
    assert.deepEqual(shownIds(w), ["a", "b"]);
});

// --- a policy's name in the panel: the session's Access tab where the session index lists the session, else Settings ---

/** A broken-policy card open in a panel whose sessions port answers: `listed` is the hash its index reports, on `runtime`. */
async function listedCard(listed, runtime = "local") {
    const view = twins();
    const w = await loadSidebarWorld();
    const deliver = [];
    const chrome = w.window.chrome.runtime;
    chrome.connect = () => ({ postMessage() {}, onMessage: { addListener: (f) => deliver.push(f) }, onDisconnect: { addListener() {} }, disconnect() {} });
    const real = chrome.sendMessage;
    chrome.sendMessage = (msg, cb) => {
        if (msg?.type !== "POLICIES") return real(msg, cb);
        const rows = view.global.map((p) => ({ consumer: p.consumer, layer: "global", wins: true, overrides: [], overriddenBy: [], entry: p }));
        cb({ data: JSON.parse(JSON.stringify(msg.payload.op === "session" ? { rows } : view)) });
    };
    await w.dispatch(agentStart("brk3", "read the site"));
    await w.dispatch(agentStep("brk3", 1, { seq: 0, pending: true, awaitingApproval: true, tool: "fetch_url", arguments: { url: "https://other.example/" }, askWhy: whyOf("b") }));
    [...w.shadow.querySelectorAll(".row")].find((r) => /read the site/.test(r.textContent))?.click();
    await w.flush();
    // The port's own runtime is this browser; a session on any other is not this browser's.
    const rt = { id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: {}, grants: [] };
    for (const send of deliver) {
        send({ type: "runtime", runtime: rt });
        send({ type: "index", update: { type: "upsert", session: { id: { runtime, hash: listed }, kind: "agent", status: "waiting", createdTs: 1, lastTs: 2, pendingApprovals: 1, saved: true } } });
    }
    await w.flush(); await w.flush();
    const press = async (selector) => { w.shadow.querySelector(selector).click(); await w.flush(); await w.flush(); await w.flush(); };
    return { w, press };
}
const accessRows = (w) => [...w.shadow.querySelectorAll(".sum-access [data-policy-id]")].map((r) => r.dataset.policyId);

test("in a listed session, a policy's name opens that session's Access tab on that policy, with the way back to all", async () => {
    const { w, press } = await listedCard("brk3");
    await press("button.policy-name");
    assert.equal(w.shadow.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Access");
    assert.deepEqual(accessRows(w), ["b"]);
    sameNodeLoose(w.shadow.querySelector(".pol-one"), null, "Settings was not opened");
    await press(".sum-access-all");
    assert.ok(accessRows(w).includes("a"));
});

test("a session the index does not list here opens the name in Settings", async () => {
    for (const [hash, runtime] of [["other", "local"], ["brk3", "laptop"]]) {
        const { w, press } = await listedCard(hash, runtime);
        await press("button.policy-name");
        assert.deepEqual(shownIds(w), ["b"], runtime);
        sameNodeLoose(w.shadow.querySelector(".sum-access"), null, runtime);
    }
});

test("\"Edit policy\" goes to Settings with the editor open, in a listed session too", async () => {
    const { w, press } = await listedCard("brk3");
    await press("button.appr-askwhy-edit");
    assert.deepEqual(shownIds(w), ["b"]);
    assert.equal(field(w, "Rule").value, "(c) => c.hostt === 1");
    sameNodeLoose(w.shadow.querySelector(".sum-access"), null);
});

// --- a policy stored under a run, and the card surface ---

test("a run's policy opened by its name is shown alone, with the run's hash beside it", async () => {
    const { w, line, click } = await brokenCard(policyView(), "c");
    await click(line().querySelector("button.policy-name"));
    assert.deepEqual(shownIds(w), ["c"]);
    assert.equal(section(w, "Policies").querySelector(".pol-one .perm-host")?.textContent, "abc1234");
});

test("on the card surface a why line naming a policy draws no button", async () => {
    const w = await loadSidebarWorld();
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("brk4", "read the site"));
    await w.dispatch(agentStep("brk4", 1, { seq: 0, pending: true, awaitingApproval: true, tool: "fetch_url", arguments: { url: "https://other.example/" }, askWhy: whyOf("b") }));
    await w.flush();
    assert.match(w.shadow.querySelector(".appr-askwhy")?.textContent ?? "", /the policy "same"/, "the line is drawn");
    sameNodeLoose(w.shadow.querySelector("button.policy-name"), null);
});
