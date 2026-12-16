// mobile-sheet-open.test.mjs — the phone app's bottom sheets (mobile/src/sheet-open.ts): a sheet owns the screen, and so
// Android's Back, from the moment its open animation STARTS until it has gone. Back went to the session layer behind a
// sheet still sliding in, which closed the session and left an empty sheet and its backdrop stuck over the list.
import { test } from "node:test";
import assert from "node:assert/strict";

const S = await import("../mobile/src/sheet-open.ts");

let n = 0;
/** A sheet id no other row has used: the phases are module state, shared by every row. */
const fresh = () => `sheet-${++n}`;

/** Drive a fresh sheet into `phase` through the library's own callbacks, in the order BottomSheetModal fires them. */
function sheetIn(phase) {
    const id = fresh();
    const ev = S.sheetEvents(id);
    if (phase === "opening" || phase === "open" || phase === "closing") ev.onAnimate(-1, 0);
    if (phase === "open" || phase === "closing") ev.onChange(0);
    if (phase === "closing") ev.onAnimate(0, -1);
    assert.equal(S.sheetPhase(id), phase, `set-up reached ${phase}`);
    return { id, ev };
}

/** Bring every sheet a row left behind back to closed, so the next row starts from an empty screen. */
function clearAll(...ids) { for (const id of ids) S.dropSheet(id); }

// --- each phase, and what a Back does in it ---

test("closed: no sheet owns the screen, so Back goes to the session layer behind (it closes the session)", () => {
    const { id } = sheetIn("closed");
    assert.equal(S.anySheetOpen(), false);
    clearAll(id);
});

test("opening: a sheet owns the screen from the START of its open animation, so Back closes the sheet, not the session", () => {
    const { id } = sheetIn("opening");
    assert.equal(S.anySheetOpen(), true, "the rows are tappable while it slides in; a Back there must reach the sheet");
    clearAll(id);
});

test("open: a settled sheet owns the screen, so Back closes the sheet", () => {
    const { id } = sheetIn("open");
    assert.equal(S.anySheetOpen(), true);
    clearAll(id);
});

test("closing: a sheet still sliding out owns the screen until it has gone, so a second Back dismisses it again and never reaches the session", () => {
    const { id, ev } = sheetIn("closing");
    assert.equal(S.anySheetOpen(), true);
    ev.onChange(-1);
    assert.equal(S.sheetPhase(id), "closed");
    assert.equal(S.anySheetOpen(), false, "once it has gone, Back belongs to the screen behind again");
    clearAll(id);
});

// --- every transition, from every phase ---

const PHASES = ["closed", "opening", "open", "closing"];
/** What each callback does from each phase. A snap between two open indices is `open`; an animation to -1 from a
 *  sheet that was never shown leaves it closed. */
const EVENTS = {
    "onAnimate(-1→0)": [(ev) => ev.onAnimate(-1, 0), { closed: "opening", opening: "opening", open: "opening", closing: "opening" }],
    "onAnimate(0→1)": [(ev) => ev.onAnimate(0, 1), { closed: "open", opening: "open", open: "open", closing: "open" }],
    "onAnimate(0→-1)": [(ev) => ev.onAnimate(0, -1), { closed: "closed", opening: "closing", open: "closing", closing: "closing" }],
    "onAnimate(-1→-1)": [(ev) => ev.onAnimate(-1, -1), { closed: "closed", opening: "closing", open: "closing", closing: "closing" }],
    "onChange(0)": [(ev) => ev.onChange(0), { closed: "open", opening: "open", open: "open", closing: "open" }],
    "onChange(-1)": [(ev) => ev.onChange(-1), { closed: "closed", opening: "closed", open: "closed", closing: "closed" }],
    "onDismiss": [(ev) => ev.onDismiss(), { closed: "closed", opening: "closed", open: "closed", closing: "closed" }],
};

for (const [name, [fire, next]] of Object.entries(EVENTS)) {
    test(`${name} from each phase`, () => {
        for (const from of PHASES) {
            const { id, ev } = sheetIn(from);
            fire(ev);
            assert.equal(S.sheetPhase(id), next[from], `${name} from ${from}`);
            assert.equal(S.anySheetOpen(), next[from] !== "closed", `${name} from ${from}: who owns Back`);
            clearAll(id);
        }
    });
}

test("an unmounted sheet is forgotten in whatever phase it was, so it cannot keep Back from the screen behind", () => {
    for (const from of PHASES) {
        const { id } = sheetIn(from);
        S.dropSheet(id);
        assert.equal(S.sheetPhase(id), "closed", from);
        assert.equal(S.anySheetOpen(), false, from);
    }
});

// --- several sheets, and who is told ---

test("with two sheets, the screen stays owned until the last one has gone", () => {
    const a = sheetIn("closing");
    const b = sheetIn("opening");
    a.ev.onChange(-1);
    assert.equal(S.anySheetOpen(), true, "b is still sliding in");
    b.ev.onDismiss();
    assert.equal(S.anySheetOpen(), false);
    clearAll(a.id, b.id);
});

test("subscribers hear only when whether any sheet is on screen changes, and hear it at the start of the open animation", () => {
    let heard = 0;
    const l = () => { heard++; };
    S.sheetListeners.add(l);
    try {
        const id = fresh();
        const ev = S.sheetEvents(id);
        ev.onAnimate(-1, 0);
        assert.equal(heard, 1, "told when the open animation starts, before the sheet has settled");
        ev.onChange(0);
        ev.onAnimate(0, 1);
        ev.onAnimate(1, -1);
        assert.equal(heard, 1, "opening → open → closing: still on screen, nobody re-rendered");
        ev.onDismiss();
        assert.equal(heard, 2, "told once it has gone");
    } finally {
        S.sheetListeners.delete(l);
    }
});

// --- the Sheet is wired to the phases ---

test("the Sheet passes all three phase handlers from sheetEvents(id) to its BottomSheetModal, and forgets its id on unmount", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("mobile/src/ui.tsx", "utf8");
    // A source check is the only guard a unit run has here: without `onAnimate` on the element the sheet counts as open
    // only once its animation settles, every row above still passes, and Back during the slide-in closes the session.
    assert.match(src, /const (\w+) = useMemo\(\(\) => sheetEvents\(id\), \[id\]\)/, "the Sheet builds its handlers with sheetEvents(id)");
    const events = src.match(/const (\w+) = useMemo\(\(\) => sheetEvents\(id\)/)[1];
    // The JSX element, never the `forwardRef<BottomSheetModal, …>` type argument (a comma follows the name there).
    const elements = [...src.matchAll(/<BottomSheetModal\s[^>]*>/g)];
    assert.equal(elements.length, 1, "ui.tsx renders one <BottomSheetModal>, the Sheet's");
    const open = elements[0];
    for (const h of ["onAnimate", "onChange", "onDismiss"]) assert.match(open[0], new RegExp(`\\b${h}=\\{${events}\\.${h}\\}`), `<BottomSheetModal> takes ${h} from sheetEvents(id)`);
    assert.match(src, /useEffect\(\(\) => \(\) => dropSheet\(id\), \[id\]\)/, "the Sheet drops its phase on unmount");
});
