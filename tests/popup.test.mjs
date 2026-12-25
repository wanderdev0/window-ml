// popup.test.mjs — what the toolbar popup shows and sends today, area by area: connection, VRAM, stop all, permissions,
// appearance, the gear, the "Open panel" rows, a change made elsewhere and the clicks in "This site". (What "This site" and
// "Waiting for you" draw is in popup-whitelist.test.js.) It pins the CURRENT behaviour so a rebuild of the popup is checked against what it replaces.
//
// The popup bundle runs in jsdom over the real popup.html with the scriptable mock `chrome` of helpers-popup-fixture.mjs.
// A test titled `KNOWN BUG, the redesign flips this` pins behaviour nobody wants: it asserts what the popup does, not what it
// should do, and its `NOTE:` line says why.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { CHAT_URL, loadPopup, loadedModel, loadedModel2, ollamaWorld, presets } from "./helpers-popup-fixture.mjs";

const SHEETS = ["https://docs.google.com/*", "https://accounts.google.com/*", "https://*.googleusercontent.com/*"];
/** The element with this id. */
const el = (p, id) => p.doc.getElementById(id);
/** The text of the element with this id. */
const text = (p, id) => el(p, id).textContent;
/** The status line under Save / Save & Test: its text and its class (`ok`, `err`, `busy`). */
const status = (p) => [text(p, "status"), el(p, "status").className];
/** Wait long enough for the popup's fixed-delay work (the 500 ms VRAM poll runs at 5 ms with `fastTimers`). */
const settle = (p) => p.flush(12);

// --- load: what the popup asks the worker for ---

test("popup: opening it asks the worker for the model list, the loaded models, this site, its waits, and nothing else", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    const types = [...new Set(p.sent.map((m) => m.type))].sort();
    assert.deepEqual(types, ["ACCESS_REQUESTS", "LIST_MODELS", "OLLAMA_PS", "PANEL_WAITS", "SITE_ACCESS", "START_ASKS"]);
    assert.deepEqual(p.payloads("LIST_MODELS"), [{ chatUrl: CHAT_URL, apiKey: "", kinds: true }]);
});

// --- this site ---

const ORIGIN = "https://site.example";

/** A SITE_ACCESS answer whose decision is `before`, then `after()` once that returns one: what an edit or an answer changed. */
const siteAnswers = (before, after) => (pl) => ({ data: { lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, origin: pl.origin, decision: after(pl) ?? before } });

/** Open the popup over a site at `before`, click the button with this id, and return the popup; an edit moves it to `then`. */
const clickSite = async (before, id, then) => {
    let edited = false;
    const p = await loadPopup({ answers: { SITE_ACCESS: siteAnswers(before, (pl) => { edited ||= !!pl.edit; return edited ? then : null; }) } });
    assert.equal(el(p, id).hidden, false, `${id} is offered for ${before}`);
    el(p, id).click();
    await p.flush();
    return p;
};

/** The SITE_ACCESS payloads that carry an edit. */
const siteEdits = (p) => p.payloads("SITE_ACCESS").filter((pl) => pl.edit);

test("popup: Allow this session allows this site until the browser restarts, and the line says so", async () => {
    const p = await clickSite("unknown", "siteAllowSession", "session");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "allow", origin: ORIGIN, scope: "session" } }]);
    assert.equal(text(p, "siteState"), "is allowed to use window.ml until the browser restarts.");
});

test("popup: Always allow allows this site for good, and the line says so", async () => {
    const p = await clickSite("unknown", "siteAllowAlways", "always");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "allow", origin: ORIGIN, scope: "always" } }]);
    assert.equal(text(p, "siteState"), "is allowed to use window.ml.");
});

test("popup: Deny refuses this site, and the line says so", async () => {
    const p = await clickSite("unknown", "siteDeny", "denied");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "deny", origin: ORIGIN } }]);
    assert.equal(text(p, "siteState"), "is denied: its calls are refused.");
});

test("popup: Revoke on an allowed site takes the grant away", async () => {
    const p = await clickSite("always", "siteRevoke", "unknown");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "revoke", origin: ORIGIN } }]);
    assert.equal(el(p, "siteRevoke").hidden, true);
});

