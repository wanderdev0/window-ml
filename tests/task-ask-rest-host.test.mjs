// task-ask-rest-host.test.mjs — which host draws the deck's "Deny the rest of step N's cell" button
// (src/sidebar/transcript/task-ask-deck.tsx): only one whose services say they carry `rest` to the worker
// (`answersRest?(session)` on SidebarServices). The chat page's host sends `approval.answer` with no rest field, so it
// must not offer a button whose press would be a plain Deny. The deck is rendered DIRECTLY here, with the host swapped.
import { test, before, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);
const { untilUnheld } = require_("./sidebar-helpers.js");

let h, render, TaskAskDeck, services, installServices, extensionServices, hostServices, doc, win, original;

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    // Preact + the component read these at render time, so install them BEFORE importing either.
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.ShadowRoot = dom.window.ShadowRoot;
    globalThis.NodeFilter = dom.window.NodeFilter;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    win = dom.window;
    // Load preact through require, NOT `import("preact")`: tsx compiles the .tsx component to CJS, so an
    // ESM import here would be a SECOND preact instance and its hooks would have no current component.
    ({ h, render } = require_("preact"));
    ({ TaskAskDeck } = await import("../src/sidebar/transcript/task-ask-deck.tsx"));
    ({ services, installServices } = await import("../src/sidebar/services.ts"));
    ({ extensionServices } = await import("../src/sidebar/services-ext.ts"));
    ({ hostServices } = await import("../src/chat/host-services.ts"));
    original = services();
});
after(() => { if (original) installServices(original); });

const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
/** An ask id: "a" and 24 hex digits. */
const aid = (n) => `a${String(n).padStart(24, "0")}`;
// seq 7, step 3 and localStep 2: the card answers under seq, and shows localStep.
const ask = (n) => ({
    id: aid(n), kind: "sh", facts: FACTS, state: "pending", raisedAt: Date.now() + n,
    task: { id: `t${n}`, step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 60_000 },
    expiresAt: Date.now() + 600_000,
});
// A SessionKey the chat host's parseSessionKey accepts: "<runtime>:<hash>".
const HASH = "laptop:aaaa0001";
// The deck keeps per-run state and a pressed ask stays decided (`decidedSteps`), so each test draws a run of its own.
let runs = 0;
const tick = () => new Promise((r) => setTimeout(r, 40));
const ev = (type, init) => new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
/** A pointer press: pointerdown, then a click with a pointer's detail (the deck's guard). */
const press = async (el) => { el.dispatchEvent(ev("pointerdown", { detail: 1 })); el.dispatchEvent(ev("click", { detail: 1 })); await tick(); };

/** Draws the deck under `host`, runs `body(card)`, and restores the previous host. */
async function withHost(host, body) {
    const hash = `laptop:bbbb${String(++runs).padStart(4, "0")}`;
    const before_ = services();
    installServices(host);
    const root = doc.getElementById("root");
    try {
        render(null, root);
        render(h(TaskAskDeck, { asks: [ask(runs)], hash, live: true }), root);
        await tick();
        const card = root.querySelector(".task-ask-deck .task-ask-card");
        assert.ok(card, "the deck drew no card");
        await untilUnheld(root);
        await body(card);
    } finally {
        render(null, root);
        installServices(before_);
    }
}
const fakeStore = () => { const sent = []; return { sent, store: { send: async (c) => { sent.push(c); return { ok: true, data: {} }; }, runtime: () => undefined, index: { value: new Map() } } }; };
const platform = { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };

// --- which host draws Deny the rest ---

test("a host that answers rest draws the button, and pressing it hands the host rest === true (may already pass)", async () => {
    const calls = [];
    const host = { ...extensionServices, answersRest: () => true, answerApproval: (...args) => { calls.push(args); } };
    await withHost(host, async (card) => {
        const rest = card.querySelector(".task-ask-rest");
        assert.ok(rest, "no .task-ask-rest button");
        await press(rest);
        assert.equal(calls.length, 1);
        assert.equal(calls[0][7], true, "the eighth argument of answerApproval is rest");
        assert.equal(calls[0][2], false, "a rest answer is a deny");
    });
});

test("the chat page's host draws Approve and Deny but no Deny-the-rest, and a Deny sends approval.answer with no rest key", async () => {
    const { sent, store } = fakeStore();
    const host = hostServices(store, platform);
    await withHost(host, async (card) => {
        assert.ok(card.querySelector(".appr-btn.yes"), "no Approve");
        assert.ok(card.querySelector(".appr-btn.no"), "no Deny");
        sameNodeLoose(card.querySelector(".task-ask-rest"), null, "the chat host cannot carry rest, so no button");
        await press(card.querySelector(".appr-btn.no"));
        const answers = sent.filter((c) => c.type === "approval.answer");
        assert.equal(answers.length, 1);
        assert.equal(answers[0].decision, "deny");
        assert.equal("rest" in answers[0], false, "no rest key on the wire");
    });
});

test("a host with no answersRest member draws no Deny-the-rest button", async () => {
    const host = { ...extensionServices, answerApproval() {} };
    delete host.answersRest;
    await withHost(host, async (card) => {
        assert.ok(card.querySelector(".appr-btn.no"), "Deny is still drawn");
        sameNodeLoose(card.querySelector(".task-ask-rest"), null);
    });
});

test("a host whose answersRest returns a truthy non-true value (1, \"true\") draws no Deny-the-rest button", async () => {
    for (const v of [1, "true"]) {
        const host = { ...extensionServices, answersRest: () => v, answerApproval() {} };
        await withHost(host, async (card) => {
            assert.ok(card.querySelector(".appr-btn.no"), `Deny is still drawn (answersRest → ${JSON.stringify(v)})`);
            sameNodeLoose(card.querySelector(".task-ask-rest"), null, `answersRest → ${JSON.stringify(v)} drew Deny-the-rest`);
        });
    }
});

test("the extension's own services report answersRest(hash) === true", () => {
    assert.equal(typeof extensionServices.answersRest, "function", "answersRest is not a member of extensionServices");
    assert.equal(extensionServices.answersRest(HASH), true);
});
