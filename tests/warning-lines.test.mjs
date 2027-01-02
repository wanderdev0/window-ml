// warning-lines.test.mjs — every warning line an approval says stands exactly once on each surface a person can answer from.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { chatPane } from "./chat-pane-helpers.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld, loadBackground } = require("./helpers.js");
const { agentStart, agentStep } = require("./sidebar-helpers.js");
const { focusMode } = await import("../src/sidebar/store.ts");
const { noAccessText, OPEN_TAB_VERB } = await import("../src/no-tab-words.ts");
const { navigateStated } = await import("../src/sidebar/transcript/call-statement.ts");

after(closeSidebarWorlds);

const SHEET = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd";

/** Each warning line and a waiting step that causes it. `panelOnly`: only a surface that can ask the browser for a host draws it. */
const LINES = [
    { line: /This runs as you/g, step: { tool: "fetch_url", arguments: { url: "https://a.example/me", credentials: true }, renderIn: { type: "action", verb: "fetch", target: "https://a.example/me", asYou: "a.example" } } },
    { line: /This reaches your machine or local network/g, step: { tool: "fetch_url", arguments: { url: "http://127.0.0.1:8080/x" }, renderIn: { type: "action", verb: "fetch", target: "http://127.0.0.1:8080/x" } } },
    { line: /These arguments leave this machine/g, step: { tool: "web_search", arguments: { q: "fares" }, renderIn: { type: "action", verb: "Run", kind: "server tool", target: "web_search", offMachine: "search-box" } } },
    { line: /grants this run access to/gi, step: { tool: "python_exec", arguments: { code: `df = ml.table("https://docs.google.com/spreadsheets/d/${SHEET}/edit")` } } },
    { line: /First-time access to/g, panelOnly: true, step: { tool: "fetch_url", arguments: { url: "https://b.example/doc" } } },
    { line: /wants to open a new tab at/g, step: { tool: "navigate", arguments: { url: "https://news.example/a" }, renderIn: { type: "action", verb: OPEN_TAB_VERB, target: "https://news.example/a" } } },
    { line: /This browser does not let window\.ml run on https:\/\/news\.example, so/g, step: { tool: "navigate", arguments: { url: "https://news.example/a" }, renderIn: { type: "action", verb: OPEN_TAB_VERB, target: "https://news.example/a", note: noAccessText("https://news.example") } } },
    { line: /Asking because the test says so\./g, step: { tool: "click", arguments: { selector: "#go" }, renderIn: { type: "action", verb: "Click", selector: "#go" }, askWhy: { line: "Asking because the test says so.", detail: "d", cause: "ask-policy" } } },
];

/** A surface of the panel: its page text and the text of what holds the answers. */
async function panel(step, { card, debugMode = "overlay" }) {
    const w = await loadSidebarWorld({ sync: { debugMode } });
    w.window.chrome.permissions = { ...w.window.chrome.permissions, contains: (_o, cb) => { cb?.(false); return Promise.resolve(false); } };
    if (card) await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("wrn", "do it"));
    await w.dispatch(agentStep("wrn", 1, { seq: 1, pending: true, awaitingApproval: true, ...step }));
    if (!card) w.shadow.querySelector(".row").click();
    await w.flush();
    await w.flush();
    const all = w.shadow.querySelector(card ? ".card-app" : ".astep.tool").textContent;
    const gate = w.shadow.querySelector(card ? ".card-app" : ".astep-approve").textContent;
    return { all, gate, done() {} };
}

/** A row of the chat page, which is also the phone app's. */
async function chat(step, { calm }) {
    focusMode.value = calm;
    if (calm) document.documentElement.setAttribute("data-calm", "");
    const p = await chatPane("c0ffee14", step);
    const all = p.root.textContent, gate = p.root.querySelector(".astep-approve").textContent;
    return { all, gate, done() { p.cleanup(); focusMode.value = false; document.documentElement.removeAttribute("data-calm"); } };
}