test("popup: on a denied site the same button reads Stop denying and lifts the denial", async () => {
    const before = await loadPopup({ site: { decision: "denied" } });
    assert.equal(text(before, "siteRevoke"), "Stop denying");
    const p = await clickSite("denied", "siteRevoke", "unknown");
    assert.deepEqual(siteEdits(p), [{ origin: ORIGIN, edit: { op: "undeny", origin: ORIGIN } }]);
    assert.equal(text(p, "siteState"), "is not allowed to use window.ml. Its calls are refused.");
});

test("popup: answering a site's request for access redraws This site with what the answer changed", async () => {
    let answered = false;
    const request = { origin: ORIGIN, domain: "site.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({
        accessRequests: (pl) => { answered ||= !!pl.decision; return { requests: answered ? [] : [request] }; },
        answers: { SITE_ACCESS: siteAnswers("unknown", () => (answered ? "session" : null)) },
    });
    assert.equal(text(p, "siteState"), "is not allowed to use window.ml. Its calls are refused.");
    [...p.doc.querySelectorAll(".req-buttons button")].find((b) => b.textContent === "Allow this session").click();
    await p.flush();
    assert.deepEqual(p.payloads("SITE_ACCESS"), [{ origin: ORIGIN }, { origin: ORIGIN }], "read again after the answer");
    assert.equal(text(p, "siteState"), "is allowed to use window.ml until the browser restarts.");
});

test("popup: This site is about the active tab of the current window", async () => {
    const p = await loadPopup();
    assert.deepEqual(p.calls.tabsQueried, [{ active: true, currentWindow: true }]);
});

// --- connection: the summary, Save, Save & Test, the model list ---

test("popup: the connection summary is a call to action with no URL, and a green host once one is set", async () => {
    const f = await loadPopup({ preset: presets.fresh() });
    assert.equal(text(f, "connStatus"), "① Set up your connection");
    assert.equal(f.doc.querySelector("#connStatus .todo").textContent, "① Set up your connection");
    assert.equal(el(f, "conn").open, true, "the block is open while unconfigured");

    const c = await loadPopup({ preset: presets.connected() });
    assert.equal(text(c, "connStatus"), "Connection ✓ localhost:3000");
    assert.equal(c.doc.querySelector("#connStatus .ok").textContent, "✓ localhost:3000");
    assert.equal(el(c, "conn").open, false, "collapsed once a URL is set");
    assert.equal(el(c, "chatUrl").value, CHAT_URL);
    assert.equal(el(c, "model").value, "qwen3:14b");
});

test("popup: typing a URL updates the summary as you type; a string that is no URL is shown as typed; clearing it goes back to the call to action", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    const type = (v) => { el(p, "chatUrl").value = v; el(p, "chatUrl").dispatchEvent(new p.win.Event("input")); };
    type("https://api.example.com:8443/v1/chat/completions");
    assert.equal(text(p, "connStatus"), "Connection ✓ api.example.com:8443");
    type("not a url");
    assert.equal(text(p, "connStatus"), "Connection ✓ not a url");
    type("   ");
    assert.equal(text(p, "connStatus"), "① Set up your connection");
});

test("popup: Save writes the form's seven fields, trimmed, to sync storage and says Saved.", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    const set = { chatUrl: "  https://api.example.com/v1/chat/completions ", apiKey: " sk-test ", model: " llama3.2:3b ", apiFormat: "ollama", defaultModelVision: "yes", theme: "dark", debugMode: "devtools" };
    for (const [k, v] of Object.entries(set)) el(p, k).value = v;
    el(p, "save").click();
    await p.flush();
    assert.deepEqual(p.syncStore, { chatUrl: "https://api.example.com/v1/chat/completions", apiKey: "sk-test", model: "llama3.2:3b", apiFormat: "ollama", defaultModelVision: "yes", theme: "dark", debugMode: "devtools" });
    assert.deepEqual(status(p), ["Saved.", "ok"]);
});

