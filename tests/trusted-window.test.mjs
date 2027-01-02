// trusted-window.test.mjs — while the worker sends trusted keys or a click to a tab, a decision our own UI there made by that kind of input is not taken for the person's (src/sw/trusted-window.ts, src/trusted-window-rules.ts).
//
// The first sections drive the worker's record over a fake tab whose routes answer when a row says so; the last ones drive the built
// worker while a run types. What the real UI sends in a browser is tests/e2e/trusted-window.spec.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { openInput, inputMadeDecision as whyDecision, inputMadeCommand as whyCommand, inputMarkBack, inputMarkBackOn, holdSessionsPort, dropTabInput } from "../src/sw/trusted-window.ts";
import { INPUT_MADE, inputUnconfirmed, inputUnknown, READS, COMMAND_READS, isRead, readMade } from "../src/trusted-window-rules.ts";
import { madeByEvent } from "../src/input-made.js";
import { activeRuns } from "../src/sw/sw-runs.ts";
import { runLog } from "../src/sw/sw-run-log.ts";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
const { runIdOf } = (await import("node:module")).createRequire(import.meta.url)("./helpers");

createRequire(import.meta.url)("./helpers");
const T = { timeout: 30000 };
/** Is it refused? The rows about its words ask `whyDecision` itself. */
const inputMadeDecision = (m, sender) => whyDecision(m, sender) !== undefined;
const inputMadeCommand = (c, sender) => whyCommand(c, sender) !== undefined;
const plain = (v) => JSON.parse(JSON.stringify(v));

// --- the fake tab: its routes, and a decision sent on each ---

const ID = "abcdefghijklmnopabcdefghijklmnop";
const DAY = 86_400_000;
let tabs = 0;

/** A tab with our card (a document), its shell (the content script) and a sessions port; each route returns a mark only when told to. */
function tab({ documents = ["doc-1"], shell = true, port = true } = {}) {
    const tabId = 1000 + ++tabs, out = { documents: [], shell: [], port: [] };
    const state = { documents: [...documents], shell, list: true };
    globalThis.chrome = {
        runtime: { id: ID, getURL: (p) => `chrome-extension://${ID}/${p}`, getContexts: async () => { if (!state.list) throw new Error("unread"); return state.documents.map((documentId) => ({ documentId, tabId })); } },
        tabs: { sendMessage: async (_t, m, o) => {
            if (o.documentId) { if (!state.documents.includes(o.documentId)) throw new Error("no document"); out.documents.push([o.documentId, m.id]); return undefined; }
            if (!state.shell) throw new Error("no receiver");
            out.shell.push(m.id);
            return { port: true };
        } },
    };
    const card = { id: ID, tab: { id: tabId }, frameId: 7, documentId: documents[0], url: `chrome-extension://${ID}/sidebar.html`, origin: `chrome-extension://${ID}` };
    const content = { id: ID, tab: { id: tabId }, frameId: 0, url: "https://page.test/", origin: "https://page.test" };
    const closers = [];
    const p = { sender: card, postMessage: (m) => out.port.push(m.id), onDisconnect: { addListener: (f) => closers.push(f) } };
    if (port) holdSessionsPort(p);
    return { tabId, out, state, card, content, port: p, closePort: () => closers.forEach((f) => f()),
        backDocument: (doc = documents[0]) => { for (const [d, id] of out.documents) if (d === doc) inputMarkBack({ id }, { ...card, documentId: doc }); },
        backShell: () => { for (const id of out.shell) inputMarkBack({ id }, content); },
        backPort: () => { for (const id of out.port) inputMarkBackOn(p, id); },
        settled: async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); } };
}
const now = () => Date.now();
const approve = (made) => ({ type: "SET_APPROVAL", payload: { runId: "r", seq: 1, decision: true }, made });
/** The three ways a decision of ours reaches the worker: from the card's document, through the shell, and as a command on its port. */
const ROUTES = [
    ["the card's own message", (t, made) => inputMadeDecision(approve(made), t.card)],
    ["the shell's message", (t, made) => inputMadeDecision(approve(made), t.content)],
    ["a command on the sessions port", (t, made) => inputMadeCommand({ cmd: "approval.decide", made }, t.card)],
];

// --- which kind of input a decision answers ---

test("an event names the kind of input that made it, and a click with no press count is a key's", () => {
    for (const [e, by] of [
        [{ type: "keydown" }, "key"], [{ type: "keyup" }, "key"],
        [{ type: "click", detail: 1 }, "pointer"], [{ type: "click", detail: 2 }, "pointer"], [{ type: "click", detail: 0 }, "key"], [{ type: "click" }, "key"],
        [{ type: "pointerdown" }, "pointer"], [{ type: "mousedown" }, "pointer"], [{ type: "contextmenu" }, "pointer"], [{ type: "drop" }, "pointer"],
        [{ type: "message" }, null], [{ type: "focus" }, null], [{ type: "click", detail: 1, isTrusted: false }, null],
    ]) assert.equal(madeByEvent(e), by, JSON.stringify(e));
});

