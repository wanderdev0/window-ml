// trusted-window-ui-harness.mjs — the jsdom worlds, the person's events and the shared rows of the trusted-window UI tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, openSettings, untilUnheld } = require("./sidebar-helpers");
const jsdomUtils = require("jsdom/lib/generated/idl/utils.js");

/** How long one row may take. */
export const T = { timeout: 30000 };
/** The words of a refusal, as the worker sends them. */
export const REFUSED = "Not taken: the agent was typing or clicking in this tab. Answer again.";
/** Dispatch `ev` on `el` as the browser dispatches a person's input (`isTrusted`), which jsdom's own dispatch never is. */
export function fire(el, ev) {
    const e = jsdomUtils.implForWrapper(ev);
    e.isTrusted = true;
    jsdomUtils.implForWrapper(el)._dispatch(e);
    return ev;
}
/** A person's mouse or pointer event on `el`. */
export const mouse = (win, el, type, detail = 1) => fire(el, new win.MouseEvent(type, { bubbles: true, cancelable: true, detail }));
/** A person's key going down on `el`. */
export const keydown = (win, el, key, init = {}) => fire(el, new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
/** Press a button with the pointer, or by a key (the click Enter or Space makes has no press count). Returns the click. */
export function press(win, el, by) {
    assert.ok(el, "the control is drawn");
    if (by === "pointer") mouse(win, el, "pointerdown");
    return mouse(win, el, "click", by === "pointer" ? 1 : 0);
}
/** Input of the other kind than `by`, which changes nothing on the page. */
export function otherInput(win, by) {
    if (by === "pointer") keydown(win, win.document.body, "Shift");
    else mouse(win, win.document.body, "pointerup");
}
/** An event's time, as `made.at` carries it. */
export const atOf = (win, ev) => Math.round(Date.now() - (win.performance.now() - ev.timeStamp));
/** `message` says it was made by `by`, at the time of `ev`. */
export function assertMade(win, message, by, ev, what = "the message") {
    assert.ok(message.made, `${what} says nothing made it: ${JSON.stringify(message)}`);
    assert.equal(message.made.by, by, what);
    assert.ok(Number.isFinite(message.made.at), `${what}: at is a number`);
    // Counted back from two clocks read one after the other (made.ts), so it is the event's time to within that; the worker allows 250 ms.
    assert.ok(Math.abs(message.made.at - atOf(win, ev)) <= 20, `${what}: at is the event's time, ${message.made.at} for ${atOf(win, ev)}`);
}
/** Poll until `pred` holds, letting the world's tasks run; throws when it does not. */
export async function until(pred, what, tries = 600) {
    for (let i = 0; i < tries; i++) {
        const v = pred();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`timed out waiting for ${what}`);
}
/** Let what a handler started run to its end: a few turns of the task queue. */
export const turns = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** A promise the row settles when it chooses. */
export const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
/**
 * The app in one surface with every message it sends kept: `sent` to the worker, `posted` to its host. `answer(m)` plays
 * the worker for the types it returns something (or a promise) for; the rest go to the helper's own stand-in.
 */
export async function ui({ card = false, answer = () => undefined, sync = {}, ...opts } = {}) {
    const w = await loadSidebarWorld({ ...opts, sync: { model: "m", ...(card ? { debugMode: "off" } : {}), ...sync } });
    const win = w.window, sent = [], posted = [];
    // The frame has an origin of its own in the browser, and drafts are kept in its localStorage; this jsdom has none.
    const kept = new Map();
    Object.defineProperty(win, "localStorage", { configurable: true, value: {
        getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k),
        key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } } });
    const u = { w, win, doc: win.document, sent, posted, answer };
    const real = win.chrome.runtime.sendMessage;
    win.chrome.runtime.sendMessage = (m, cb) => {
        sent.push(m);
        const a = u.answer(m);
        if (a === undefined) { real(m, cb); return cb ? undefined : Promise.resolve(undefined); }
        if (!cb) return Promise.resolve(a);
        if (typeof a.then === "function") a.then(cb); else cb(a);
    };
    win.postMessage = (d) => posted.push(d);
    if (card) await w.raw({ __mlSidebarSurface: "card" });
    u.$ = (sel) => win.document.querySelector(sel);
    u.$$ = (sel) => [...win.document.querySelectorAll(sel)];
    u.el = (sel) => until(() => u.$(sel), sel);
    u.button = (label, within = "") => until(() => u.$$(`${within} button`).find((b) => b.textContent.replace(/\s+/g, " ").trim().startsWith(label)), `the ${label} button`);
    u.toHost = (kind) => posted.filter((m) => m.__mlSidebarApp === kind);
    u.ofType = (type) => sent.filter((m) => m.type === type);
    u.type = async (el, value) => { el.value = value; el.dispatchEvent(new win.Event("input", { bubbles: true })); await w.flush(); };
    u.row = async () => { (await u.el(".row")).click(); await w.tick(); };
    return u;
}
/** A step waiting at its gate. */
export const STEP = { seq: 0, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#d" },
    renderIn: { type: "action", verb: "Click", kind: "button", target: "Delete", selector: "#d" } };