test("popup: Save & Test saves, shows the busy line while the test runs, then the OK line with the reply", async () => {
    const preset = presets.connected();
    preset.answers.FETCH_LLM = () => ({ data: "OK", delay: 60 });
    const p = await loadPopup({ preset });
    el(p, "model").value = "llama3.2:3b";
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
    assert.deepEqual(status(p), ["Test failed: HTTP 401 from the server", "err"]);

    const l = presets.connected();
    l.answers.FETCH_LLM = () => ({ lastError: "Extension context invalidated." });
    const q = await loadPopup({ preset: l });
    el(q, "test").click();
    await q.flush();
    assert.deepEqual(status(q), ["Test failed: Extension context invalidated.", "err"]);
});

test("popup: the model list fills the datalist without embedding models, and an empty Model field takes the first", async () => {
    const p = await loadPopup({ preset: presets.connected(), sync: { model: "" } });
    assert.deepEqual([...p.doc.querySelectorAll("#modelList option")].map((o) => o.value), ["qwen3:14b", "llama3.2:3b"]);
    assert.equal(el(p, "model").value, "qwen3:14b");
    assert.deepEqual(status(p), ["2 model(s) loaded — pick one in the Model field.", "ok"]);

    const kept = await loadPopup({ preset: presets.connected(), sync: { model: "my-own:1b" } });
    assert.equal(el(kept, "model").value, "my-own:1b", "a chosen model is never replaced");
});

test("popup: a model the server could not interrogate stays in the list", async () => {
    const preset = presets.connected();
    preset.answers.LIST_MODELS = () => ({ data: ["mystery:7b", "nomic-embed-text"], kinds: { "nomic-embed-text": ["embedding"] } });
    const p = await loadPopup({ preset });
    assert.deepEqual([...p.doc.querySelectorAll("#modelList option")].map((o) => o.value), ["mystery:7b"]);
});

