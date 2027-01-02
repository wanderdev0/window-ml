// use-close.test.mjs — a disclosure's body is removed when its own closing animation has ended, with an upper limit (src/sidebar/use-close.ts).

import { test, before } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, useRef, useCloseAnimation, host;
/** the duration the surface declares, as the hook reads it off the element */
let declared = 40;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node });
    globalThis.getComputedStyle = () => ({ getPropertyValue: () => String(declared) });
    host = dom.window.document.getElementById("root");
    ({ h, render } = require_("preact"));
    ({ useRef } = require_("preact/hooks"));
    ({ useCloseAnimation } = await import("../src/sidebar/use-close.ts"));
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** poll until `ok()`, failing after `cap` ms */
const until = async (ok, what, cap = 5000) => { for (const end = Date.now() + cap; !ok();) { assert.ok(Date.now() < end, what); await wait(5); } };

/** a stand-in CSS animation on whatever carries `sel` under the root: `finished` settles when the test says */
function anim(sel, { name = "close", endTime = 400 } = {}) {
    let settle, fail;
    const a = { sel, animationName: name, playState: "running", effect: { target: null, getComputedTiming: () => ({ endTime }) } };
    a.finished = new Promise((r, j) => { settle = r; fail = j; });
    a.finished.catch(() => {});
    a.finish = () => { a.playState = "finished"; settle(a); };
    a.cancel = () => { a.playState = "idle"; fail(new Error("AbortError")); };
    return a;
}

/** A root with a body that carries `closing` while it closes. `anims` is what the root reports running under it (null: no Web Animations). */
function mount(anims = []) {
    const m = { anims, api: null };
    const Probe = () => {
        const ref = useRef(null);
        m.api = useCloseAnimation(ref);
        const setRef = (el) => {
            ref.current = el;
            if (el && m.anims) el.getAnimations = () => m.anims.filter((a) => a.playState !== "idle").map((a) => { a.effect.target = el.querySelector(a.sel); return a; });
        };
        return h("div", { ref: setRef }, h("div", { class: `body${m.api.closing ? " closing" : ""}` }, h("span", { class: "spin" })));
    };
    render(h(Probe), host);
    m.closing = () => host.querySelector(".body").classList.contains("closing");
    m.unmount = () => render(null, host);
    return m;
}

// --- the body is held until its own closing animation has ended ---
test("a closing animation that runs past the declared time keeps the body until it ends", async () => {
    declared = 40;
    const a = anim(".body");
    const m = mount([a]);
    let n = 0;
    m.api.close(() => n++);
    await wait(150);                                   // well past the declared 40 ms: the animation started late
    assert.equal(n, 0, "removed while its close was still running");
    assert.equal(m.closing(), true);
    a.finish();
    await until(() => n === 1, "the close never completed after the animation ended");
    await until(() => !m.closing(), "still closing");
    m.unmount();
});

test("only the closing animations hold the close: one on another descendant, a transition, or an infinite one does not", async () => {
    declared = 40;
    const close = anim(".body");
    const other = anim(".spin", { name: "spin-in" });
    const transition = anim(".body"); delete transition.animationName;
    const forever = anim(".body", { endTime: Infinity });
    const m = mount([close, other, transition, forever]);
    let n = 0;
    m.api.close(() => n++);
    await wait(80);
    close.finish();
    await until(() => n === 1, "held by an animation that is not closing anything", 500);
    m.unmount();
});

// --- the upper limit ---
test("a closing animation that never ends does not keep the body for ever", async () => {
    declared = 40;
    const m = mount([anim(".body")]);
    let n = 0;
    const from = Date.now();
    m.api.close(() => n++);
    await until(() => n === 1, "never removed", 8000);
    assert.ok(Date.now() - from >= 1000, "the limit allows a late animation well past the declared time");
    m.unmount();
});

test("a closing animation that is cancelled lets the body go, and one cancelled and started again is waited for", async () => {
    declared = 40;
    const a = anim(".body");
    const m = mount([a]);
    let n = 0;
    m.api.close(() => n++);
    await wait(60);
    const again = anim(".body");
    m.anims.push(again); a.cancel();
    await wait(60);
    assert.equal(n, 0, "the restarted close is still running");
    again.cancel();
    await until(() => n === 1, "a cancelled close kept the body", 500);
    m.unmount();
});

test("nothing animating, or no Web Animations, closes on the declared time; no declared time closes in the same tick", async () => {
    declared = 40;
    for (const anims of [[], null]) {                  // never started, and jsdom as it is
        const m = mount(anims);
        let n = 0;
        m.api.close(() => n++);
        assert.equal(n, 0, "not before the declared time");
        await until(() => n === 1, "never removed", 500);
        m.unmount();
    }
    declared = 0;
    const m = mount([anim(".body")]);
    let n = 0;
    m.api.close(() => n++);
    assert.equal(n, 1, "the same tick");
    m.unmount();
});

// --- no late callback ---
test("cancel() during a close drops it: the reopened body is not closed afterwards", async () => {
    declared = 30;
    const m = mount(null);
    let n = 0;
    m.api.close(() => n++);
    await wait(5);
    m.api.cancel();
    await wait(90);
    assert.equal(n, 0);
    m.unmount();
});

test("a second close() during a close completes with the first: nothing is left to close a body reopened after it", async () => {
    declared = 60;
    const m = mount(null);
    const at = [];
    m.api.close(() => at.push("first"));
    await wait(30);
    m.api.close(() => at.push("second"));
    await until(() => at.includes("first"), "never removed", 500);
    assert.deepEqual(at, ["first", "second"], "both run when the close completes, none later");
    await wait(120);                                   // the body could have been opened again by now
    assert.deepEqual(at, ["first", "second"]);
    m.unmount();
});

test("unmounting during a close drops its callback", async () => {
    declared = 30;
    const m = mount(null);
    let n = 0;
    m.api.close(() => n++);
    await wait(5);
    m.unmount();
    await wait(90);
    assert.equal(n, 0);
});
