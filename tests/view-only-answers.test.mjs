// view-only-answers.test.mjs — a device that holds no `approve` grant on a runtime draws no answers on its sessions'
// approval cards and sends none: the step's gate, a nested ask, the detached tasks' deck, on the chat page's host
// (`answersApprovals`, src/chat/host-services.ts). Presentation only: the runtime refuses such an answer itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { sameNode, sameNodeLoose } from "./same-node.mjs";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });   // the answer hold reads ShadowRoot at a press
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { agentStart, agentStep, untilUnheld } = require("./sidebar-helpers.js");

const { ChatStore } = await import("../src/chat/chat-store.ts");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { decidedSteps, stepKey, askKey } = await import("../src/sidebar/ui-kit.tsx");
const { REVEALS_CAUSE } = await import("../src/shell/sh-call.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { extensionServices } = await import("../src/sidebar/services-ext.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { SessionPane } = await import("../src/chat/chat-app.tsx");
const { TaskAskDeck } = await import("../src/sidebar/transcript/task-ask-deck.tsx");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

const ticks = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
/** The runtime's name is outside text: the override character must be drawn as a mark, never as itself. */
const NAME = "Lab \u202Ebox";
const LINE = /^This device may watch sessions on Lab .*box, not answer their calls\.$/;
const grants = (...scopes) => scopes.map((scope) => ({ scope }));
const platform = { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };

const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
const ASK_ID = "a000000000000000000000001";

/** Each drawing is a run of its own: an answered or shown gate is remembered by run. */
let runs = 0;
function world({ scopes = ["view"], online = true, status = "waiting", pending = {}, list, also } = {}) {
    const hash = `beef${String(++runs).padStart(4, "0")}`, id = { runtime: "lab", hash }, key = `lab:${hash}`;
    const step = agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "exec", arguments: { js: "location.href" }, ...pending });
    const host = new FakeHost({
        runtimes: [{ id: "lab", name: NAME, kind: "browser", online, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true }, grants: list ?? grants(...scopes) }],
        sessions: [{ summary: { id, kind: "agent", status, task: "look", createdTs: 1000, lastTs: 1000, pendingApprovals: 1, saved: true }, events: [agentStart(hash, "look"), step] }],
    });
    const store = new ChatStore(host);
    installServices({ ...hostServices(store, platform), ...also });
    return { hash, key, host, store };
}

/** The chat page's session pane over {@link world}. */
async function pane(opts) {
    sessionMap.clear();
    const w = world(opts);
    w.store.start();
    w.store.open(w.key);
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store: w.store, sessionKey: w.key, narrow: false }), root);
    await ticks();
    return { ...w, root, done: () => { render(null, root); root.remove(); w.store.dispose(); } };
}

/** The deck of detached tasks' waiting asks, drawn directly over the chat page's host. */
async function deck(opts) {
    const w = world(opts);
    w.store.start();
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const asks = [{ id: ASK_ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: Date.now(), task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 60_000 }, expiresAt: Date.now() + 600_000 }];
    render(h(TaskAskDeck, { asks, hash: w.key, live: true }), root);
    await ticks();
    return { ...w, root, done: () => { render(null, root); root.remove(); w.store.dispose(); } };
}

const gate = (root) => root.querySelector(".astep-approve:not(.ask)");
const askCard = (root) => root.querySelector(".astep-approve.ask");
const regrant = async (p, ...scopes) => { p.host.setRuntime("lab", { grants: grants(...scopes) }); await ticks(); };

/** The card draws its answers, and no line about watching. */
function answered(card) {
    assert.ok(card, "no card");
    assert.ok(card.querySelector(".appr-btn.yes"), `no Approve: ${card.textContent}`);
    assert.ok(card.querySelector(".appr-btn.no"), "no Deny");
    sameNodeLoose(card.querySelector(".appr-dead"), null);
}
/** The card keeps what was asked, draws no answer, and says why. */
function watching(card, asked) {
    assert.ok(card, "no card");
    assert.match(card.textContent, asked, `what was asked stays: ${card.textContent}`);
    assert.equal(card.querySelectorAll(".appr-btn").length, 0, `answers are drawn: ${card.textContent}`);
    const line = card.querySelector(".appr-dead");
    assert.ok(line, "no line saying why there are no answers");
    assert.match(line.textContent, LINE);
    assert.ok(line.querySelector(".ctl-mark"), "the runtime's name is outside text: its override is marked");
    assert.ok(!line.textContent.includes("\u202E"), "and never drawn as itself");
}