test("popup: a failed model load says why, and leaves the list and the field alone", async () => {
    const preset = presets.connected();
    preset.answers.LIST_MODELS = () => ({ error: "connection refused" });
    const p = await loadPopup({ preset, sync: { model: "" } });
    assert.deepEqual(status(p), ["Failed to load models: connection refused", "err"]);
    assert.equal(p.doc.querySelectorAll("#modelList option").length, 0);
    assert.equal(el(p, "model").value, "");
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

test("popup: a list with no chat model says 0 model(s) loaded", async () => {
    assert.deepEqual(status(await loadNoModels()), ["0 model(s) loaded — pick one in the Model field.", "ok"]);
});

test('popup: KNOWN BUG, the redesign flips this: a model list with no chat model puts the text "undefined" in an empty Model field', async () => {
    const p = await loadNoModels();
    // NOTE: models[0] of an empty list is assigned unchecked, so the field reads "undefined" (popup.ts:121).
    assert.equal(el(p, "model").value, "undefined");
});

// --- VRAM ---

test("popup: the VRAM readout for nothing loaded, one model and two models, in exact binary units", async () => {
    const none = await loadPopup({ preset: presets.connected({ loaded: [] }) });
    assert.equal(el(none, "vramSection").style.display, "block");
    assert.equal(text(none, "vram"), "Nothing loaded.");

    const one = await loadPopup({ preset: presets.connected() });
    assert.equal(text(one, "vram"), "11.00 GiB in use\n• qwen3:14b (8K ctx) — 11.00 GiB");

    const two = await loadPopup({ preset: presets.connected({ loaded: [loadedModel(), loadedModel2()] }) });
    assert.equal(text(two, "vram"), "14.50 GiB in use\n• qwen3:14b (8K ctx) — 11.00 GiB\n• llama3.2:3b (4K ctx) — 3.50 GiB");

    const bare = await loadPopup({ preset: presets.connected({ loaded: [loadedModel({ contextLength: null, vramBytes: null })] }) });
    assert.equal(text(bare, "vram"), "0 B in use\n• qwen3:14b — —", "no context and no bytes: nothing invented");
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
    assert.match(text(p, "vram"), /qwen3:14b/);
    el(p, "unload").click();
    await settle(p);
    assert.deepEqual(p.payloads("OLLAMA_UNLOAD"), [{}]);
    assert.deepEqual(status(p), ["Unloaded: qwen3:14b", "ok"]);
    // The load read, the read right after the unload (stale), one poll (stale), one poll (gone).
    assert.equal(p.payloads("OLLAMA_PS").length, 4);
    assert.deepEqual(p.timers.filter((t) => t === 500), [500, 500]);
    assert.equal(text(p, "vram"), "Nothing loaded.");
});

test("popup: Free VRAM gives up after four polls when the server keeps listing the model", async () => {
    const p = await loadPopup({ preset: presets.connected({ staleReads: 99 }), fastTimers: true });
    el(p, "unload").click();
    await settle(p);
    assert.equal(p.payloads("OLLAMA_PS").length, 1 + 1 + 4);
    assert.deepEqual(p.timers.filter((t) => t === 500), [500, 500, 500, 500]);
    assert.match(text(p, "vram"), /qwen3:14b/, "the readout shows what the server last said");
});

test("popup: Free VRAM with nothing loaded says so and does not poll", async () => {
    const p = await loadPopup({ preset: presets.connected({ loaded: [] }), fastTimers: true });
    el(p, "unload").click();
    await settle(p);
    assert.deepEqual(status(p), ["Nothing was loaded.", "ok"]);
    assert.equal(p.payloads("OLLAMA_PS").length, 2);
});

test("popup: KNOWN BUG, the redesign flips this: Free VRAM saves the whole form first, so an unsaved edit is saved", async () => {
    const p = await loadPopup({ preset: presets.connected({ loaded: [] }), fastTimers: true });
    el(p, "model").value = "llama3.2:3b";
    el(p, "unload").click();
    await settle(p);
    // NOTE: Free VRAM writes the whole form to storage before unloading, so an unsaved edit is saved by it (popup.ts:158).
    assert.equal(p.syncStore.model, "llama3.2:3b");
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
    assert.equal(text(p, "vram"), "11.00 GiB in use\n• qwen3:14b (8K ctx) — 11.00 GiB");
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
        assert.equal(text(p, "vram"), "Nothing loaded.", JSON.stringify(failure));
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

test('popup: KNOWN BUG, the redesign flips this: Stop all shows the green "No agent runs were active." when the worker answers with an error', async () => {
    const preset = presets.connected();
    preset.answers.CANCEL_ALL_RUNS = () => ({ error: "cancel failed" });
    const p = await loadPopup({ preset });
    el(p, "stopAllRuns").click();
    await p.flush();
    // NOTE: only lastError is checked, so a worker error is shown as a green "No agent runs were active." (popup.ts:187).
    assert.deepEqual(status(p), ["No agent runs were active.", "ok"]);
});

// --- permissions: Google Sheets ---

test("popup: Google Sheets access is offered while the three hosts are not all granted", async () => {
    const p = await loadPopup({ preset: presets.connected(), origins: [SHEETS[0]] });
    assert.equal(text(p, "sheetsAccess"), "Enable");
    assert.equal(el(p, "sheetsAccess").disabled, false);
    assert.equal(text(p, "permsStatus"), "Permissions Google Sheets access off");
    assert.equal(el(p, "perms").open, true);
    assert.match(text(p, "sheetsHint"), /^Lets python_exec load a Google Sheet/);
});

test("popup: with all three hosts granted Google Sheets reads Enabled, green, and the block is collapsed", async () => {
    const p = await loadPopup({ preset: presets.connected(), origins: SHEETS });
    assert.equal(text(p, "sheetsAccess"), "Enabled ✓");
    assert.equal(el(p, "sheetsAccess").disabled, true);
    assert.equal(text(p, "permsStatus"), "Permissions ✓ Google Sheets");
    assert.equal(el(p, "perms").open, false);
    assert.equal(text(p, "sheetsHint"), "Google Sheets access granted.");
    sameNode(el(p, "hostList").querySelector(".perm-chip"), null, "the Sheets hosts are not in the host list");
});

test("popup: Enable requests the three Sheets hosts, and a grant flips the row; a refusal says where to allow it", async () => {
    const yes = await loadPopup({ preset: presets.connected(), grant: true });
    el(yes, "sheetsAccess").click();
    await yes.flush();
    assert.deepEqual(yes.calls.permRequested, [{ origins: SHEETS }]);
    assert.equal(text(yes, "sheetsAccess"), "Enabled ✓");
    assert.equal(text(yes, "permsStatus"), "Permissions ✓ Google Sheets");
    assert.deepEqual(status(yes), ["Google Sheets access granted.", "ok"]);

    const no = await loadPopup({ preset: presets.connected(), grant: false });
    el(no, "sheetsAccess").click();
    await no.flush();
    assert.equal(text(no, "sheetsAccess"), "Enable");
    assert.deepEqual(status(no), ["Access not granted — you can also allow it via the browser's Extensions manager (Site access → On all sites).", "err"]);

    const boom = await loadPopup({ preset: presets.connected(), grant: () => { throw new Error("no gesture"); } });
    el(boom, "sheetsAccess").click();
    await boom.flush();
    assert.deepEqual(status(boom), ["Couldn't request access: no gesture. Allow it manually: Extensions manager → this extension → Site access → On all sites.", "err"]);
});

// --- permissions: incognito ---

test("popup: the incognito hint says what is on, and Open settings opens the extension's details page and closes the popup", async () => {
    const off = await loadPopup({ preset: presets.connected(), incognito: false });
    assert.equal(text(off, "incognitoAccess"), "Open settings");
    assert.equal(el(off, "incognitoAccess").disabled, false);
    assert.match(text(off, "incognitoHint"), /^Lets a rendered:true fetch load a page's JS PRIVATELY .* flip “Allow in Incognito”\.$/);
    el(off, "incognitoAccess").click();
    await off.flush();
    assert.deepEqual(off.calls.tabsCreated, [{ url: "chrome://extensions/?id=test" }]);
    assert.equal(off.closed.value, true);

    const on = await loadPopup({ preset: presets.connected(), incognito: true });
    assert.equal(text(on, "incognitoAccess"), "Enabled ✓");
    assert.equal(el(on, "incognitoAccess").disabled, true);
    assert.equal(text(on, "incognitoHint"), "Incognito access on — a private (no-session) rendered fetch works.");
});

test("popup: Open settings that cannot open a tab says so with the address to open by hand, and stays open", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.win.chrome.tabs.create = async () => { throw new Error("blocked"); };
    el(p, "incognitoAccess").click();
    await p.flush();
    assert.deepEqual(status(p), ["Couldn't open the extensions page (blocked). Open chrome://extensions/?id=test manually and turn on “Allow in Incognito”.", "err"]);
    assert.equal(p.closed.value, false);
});

test("popup: a browser with no incognito API loses the row, and one that throws too", async () => {
    for (const incognito of ["missing", "throws"]) {
        const p = await loadPopup({ preset: presets.connected(), incognito });
        sameNode(el(p, "incognitoSection"), null, incognito);
    }
});

// --- permissions: the agent's fetch hosts ---

const chips = (p) => [...p.doc.querySelectorAll("#hostList .perm-chip .perm-host")].map((c) => c.textContent);

test("popup: with no hosts granted the list says the agent asks the first time", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    assert.equal(text(p, "hostList"), "No sites granted yet — the agent asks the first time it fetches each new one.");
});

test("popup: Add requests the typed host as an https pattern, lists it on a grant and clears the box; the chip's x revokes it", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    el(p, "hostDomain").value = "  HTTPS://Example.com/some/path?x=1 ";
    el(p, "hostAdd").click();
    await p.flush();
    assert.deepEqual(p.calls.permRequested, [{ origins: ["https://example.com/*"] }]);
    assert.deepEqual(status(p), ["Granted example.com.", "ok"]);
    assert.equal(el(p, "hostDomain").value, "");
    assert.deepEqual(chips(p), ["example.com"]);
    const x = p.doc.querySelector("#hostList .perm-x");
    assert.equal(x.title, "Revoke example.com");
    x.click();
    await p.flush();
    assert.deepEqual(p.calls.permRemoved, [{ origins: ["https://example.com/*"] }]);
    assert.deepEqual(chips(p), []);
    assert.match(text(p, "hostList"), /^No sites granted yet/);
});

test("popup: Enter in the host box adds it, a bare host with a port is cut to the hostname, and a refusal keeps the text", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: false });
    el(p, "hostDomain").value = "example.com:8443";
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
    for (const bad of ["", "exa mple.com", "-a.example.com"]) {
        el(p, "hostDomain").value = bad;
        el(p, "hostAdd").click();
        await p.flush(1);
        assert.deepEqual(status(p), ["Enter a valid hostname, e.g. raw.githubusercontent.com", "err"], JSON.stringify(bad));
    }
    assert.deepEqual(p.calls.permRequested, []);
});

