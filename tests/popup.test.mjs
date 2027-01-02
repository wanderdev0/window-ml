// popup.test.mjs — what the toolbar popup shows and sends today, area by area: connection, VRAM, stop all, permissions,
// appearance, the gear, the "Open panel" rows, a change made elsewhere and the clicks in "This site". (What "This site" and
// "Waiting for you" draw is in popup-whitelist.test.js.) It pins the behaviour so a change to the popup is checked against it.
//
// The popup bundle runs in jsdom over the real popup.html with the scriptable mock `chrome` of helpers-popup-fixture.mjs,
// which also says where things are in its DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { byId, CHAT_URL, chosen, click, listedModels, loadPopup, loadedModel, loadedModel2, modelValue, ollamaWorld, pickModel, presets, radio, siteShows, statusCard, statusLine, tipOf, type } from "./helpers-popup-fixture.mjs";

const SHEETS = ["https://docs.google.com/*", "https://accounts.google.com/*", "https://*.googleusercontent.com/*"];
/** The element with this id. */
const el = byId;
/** The text of the element with this id. */
const text = (p, id) => el(p, id).textContent;
/** The status line: its words and its kind. */
const status = statusLine;
/** The Connection row as a glance reads it: the call to set it up alone, or its name and the host. */
const summary = (p) => { const row = el(p, "connStatus"), says = row.querySelector(".sv-v"); return says.classList.contains("todo") ? says.textContent : `${row.querySelector(".sv-t").textContent} ${says.textContent}`; };
/** Whether a settings group is open. */
const isOpen = (p, id) => p.doc.querySelector(`[data-sec="${id}"]`).getAttribute("aria-expanded") === "true";
/** Which view shows. */
const view = (p) => p.doc.querySelector(".pm-track").dataset.view;
/** The VRAM block as lines: the use, then a line per resident model. */
const vram = (p) => [p.doc.querySelector(".vr-use").textContent, ...[...p.doc.querySelectorAll(".vr-row")].map((r) => {
    const ctx = r.querySelector(".vr-chip:not(.warn)")?.textContent;
    return `• ${r.querySelector(".vr-name").textContent}${ctx ? ` (${ctx})` : ""} — ${r.querySelector(".vr-size").textContent}`;
})].join("\n");
/** A grant's switch. */
const grantSwitch = (p, name) => p.doc.querySelector(`input[data-grant="${name}"]`);
/** The HUD-beside-DevTools switch. */
const hudSwitch = (p) => p.doc.querySelector('input[data-setting="agentHudInDevtools"]');
/** What the appearance controls show. */
const appearance = (p) => [chosen(p, "theme"), chosen(p, "debugMode"), chosen(p, "agentHud"), chosen(p, "cardCorner"), hudSwitch(p).checked];
/** Wait long enough for the popup's fixed-delay work (the 500 ms VRAM poll runs at 5 ms with `fastTimers`). */
const settle = (p) => p.flush(12);

// --- load: what the popup asks the worker for ---

test("popup: opening it asks the worker for the model list, the loaded models, this site, its waits, and nothing else", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    const types = [...new Set(p.sent.map((m) => m.type))].sort();
    assert.deepEqual(types, ["ACCESS_REQUESTS", "LIST_BRINGABLE", "LIST_MODELS", "OLLAMA_INFO", "OLLAMA_PS", "PANEL_WAITS", "SITE_ACCESS", "START_ASKS"]);
    assert.deepEqual(p.payloads("LIST_MODELS"), [{ chatUrl: CHAT_URL, apiKey: "", kinds: true }]);
});

// --- this site ---

const ORIGIN = "https://site.example";

/** A SITE_ACCESS answer whose decision is `before`, then `after()` once that returns one: what an edit or an answer changed. */
const siteAnswers = (before, after) => (pl) => ({ data: { lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, origin: pl.origin, decision: after(pl) ?? before } });

/** Open the popup over a site at `before`, click the control `find` gives, and return the popup; an edit moves it to `then`. */
const clickSite = async (before, find, then) => {
    let edited = false;
    const p = await loadPopup({ answers: { SITE_ACCESS: siteAnswers(before, (pl) => { edited ||= !!pl.edit; return edited ? then : null; }) } });
    assert.notEqual(find(p), null, `the control is offered for ${before}`);
    await click(p, find(p), 5);
    return p;
};

/** The SITE_ACCESS payloads that carry an edit. */
const siteEdits = (p) => p.payloads("SITE_ACCESS").filter((pl) => pl.edit);

test("popup: Allow until browser restarts allows this site until the browser restarts, and the line says so", async () => {
    const p = await clickSite("unknown", (p) => radio(p, "access", "session"), "session");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "allow", origin: ORIGIN, scope: "session" } }]);
    assert.deepEqual([siteShows(p).pill, siteShows(p).access, siteShows(p).note], ["This session", "session", "Until the browser restarts."]);
});

test("popup: Always allow allows this site for good, and the line says so", async () => {
    const p = await clickSite("unknown", (p) => radio(p, "access", "always"), "always");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "allow", origin: ORIGIN, scope: "always" } }]);
    assert.deepEqual([siteShows(p).pill, siteShows(p).access, siteShows(p).note], ["Allowed", "always", ""]);
});