/** The words the default gate asks in. */
const ASKED = /Agent wants to|Approve running/;
const nestedAsk = { awaitingApproval: false, asks: [{ id: ASK_ID, kind: "sh", state: "pending", raisedAt: 0, facts: FACTS }] };

// --- a device that may only watch: no answers, and the line in their place ---

test("view only: a step's gate keeps what was asked and draws no answers", async () => {
    const p = await pane();
    try { watching(gate(p.root), ASKED); } finally { p.done(); }
});

test("view only: a nested ask's card draws no answers", async () => {
    const p = await pane({ pending: nestedAsk });
    try { watching(askCard(p.root), /this step wants to start a program/); } finally { p.done(); }
});

test("view only: the deck of detached tasks' asks draws no answers, Deny the rest included", async () => {
    const p = await deck();
    try { watching(p.root.querySelector(".task-ask-card"), /git/); } finally { p.done(); }
});

test("view only: a gate that would grant URLs to Keep says nothing of Keep", async () => {
    const pending = { tool: "fetch_url", arguments: { url: "https://a.example/x" }, grants: [{ kind: "fetch-url", urls: ["https://a.example/x"] }] };
    const p = await pane({ pending });
    try {
        watching(gate(p.root), /a\.example/);
        sameNodeLoose(p.root.querySelector(".appr-grant"), null, "Keep's summary, with no Keep to press");
    } finally { p.done(); }
});

test("view only: a proposal of several rules says nothing of seeing each before Accept", async () => {
    const rule = (effect, i) => ({ effect, source: '(c) => c.argv[0] === "git"', note: `N${i}`, card: { effect, title: `Title ${i + 1}`, under: [], rows: [{ label: "Program", value: "git", code: true }], matches: "M", label: { title: "L", text: "x" }, sentence: "s", sentenceOpen: false } });
    const renderIn = { type: "code", lang: "javascript", note: "N", text: "// two rules", adds: 2, rules: ["allow", "deny"].map(rule) };
    const p = await pane({ pending: { tool: "propose_policy", arguments: { rules: [] }, renderIn } });
    try {
        watching(gate(p.root), /Accept these 2 policies\?/);
        sameNodeLoose(p.root.querySelector(".appr-wait"), null, "the line about Accept, with no Accept");
    } finally { p.done(); }
});

test("view only: a session that is no longer live keeps its own line", async () => {
    const p = await pane({ status: "done" });
    try { assert.match(gate(p.root).querySelector(".appr-dead").textContent, /^This run ended before anyone answered/); } finally { p.done(); }
});

// --- the scope is approve, never drive; only a missing grant counts ---

test("approve without drive draws the answers on the gate, the ask card and the deck", async () => {
    for (const [draw, card] of [[() => pane({ scopes: ["view", "approve"] }), gate], [() => pane({ scopes: ["view", "approve"], pending: nestedAsk }), askCard], [() => deck({ scopes: ["view", "approve"] }), (r) => r.querySelector(".task-ask-card")]]) {
        const p = await draw();
        try { answered(card(p.root)); } finally { p.done(); }
    }
});

test("drive without approve draws none", async () => {
    const p = await pane({ scopes: ["view", "drive", "screen"] });
    try { watching(gate(p.root), ASKED); } finally { p.done(); }
});

test("an offline runtime where approve is held draws the answers as before; without approve it draws the line", async () => {
    const held = await pane({ scopes: ["view", "approve"], online: false });
    try { answered(gate(held.root)); } finally { held.done(); }
    const not = await pane({ online: false });
    try { watching(gate(not.root), ASKED); } finally { not.done(); }
});

// --- a grant that changes while the page is open ---

