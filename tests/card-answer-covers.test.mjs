// card-answer-covers.test.mjs — every layer of ours that can lie over an approval card's answers is known to the hold, and its going starts the hold.
// guards: src/sidebar/transcript/answer-covers.ts coversAny
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const { COVERS, NO_COVERS, coversAny, coverOutside, watchCovers } = await import("../src/sidebar/transcript/answer-covers.ts");
const { answerHold } = await import("../src/sidebar/transcript/answer-hold.ts");
const { DECK_INPUT_HOLD_MS } = await import("../src/task-ask-deck.ts");

/** Every selector of the surfaces' stylesheets that draws a layer: fixed, or placed with a z-index of 0 or more. */
function layers() {
    const out = new Set();
    for (const f of ["src/sidebar/sidebar.css", "src/chat/chat.css"]) {
        const css = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
        for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            const z = /z-index:\s*(-?\d+)/.exec(body), at = /position:\s*(fixed|absolute|sticky)/.exec(body)?.[1];
            if (at === "fixed" ? !(z && +z[1] < 0) : at && z && +z[1] >= 0) for (const s of sel.split(",")) out.add(s.trim().replace(/\s+/g, " "));
        }
    }
    return [...out];
}
/** The classes of a selector's last part. */
const own = (sel) => sel.split(/[\s>]+/).at(-1).match(/\.[\w-]+/g) ?? [];
const isCover = (sel) => COVERS.some((c) => own(c).every((k) => own(sel).includes(k)));

// --- the list ---

test("ENUMERATED: every layer of the stylesheets is in one of the two lists, and no list names one that is gone", () => {
    const all = layers();
    assert.ok(all.length > 40, "control: the stylesheets were read");
    assert.deepEqual(all.filter((l) => !isCover(l) && !(l in NO_COVERS)), [], "a new layer: put it in COVERS, or in NO_COVERS with why");
    assert.deepEqual(all.filter((l) => isCover(l) && l in NO_COVERS), []);
    assert.deepEqual(Object.keys(NO_COVERS).filter((l) => !all.includes(l)), []);
    const css = ["src/sidebar/sidebar.css", "src/chat/chat.css"].map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n");
    assert.deepEqual(COVERS.filter((c) => !css.includes(c)), []);
});

// --- what covers ---

/** A card whose one answer stands at 100..160 x 500..524, and a layer over the page. */
function page(cls, box) {
    const doc = new JSDOM(`<div class="appr-row"><button class="appr-btn"></button></div>`).window.document;
    const rect = (l, t, w, h) => () => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h });
    const row = doc.querySelector(".appr-row"), layer = doc.createElement("div");
    row.querySelector("button").getBoundingClientRect = rect(100, 500, 60, 24);
    layer.className = cls;
    layer.getBoundingClientRect = rect(...box);
    return { doc, row, layer };
}

test("ENUMERATED: each cover counts where it lies over an answer, and not beside it, with no size, or around the card", () => {
    for (const c of COVERS) {
        const cls = own(c).map((k) => k.slice(1)).join(" ");
        const over = page(cls, [0, 0, 400, 800]);
        assert.equal(coversAny(over.row), false, c);
        over.doc.body.append(over.layer);
        assert.equal(coversAny(over.row), true, c);
        over.layer.remove();
        assert.equal(coversAny(over.row), false, c);
        over.doc.body.append(over.layer); over.layer.append(over.row);
        assert.equal(coversAny(over.row), false, `${c} around the card`);
        for (const box of [[160, 0, 200, 800], [0, 0, 400, 500], [100, 500, 0, 0]]) {
            const beside = page(cls, box);
            beside.doc.body.append(beside.layer);
            assert.equal(coversAny(beside.row), false, `${c} at ${box}`);
        }
    }
});

test("the shell's menu, drawn outside the frame, covers while it is open", () => {
    const { row } = page("x", [0, 0, 1, 1]);
    coverOutside("menu", true);
    assert.equal(coversAny(row), true);
    coverOutside("menu", false);
    assert.equal(coversAny(row), false);
});

// --- a cover that goes, with no frame drawn while it was up ---

const OVER = [0, 0, 400, 800], BESIDE = [160, 0, 200, 800];
const reported = () => new Promise((r) => setTimeout(r, 0));
/** A watched card and a layer of `cls`; `told` counts what the watch reported. */
function watched(cls, box) {
    const p = page(cls, box), told = [];
    return { ...p, told, w: watchCovers(p.row, () => told.push(1)) };
}

test("ENUMERATED: each cover that lay over an answer, or that no frame showed, is reported once when it goes", async () => {
    for (const c of COVERS) for (const looked of [true, false]) {
        const { doc, layer, told, w } = watched(own(c).map((k) => k.slice(1)).join(" "), looked ? OVER : BESIDE);
        doc.body.append(layer);
        if (looked) w.look(); else await reported();
        assert.equal(told.length, 0, `${c}: up`);
        layer.remove();
        await reported();
        assert.equal(told.length, 1, `${c}, looked at: ${looked}`);
        w.stop();
    }
});