/** What a gate offers to keep. */
export const GRANTS = { grants: [{ kind: "fetch-url", urls: ["https://a.test/x"] }] };
/** A world with one run waiting at a gate: the corner card, or the transcript with the run open. */
export async function gated({ card, step = {}, ...opts }) {
    const u = await ui({ card, ...opts });
    await u.w.dispatch(agentStart("g1", "do it"));
    await u.w.dispatch(agentStep("g1", 1, { ...STEP, ...step }));
    await u.w.flush();
    if (!card) { await u.row(); await u.w.flush(); }
    await untilUnheld(u.doc);
    return u;
}
/** The facts of a shell call an ask is about. */
export const SH_FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
/** An ask's id. */
export const ASK_ID = `a${"1".repeat(24)}`;
/** A pending shell ask. */
export const shAsk = (over = {}) => ({ id: ASK_ID, kind: "sh", facts: SH_FACTS, state: "pending", raisedAt: 1000, ...over });
/** A world with one run whose running step is asking about a call it made. */
export async function nested({ card, ask = {} }) {
    const u = await ui({ card });
    await u.w.dispatch(agentStart("n1", "do it"));
    await u.w.dispatch(agentStep("n1", 1, { seq: 1, tool: "exec", arguments: { js: "x" }, pending: true, asks: [shAsk(ask)] }));
    await u.w.flush();
    if (!card) { await u.row(); await u.w.flush(); const head = u.$(".astep.tool .astep-head"); if (head && !u.$(".astep-approve.ask")) { head.click(); await u.w.flush(); } }
    await untilUnheld(u.doc);
    return u;
}
/** A world with a detached task's ask on the deck under a finished run. */
export async function decked() {
    const u = await ui({});
    await u.w.dispatch(agentStart("d1", "count"));
    await u.w.dispatch(agentStep("d1", 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "x" }, result: "detached: running as task t1" }));
    await u.w.dispatch(agentResult("d1", "started it", 3));
    await u.w.dispatch({ kind: "agent-task-ask", id: "d1", ts: Date.now(), save: true, session: { hash: "d1", turn: 0 },
        ask: { id: ASK_ID, kind: "sh", facts: SH_FACTS, state: "pending", raisedAt: Date.now(), task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 1000 }, expiresAt: Date.now() + 300_000 } });
    await u.row();
    await u.w.flush();
    return u;
}
/** Wait out the deck's hold on its buttons after a card arrives. */
export const unheld = (u) => until(() => { const b = u.$(".task-ask-card .appr-btn.yes"); return b && b.getAttribute("aria-disabled") === null; }, "the deck's hold to end");
/** Let the app finish redrawing: until nothing has changed for eight looks in a row, at most a hundred looks. */
export async function settled(u) {
    let changes = 0, seen = 0, quiet = 0;
    const watch = new u.win.MutationObserver(() => { changes++; });
    watch.observe(u.doc, { subtree: true, childList: true, attributes: true, characterData: true });
    for (let i = 0; i < 100 && quiet < 8; i++) {
        await new Promise((r) => setTimeout(r, 10));
        quiet = changes === seen ? quiet + 1 : 0;
        seen = changes;
    }
    watch.disconnect();
}
/** One row per control, pressed by the pointer and by a key. `msg` is the message the press sends. */
export function pressRows(rows) {
    for (const { name, world, control, msg, by: kinds = ["pointer", "key"] } of rows) {
        for (const by of kinds) {
            test(`${name}: by ${by === "key" ? "a key" : "the pointer"}`, T, async () => {
                const u = await world();
                try {
                    const el = await control(u);
                    const ev = press(u.win, el, by);
                    const m = await until(() => msg(u), `the message of ${name}`);
                    assertMade(u.win, m, by, ev, name);
                } finally {
                    await settled(u);
                    u.win.close();
                }
            });
        }
    }
}
/** The first approval given to the host. */
export const approval = (u) => u.toHost("approval")[0];
/** The settings drawn in a tab, opened at `tab`. */
export const settings = async (tab, opts = {}) => { const u = await ui(opts); await openSettings(u.w, tab); await u.w.flush(); await u.w.flush(); return u; };
/** Find the sent message of `type` whose payload `has` accepts. */
export const decides = (type, has) => (u) => u.ofType(type).find((m) => has(m.payload || {}));
/** The section with this title, opened. */
export const section = async (u, title) => until(() => u.$$("details.set-section").find((d) => d.querySelector("summary").textContent.includes(title)), title);
/** How the worker takes MAY_DECIDE: refuses it, lets it through, or is not there. */
export const WORKER = {
    refuses: () => ({ refused: REFUSED, error: REFUSED }),
    "lets it": () => ({ data: true }),
    "is not there": () => Promise.reject(new Error("Could not establish connection. Receiving end does not exist.")),
};