test("popup: Deny refuses this site, and the line says so", async () => {
    const p = await clickSite("unknown", (p) => el(p, "siteDeny"), "denied");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "deny", origin: ORIGIN } }]);
    assert.deepEqual([siteShows(p).pill, siteShows(p).access, siteShows(p).note], ["Denied", null, "Refused, and it can't ask again. Stop denying"]);
});

test("popup: Off on an allowed site takes the grant away", async () => {
    const p = await clickSite("always", (p) => radio(p, "access", "unknown"), "unknown");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "revoke", origin: ORIGIN } }]);
    assert.equal(chosen(p, "access"), "unknown");
});

test("popup: a denied site reads Stop denying, which lifts the denial", async () => {
    const before = await loadPopup({ site: { decision: "denied" } });
    assert.equal(text(before, "siteUndeny"), "Stop denying");
    const p = await clickSite("denied", (p) => el(p, "siteUndeny"), "unknown");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "undeny", origin: ORIGIN } }]);
    assert.deepEqual(siteShows(p), { pill: "Off", access: "unknown", note: "Its calls are refused, and it sees nothing of window.ml. Let it ask · Deny", agents: null });
});

test("popup: answering a site's request for access redraws This site with what the answer changed", async () => {
    let answered = false;
    const request = { origin: ORIGIN, domain: "site.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({
        accessRequests: (pl) => { answered ||= !!pl.decision; return { requests: answered ? [] : [request] }; },
        answers: { SITE_ACCESS: siteAnswers("unknown", () => (answered ? "session" : null)) },
    });
    assert.equal(siteShows(p).pill, "Off");
    [...p.doc.querySelectorAll(".req-buttons button")].find((b) => b.textContent === "Allow until browser restarts").click();
    await p.flush();
    assert.deepEqual(p.payloads("SITE_ACCESS"), [{ origin: ORIGIN }, { origin: ORIGIN }], "read again after the answer");
    assert.deepEqual([siteShows(p).pill, siteShows(p).access], ["This session", "session"]);
});

test("popup: This site is about the active tab of the current window", async () => {
    const p = await loadPopup();
    assert.deepEqual(p.calls.tabsQueried, [{ active: true, currentWindow: true }]);
});

// --- connection: the summary, Save, Save & Test, the model list ---

test("popup: the connection summary is a call to action with no URL, and a green host once one is set", async () => {
    const f = await loadPopup({ preset: presets.fresh() });
    assert.equal(summary(f), "① Set up your connection");
    assert.equal(f.doc.querySelector("#connStatus .todo").textContent, "① Set up your connection");
    assert.equal(isOpen(f, "connection"), true, "the block is open while unconfigured");

    const c = await loadPopup({ preset: presets.connected() });
    assert.equal(summary(c), "Connection ✓ localhost:3000");
    assert.equal(c.doc.querySelector("#connStatus .ok").textContent, "✓ localhost:3000");
    assert.equal(isOpen(c, "connection"), false, "collapsed once a URL is set");
    assert.equal(el(c, "chatUrl").value, CHAT_URL);
    assert.equal(modelValue(c), "qwen3:14b");
});

test("popup: typing a URL updates the summary as you type; a string that is no URL is shown as typed; clearing it goes back to the call to action", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    const typed = async (v) => { type(p, el(p, "chatUrl"), v); await p.flush(1); return summary(p); };
    assert.equal(await typed("https://api.example.com:8443/v1/chat/completions"), "Connection ✓ api.example.com:8443");
    assert.equal(await typed("not a url"), "Connection ✓ not a url");
    assert.equal(await typed("   "), "① Set up your connection");
});

test("popup: Save writes the form's seven fields, trimmed, to sync storage and says Saved.", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    type(p, el(p, "chatUrl"), "  https://api.example.com/v1/chat/completions ");
    type(p, el(p, "apiKey"), " sk-test ");
    await pickModel(p, "llama3.2:3b");
    for (const [name, v] of [["apiFormat", "ollama"], ["vision", "yes"], ["theme", "dark"], ["debugMode", "devtools"]]) await click(p, radio(p, name, v));
    await click(p, el(p, "save"), 5);
    assert.deepEqual(p.syncStore, { chatUrl: "https://api.example.com/v1/chat/completions", apiKey: "sk-test", model: "llama3.2:3b", apiFormat: "ollama", defaultModelVision: "yes", theme: "dark", debugMode: "devtools" });
    assert.deepEqual(status(p), ["Saved.", "ok"]);
});

test("popup: Save & Test saves, shows the busy line while the test runs, then the OK line with the reply", async () => {
    const preset = presets.connected();
    preset.answers.FETCH_LLM = () => ({ data: "OK", delay: 60 });
    const p = await loadPopup({ preset });
    await pickModel(p, "llama3.2:3b");
    el(p, "test").click();
    await p.flush(2);
    assert.deepEqual(status(p), ["Saved. Testing chat endpoint…", "busy"]);
    assert.equal(p.syncStore.model, "llama3.2:3b", "saved before the test");
    await p.flush(8);
    assert.deepEqual(status(p), ["Test OK — extracted response:\nOK", "ok"]);
    assert.deepEqual(p.payloads("FETCH_LLM"), [{ messages: [{ role: "user", content: "Reply with exactly: OK" }] }]);
});