test("popup: KNOWN BUG, the redesign flips this: the fetch-host list refuses a dotless host such as localhost, though the browser would grant it", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    for (const host of ["localhost", "nodots"]) {
        el(p, "hostDomain").value = host;
        el(p, "hostAdd").click();
        await p.flush(1);
        assert.deepEqual(status(p), ["Enter a valid hostname, e.g. raw.githubusercontent.com", "err"], host);
    }
    // NOTE: the hostname pattern demands a dot (popup.ts:327), so nothing is even requested.
    assert.deepEqual(p.calls.permRequested, []);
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
    el(p, "hostDomain").value = "example.com";
    el(p, "hostAdd").click();
    await p.flush();
    assert.deepEqual(status(p), ["Couldn't request access: needs a gesture.", "err"]);
    assert.equal(el(p, "hostDomain").value, "example.com");
});

// --- appearance ---

test("popup: choosing a theme sets data-theme and saves only the theme at once", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    assert.equal(p.doc.documentElement.dataset.theme, "light", "auto with a light system");
    for (const [v, shown] of [["dark", "dark"], ["light", "light"], ["auto", "light"]]) {
        el(p, "theme").value = v;
        el(p, "theme").dispatchEvent(new p.win.Event("change"));
        await p.flush(1);
        assert.equal(p.doc.documentElement.dataset.theme, shown, v);
        assert.equal(p.syncStore.theme, v, v);
    }
    assert.equal("apiKey" in p.syncStore, false, "the connection fields wait for Save");
    const d = await loadPopup({ preset: presets.connected(), sync: { theme: "dark" } });
    assert.equal(d.doc.documentElement.dataset.theme, "dark", "the stored theme applies on open");
});