test("a grant change redraws the step's gate both ways", async () => {
    const p = await pane();
    try {
        watching(gate(p.root), ASKED);
        await regrant(p, "view", "approve");
        answered(gate(p.root));
        await regrant(p, "view");
        watching(gate(p.root), ASKED);
    } finally { p.done(); }
});

test("a grant change redraws the nested ask's card and the deck both ways", async () => {
    for (const [draw, card, asked] of [[() => pane({ pending: nestedAsk }), askCard, /start a program/], [() => deck(), (r) => r.querySelector(".task-ask-card"), /git/]]) {
        const p = await draw();
        try {
            watching(card(p.root), asked);
            await regrant(p, "view", "approve");
            answered(card(p.root));
            await regrant(p, "view");
            watching(card(p.root), asked);
        } finally { p.done(); }
    }
});

// --- what the chat page's host says, and sends ---

test("answerApproval sends no command when this device may not answer", async () => {
    const w = world({ scopes: ["view", "drive"] });
    w.store.start();
    await ticks();
    const s = hostServices(w.store, platform);
    s.answerApproval(w.key, 1, true, false);
    s.answerApproval(w.key, 1, false, false, "no", ASK_ID);
    await ticks();
    assert.deepEqual(w.host.commands.filter((c) => c.type === "approval.answer"), []);
    w.host.setRuntime("lab", { grants: grants("view", "approve") });
    await ticks();
    s.answerApproval(w.key, 1, true, false);
    await ticks();
    assert.equal(w.host.commands.filter((c) => c.type === "approval.answer").length, 1);
    w.store.dispose();
});

test("the chat host always defines answersApprovals; the extension's own surfaces never do", async () => {
    const w = world();
    w.store.start();
    await ticks();
    const s = hostServices(w.store, platform);
    assert.equal(typeof s.answersApprovals, "function");
    assert.deepEqual(s.answersApprovals(w.key), { runtime: NAME });
    assert.equal(s.answersApprovals("nowhere:aaaa0001"), true, "a session whose runtime is unknown is drawn as before");
    assert.equal(s.answersApprovals("not-a-key"), true);
    assert.equal("answersApprovals" in extensionServices, false);
    w.store.dispose();
});

test("a grant list with no entry that covers the answer reads as mayCommand reads it", async () => {
    for (const [what, list, may] of [
        ["no grants at all", [], false],
        ["an approve entry with no `sessions`: all of them", [{ scope: "approve" }], true],
        ["an approve entry for runs this device started, on one it did not", [{ scope: "approve", sessions: "started" }], false],
        ["an approve entry that has expired", [{ scope: "approve", expires: 1 }], false],
    ]) {
        const w = world({ list });
        w.store.start();
        await ticks();
        assert.equal(hostServices(w.store, platform).answersApprovals(w.key) === true, may, what);
        w.store.dispose();
    }
});

// --- the fake host refuses an answer this device may not give, as the runtime does ---

test("the fake host refuses an answer without approve in the runtime's words, and the gate stays", async () => {
    for (const scopes of [["view"], ["view", "drive", "screen"]]) {
        const w = world({ scopes });
        const session = { runtime: "lab", hash: w.hash };
        for (const answer of [{ seq: 1 }, { seq: 1, ask: ASK_ID }, { seq: 7, ask: ASK_ID }]) {
            const r = await w.host.send({ type: "approval.answer", session, decision: "approve", ...answer });
            assert.deepEqual(r, { ok: false, error: { code: "forbidden", message: "this device is no longer allowed `approve` on this account" } });
        }
        w.host.setRuntime("lab", { grants: grants("view", "approve") });
        assert.deepEqual(await w.host.send({ type: "approval.answer", session, seq: 1, decision: "approve" }), { ok: true, data: { resolved: true } }, "the gate was still waiting");
        w.store.dispose();
    }
});

// --- an answer pressed just as the grant goes: nothing decided, nothing folded, nothing sent ---