test("a `made` of any other shape is none", () => {
    for (const v of [undefined, null, 1, "key", [], {}, { by: "key" }, { at: 1 }, { by: "mouse", at: 1 }, { by: "key", at: "1" }, { by: "key", at: NaN }, { by: "key", at: Infinity }]) assert.equal(readMade(v), null, JSON.stringify(v));
    assert.deepEqual(readMade({ by: "key", at: 5, more: 1 }), { by: "key", at: 5 });
});

// --- the window ---

for (const [route, decided] of ROUTES) {
    test(`${route}: while keys are sent a decision made by a key is refused and one made by the pointer is taken`, async () => {
        const t = tab();
        assert.equal(decided(t, { by: "key", at: now() }), false, "control: before any trusted input a key decides");
        const close = openInput(t.tabId, "key");
        assert.equal(decided(t, { by: "key", at: now() }), true);
        assert.equal(decided(t, { by: "pointer", at: now() }), false, "a Stop by the mouse is the person's");
        close();
    });
    test(`${route}: while a click is sent a decision made by the pointer is refused and one made by a key is taken`, async () => {
        const t = tab(), close = openInput(t.tabId, "pointer");
        assert.equal(decided(t, { by: "pointer", at: now() }), true);
        assert.equal(decided(t, { by: "key", at: now() }), false);
        close();
    });
    test(`${route}: a decision that does not say what made it is refused in either window`, async () => {
        for (const kind of ["key", "pointer"]) for (const made of [undefined, null, {}, { by: "key" }, { by: "other", at: now() }]) {
            const t = tab(), close = openInput(t.tabId, kind);
            assert.equal(decided(t, made), true, `${kind} ${JSON.stringify(made)}`);
            close();
        }
    });
}

test("another tab's decisions are taken while one is typed into", () => {
    const a = tab(), b = tab(), close = openInput(a.tabId, "key");
    assert.equal(inputMadeDecision(approve({ by: "key", at: now() }), b.card), false);
    assert.equal(inputMadeDecision(approve({ by: "key", at: now() }), a.card), true, "control");
    close();
});

test("two stretches at once: the window is open until both have ended", async () => {
    const t = tab({ documents: [], shell: false, port: false }), first = openInput(t.tabId, "key"), second = openInput(t.tabId, "key");
    first(); await t.settled();
    assert.equal(inputMadeDecision(approve({ by: "key", at: now() + DAY }), t.card), true);
    second(); await t.settled();
    assert.equal(inputMadeDecision(approve({ by: "key", at: now() + DAY }), t.card), false);
});

// --- when it closes ---

/** The routes, each with how its mark comes back and how the worker sees it gone. */
const BACK = [["the document", (t) => t.backDocument(), (t) => { t.state.documents = []; }], ["the shell", (t) => t.backShell(), (t) => { t.state.shell = false; }], ["the port", (t) => t.backPort(), (t) => t.closePort()]];
/** A key decided long after the keys ended: only a mark still out can refuse it. */
const later = (t) => inputMadeDecision(approve({ by: "key", at: now() + DAY }), t.card);

test("after the last key the window stays open until the mark is back on every route, in any order", async () => {
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
        const t = tab(); openInput(t.tabId, "key")(); await t.settled();
        for (const i of order) { assert.equal(later(t), true, `open before ${BACK[i][0]} answered, order ${order}`); await t.settled(); BACK[i][1](t); }
        assert.equal(later(t), false, `closed after all three, order ${order}`);
    }
});

test("one route that never answers keeps the window open, however many decisions are tried, and its closing ends it", async () => {
    for (let down = 0; down < 3; down++) {
        const t = tab(); openInput(t.tabId, "key")(); await t.settled();
        BACK.forEach(([, back], i) => { if (i !== down) back(t); });
        for (let i = 0; i < 50; i++) { assert.equal(later(t), true, `${BACK[down][0]} still out, try ${i}`); await t.settled(); BACK.forEach(([, back], j) => { if (j !== down) back(t); }); }
        BACK[down][2](t); later(t); await t.settled(); BACK.forEach(([, back], j) => { if (j !== down) back(t); });
        assert.equal(later(t), false, `${BACK[down][0]} gone by the worker's own record`);
    }
});

test("the shell counts as back only by the answer of the tab's top document", async () => {
    const t = tab({ documents: ["doc-1", "doc-2"], port: false }); openInput(t.tabId, "key")(); await t.settled();
    t.backDocument("doc-1"); t.backDocument("doc-2");
    const id = t.out.shell[0];
    inputMarkBack({ id }, { ...t.content, frameId: 3 });
    assert.equal(later(t), true, "a frame of the page does not answer for the shell");
    t.backShell();
    assert.equal(later(t), false, "control");
});