test("popup: Save & Test names the worker's error, or the runtime's lastError, on failure", async () => {
    const e = presets.connected();
    e.answers.FETCH_LLM = () => ({ error: "HTTP 401 from the server" });
    const p = await loadPopup({ preset: e });
    el(p, "test").click();
    await p.flush();
    assert.deepEqual(status(p), ["HTTP 401 from the server", "err"]);
    assert.equal(statusCard(p).title, "Problem: the connection test failed");

    const l = presets.connected();
    l.answers.FETCH_LLM = () => ({ lastError: "Extension context invalidated." });
    const q = await loadPopup({ preset: l });
    el(q, "test").click();
    await q.flush();
    assert.deepEqual(status(q), ["Extension context invalidated.", "err"]);
    assert.equal(statusCard(q).title, "Problem: the connection test failed");
});

test("popup: the model list offers every chat model without embedding models, and an empty Model field takes the first", async () => {
    const p = await loadPopup({ preset: presets.connected(), sync: { model: "" } });
    assert.deepEqual(await listedModels(p), ["llama3.2:3b", "qwen3:14b"]);
    assert.equal(modelValue(p), "qwen3:14b");
    assert.deepEqual(status(p), ["", ""], "a list that loaded says nothing");

    const kept = await loadPopup({ preset: presets.connected(), sync: { model: "my-own:1b" } });
    assert.equal(modelValue(kept), "my-own:1b", "a chosen model is never replaced");
});

test("popup: a model the server could not interrogate stays in the list", async () => {
    const preset = presets.connected();
    preset.answers.LIST_MODELS = () => ({ data: ["mystery:7b", "nomic-embed-text"], kinds: { "nomic-embed-text": ["embedding"] } });
    const p = await loadPopup({ preset });
    assert.deepEqual(await listedModels(p), ["mystery:7b"]);
});

test("popup: a failed model load says why, and leaves the list and the field alone", async () => {
    const preset = presets.connected();
    preset.answers.LIST_MODELS = () => ({ error: "connection refused" });
    const p = await loadPopup({ preset, sync: { model: "" } });
    assert.deepEqual(status(p), ["Failed to load models: connection refused", "err"]);
    assert.deepEqual(await listedModels(p), []);
    assert.equal(modelValue(p), "");
    const l = presets.connected();
    l.answers.LIST_MODELS = () => ({ lastError: "Could not establish connection." });
    assert.deepEqual(status(await loadPopup({ preset: l })), ["Failed to load models: Could not establish connection.", "err"]);
});

/** Open the popup with an empty Model field over a server that lists no models. */
const loadNoModels = () => {
    const preset = presets.connected();
    preset.answers.LIST_MODELS = () => ({ data: [], kinds: {} });
    return loadPopup({ preset, sync: { model: "" } });
};

test("popup: a list with no chat model says nothing", async () => {
    assert.deepEqual(status(await loadNoModels()), ["", ""]);
});

test("popup: a model list with no chat model leaves an empty Model field empty", async () => {
    assert.equal(modelValue(await loadNoModels()), "");
});

// --- VRAM ---

test("popup: the VRAM readout for nothing loaded, one model and two models, in exact binary units", async () => {
    const none = await loadPopup({ preset: presets.connected({ loaded: [] }) });
    assert.equal(el(none, "vramSection").style.display, "block");
    assert.equal(vram(none), "Nothing loaded");

    const one = await loadPopup({ preset: presets.connected() });
    assert.equal(vram(one), "11.00 GiB in use\n• qwen3:14b (8K ctx) — 11.00 GiB");

    const two = await loadPopup({ preset: presets.connected({ loaded: [loadedModel(), loadedModel2()] }) });
    assert.equal(vram(two), "14.50 GiB in use\n• qwen3:14b (8K ctx) — 11.00 GiB\n• llama3.2:3b (4K ctx) — 3.50 GiB");

    const bare = await loadPopup({ preset: presets.connected({ loaded: [loadedModel({ contextLength: null, vramBytes: null })] }) });
    assert.equal(vram(bare), "0 B in use\n• qwen3:14b — —", "no context and no bytes: nothing invented");
});

test("popup: the VRAM section is hidden when the server is not Ollama, and Refresh reads again", async () => {
    const p = await loadPopup({ preset: presets.noOllama() });
    assert.equal(el(p, "vramSection").style.display, "none");
    const q = await loadPopup({ preset: presets.connected() });
    assert.equal(q.payloads("OLLAMA_PS").length, 1);
    el(q, "refreshVram").click();
    await q.flush();
    assert.equal(q.payloads("OLLAMA_PS").length, 2);
});

test("popup: Free VRAM sends OLLAMA_UNLOAD, names what it unloaded, and re-reads until the model is gone", async () => {
    const preset = presets.connected({ staleReads: 2 });
    const p = await loadPopup({ preset, fastTimers: true });
    assert.match(vram(p), /qwen3:14b/);
    el(p, "unload").click();
    await settle(p);
    assert.deepEqual(p.payloads("OLLAMA_UNLOAD"), [{}]);
    assert.deepEqual(status(p), ["Unloaded: qwen3:14b", "ok"]);
    // The load read, the read right after the unload (stale), one poll (stale), one poll (gone).
    assert.equal(p.payloads("OLLAMA_PS").length, 4);
    assert.deepEqual(p.timers.filter((t) => t === 500), [500, 500]);
    assert.equal(vram(p), "Nothing loaded");
});