test("one seen beside the answers is not reported, unless it has moved over them since and was seen there", async () => {
    const { doc, layer, told, w } = watched("menu", BESIDE);
    doc.body.append(layer); w.look(); layer.remove();
    await reported();
    assert.equal(told.length, 0);
    doc.body.append(layer); w.look();
    layer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 });
    w.look(); layer.remove();
    await reported();
    assert.equal(told.length, 1);
    w.stop();
});

test("one that stops being a cover by its class, one inside what is taken out, and one gone before the browser reported it", async () => {
    const { doc, layer, told, w } = watched("fold-pop open", OVER);
    doc.body.append(layer);
    await reported();
    layer.className = "fold-pop";
    await reported();
    assert.equal(told.length, 1, "by its class");
    const around = doc.createElement("section");
    around.innerHTML = `<div class="menu"></div>`;
    doc.body.append(around);
    around.remove();   // nothing awaited: only the node taken out shows it was there
    await reported();
    assert.equal(told.length, 2, "inside what is taken out");
    layer.className = "menu"; doc.body.append(layer); layer.remove();
    w.now();
    assert.equal(told.length, 3, "asked for at a press, with nothing awaited");
    await reported();
    assert.equal(told.length, 3, "and told once");
    w.stop();
});

test("an outside layer's closing reaches a card that was never told it opened, and no card that is gone", () => {
    const { told, w } = watched("x", OVER);
    coverOutside("viewer", false);
    assert.equal(told.length, 1);
    w.stop();
    coverOutside("viewer", false);
    assert.equal(told.length, 1);
});

test("two outside layers: the card stays covered until both are closed", () => {
    const { row } = page("x", [0, 0, 1, 1]);
    coverOutside("menu", true); coverOutside("viewer", true); coverOutside("menu", false);
    assert.equal(coversAny(row), true);
    coverOutside("viewer", false);
    assert.equal(coversAny(row), false);
});

// --- the hold after a cover ---

const T0 = 1_000_000, OPEN = T0 + DECK_INPUT_HOLD_MS, YES = { name: "yes" };
const at = (covered) => ({ at: new Map([[YES, { x: 100, y: 500 }]]), scrolled: 0, height: 900, covered });

test("the answers take no press while covered, nor for the length of the hold after the cover is gone, then they do", () => {
    for (const own of [false, true]) {
        const starts = [], h = answerHold(T0, own, () => starts.push(1));
        const press = (t, covered) => { h.down(YES, t); return h.accepts(YES, 1, at(covered), t); };
        for (let t = T0; t <= OPEN + 100; t += 16) h.sample(at(false), t);
        assert.equal(press(OPEN + 100, false), true, "control: open before");
        h.sample(at(true), OPEN + 200);
        assert.equal(press(OPEN + 200, true), false, "covered");
        assert.equal(h.accepts(YES, 0, at(true), OPEN + 201), false, "a key press, covered");
        assert.equal(press(OPEN + 210, false), false, "gone, and no frame drawn since");
        assert.equal(starts.length, 0);
        const gone = OPEN + 216;
        h.sample(at(false), gone);
        assert.equal(starts.length, 1, "the hold starts once, so the answers dim");
        assert.equal(h.left(gone), DECK_INPUT_HOLD_MS);
        assert.equal(press(gone + DECK_INPUT_HOLD_MS - 1, false), false);
        assert.equal(h.accepts(YES, 0, at(false), gone + DECK_INPUT_HOLD_MS - 1), false, "a key press, held");
        h.sample(at(false), gone + DECK_INPUT_HOLD_MS);
        assert.equal(press(gone + DECK_INPUT_HOLD_MS, false), true);
        assert.equal(starts.length, 1);
    }
});

test("a cover told to be gone starts the hold with no sample taken while it was up", () => {
    const starts = [], h = answerHold(T0, false, () => starts.push(1));
    for (let t = T0; t <= OPEN + 100; t += 16) h.sample(at(false), t);
    h.down(YES, OPEN + 110);
    h.uncovered(at(false), OPEN + 120);
    assert.equal(h.accepts(YES, 1, at(false), OPEN + 121), false, "the press it broke into");
    h.down(YES, OPEN + 130);
    assert.equal(h.accepts(YES, 1, at(false), OPEN + 131), false, "the press after it");
    h.sample(at(false), OPEN + 136);
    assert.deepEqual([starts.length, h.left(OPEN + 136)], [1, DECK_INPUT_HOLD_MS - 16], "one start, counted from when it went");
    const later = OPEN + 120 + DECK_INPUT_HOLD_MS;
    h.down(YES, later);
    assert.equal(h.accepts(YES, 1, at(false), later), true);
});

test("a press that began before the cover answers nothing after it", () => {
    const h = answerHold(T0, false, () => {});
    for (let t = T0; t <= OPEN + 100; t += 16) h.sample(at(false), t);
    h.down(YES, OPEN + 110);
    h.sample(at(true), OPEN + 120); h.sample(at(false), OPEN + 136);
    assert.equal(h.accepts(YES, 1, at(false), OPEN + 136 + DECK_INPUT_HOLD_MS), false);
});