test("a document's answer counts for that document only, and in its own tab", async () => {
    const t = tab({ documents: ["doc-1", "doc-2"], port: false }); openInput(t.tabId, "key")(); await t.settled();
    t.backShell(); t.backDocument("doc-1");
    const id = t.out.shell[0];
    inputMarkBack({ id }, { ...t.card, documentId: undefined }); inputMarkBack({ id }, { ...t.card, tab: { id: t.tabId + 5000 } }); inputMarkBack({ id: "other" }, { ...t.card, documentId: "doc-2" });
    assert.equal(later(t), true, "doc-2 has not answered");
    t.backDocument("doc-2");
    assert.equal(later(t), false);
});

test("a click that ends does not close the window of the keys before it", async () => {
    const t = tab(); openInput(t.tabId, "key")(); await t.settled();
    t.backDocument(); t.backShell();   // the port's answer is still out
    openInput(t.tabId, "pointer")(); await t.settled();
    assert.equal(later(t), true);
});

test("a port that closed is not waited for by the next stretch either", async () => {
    const t = tab({ documents: [], shell: false }); t.closePort(); openInput(t.tabId, "key")(); await t.settled();
    assert.equal(later(t), false);
});

test("a list of documents that cannot be read keeps the window open until it can", async () => {
    const t = tab({ shell: false, port: false }); t.state.list = false; openInput(t.tabId, "key")(); await t.settled();
    assert.equal(later(t), true); await t.settled();
    assert.equal(later(t), true);
    t.state.list = true; t.state.documents = []; later(t); await t.settled();
    assert.equal(later(t), false);
});

test("a document first listed after an unread list is waited for as the others are", async () => {
    const t = tab({ shell: false, port: false }); t.state.list = false; openInput(t.tabId, "key")(); await t.settled();
    t.state.list = true; later(t); await t.settled();
    assert.equal(later(t), true, "the mark is out to it, and not back"); await t.settled();
    t.backDocument();
    assert.equal(later(t), false);
});

test("once closed, a decision is judged by the time of its event: inside a stretch it is refused, after it taken", async () => {
    const t = tab({ documents: [], shell: false, port: false }), from = now(); openInput(t.tabId, "key")(); await t.settled();
    const at = (ms, by = "key") => inputMadeDecision(approve({ by, at: ms }), t.card);
    assert.equal(at(from), true, "an answer sent late, after its handler awaited something");
    assert.equal(at(from, "pointer"), false, "the other kind is the person's");
    assert.equal(at(from + DAY), false);
    assert.equal(at(from - DAY), false);
    assert.equal(inputMadeDecision(approve(undefined), t.card), true, "no time to read counts as inside");
});

test("an event up to 250 ms before an ended stretch or after it is inside it, and one further off is not", async () => {
    const real = Date.now, from = 1_800_000_000_000, to = from + 1000;
    try {
        const t = tab({ documents: [], shell: false, port: false });
        Date.now = () => from;
        const close = openInput(t.tabId, "key");
        Date.now = () => to;
        close(); await t.settled();
        for (const [at, refused, where] of [
            [from - 250, true, "250 ms before"], [from - 251, false, "251 ms before"],
            [to + 250, true, "250 ms after"], [to + 251, false, "251 ms after"],
        ]) assert.equal(inputMadeDecision(approve({ by: "key", at }), t.card), refused, where);
    } finally { Date.now = real; }
});

test("an event older than the stretches still remembered is not known to be outside one", async () => {
    const t = tab({ documents: [], shell: false, port: false }), from = now();
    const before = from - DAY;
    openInput(t.tabId, "key")(); await t.settled();
    assert.equal(inputMadeDecision(approve({ by: "key", at: before }), t.card), false, "control: all of them are remembered");
    for (let i = 0; i < 70; i++) openInput(t.tabId, "key")();
    await t.settled();
    assert.equal(inputMadeDecision(approve({ by: "key", at: before }), t.card), true);
});

test("many stretches of keys, each ending in Enter at a focused card: none of its decisions is taken on any route", async () => {
    for (const down of [null, 0, 1, 2]) {
        const t = tab(); let taken = 0;
        for (let i = 0; i < 300; i++) {
            const close = openInput(t.tabId, "key"), made = { by: "key", at: now() };
            close();
            // The card handles the Enter after the worker's command was answered, so its answer leaves before the mark comes back.
            if (i % 3) await t.settled();
            for (const [, decided] of ROUTES) if (!decided(t, made)) taken++;
            BACK.forEach(([, back], j) => { if (j !== down) back(t); });
        }
        assert.equal(taken, 0, down === null ? "every route up" : `${BACK[down][0]} never answers`);
        dropTabInput(t.tabId);
        assert.equal(inputMadeDecision(approve({ by: "key", at: now() }), t.card), false, "control: the same answer is taken with no input sent");
    }
});

// --- what a refused person is told, and what the run's log keeps ---

const UNKNOWN = "Not taken: the extension cannot tell whether this came from you or the agent. Use the chat page instead.";
const UNKNOWN_START = "Not taken: the extension cannot tell whether this came from you or the agent. Open this page in a new tab and start the run there.";