test("popup: Free VRAM gives up after four polls when the server keeps listing the model", async () => {
    const p = await loadPopup({ preset: presets.connected({ staleReads: 99 }), fastTimers: true });
    el(p, "unload").click();
    await settle(p);
    assert.equal(p.payloads("OLLAMA_PS").length, 1 + 1 + 4);
    assert.deepEqual(p.timers.filter((t) => t === 500), [500, 500, 500, 500]);
    assert.match(vram(p), /qwen3:14b/, "the readout shows what the server last said");
});

test("popup: with nothing loaded there is no Free all; an unload that finds nothing says so and does not poll", async () => {
    const empty = await loadPopup({ preset: presets.connected({ loaded: [] }) });
    sameNode(el(empty, "unload"), null);
    let reads = 0;
    const p = await loadPopup({ preset: presets.connected(), fastTimers: true, answers: { OLLAMA_UNLOAD: () => ({ data: [] }), OLLAMA_PS: () => ({ data: reads++ ? [] : [loadedModel()] }) } });
    el(p, "unload").click();
    await settle(p);
    assert.deepEqual(status(p), ["Nothing was loaded.", "ok"]);
    assert.equal(p.payloads("OLLAMA_PS").length, 2);
});

test("popup: Free VRAM leaves an unsaved edit unsaved", async () => {
    const p = await loadPopup({ preset: presets.connected(), fastTimers: true });
    await pickModel(p, "llama3.2:3b");
    el(p, "unload").click();
    await settle(p);
    assert.equal(p.syncStore.model, "qwen3:14b");
});

test("popup: Free VRAM names the worker's error, or lastError, when the unload fails", async () => {
    const preset = presets.connected();
    preset.answers.OLLAMA_UNLOAD = () => ({ error: "unload refused" });
    const p = await loadPopup({ preset, fastTimers: true });
    el(p, "unload").click();
    await settle(p);
    assert.deepEqual(status(p), ["Unload failed: unload refused", "err"]);
    const l = presets.connected();
    l.answers.OLLAMA_UNLOAD = () => ({ lastError: "port closed" });
    const q = await loadPopup({ preset: l, fastTimers: true });
    el(q, "unload").click();
    await settle(q);
    assert.deepEqual(status(q), ["Unload failed: port closed", "err"]);
});

test("popup: unloading two models names both", async () => {
    const { answers } = ollamaWorld([loadedModel(), loadedModel2()]);
    const p = await loadPopup({ preset: presets.connected(), answers, fastTimers: true });
    el(p, "unload").click();
    await settle(p);
    assert.deepEqual(status(p), ["Unloaded: qwen3:14b, llama3.2:3b", "ok"]);
});

test("popup: a partly offloaded model is counted by what it holds in VRAM, in the total and in its own line", async () => {
    const offloaded = loadedModel({ sizeGB: 16, sizeBytes: 16 * 1024 ** 3 });
    const p = await loadPopup({ preset: presets.connected({ loaded: [offloaded] }) });
    assert.equal(vram(p), "11.00 GiB in use\n• qwen3:14b (8K ctx) — 11.00 GiB");
});

test("popup: Refresh that gets no answer from the worker hides the VRAM section", async () => {
    let reads = 0;
    const p = await loadPopup({ preset: presets.connected(), answers: { OLLAMA_PS: () => (reads++ ? { lastError: "port closed" } : { data: [loadedModel()] }) } });
    assert.equal(el(p, "vramSection").style.display, "block");
    el(p, "refreshVram").click();
    await p.flush();
    assert.equal(el(p, "vramSection").style.display, "none");
});

test("popup: after a failed unload the VRAM readout is still read again", async () => {
    for (const failure of [{ error: "unload refused" }, { lastError: "port closed" }]) {
        let reads = 0;
        const p = await loadPopup({ preset: presets.connected(), fastTimers: true, answers: { OLLAMA_UNLOAD: () => failure, OLLAMA_PS: () => ({ data: reads++ ? [] : [loadedModel()] }) } });
        el(p, "unload").click();
        await settle(p);
        assert.deepEqual(status(p), [`Unload failed: ${failure.error ?? failure.lastError}`, "err"]);
        assert.equal(vram(p), "Nothing loaded", JSON.stringify(failure));
    }
});

// --- stop all ---

test("popup: Stop all sends CANCEL_ALL_RUNS and says how many runs it stopped", async () => {
    for (const [n, line] of [[0, "No agent runs were active."], [1, "Stopped 1 agent run."], [3, "Stopped 3 agent runs."]]) {
        const preset = presets.connected();
        preset.answers.CANCEL_ALL_RUNS = () => ({ data: { cancelled: n }, delay: 40 });
        const p = await loadPopup({ preset });
        el(p, "stopAllRuns").click();
        await p.flush(1);
        assert.deepEqual(status(p), ["Stopping agent runs…", "busy"], `${n}: busy`);
        await p.flush(6);
        assert.deepEqual(status(p), [line, "ok"], String(n));
        assert.deepEqual(p.payloads("CANCEL_ALL_RUNS"), [undefined]);
    }
});

test("popup: Stop all names the runtime's failure", async () => {
    const preset = presets.connected();
    preset.answers.CANCEL_ALL_RUNS = () => ({ lastError: "worker went away" });
    const p = await loadPopup({ preset });
    el(p, "stopAllRuns").click();
    await p.flush();
    assert.deepEqual(status(p), ["Failed: worker went away", "err"]);
});