test("popup: under auto a dark system draws the popup dark", async () => {
    const p = await loadPopup({ preset: presets.connected(), dark: true });
    assert.equal(el(p, "theme").value, "auto");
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
    const change = async (id, set) => { set(el(p, id)); el(p, id).dispatchEvent(new p.win.Event("change")); await p.flush(1); };
    await change("debugMode", (e) => { e.value = "overlay"; });
    await change("agentHud", (e) => { e.value = "quiet"; });
    await change("cardCorner", (e) => { e.value = "top-left"; });
    await change("agentHudInDevtools", (e) => { e.checked = true; });
    assert.deepEqual(p.syncStore, { chatUrl: CHAT_URL, model: "qwen3:14b", debugMode: "overlay", agentHud: "quiet", cardCorner: "top-left", agentHudInDevtools: true });
    await change("agentHudInDevtools", (e) => { e.checked = false; });
    assert.equal(p.syncStore.agentHudInDevtools, false);
});

test("popup: the appearance controls open showing what is stored, with the defaults for what is not", async () => {
    const d = await loadPopup({ preset: presets.connected() });
    assert.deepEqual([el(d, "theme").value, el(d, "debugMode").value, el(d, "agentHud").value, el(d, "cardCorner").value, el(d, "agentHudInDevtools").checked], ["auto", "off", "progress", "bottom-right", false]);
    const s = await loadPopup({ preset: presets.connected(), sync: { theme: "dark", debugMode: "devtools", agentHud: "quiet", cardCorner: "top-right", agentHudInDevtools: true } });
    assert.deepEqual([el(s, "theme").value, el(s, "debugMode").value, el(s, "agentHud").value, el(s, "cardCorner").value, el(s, "agentHudInDevtools").checked], ["dark", "devtools", "quiet", "top-right", true]);
});