test("the sentences, whole", () => {
    assert.equal(INPUT_MADE, "Not taken: the agent was typing or clicking in this tab. Try again.");
    assert.equal(inputUnconfirmed("key"), "Not taken: this tab has not confirmed that the agent has finished typing. Use the mouse, or reload the tab.");
    assert.equal(inputUnconfirmed("pointer"), "Not taken: this tab has not confirmed that the agent has finished clicking. Use the keyboard, or reload the tab.");
    assert.equal(inputUnknown(), UNKNOWN);
    for (const type of ["SET_APPROVAL", "USER_RUN_ACTION", "MAY_DECIDE", "USER_START_RUN"]) assert.equal(inputUnknown(type), UNKNOWN);
    assert.equal(inputUnknown("SET_START_APPROVAL"), UNKNOWN_START);
});

test("a decision that does not say what made it is refused for as long as the tab's input is remembered, a reload included, and is taken from outside the tab", async () => {
    for (const kind of ["key", "pointer"]) {
        const t = tab(), close = openInput(t.tabId, kind), refusedNow = (when) => { for (const made of [undefined, null, {}, { by: kind }]) { assert.equal(words(t, made), UNKNOWN, `${kind}, ${when}`); assert.equal(whyDecision({ type: "SET_START_APPROVAL", payload: {}, made }, t.content), UNKNOWN_START, `${kind}, ${when}, a start card`); } };
        refusedNow("sending"); close(); await t.settled(); refusedNow("a mark is out");
        t.backDocument(); t.backShell(); t.backPort(); refusedNow("the mark is back");
        assert.equal(words(t, { by: kind, at: now() + DAY }), undefined, "control: one that says so is taken by then");
        t.state.documents = ["doc-new"]; t.closePort(); refusedNow("the tab was reloaded");
        const { tab: _tab, ...panel } = t.card;
        assert.equal(whyDecision(approve(null), panel), undefined, "the side panel is in no tab");
        assert.equal(whyDecision(approve(null), { ...t.card, tab: { id: t.tabId + 7000 } }), undefined, "the chat page is a tab of its own");
        dropTabInput(t.tabId);
        assert.equal(words(t, null), undefined, "control: with nothing remembered it is taken");
    }
});

const words = (t, made) => whyDecision(approve(made), t.card);

test("while input is sent, and for an event inside it, the person is told the agent was typing or clicking", async () => {
    for (const kind of ["key", "pointer"]) {
        const t = tab(), from = now(), close = openInput(t.tabId, kind);
        for (const made of [{ by: kind, at: now() }, { by: kind, at: now() + DAY }]) assert.equal(words(t, made), INPUT_MADE);
        close(); await t.settled();
        assert.equal(words(t, { by: kind, at: from }), INPUT_MADE, "the mark is out, and the event was inside the stretch");
        t.backDocument(); t.backShell(); t.backPort();
        assert.equal(words(t, { by: kind, at: from }), INPUT_MADE, "the mark is back, and the event was inside the stretch");
    }
});

test("once nothing is sent and only a mark is out, the person is told that the tab has not confirmed, and the way out named works", async () => {
    for (const [kind, other, device] of [["key", "pointer", /mouse/], ["pointer", "key", /keyboard/]]) {
        const t = tab(); openInput(t.tabId, kind)(); await t.settled();
        const said = words(t, { by: kind, at: now() + DAY });
        assert.equal(said, inputUnconfirmed(kind)); assert.match(said, device); assert.match(said, /reload the tab/);
        assert.equal(whyCommand({ cmd: "approval.decide", made: { by: kind, at: now() + DAY } }, t.card), inputUnconfirmed(kind));
        assert.equal(words(t, { by: other, at: now() + DAY }), undefined, "the other kind of input is taken");
        // The tab is reloaded: its documents and port are new, and the new shell holds no port until its card is mounted.
        t.state.documents = ["doc-new"]; t.closePort(); t.state.shell = false;
        words(t, { by: kind, at: now() + DAY }); await t.settled();
        assert.equal(words(t, { by: kind, at: now() + DAY }), undefined, "after a reload the same kind is taken");
    }
});

test("a route that did not answer is written once to the log of the runs the input was sent in, and one that answered or is gone is not", async () => {
    // A record's text is held back until the registered secrets are read: here they are, and there are none.
    (await import("../src/sw/sw-secret-registry.ts"))._setRegistryForTest([]);
    const NAMES = ["document", "shell", "sessions-port"];
    for (let down = 0; down < 3; down++) for (const gone of [false, true]) {
        const t = tab(), run = `mark-log-${down}-${gone}`; activeRuns.set(t.tabId, new Set([run]));
        try {
            openInput(t.tabId, "key")(); await t.settled();
            activeRuns.delete(t.tabId);   // the run ended before the person answered
            BACK.forEach(([, back], i) => { if (i !== down) back(t); });
            assert.deepEqual(await runLog.forRun(run), [], "control: a mark that is out is no record by itself");
            if (gone) BACK[down][2](t);
            for (let i = 0; i < 5; i++) { later(t); await t.settled(); }
            const seen = (await runLog.forRun(run)).map((e) => [e.level, e.subsystem, e.kind, e.reason, e.detail.sent]);
            assert.deepEqual(seen, gone ? [] : [["warn", "input", "mark-unanswered", NAMES[down], "key"]], `${NAMES[down]} ${gone ? "gone" : "silent"}`);
        } finally { activeRuns.delete(t.tabId); }
    }
});