test("popup: Stop all shows the worker's error as a failure", async () => {
    const preset = presets.connected();
    preset.answers.CANCEL_ALL_RUNS = () => ({ error: "cancel failed" });
    const p = await loadPopup({ preset });
    await click(p, el(p, "stopAllRuns"), 5);
    assert.deepEqual(status(p), ["Failed: cancel failed", "err"]);
});

// --- permissions: Google Sheets ---

test("popup: Google Sheets access is offered while the three hosts are not all granted", async () => {
    const p = await loadPopup({ preset: presets.connected(), origins: [SHEETS[0]] });
    assert.equal(grantSwitch(p, "sheets").checked, false);
    assert.equal(grantSwitch(p, "sheets").disabled, false);
    assert.equal(text(p, "sheetsHint"), "Google Sheets. Lets python_exec load a sheet as a DataFrame.");
});

test("popup: with all three hosts granted the Google Sheets switch is on, and the hosts are not in the host list", async () => {
    const p = await loadPopup({ preset: presets.connected(), origins: SHEETS });
    assert.equal(grantSwitch(p, "sheets").checked, true);
    sameNode(el(p, "hostList").querySelector(".fh-chip"), null, "the Sheets hosts are not in the host list");
});

test("popup: the Sheets switch requests the three hosts, and a grant turns it on; a refusal says where to allow it", async () => {
    const WHERE = "You can allow it in the browser's Extensions manager (Site access → On all sites).";
    const TITLE = "Problem: Google Sheets access was not granted";
    const yes = await loadPopup({ preset: presets.connected(), grant: true });
    await click(yes, grantSwitch(yes, "sheets"), 5);
    assert.deepEqual(yes.calls.permRequested, [{ origins: SHEETS }]);
    assert.equal(grantSwitch(yes, "sheets").checked, true);
    assert.deepEqual(status(yes), ["Google Sheets access granted.", "ok"]);

    const no = await loadPopup({ preset: presets.connected(), grant: false });
    await click(no, grantSwitch(no, "sheets"), 5);
    assert.equal(grantSwitch(no, "sheets").checked, false);
    assert.deepEqual(status(no), [WHERE, "err"]);
    assert.equal(statusCard(no).title, TITLE);

    const boom = await loadPopup({ preset: presets.connected(), grant: () => { throw new Error("no gesture"); } });
    await click(boom, grantSwitch(boom, "sheets"), 5);
    assert.deepEqual(status(boom), [WHERE, "err"]);
    assert.deepEqual(statusCard(boom), { title: TITLE, note: "no gesture", address: null });
});

test("popup: turning the Sheets switch off removes the three hosts' grant", async () => {
    const p = await loadPopup({ preset: presets.connected(), origins: SHEETS });
    await click(p, grantSwitch(p, "sheets"), 5);
    assert.deepEqual(p.calls.permRemoved, [{ origins: SHEETS }]);
    assert.equal(grantSwitch(p, "sheets").checked, false);
});

test("popup: a browser with no permissions API has no Sheets row and no fetch-host row", async () => {
    const p = await loadPopup({ preset: presets.connected(), permissions: "missing" });
    sameNode(el(p, "sheetsSection"), null);
    sameNode(el(p, "hostSection"), null);
});

// --- permissions: incognito ---

test("popup: the incognito row says what is on, and its switch opens the extension's details page and closes the popup", async () => {
    for (const allowed of [false, true]) {
        const p = await loadPopup({ preset: presets.connected(), incognito: allowed });
        assert.equal(text(p, "incognitoHint"), `Incognito rendering. ${allowed ? "On: a rendered fetch can load a page privately." : "Lets a rendered fetch load a page privately."} Set in the browser's extension page`);
        assert.equal(grantSwitch(p, "incognito").checked, allowed);
        await click(p, grantSwitch(p, "incognito"), 5);
        assert.equal(grantSwitch(p, "incognito")?.checked, allowed, "only the browser changes it");
        assert.deepEqual(p.calls.tabsCreated, [{ url: "chrome://extensions/?id=test" }]);
        assert.equal(p.closed.value, true);
    }
});

test("popup: a details page that cannot open in a tab says so with the address to open by hand, and stays open", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.win.chrome.tabs.create = async () => { throw new Error("blocked"); };
    await click(p, grantSwitch(p, "incognito"), 5);
    assert.deepEqual(status(p), ["Open this address yourself and turn on “Allow in Incognito”.", "err"]);
    assert.deepEqual(statusCard(p), { title: "Problem: the extensions page did not open", note: "blocked", address: "chrome://extensions/?id=test" });
    assert.equal(p.closed.value, false);
});

test("popup: a browser with no incognito API loses the row, and one that throws too", async () => {
    for (const incognito of ["missing", "throws"]) {
        const p = await loadPopup({ preset: presets.connected(), incognito });
        sameNode(el(p, "incognitoSection"), null, incognito);
    }
});

// --- permissions: the agent's fetch hosts ---

const chips = (p) => [...p.doc.querySelectorAll("#hostList .fh-chip .fh-host")].map((c) => c.textContent);
/** Type a host and press Add. */
const addHost = async (p, host) => { type(p, el(p, "hostDomain"), host); await click(p, el(p, "hostAdd"), 5); };

test("popup: with no hosts granted the list says the agent asks the first time", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    assert.equal(text(p, "hostList"), "No sites granted yet — the agent asks the first time it fetches each new one.");
});