const SURFACES = [
    ["the corner card", (step) => panel(step, { card: true }), true],
    ["the transcript row in the sidebar", (step) => panel(step, { card: false }), true],
    ["the transcript row in DevTools", (step) => panel(step, { card: false, debugMode: "devtools" }), true],
    ["the chat page's row", (step) => chat(step, { calm: false }), false],
    ["the chat page's row in the calm view", (step) => chat(step, { calm: true }), false],
];

// --- every warning line, on every surface that can answer ---

test("each warning line stands exactly once on each surface a person can answer from", async () => {
    assert.ok(LINES.length > 0 && SURFACES.length > 0);
    const wrong = [];
    for (const [surface, draw, canGrant] of SURFACES) {
        let drawn = 0;
        for (const { line, step, panelOnly } of LINES) {
            const want = panelOnly && !canGrant ? 0 : 1;
            const s = await draw(step);
            const all = (s.all.match(line) || []).length, gate = (s.gate.match(line) || []).length;
            s.done();
            drawn += gate;
            if (all !== want || gate !== want) wrong.push(`${surface}: ${line.source}: ${all} on the step, ${gate} by the answers, want ${want}`);
        }
        assert.ok(drawn > 0, `${surface} drew no warning line at all`);
    }
    assert.deepEqual(wrong, []);
});

// --- an approval from the chat page or the phone grants no site ---

test("approving a fetch on the chat page asks the browser for no site, and the fetch the browser then refuses says why", async () => {
    const asked = [], before = globalThis.chrome;
    const permissions = { contains: async () => false, request: async (p) => { asked.push(p); return true; } };
    globalThis.chrome = { ...before, permissions };
    window.chrome = globalThis.chrome;
    const url = "https://b.example/doc";
    try {
        for (const calm of [false, true]) {
            focusMode.value = calm;
            const p = await chatPane("c0ffee15", { tool: "fetch_url", arguments: { url }, renderIn: { type: "action", verb: "fetch", target: url } });
            await p.press(".astep-approve .appr-btn.yes");
            assert.equal(p.answers().length, 1, "the approval was sent");
            assert.doesNotMatch(JSON.stringify(p.answers()[0]), /b\.example/, "and names no site to grant");
            p.cleanup();
        }
    } finally {
        focusMode.value = false;
        if (before === undefined) { delete globalThis.chrome; delete window.chrome; } else globalThis.chrome = window.chrome = before;
    }
    assert.deepEqual(asked, [], "the browser was asked for no site");

    const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai" }, onFetch: () => { throw new TypeError("Failed to fetch"); } });
    const page = "https://b.example/";
    const r = await bg.send({ type: "FETCH_URL", payload: { url } }, { tab: { id: 9, url: page }, url: page });
    assert.match(r.error, /^Could not fetch "https:\/\/b\.example\/doc" \(Failed to fetch\)\..*the extension lacking host access \(grant "On all sites"\)/);
});

// --- what a navigate's card says beside its address: the worker's fixed texts only ---

test("a navigate's verb and note are the worker's fixed texts for the call's own address, and any other is left out", () => {
    const args = { url: "https://news.example/a" }, say = (verb, note) => navigateStated(args, { type: "action", verb, note });
    assert.deepEqual(say(OPEN_TAB_VERB, noAccessText("https://news.example")), { verb: OPEN_TAB_VERB, note: noAccessText("https://news.example") });
    assert.deepEqual(say(OPEN_TAB_VERB, noAccessText("https://other.example")), { verb: OPEN_TAB_VERB });
    assert.deepEqual(say("stay on", "nothing leaves this page"), { verb: "go to" });
    assert.deepEqual(navigateStated({ url: "/a" }, { type: "action", verb: "go to", note: "x" }), { verb: "go to" });
    assert.deepEqual(navigateStated(args, undefined), { verb: "go to" });
});