// --- the time of an event only ever refuses ---

const TIMES = () => { const n = now(); return [n, n - 1, n + 1, n - 251, n + 251, n - DAY, n + DAY, 0, -1, -DAY, 1, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, -Number.MAX_VALUE, n + 0.5]; };

test("no time a decision gives lets it through while input is sent or a mark is out, whichever route the mark is out on", async () => {
    let asked = 0;
    for (const kind of ["key", "pointer"]) {
        const t = tab(), close = openInput(t.tabId, kind);
        for (const at of TIMES()) for (const [route, decided] of ROUTES) { asked++; assert.equal(decided(t, { by: kind, at }), true, `sending, ${route}, at ${at}`); }
        close();
        for (let down = 0; down < 3; down++) {
            const u = tab(); openInput(u.tabId, kind)(); await u.settled();
            BACK.forEach(([, back], i) => { if (i !== down) back(u); });
            for (const at of TIMES()) for (const [route, decided] of ROUTES) { asked++; assert.equal(decided(u, { by: kind, at }), true, `${BACK[down][0]} out, ${route}, at ${at}`); }
        }
    }
    assert.equal(asked, 2 * 4 * 16 * 3);
});

test("a worker clock that jumped, forward or back, lets nothing through while input is sent or a mark is out", async () => {
    const real = Date.now;
    try {
        for (const jump of [-DAY, DAY]) for (const sending of [true, false]) {
            Date.now = real;
            const t = tab(), at = real(), close = openInput(t.tabId, "key");
            if (!sending) { close(); await t.settled(); }
            Date.now = () => real() + jump;
            for (const when of [at, real(), real() + jump, ...TIMES()]) assert.equal(inputMadeDecision(approve({ by: "key", at: when }), t.card), true, `${jump} ${sending} ${when}`);
            if (sending) close();
        }
    } finally { Date.now = real; }
});

test("our UI gives an event's time by the clock the worker reads, also when the page was loaded before that clock moved", async () => {
    const real = Date.now, held = globalThis.window;
    try {
        globalThis.window = { addEventListener() {}, event: undefined };
        const { made } = await import("../src/sidebar/made.ts");
        for (const moved of [0, 3 * 3_600_000, -3_600_000]) {
            Date.now = () => real() + moved;
            globalThis.window.event = { type: "keydown", timeStamp: performance.now() - 40 };
            const m = made();
            assert.equal(m.by, "key");
            assert.ok(Math.abs(m.at - (Date.now() - 40)) < 250, `off by ${m.at - (Date.now() - 40)} ms when the clock moved ${moved} ms`);
        }
    } finally { Date.now = real; if (held === undefined) delete globalThis.window; else globalThis.window = held; }
});

// --- what is a decision ---

test("a type or a command nobody named is a decision, and a read is one only with the fields that act", () => {
    const t = tab(), close = openInput(t.tabId, "key");
    const refused = (type, payload) => inputMadeDecision({ type, payload }, t.card);
    for (const type of ["A_NEW_TYPE", "toString", "__proto__", "constructor", undefined]) assert.equal(refused(type), true, String(type));
    for (const [type, plainPayload, acting] of [
        ["DUMP_RUN_LOG", {}, { clear: true }], ["DUMP_HOUSEKEEPING", {}, { clear: true }], ["SITE_ACCESS", {}, { edit: {} }], ["SITE_ACCESS", {}, { dismissUpgradeNotice: true }],
        ["ACCESS_REQUESTS", {}, { decision: {} }], ["POLICIES", {}, { op: "add" }], ["MANIFESTS", {}, { op: "add" }], ["LIBRARIES", {}, { op: "add" }], ["SECRET_REGISTRY", {}, { op: "add" }],
        ["SHELL_STATUS", {}, { refresh: true }], ["SHELL_STATUS", {}, { probe: true }], ["ARCHIVE_FOLDER", { action: "state" }, { action: "sync" }],
    ]) { assert.equal(refused(type, plainPayload), false, `${type} read`); assert.equal(refused(type, acting), true, `${type} ${JSON.stringify(acting)}`); }
    for (const cmd of COMMAND_READS) assert.equal(inputMadeCommand({ cmd }, t.card), false, cmd);
    for (const cmd of ["session.send", "approval.decide", "run.cancel", undefined, "a.new.one"]) assert.equal(inputMadeCommand({ cmd }, t.card), true, String(cmd));
    close();
});

test("the Access tab's read of a session's policies goes on after the agent's key or click, and a change of one does not", () => {
    for (const kind of ["key", "pointer"]) {
        const t = tab(), close = openInput(t.tabId, kind);
        const refused = (payload) => inputMadeDecision({ type: "POLICIES", payload }, t.card);
        assert.equal(refused({ op: "session", hash: "h1" }), false, kind);
        for (const op of ["add", "edit", "remove", "addFiles", "removeFiles", "removeChecked"]) assert.equal(refused({ op, hash: "h1", id: "p1", confirm: true }), true, `${kind}: ${op}`);
        close();
    }
});