test("popup: Add requests the typed host as an https pattern, lists it on a grant and clears the box; the chip's x revokes it", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    await addHost(p, "  HTTPS://Example.com/some/path?x=1 ");
    assert.deepEqual(p.calls.permRequested, [{ origins: ["https://example.com/*"] }]);
    assert.deepEqual(status(p), ["Granted example.com.", "ok"]);
    assert.equal(el(p, "hostDomain").value, "");
    assert.deepEqual(chips(p), ["example.com"]);
    const x = p.doc.querySelector("#hostList .fh-x");
    assert.equal(await tipOf(p, x), "Revoke example.com");
    await click(p, x, 5);
    assert.deepEqual(p.calls.permRemoved, [{ origins: ["https://example.com/*"] }]);
    assert.deepEqual(chips(p), []);
    assert.match(text(p, "hostList"), /^No sites granted yet/);
});

test("popup: Enter in the host box adds it, a bare host with a port is cut to the hostname, and a refusal keeps the text", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: false });
    type(p, el(p, "hostDomain"), "example.com:8443");
    el(p, "hostDomain").dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    await p.flush();
    assert.deepEqual(p.calls.permRequested, [{ origins: ["https://example.com/*"] }]);
    assert.deepEqual(status(p), ["Not granted.", "err"]);
    assert.equal(el(p, "hostDomain").value, "example.com:8443");
});

test("popup: Enter in the host box is used up by the popup, and other keys are not", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    const press = (key) => { const e = new p.win.KeyboardEvent("keydown", { key, cancelable: true }); el(p, "hostDomain").dispatchEvent(e); return e.defaultPrevented; };
    assert.equal(press("Enter"), true);
    assert.equal(press("a"), false);
});

test("popup: a host that is not a hostname is refused before anything is requested", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    for (const bad of ["", "exa mple.com", "-a.example.com", "::1", "[::1]", "http://[::1]/"]) {
        await addHost(p, bad);
        assert.deepEqual(status(p), ["Enter a valid hostname, e.g. raw.githubusercontent.com", "err"], JSON.stringify(bad));
    }
    assert.deepEqual(p.calls.permRequested, []);
});

test("popup: a host that is this machine or a local network is granted with a warning that says so; a public one is granted plainly", async () => {
    for (const host of ["localhost", "127.0.0.1", "printer.local", "nodots"]) {
        const p = await loadPopup({ preset: presets.connected(), grant: true });
        await addHost(p, host);
        assert.deepEqual(p.calls.permRequested, [{ origins: [`https://${host}/*`] }], host);
        assert.deepEqual(status(p), [`This reaches your machine or local network: ${host} is not a public address.`, "warn"], host);
        assert.equal(statusCard(p).title, "Warning: a local address", host);
        assert.deepEqual(chips(p), [host]);
    }
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    await addHost(p, "example.com");
    assert.doesNotMatch(p.doc.body.textContent, /reaches your machine or local network/);
    const refused = await loadPopup({ preset: presets.connected(), grant: false });
    await addHost(refused, "localhost");
    assert.deepEqual(status(refused), ["Not granted.", "err"], "nothing was added, so nothing is reached");
});

test("popup: the host list shows the granted hosts, hides the Sheets hosts, and says so when all sites are granted", async () => {
    const some = await loadPopup({ preset: presets.connected(), origins: [...SHEETS, "https://raw.githubusercontent.com/*", "http://example.com/*"] });
    assert.deepEqual(chips(some), ["raw.githubusercontent.com", "example.com"]);
    const all = await loadPopup({ preset: presets.connected(), origins: ["<all_urls>", "https://example.com/*"] });
    assert.equal(text(all, "hostList"), "Access to all sites is granted (browser Site access → “On all sites”), so every fetch is allowed.");
    assert.deepEqual(chips(all), []);
});

test("popup: a request that throws names the error and leaves the list alone", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: () => { throw new Error("needs a gesture"); } });
    await addHost(p, "example.com");
    assert.deepEqual(status(p), ["Couldn't request access: needs a gesture.", "err"]);
    assert.equal(el(p, "hostDomain").value, "example.com");
});

// --- appearance ---

test("popup: choosing a theme sets data-theme and saves only the theme at once", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    assert.equal(p.doc.documentElement.dataset.theme, "light", "auto with a light system");
    for (const [v, shown] of [["dark", "dark"], ["light", "light"], ["auto", "light"]]) {
        await click(p, radio(p, "theme", v));
        assert.equal(p.doc.documentElement.dataset.theme, shown, v);
        assert.equal(p.syncStore.theme, v, v);
    }
    assert.equal("apiKey" in p.syncStore, false, "the connection fields wait for Save");
    const d = await loadPopup({ preset: presets.connected(), sync: { theme: "dark" } });
    assert.equal(d.doc.documentElement.dataset.theme, "dark", "the stored theme applies on open");
});

test("popup: under auto a dark system draws the popup dark", async () => {
    const p = await loadPopup({ preset: presets.connected(), dark: true });
    assert.equal(chosen(p, "theme"), "auto");
    assert.equal(p.doc.documentElement.dataset.theme, "dark");
});

test("popup: under auto the popup follows the system changing while it is open, both ways", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.setSystemDark(true);
    assert.equal(p.doc.documentElement.dataset.theme, "dark");
    p.setSystemDark(false);
    assert.equal(p.doc.documentElement.dataset.theme, "light");
});