/** Take `approve` away in the store's own signal and press in the same tick: the buttons are still the ones drawn with it. */
function pressAsGrantGoes(p, card, button = ".appr-btn.yes") {
    const pressed = card().querySelector(button);
    assert.ok(pressed, `no ${button}`);
    p.store.runtimes.value = p.store.runtimes.value.map((r) => ({ ...r, grants: grants("view") }));
    sameNode(card().querySelector(button), pressed, "not redrawn yet");
    pressed.click();
}
const sent = (p) => p.host.commands.filter((c) => c.type === "approval.answer");
const MAY = ["view", "approve"];

for (const [what, draw, card, asked, keyOf] of [
    ["a step's gate", () => pane({ scopes: MAY }), gate, ASKED, (p) => stepKey(p.key, 1)],
    ["a nested ask", () => pane({ scopes: MAY, pending: nestedAsk }), askCard, /start a program/, (p) => askKey(p.key, 1, ASK_ID)],
    ["the task ask deck", () => deck({ scopes: MAY }), (r) => r.querySelector(".task-ask-card"), /git/, (p) => askKey(p.key, 7, ASK_ID)],
]) {
    for (const button of [".appr-btn.yes", ".appr-btn.no"]) {
        test(`${what}: a press on ${button} as the grant goes leaves the card, which says why`, async () => {
            const p = await draw();
            try {
                await untilUnheld(p.root);
                pressAsGrantGoes(p, () => card(p.root), button);
                await ticks();
                watching(card(p.root), asked);
                assert.equal(decidedSteps.has(keyOf(p)), false, "marked decided");
                assert.deepEqual(sent(p), []);
                // Nothing was taken: with the grant back the same call is answerable.
                await regrant(p, ...MAY);
                answered(card(p.root));
                await untilUnheld(p.root);
                card(p.root).querySelector(button).click();
                await ticks();
                assert.equal(sent(p).length, 1, "a press with the grant is sent");
            } finally { p.done(); }
        });
    }
}

test("\"Always allow\" pressed as the grant goes writes no list and sends nothing", async () => {
    const listed = [];
    const why = { cause: REVEALS_CAUSE, program: "ps", line: "it reveals other processes", detail: "it reveals other processes" };
    const also = { revealsAllow: async (program) => { listed.push(program); } };   // the chat host writes no list: given here
    const p = await pane({ scopes: MAY, pending: { ...nestedAsk, asks: [{ ...nestedAsk.asks[0], why }] }, also });
    try {
        await untilUnheld(p.root);
        pressAsGrantGoes(p, () => askCard(p.root), ".appr-btn.appr-always");
        await ticks();
        assert.deepEqual(listed, []);
        assert.deepEqual(sent(p), []);
        assert.equal(decidedSteps.has(askKey(p.key, 1, ASK_ID)), false);
        watching(askCard(p.root), /start a program/);
        await regrant(p, ...MAY);
        await untilUnheld(p.root);
        askCard(p.root).querySelector(".appr-btn.appr-always").click();
        await ticks();
        assert.deepEqual(listed, ["ps"]);
        assert.equal(sent(p).length, 1);
    } finally { p.done(); }
});

// --- an answer the runtime refused after it was sent: the card comes back and says so, once ---

const fails = (p, code, message = "why not") => { p.host.handlers["approval.answer"] = () => ({ ok: false, error: { code, message } }); };
const notices = (p) => p.store.notices.value.map((n) => n.text);
const lines = (p) => [...p.root.querySelectorAll(".card-cmp-err")].map((e) => e.textContent);
/** The pane or the deck over {@link world}, one per kind of card, this device holding `approve`. */
const KINDS = [
    ["a step's gate", () => pane({ scopes: MAY }), gate],
    ["a nested ask", () => pane({ scopes: MAY, pending: nestedAsk }), askCard],
    ["the task ask deck", () => deck({ scopes: MAY }), (r) => r.querySelector(".task-ask-card")],
];
async function press(p, card, button = ".appr-btn.yes") {
    await untilUnheld(p.root);
    card(p.root).querySelector(button).click();
    await ticks();
}