test("the list of reads holds nothing that answers, starts, stops, stores or sends", () => {
    for (const type of ["SET_APPROVAL", "SET_START_APPROVAL", "USER_START_RUN", "USER_RUN_ACTION", "CANCEL_RUN", "CANCEL_ALL_RUNS", "TASK_CANCEL", "MAY_DECIDE", "RELOAD_CRASHED", "PRINT_SESSION"])
        assert.equal(isRead({ type }), false, type);
    assert.ok(Object.isFrozen(READS));
});

test("what a page sends on its own is not judged as our UI's", () => {
    const t = tab(), close = openInput(t.tabId, "key");
    assert.equal(inputMadeDecision({ type: "START_RUN" }, t.content), false);
    assert.equal(inputMadeDecision({ type: "START_RUN" }, t.card), true, "control: the same type from our own document is");
    close();
});

// --- the worker's door, while a run types ---

const DOC = "chrome-extension://test/sidebar.html";
/** A person's run that types; `during(bg)` runs at its second key. Focus is always in the page, so only the window is asked. */
async function typing(during, call = { name: "type", args: { selector: "@focus", text: "abcdef" } }) {
    let keys = 0, ran = false; const answers = [];
    const box = {};
    const r = await wireRun(async () => {}, {
        calls: [call], configExtra: { autoApproveReadonly: false }, holdGates: () => false,
        onDebuggerCommand: async (method, params) => {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: 77 };
            if (method === "Runtime.evaluate") return { result: { objectId: "document" } };
            if (method === "Runtime.callFunctionOn") return { result: params.functionDeclaration.startsWith("function (hops") ? { value: { x: 50, y: 60, hit: true } } : { objectId: "el" } };
            if (method === "DOM.describeNode") return { node: { nodeName: "TEXTAREA", backendNodeId: 1 } };
            if (method === "Input.dispatchKeyEvent" && params.type === "keyDown") keys++;
            const here = call.name === "type" ? method === "Input.dispatchKeyEvent" && keys === 2 : method === "Input.dispatchMouseEvent" && params.type === "mousePressed";
            if (here && !ran) { ran = true; answers.push(...await during(box.bg, box.hash)); }
            return {};
        },
        beforeModel: async (_n, bg) => { box.bg = bg; },
        onEvent: (e) => { box.hash ??= e?.id; },
        pageAnswer: async (m) => (m.payload.finish || m.payload.precheck || m.payload.readonlyTry || m.payload.renderOnly ? { result: "" } : call.name === "type" ? { result: "", cdpType: { text: "abcdef" } } : { result: "", cdpClick: { x: 9, y: 9 } }),
    });
    assert.ok(ran, "control: input was being sent when the row acted");
    return { keys, answers: plain(answers), last: r.toolResults.at(-1) };
}
const card = { tab: { id: SITE.id, url: SITE.url }, frameId: 7, url: DOC };

test("while a run types, no decision our UI's messages carry is taken by a key, and the same by the pointer passes the door", T, async () => {
    const TYPES = ["SET_APPROVAL", "SET_START_APPROVAL", "USER_START_RUN", "USER_RUN_ACTION", "TASK_CANCEL", "RELOAD_CRASHED", "MAY_DECIDE", "CANCEL_RUN", "SET_CONFIG", "A_NEW_TYPE"];
    const { answers } = await typing(async (bg) => { const out = []; for (const type of TYPES) out.push(await bg.send({ type, payload: { runId: "none" }, made: { by: "key", at: Date.now() } }, card)); return out; });
    assert.deepEqual(answers, TYPES.map(() => ({ error: INPUT_MADE, refused: INPUT_MADE })));
    const mouse = await typing(async (bg) => [await bg.send({ type: "MAY_DECIDE", made: { by: "pointer", at: Date.now() } }, card)]);
    assert.deepEqual(mouse.answers, [{ data: true }]);
});

test("a Stop by the mouse ends the run that is typing, and one by a key does not", T, async () => {
    const stop = (by) => typing(async (bg, hash) => [await bg.send({ type: "CANCEL_RUN", payload: { runId: hash }, made: { by, at: Date.now() } }, card)]);
    const key = await stop("key");
    assert.deepEqual(key.answers, [{ error: INPUT_MADE, refused: INPUT_MADE }]);
    assert.equal(key.keys, 6, "every character was typed");
    const mouse = await stop("pointer");
    assert.deepEqual(mouse.answers, [{ ok: true }]);
    assert.ok(mouse.keys < 6, `typing went on: ${mouse.keys} keys`);
});

test("while a run clicks, an answer made by the pointer is refused at the door, and one by a key passes it", T, async () => {
    const { answers } = await typing(async (bg) => { const out = []; for (const by of ["pointer", "key"]) out.push(await bg.send({ type: "MAY_DECIDE", made: { by, at: Date.now() } }, card)); return out; }, { name: "click", args: { selector: "#cv" } });
    assert.deepEqual(answers, [{ error: INPUT_MADE, refused: INPUT_MADE }, { data: true }]);
});