test("popup: a chosen light or dark theme stays whatever the system does", async () => {
    for (const theme of ["light", "dark"]) {
        const p = await loadPopup({ preset: presets.connected(), sync: { theme }, dark: theme === "light" });
        assert.equal(p.doc.documentElement.dataset.theme, theme, `${theme} on open, against the system`);
        for (const on of [true, false, true]) {
            p.setSystemDark(on);
            assert.equal(p.doc.documentElement.dataset.theme, theme, `${theme}, system dark: ${on}`);
        }
    }
});

test("popup: the debug panel, the HUD and its corner, and the HUD beside DevTools each save at once", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    for (const [name, v] of [["debugMode", "overlay"], ["agentHud", "quiet"], ["cardCorner", "top-left"]]) await click(p, radio(p, name, v));
    await click(p, hudSwitch(p));
    assert.deepEqual(p.syncStore, { chatUrl: CHAT_URL, model: "qwen3:14b", debugMode: "overlay", agentHud: "quiet", cardCorner: "top-left", agentHudInDevtools: true });
    await click(p, hudSwitch(p));
    assert.equal(p.syncStore.agentHudInDevtools, false);
});

test("popup: the appearance controls open showing what is stored, with the defaults for what is not", async () => {
    const d = await loadPopup({ preset: presets.connected() });
    assert.deepEqual(appearance(d), ["auto", "off", "progress", "bottom-right", false]);
    const s = await loadPopup({ preset: presets.connected(), sync: { theme: "dark", debugMode: "devtools", agentHud: "quiet", cardCorner: "top-right", agentHudInDevtools: true } });
    assert.deepEqual(appearance(s), ["dark", "devtools", "quiet", "top-right", true]);
});

// --- the gear and the pending dot ---

test("popup: with nothing configured the settings are open and the gear carries a pending dot", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    assert.equal(view(p), "settings");
    assert.equal(el(p, "openConfig").getAttribute("aria-expanded"), "true");
    assert.equal(el(p, "configPending").hidden, false);
});

test("popup: once configured the settings are closed behind the gear, which opens and closes them", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    const shows = () => [view(p), el(p, "openConfig").getAttribute("aria-expanded")];
    assert.deepEqual(shows(), ["main", "false"]);
    assert.equal(el(p, "configPending").hidden, true);
    await click(p, el(p, "openConfig"));
    assert.deepEqual(shows(), ["settings", "true"]);
    await click(p, el(p, "openConfig"));
    assert.deepEqual(shows(), ["main", "false"]);
    await click(p, el(p, "openConfig"));
    await click(p, el(p, "configBack"));
    assert.deepEqual(shows(), ["main", "false"], "Back returns too");
});

test("popup: the pending dot follows the URL field as you type, and typing does not open or close the settings", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    const typed = async (q, v) => { type(q, el(q, "chatUrl"), v); await q.flush(1); };
    await typed(p, "https://api.example.com/v1/chat/completions");
    assert.equal(el(p, "configPending").hidden, true);
    assert.equal(view(p), "settings");
    await typed(p, "");
    assert.equal(el(p, "configPending").hidden, false);
    const c = await loadPopup({ preset: presets.connected() });
    await typed(c, "");
    assert.equal(el(c, "configPending").hidden, false, "the dot is for the hidden settings");
    assert.equal(view(c), "main");
});

// --- the header: chat page and backup ---

test("popup: the chat button asks the worker to open the chat page, and the popup closes when it did", async () => {
    const preset = presets.connected();
    preset.answers.OPEN_CHAT_PAGE = () => ({ data: true });
    const p = await loadPopup({ preset });
    el(p, "openChat").click();
    await p.flush();
    assert.deepEqual(p.payloads("OPEN_CHAT_PAGE"), [{ address: "" }]);
    assert.equal(p.closed.value, true);

    const refused = presets.connected();
    refused.answers.OPEN_CHAT_PAGE = () => ({ data: false });
    const q = await loadPopup({ preset: refused });
    el(q, "openChat").click();
    await q.flush();
    assert.equal(q.closed.value, false, "the click can be repeated");
});

test("popup: Backup opens the chat page's backup settings", async () => {
    const preset = presets.connected();
    preset.answers.OPEN_CHAT_PAGE = () => ({ data: true });
    const p = await loadPopup({ preset });
    el(p, "openBackup").click();
    await p.flush();
    assert.deepEqual(p.payloads("OPEN_CHAT_PAGE"), [{ address: "settings/extension/backup" }]);
    assert.equal(p.closed.value, true);
});

// --- the self-approval confirmation's words ---

test("popup: the self-approval confirmation names reaching this machine and the local network, with what it gives in bold", async () => {
    const request = { origin: ORIGIN, domain: "site.example", kind: "selfApprove", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: true };
    const p = await loadPopup({ accessRequests: () => ({ requests: [request] }) });
    await click(p, p.doc.querySelector(".req-buttons button"));
    const what = el(p, "selfApproveDialog").querySelector("p.hint");
    assert.match(what.textContent, /reach addresses on your machine and local network, without asking you each time/);
    assert.deepEqual([...what.querySelectorAll("strong")].map((s) => s.textContent), ["run code", "click and type", "network access", "your logins", "your machine and local network", "without asking"]);
});