for (const [what, draw, card] of KINDS) {
    test(`${what}: a refused answer brings the card back with the reason on it and no notice`, async () => {
        const p = await draw();
        try {
            fails(p, "forbidden");
            await press(p, card);
            answered(card(p.root));
            assert.deepEqual(lines(p), ["Not allowed from this device: why not"]);
            assert.deepEqual(notices(p), []);
            delete p.host.handlers["approval.answer"];
            await press(p, card);
            assert.equal(sent(p).length, 2, "and can be answered again");
        } finally { p.done(); }
    });

    test(`${what}: an answer that got no reply stays given, and the page's notice says so`, async () => {
        const p = await draw();
        try {
            fails(p, "unavailable", "the box did not answer");
            await press(p, card);
            sameNodeLoose(card(p.root)?.querySelector(".appr-btn.yes") ?? null, null, "offered a second answer");
            assert.deepEqual(lines(p), []);
            assert.deepEqual(notices(p), ["The runtime is unreachable: the box did not answer"]);
        } finally { p.done(); }
    });

    test(`${what}: an answer that was taken leaves no line and no notice`, async () => {
        const p = await draw();
        try {
            // No event follows, so what is off the screen is off it for the press alone.
            p.host.handlers["approval.answer"] = () => ({ ok: true, data: { resolved: true } });
            await press(p, card);
            sameNodeLoose(card(p.root)?.querySelector(".appr-btn.yes") ?? null, null, "offered a second answer");
            assert.deepEqual(lines(p), []);
            assert.deepEqual(notices(p), []);
        } finally { p.done(); }
    });
}

test("every code that says the answer was not taken brings the gate back; the others do not", async () => {
    for (const [code, back] of [["forbidden", true], ["invalid", true], ["not-found", true], ["unsupported", true], ["conflict", true], ["unavailable", false], ["failed", false], ["aborted", false]]) {
        const p = await pane({ scopes: MAY });
        try {
            fails(p, code);
            await press(p, gate);
            assert.equal(!!gate(p.root)?.querySelector(".appr-btn.yes"), back, code);
            assert.equal(lines(p).length, back ? 1 : 0, `${code}: the card's line`);
            assert.equal(notices(p).length, back || code === "aborted" ? 0 : 1, `${code}: the notice`);
        } finally { p.done(); }
    }
});

test("\"Always allow\" refused brings the ask back", async () => {
    const why = { cause: REVEALS_CAUSE, program: "ps", line: "it reveals other processes", detail: "it reveals other processes" };
    const p = await pane({ scopes: MAY, pending: { ...nestedAsk, asks: [{ ...nestedAsk.asks[0], why }] }, also: { revealsAllow: async () => {} } });
    try {
        fails(p, "conflict");
        await press(p, askCard, ".appr-btn.appr-always");
        answered(askCard(p.root));
        assert.deepEqual(lines(p), ["Not possible right now: why not"]);
    } finally { p.done(); }
});

test("of two asks of one step, only the refused one is offered again", async () => {
    const OTHER = "a000000000000000000000002";
    const p = await pane({ scopes: MAY, pending: { ...nestedAsk, asks: [nestedAsk.asks[0], { ...nestedAsk.asks[0], id: OTHER }] } });
    try {
        p.host.handlers["approval.answer"] = (c) => c.ask === OTHER ? { ok: false, error: { code: "forbidden", message: "why not" } } : { ok: true, data: { resolved: true } };
        const cards = () => [...p.root.querySelectorAll(".astep-approve.ask:not(.leaving)")];
        await untilUnheld(p.root);
        assert.equal(cards().length, 2);
        cards()[0].querySelector(".appr-btn.yes").click();
        await ticks();
        await untilUnheld(p.root);
        cards()[0].querySelector(".appr-btn.yes").click();
        await ticks();
        assert.deepEqual(sent(p).map((c) => c.ask), [ASK_ID, OTHER]);
        assert.equal(cards().length, 1);
        assert.equal(decidedSteps.has(askKey(p.key, 1, ASK_ID)), true, "the taken answer stands");
        assert.equal(decidedSteps.has(askKey(p.key, 1, OTHER)), false);
    } finally { p.done(); }
});