// --- the ways out a refused person is told, while the tab still refuses ---

const CHAT = { url: "chrome-extension://test/chat.html", tab: { id: 900, url: "chrome-extension://test/chat.html" }, frameId: 0 };
const until = async (fn) => { for (let i = 0; i < 1500 && !fn(); i++) await new Promise((r) => setTimeout(r, 2)); return fn(); };
const TYPE = { name: "type", args: { selector: "@focus", text: "ab" } };

/** A person's run that typed into its tab and settled, so the worker remembers that tab's input. `more` goes to the harness. */
async function typed(more = {}) {
    const r = await wireRun(async () => {}, {
        calls: [TYPE], configExtra: { autoApproveReadonly: false }, keep: true,
        onDebuggerCommand: async (method) => ({
            "Page.getFrameTree": { frameTree: { frame: { id: "F1" } } }, "Page.createIsolatedWorld": { executionContextId: 77 },
            "Runtime.evaluate": { result: { objectId: "document" } }, "Runtime.callFunctionOn": { result: { objectId: "el" } },
            "DOM.describeNode": { node: { nodeName: "TEXTAREA", backendNodeId: 1 } } })[method] ?? {},
        pageAnswer: async (m) => (m.payload.finish || m.payload.precheck || m.payload.readonlyTry || m.payload.renderOnly ? { result: "" } : { result: "", cdpType: { text: "ab" } }),
        ...more,
    });
    assert.ok(r.bg.debuggerCalls.some((c) => JSON.stringify(c).includes("Input.dispatchKeyEvent")), "control: keys were sent");
    return r;
}
/** The tab's own UI asks the worker with no known origin: what it is told, or true when it is taken. */
const ask = async (bg, sender = card) => { const a = plain(await bg.send({ type: "MAY_DECIDE", made: null }, sender)); return a.error ?? a.data; };
/** Send a command on the sessions port as `sender`, and return the worker's result. */
async function command(bg, sender, cmd) {
    const port = bg.connect("ml-sessions", sender);
    port.send({ type: "cmd", id: 1, command: cmd, made: null });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 1)), "the command was answered");
    return plain(port.messages.find((m) => m.type === "result" && m.id === 1).result);
}

test("an approval card the tab refuses is answered from the chat page", T, async () => {
    let bg, held, said, taken;
    const r = await typed({
        calls: [TYPE, TYPE], beforeModel: async (_n, b) => { bg = b; },
        // The first call's card is answered by the harness, the second's here.
        holdGates: (e) => { if (held === undefined) { held = null; return false; } if (held === null && e.seq !== undefined && bg.debuggerCalls.length) held = e; return !!held; },
        onEvent: (e) => { if (held && !said && e.awaitingApproval && e.seq === held.seq) { said = true; setTimeout(async () => {
            const answer = { type: "SET_APPROVAL", payload: { runId: held.id, seq: held.seq, decision: true }, made: null };
            taken = { card: plain(await bg.send(answer, card)), port: await command(bg, card, { type: "approval.answer", session: { runtime: "local", hash: held.id }, seq: held.seq, decision: "approve" }) };
            taken.still = await ask(bg);
            taken.chat = await command(bg, CHAT, { type: "approval.answer", session: { runtime: "local", hash: held.id }, seq: held.seq, decision: "approve" });
        }, 0); } },
    });
    assert.ok(held, "control: the second call waited for its card");
    assert.ok(await until(() => taken?.chat), "control: it was answered");
    assert.deepEqual(taken.card, { error: UNKNOWN, refused: UNKNOWN });
    assert.deepEqual(taken.port, { ok: false, error: { code: "conflict", message: UNKNOWN } });
    assert.equal(taken.still, UNKNOWN, "the tab still refuses when the chat page answers");
    assert.equal(taken.chat.ok, true, JSON.stringify(taken.chat));
    assert.ok(r.toolResults.length === 2 && !/denied|rejected/i.test(r.toolResults[1]), r.toolResults[1]);
});

test("a message the tab's box refuses is taken from the chat page", T, async () => {
    const { bg, asked, hash } = await typed();
    const send = { type: "session.send", session: { runtime: "local", hash }, text: "and then this" }, before = asked.length;
    const got = () => asked.slice(before).some((ms) => JSON.stringify(ms).includes("and then this"));
    assert.deepEqual(await command(bg, card, send), { ok: false, error: { code: "conflict", message: UNKNOWN } });
    assert.equal(plain(await bg.send({ type: "USER_RUN_ACTION", payload: { runId: hash, action: "message", text: "and then this" }, made: null }, card)).error, UNKNOWN);
    assert.equal(await ask(bg), UNKNOWN);
    assert.equal(got(), false);
    const chat = await command(bg, CHAT, send);
    assert.equal(chat.ok, true, JSON.stringify(chat));
    assert.ok(await until(got), "the model was sent it");
});