// --- "Open panel" rows ---

const WAITS = [{ tabId: 7, origin: "https://site.example", waiting: 2 }, { tabId: 9, origin: "https://other.example", waiting: 1 }];

test("popup: a tab whose closed side panel has something waiting is a row naming its origin with Open panel", async () => {
    const p = await loadPopup({ preset: presets.connected(), panelWaits: WAITS });
    assert.equal(el(p, "waiting").hidden, false);
    const rows = [...p.doc.querySelectorAll("#waitingList .wait-row")];
    assert.deepEqual(rows.map((r) => r.querySelector(".hint").textContent), [
        "window.ml is waiting for you in the side panel of https://site.example.",
        "window.ml is waiting for you in the side panel of https://other.example.",
    ]);
    assert.deepEqual(rows.map((r) => r.querySelector("button").textContent), ["Open panel", "Open panel"]);
    assert.equal(await tipOf(p, rows[0].querySelector("button")), "Open window.ml's side panel on that tab");
    assert.deepEqual(p.payloads("PANEL_WAITS"), [undefined]);
});

test("popup: panel rows come after the sites asking for access and before this tab's start asks", async () => {
    const req = { origin: "https://asker.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false, domain: "asker.example" };
    const p = await loadPopup({
        panelWaits: [WAITS[0]], accessRequests: () => ({ requests: [req] }),
        startAsks: () => ({ asks: [{ requestId: "q1", origin: "https://site.example", since: 1 }] }),
    });
    assert.deepEqual([...p.doc.querySelectorAll("#waitingList > div")].map((d) => d.className + ":" + d.querySelector("code").textContent),
        ["req-row:https://asker.example", "wait-row:https://site.example", "wait-row:https://site.example"]);
    assert.match(p.doc.querySelectorAll("#waitingList > .wait-row .hint")[0].textContent, /side panel/);
    assert.match(p.doc.querySelectorAll("#waitingList > .wait-row .hint")[1].textContent, /agent start/);
});

test("popup: Open panel opens that tab's side panel, brings the tab forward and closes the popup", async () => {
    const p = await loadPopup({ preset: presets.connected(), panelWaits: WAITS });
    p.doc.querySelectorAll("#waitingList button")[1].click();
    await p.flush();
    assert.deepEqual(p.calls.sidePanelOpened, [{ tabId: 9 }]);
    assert.deepEqual(p.calls.tabsUpdated, [{ id: 9, active: true }]);
    assert.equal(p.closed.value, true);
});

test("popup: Open panel that the browser refuses leaves the popup open and asks the worker again what waits", async () => {
    const p = await loadPopup({ preset: presets.connected(), panelWaits: WAITS, sidePanel: { open: async () => { throw new Error("no gesture"); } } });
    p.doc.querySelector("#waitingList button").click();
    await p.flush();
    assert.deepEqual(p.calls.tabsUpdated, []);
    assert.equal(p.closed.value, false);
    assert.equal(p.payloads("PANEL_WAITS").length, 2);
});

test("popup: a start ask's Show also tries to open the side panel of this tab, for a page that cannot show a card", async () => {
    const ask = { requestId: "q1", origin: "https://site.example", since: 1 };
    const p = await loadPopup({ startAsks: (pl) => (pl.show ? { asks: [ask], shown: true } : { asks: [ask] }) });
    p.doc.querySelector("#waitingList .wait-row button").click();
    await p.flush();
    assert.deepEqual(p.calls.sidePanelOpened, [{ tabId: 1 }]);
});

// --- a change made elsewhere ---

test("popup: a sync change made while it is open updates the fields shown, theme and summary included", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    p.changeSync({ model: "llama3.2:3b", apiKey: "sk-new", apiFormat: "ollama", defaultModelVision: "no", debugMode: "overlay" });
    await p.flush(1);
    assert.deepEqual([modelValue(p), el(p, "apiKey").value, chosen(p, "apiFormat"), chosen(p, "vision"), chosen(p, "debugMode")], ["llama3.2:3b", "sk-new", "ollama", "no", "overlay"]);
    p.changeSync({ theme: "dark" });
    await p.flush(1);
    assert.equal(chosen(p, "theme"), "dark");
    assert.equal(p.doc.documentElement.dataset.theme, "dark");
    p.changeSync({ chatUrl: "https://api.example.com/v1/chat/completions" });
    await p.flush(1);
    assert.equal(el(p, "chatUrl").value, "https://api.example.com/v1/chat/completions");
    assert.equal(summary(p), "Connection ✓ api.example.com");
    assert.equal(el(p, "configPending").hidden, true);
});

test("popup: a change in another storage area, or a removed key, changes nothing", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.changeSync({ model: "ignored:1b" }, "local");
    await p.flush(1);
    assert.equal(modelValue(p), "qwen3:14b");
    p.changeSync({ model: undefined });
    await p.flush(1);
    assert.equal(modelValue(p), "qwen3:14b", "a deleted key keeps what is shown");
});

test("popup: the HUD settings (agentHud, cardCorner, agentHudInDevtools) follow a change made elsewhere while the popup is open", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.changeSync({ agentHud: "quiet", cardCorner: "top-left", agentHudInDevtools: true });
    await p.flush(1);
    assert.deepEqual([chosen(p, "agentHud"), chosen(p, "cardCorner"), hudSwitch(p).checked], ["quiet", "top-left", true]);
});