// --- the gear and the pending dot ---

test("popup: with nothing configured the settings are open and the gear carries a pending dot", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    assert.equal(el(p, "config").hidden, false);
    assert.equal(el(p, "openConfig").getAttribute("aria-expanded"), "true");
    assert.equal(el(p, "configPending").hidden, false);
});

test("popup: once configured the settings are closed behind the gear, which opens and closes them", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    assert.equal(el(p, "config").hidden, true);
    assert.equal(el(p, "openConfig").getAttribute("aria-expanded"), "false");
    assert.equal(el(p, "configPending").hidden, true);
    el(p, "openConfig").click();
    assert.equal(el(p, "config").hidden, false);
    assert.equal(el(p, "openConfig").getAttribute("aria-expanded"), "true");
    el(p, "openConfig").click();
    assert.equal(el(p, "config").hidden, true);
    assert.equal(el(p, "openConfig").getAttribute("aria-expanded"), "false");
});

test("popup: the pending dot follows the URL field as you type, and typing does not open or close the settings", async () => {
    const p = await loadPopup({ preset: presets.fresh() });
    const type = (v) => { el(p, "chatUrl").value = v; el(p, "chatUrl").dispatchEvent(new p.win.Event("input")); };
    type("https://api.example.com/v1/chat/completions");
    assert.equal(el(p, "configPending").hidden, true);
    assert.equal(el(p, "config").hidden, false);
    type("");
    assert.equal(el(p, "configPending").hidden, false);
    const c = await loadPopup({ preset: presets.connected() });
    el(c, "chatUrl").value = "";
    el(c, "chatUrl").dispatchEvent(new c.win.Event("input"));
    assert.equal(el(c, "configPending").hidden, false, "the dot is for the hidden settings");
    assert.equal(el(c, "config").hidden, true);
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

test("popup: the self-approval confirmation names reaching this machine and the local network", async () => {
    const p = await loadPopup();
    assert.match(el(p, "selfApproveDialog").querySelector("p.hint").textContent, /reach addresses on your machine and local network, without asking you each time/);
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
    assert.equal(rows[0].querySelector("button").title, "Open window.ml's side panel on that tab");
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
    for (const [k, v] of [["model", "llama3.2:3b"], ["apiKey", "sk-new"], ["apiFormat", "ollama"], ["defaultModelVision", "no"], ["debugMode", "overlay"]]) assert.equal(el(p, k).value, v, k);
    p.changeSync({ theme: "dark" });
    assert.equal(el(p, "theme").value, "dark");
    assert.equal(p.doc.documentElement.dataset.theme, "dark");
    p.changeSync({ chatUrl: "https://api.example.com/v1/chat/completions" });
    assert.equal(el(p, "chatUrl").value, "https://api.example.com/v1/chat/completions");
    assert.equal(text(p, "connStatus"), "Connection ✓ api.example.com");
    assert.equal(el(p, "configPending").hidden, true);
});

test("popup: a change in another storage area, or a removed key, changes nothing", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.changeSync({ model: "ignored:1b" }, "local");
    assert.equal(el(p, "model").value, "qwen3:14b");
    p.changeSync({ model: undefined });
    assert.equal(el(p, "model").value, "qwen3:14b", "a deleted key keeps what is shown");
});

test("popup: KNOWN BUG, the redesign flips this: the HUD settings (agentHud, cardCorner, agentHudInDevtools) are not refreshed by a change made elsewhere while the popup is open", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.changeSync({ agentHud: "quiet", cardCorner: "top-left", agentHudInDevtools: true });
    // NOTE: only the FIELDS list is mirrored, so the HUD controls keep their old values until the popup reopens (popup.ts:17, :130).
    assert.deepEqual([el(p, "agentHud").value, el(p, "cardCorner").value, el(p, "agentHudInDevtools").checked], ["progress", "bottom-right", false]);
});
