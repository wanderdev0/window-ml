// press-hold.test.mjs — the hold a press puts on a scroller's follow (src/sidebar/press-hold.ts): every way a press can
// end ends it, once, and only after the release's click has had its turn.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<body></body>");
globalThis.window = dom.window;
const { holdWhilePressed, TAP_CLICK_MS } = await import("../src/sidebar/press-hold.ts");

const tick = () => new Promise((r) => setTimeout(r, 0));
const fire = (target, type, init = {}) => target.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: type !== "blur" }), init));

/** A scroller standing at `scrollTop` 100, with what was asked of it and how often it was released. */
function held() {
    const el = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    const inner = el.appendChild(dom.window.document.createElement("span"));
    const seen = { released: 0, scrolls: [] };
    el.scrollTop = 100;
    el.scrollTo = (to) => seen.scrolls.push(to);
    const hold = holdWhilePressed(el, () => { seen.released++; });
    return { el, inner, seen, hold, done: () => { hold.off(); el.remove(); } };
}

// --- a press holds the scroller where it stands ---

test("a press stops a smooth scroll where it stands and holds from there", () => {
    const { inner, seen, hold, done } = held();
    assert.equal(hold.at(), null);
    fire(inner, "pointerdown");
    assert.equal(hold.at(), 100);
    assert.deepEqual(seen.scrolls, [{ top: 100, behavior: "instant" }]);
    done();
});

test("a move with the button still down keeps the hold", async () => {
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown");
    fire(dom.window, "pointermove", { buttons: 1 });
    await tick();
    assert.equal(hold.at(), 100);
    assert.equal(seen.released, 0);
    done();
});

test("a scroll that was still a frame on is put back where the press found it", async () => {
    const { inner, seen, done } = held();
    const frames = [], had = dom.window.requestAnimationFrame;
    dom.window.requestAnimationFrame = (f) => frames.push(f);
    try {
        fire(inner, "pointerdown");
        inner.parentElement.scrollTop = 109;
        frames.shift()();
        assert.deepEqual(seen.scrolls, [{ top: 100, behavior: "instant" }, { top: 100, behavior: "instant" }]);
    } finally { dom.window.requestAnimationFrame = had; done(); }
});

test("a press on what the follow keeps in place holds nothing, and a press beside it does", async () => {
    const { el, inner, seen, hold, done } = held();
    hold.off();
    const card = el.appendChild(dom.window.document.createElement("b"));
    const h = holdWhilePressed(el, () => { seen.released++; }, (t) => t === card);
    fire(card, "pointerdown");
    assert.equal(h.at(), null);
    assert.deepEqual(seen.scrolls, []);
    fire(dom.window, "pointerup");
    await tick();
    assert.equal(seen.released, 0);
    fire(inner, "pointerdown");
    assert.equal(h.at(), 100);
    h.off();
    done();
});

// --- every way a press ends ---

const ENDINGS = [
    ["a release inside or outside the scroller", () => fire(dom.window.document.body, "pointerup")],
    ["a cancelled pointer", () => fire(dom.window.document.body, "pointercancel")],
    ["a window that loses focus", () => fire(dom.window, "blur")],
    ["lost pointer capture", (inner) => fire(inner, "lostpointercapture")],
    ["a context menu", (inner) => fire(inner, "contextmenu")],
    ["a move with no button down, after a release nothing heard", () => fire(dom.window, "pointermove", { buttons: 0 })],
];
for (const [what, end] of ENDINGS) {
    test(`${what} ends the hold, once, after the event's own turn`, async () => {
        const { inner, seen, hold, done } = held();
        fire(inner, "pointerdown");
        end(inner);
        assert.equal(hold.at(), 100, "still held while the click is dispatched");
        assert.equal(seen.released, 0);
        await tick();
        assert.equal(hold.at(), null);
        assert.equal(seen.released, 1);
        end(inner);
        await tick();
        assert.equal(seen.released, 1, "an ending with nothing held releases nothing");
        done();
    });
}

// --- a tap's click comes after its release, in a task of its own ---

for (const pointerType of ["touch", "pen"]) {
    test(`${pointerType}: the hold lasts from the release until the click has had its turn`, async () => {
        const { inner, seen, hold, done } = held();
        fire(inner, "pointerdown", { pointerType });
        fire(inner, "pointerup", { pointerType });
        fire(inner, "lostpointercapture", { pointerType });
        await new Promise((r) => setTimeout(r, 60));
        assert.deepEqual([hold.at(), seen.released], [100, 0], "released, and its click not heard yet");
        let during;
        inner.addEventListener("click", () => { during = hold.at(); });
        fire(inner, "click");
        await tick();
        assert.deepEqual([during, hold.at(), seen.released], [100, null, 1]);
        done();
    });
}

test("touch: a release that no click follows ends the hold once, after TAP_CLICK_MS", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown", { pointerType: "touch" });
    fire(inner, "pointerup", { pointerType: "touch" });
    t.mock.timers.tick(TAP_CLICK_MS - 1);
    assert.deepEqual([hold.at(), seen.released], [100, 0]);
    t.mock.timers.tick(1);
    assert.deepEqual([hold.at(), seen.released], [null, 1]);
    fire(inner, "click");
    t.mock.timers.tick(TAP_CLICK_MS);
    assert.equal(seen.released, 1, "a later click releases nothing");
    done();
});

test("touch: a finger that scrolled (pointercancel) ends the hold at once", async () => {
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown", { pointerType: "touch" });
    fire(inner, "pointercancel", { pointerType: "touch" });
    await tick();
    assert.deepEqual([hold.at(), seen.released], [null, 1]);
    done();
});

test("touch: the click of a first tap does not end the hold of a second press", async () => {
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown", { pointerType: "touch" });
    fire(inner, "pointerup", { pointerType: "touch" });
    fire(inner, "pointerdown", { pointerType: "touch" });
    fire(inner, "click");
    await tick();
    assert.deepEqual([hold.at(), seen.released], [100, 0]);
    done();
});

test("touch: off() between the release and the click releases nothing", async () => {
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown", { pointerType: "touch" });
    fire(inner, "pointerup", { pointerType: "touch" });
    hold.off();
    fire(inner, "click");
    await tick();
    assert.deepEqual([hold.at(), seen.released], [null, 0]);
    done();
});

test("a second press before the first is released keeps the hold", async () => {
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown");
    fire(dom.window, "pointerup");
    fire(inner, "pointerdown");
    await tick();
    assert.equal(hold.at(), 100);
    assert.equal(seen.released, 0);
    done();
});

test("off() forgets a press and hears no later one", async () => {
    const { inner, seen, hold, done } = held();
    fire(inner, "pointerdown");
    fire(dom.window, "pointerup");
    hold.off();
    await tick();
    fire(inner, "pointerdown");
    assert.equal(hold.at(), null);
    assert.equal(seen.released, 0);
    done();
});