test("a setting the tab refuses is taken from the chat page, which draws the same settings", T, async () => {
    const { bg } = await typed(), edit = { type: "SITE_ACCESS", payload: { edit: { op: "allow", origin: "https://a.test", scope: "always" } }, made: null };
    const has = () => JSON.stringify(bg.localStore).includes("https://a.test");
    assert.deepEqual(plain(await bg.send(edit, card)), { error: UNKNOWN, refused: UNKNOWN });
    assert.equal(has(), false);
    assert.equal(await ask(bg, CHAT), true, "a setting the page writes itself is asked for first");
    assert.equal(plain(await bg.send(edit, CHAT)).error, undefined);
    assert.ok(await until(has), "it is stored");
    const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(read("../src/chat-ext.tsx"), /import \{[^}]*\bSettings\b[^}]*\} from "\.\/sidebar\/settings\/settings"/);
    assert.match(read("../src/sidebar/settings/settings.tsx"), /export function Settings\(\{ layout = "tabs" \}: \{ layout\?: SettingsLayout \} = \{\}\)/, "its layout is all a surface can choose");
});

test("a start card the tab refuses: the same page in a new tab holds no remembered input, and its card is taken", T, async () => {
    const asks = [], page = (id) => ({ tab: { id, url: SITE.url }, frameId: 0, url: SITE.url, origin: new URL(SITE.url).origin });
    const origin = new URL(SITE.url).origin;
    const { bg, asked } = await typed({ onEvent: (e) => { if (e.kind === "agent-start-ask") asks.push(plain(e.ask)); }, local: { ml_site_schema: 2, ml_site_always: [origin], ml_site_agents: { [origin]: "ask" } } });
    const start = async (id, runId) => {
        const n = asks.length;
        const run = bg.send({ type: "START_RUN", payload: { runId: runIdOf(runId), task: `task of ${runId}`, systemPrompt: "S", tools: [], model: "default-model", think: null, maxSteps: 2, autoApprovePython: false, autoApproveReadonly: false, surface: "off" } }, page(id));
        assert.ok(await until(() => asks.length > n), `control: tab ${id} shows its start card`);
        return { run, answer: { type: "SET_START_APPROVAL", payload: { requestId: asks.at(-1).requestId, decision: "allow" }, made: null } };
    };
    const old = await start(SITE.id, "r-old");
    const reached = (runId) => asked.some((ms) => JSON.stringify(ms).includes(`task of ${runId}`));
    assert.deepEqual(plain(await bg.send(old.answer, page(SITE.id))), { error: UNKNOWN_START, refused: UNKNOWN_START });
    const fresh = await start(SITE.id + 50, "r-new");
    assert.equal(await ask(bg, { ...card, tab: { id: SITE.id + 50, url: SITE.url } }), true, "nothing is remembered of the new tab");
    assert.equal(reached("r-new"), false, "control: it waits for its card");
    const a = plain(await bg.send(fresh.answer, page(SITE.id + 50)));
    assert.equal(a.error, undefined);
    assert.equal(a.data, true, "the ask was resolved");
    assert.ok(await until(() => reached("r-new")), "the run starts in the new tab: the model is sent its task");
    assert.equal(plain(await fresh.run).error, undefined);
    assert.equal(reached("r-old"), false, "and the refused one has not started");
    assert.equal(await ask(bg), UNKNOWN, "and the old tab still refuses");
});

test("the worker forgets a tab's input when the tab is closed, when the browser gives it a new id, and when the worker itself stops", T, async () => {
    const closed = await typed();
    assert.equal(await ask(closed.bg), UNKNOWN);
    closed.bg.closeTab(SITE.id);
    assert.equal(await ask(closed.bg), true, "closed");
    const swapped = await typed({ openTabs: [{ ...SITE }] }), at = (id) => ({ ...card, tab: { id, url: SITE.url } });
    assert.equal(await ask(swapped.bg), UNKNOWN);
    swapped.bg.replaceTab(SITE.id, 77);
    assert.equal(await ask(swapped.bg, at(77)), true, "the new id has no record");
    assert.equal(await ask(swapped.bg, at(SITE.id)), true, "and the old one's is gone");
    const { loadBackground } = createRequire(import.meta.url)("./helpers");
    assert.equal(await ask(loadBackground({})), true, "a worker started again remembers none");
});

test("a completion in the bench's editor is refused in a tab with remembered input, and goes on from the chat page", T, async () => {
    const { bg, pyRuns } = await typed(), before = pyRuns.length;
    const complete = { type: "PYTHON_EXEC", payload: { code: "a.", hardened: true, complete: { line: 1, column: 2 } }, made: null };
    assert.equal(isRead(complete), false);
    assert.equal(plain(await bg.send(complete, card)).error, UNKNOWN);
    assert.equal(pyRuns.length, before, "the sandbox was not asked");
    assert.equal(plain(await bg.send(complete, CHAT)).error, undefined);
    assert.equal(pyRuns.length, before + 1, "control: from the chat page it was");
});
