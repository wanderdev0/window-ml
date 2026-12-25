// Which of the chat page's three layouts a window gets (src/chat/narrow.ts): the rule over every combination of the
// facts it reads, and the hook that follows a live change of them. Rendered for real in jsdom over a scripted matchMedia.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let layoutOf, useLayout, NARROW_PX, h, render, act;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    ({ h, render } = require_("preact"));
    ({ act } = require_("preact/test-utils"));
    ({ layoutOf, useLayout, NARROW_PX } = await import("../src/chat/narrow.ts"));
});

// --- the rule, over every combination ---

test("layoutOf: every combination of width, pointer, hover and native shell", () => {
    const seen = [];
    for (const narrow of [false, true]) for (const coarse of [false, true]) for (const hoverNone of [false, true]) for (const native of [false, true]) {
        // The table: native is the phone whatever the width; wide is wide at any input; narrow is a phone only when the PRIMARY input is both coarse and unable to hover.
        const want = native ? "phone" : !narrow ? "wide" : coarse && hoverNone ? "phone" : "compact";
        assert.equal(layoutOf({ narrow, coarse, hoverNone, native }), want, JSON.stringify({ narrow, coarse, hoverNone, native }));
        seen.push(want);
    }
    assert.equal(seen.length, 16);
    assert.deepEqual([...new Set(seen)].sort(), ["compact", "phone", "wide"], "all three layouts are reachable");
});

test("layoutOf: the named cases a person would meet", () => {
    const at = (narrow, coarse, hoverNone, native) => layoutOf({ narrow, coarse, hoverNone, native });
    assert.equal(at(true, false, false), "compact", "a desktop browser in split view, and a touch laptop (its primary pointer is the trackpad)");
    assert.equal(at(true, true, true), "phone", "a phone, or a tablet in split view");
    assert.equal(at(false, true, true), "wide", "a tablet at full width");
    assert.equal(at(true, true, false), "compact", "a coarse pointer that can hover (a stylus tablet) is not a phone");
    assert.equal(at(true, false, true), "compact", "a fine pointer that cannot hover is not a phone");
});

test("layoutOf: the default (nothing reported narrow or touch) is wide, and the breakpoint is the one the panes use", () => {
    assert.equal(layoutOf({ narrow: false, coarse: false, hoverNone: false }), "wide");
    assert.equal(NARROW_PX, 760);
});

// --- the hook follows a live change, without a reload ---

/** A matchMedia whose answers a test sets, firing `change` on the lists that flip, as a browser does. */
function scriptedMedia(initial) {
    const state = { ...initial };   // { width, coarse, hoverNone }
    const lists = [];
    const answer = (q) => {
        const w = /max-width:\s*(\d+)px/.exec(q);
        if (w) return state.width <= Number(w[1]);
        if (/pointer:\s*coarse/.test(q)) return state.coarse;
        if (/hover:\s*none/.test(q)) return state.hoverNone;
        return false;
    };
    globalThis.matchMedia = (q) => {
        const mq = { media: q, get matches() { return answer(q); }, _on: new Set(),
            addEventListener(_t, fn) { this._on.add(fn); }, removeEventListener(_t, fn) { this._on.delete(fn); } };
        lists.push(mq);
        return mq;
    };
    return {
        set(next) {
            const before = lists.map((l) => l.matches);
            Object.assign(state, next);
            lists.forEach((l, i) => { if (l.matches !== before[i]) [...l._on].forEach((fn) => fn({ matches: l.matches })); });
        },
        listeners: () => lists.reduce((n, l) => n + l._on.size, 0),
    };
}

test("useLayout follows a width change and a pointer change live, on the same mounted node", async () => {
    const media = scriptedMedia({ width: 1200, coarse: false, hoverNone: false });
    let renders = 0;
    function Probe() { renders++; return h("p", { id: "layout" }, useLayout()); }
    const root = document.getElementById("root");
    await act(() => render(h(Probe, {}), root));
    const el = root.querySelector("#layout");
    assert.equal(el.textContent, "wide");
    await act(() => media.set({ width: 460 }));
    assert.equal(el.textContent, "compact", "the window was dragged narrow");
    await act(() => media.set({ coarse: true, hoverNone: true }));
    assert.equal(el.textContent, "phone", "the primary pointer became touch (a tablet docked, a keyboard unplugged)");
    await act(() => media.set({ hoverNone: false }));
    assert.equal(el.textContent, "compact", "a mouse that can hover came back");
    await act(() => media.set({ width: 1200 }));
    assert.equal(el.textContent, "wide", "and the window was widened again");
    sameNode(root.querySelector("#layout"), el, "one node throughout: nothing reloaded or remounted");
    assert.ok(renders >= 5);
    await act(() => render(null, root));
    assert.equal(media.listeners(), 0, "unmounting leaves no listener behind");
});

test("useLayout(native) is the phone at any width and with any pointer", async () => {
    scriptedMedia({ width: 1600, coarse: false, hoverNone: false });
    function Probe() { return h("p", { id: "layout" }, useLayout(true)); }
    const root = document.getElementById("root");
    await act(() => render(h(Probe, {}), root));
    assert.equal(root.querySelector("#layout").textContent, "phone");
    await act(() => render(null, root));
});
