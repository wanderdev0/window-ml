// mobile-sheet-open.test.mjs — the phone app's bottom sheets (mobile/src/sheet-open.ts): a sheet owns the screen, and so
// Android's Back, from the moment its open animation STARTS until it has gone. Back went to the session layer behind a
// sheet still sliding in, which closed the session and left an empty sheet and its backdrop stuck over the list.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

const S = await import("../mobile/src/sheet-open.ts");

let n = 0;
/** A sheet id no other row has used: the phases are module state, shared by every row. */
const fresh = () => `sheet-${++n}`;

/** Drive a fresh sheet into `phase` through the library's own callbacks, in the order BottomSheetModal fires them. */
function sheetIn(phase) {
    const id = fresh();
    const ev = S.sheetEvents(id);
    if (phase === "presenting") S.presentSheet(id, true, () => {}, () => {});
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

const PHASES = ["closed", "presenting", "opening", "open", "closing"];
/** What each callback does from each phase. A snap between two open indices is `open`; an animation to -1 from a
 *  sheet that was never shown leaves it closed. */
const EVENTS = {
    "onAnimate(-1→0)": [(ev) => ev.onAnimate(-1, 0), { closed: "opening", presenting: "opening", opening: "opening", open: "opening", closing: "opening" }],
    "onAnimate(0→1)": [(ev) => ev.onAnimate(0, 1), { closed: "open", presenting: "open", opening: "open", open: "open", closing: "open" }],
    "onAnimate(0→-1)": [(ev) => ev.onAnimate(0, -1), { closed: "closed", presenting: "closing", opening: "closing", open: "closing", closing: "closing" }],
    "onAnimate(-1→-1)": [(ev) => ev.onAnimate(-1, -1), { closed: "closed", presenting: "closing", opening: "closing", open: "closing", closing: "closing" }],
    "onChange(0)": [(ev) => ev.onChange(0), { closed: "open", presenting: "open", opening: "open", open: "open", closing: "open" }],
    "onChange(-1)": [(ev) => ev.onChange(-1), { closed: "closed", presenting: "closed", opening: "closed", open: "closed", closing: "closed" }],
    "onDismiss": [(ev) => ev.onDismiss(), { closed: "closed", presenting: "closed", opening: "closed", open: "closed", closing: "closed" }],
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

// --- present() and Back, before the open animation has started ---
// Measured on the emulator at 9f60284b (10 trials, seq Back 0 and 50 ms after the tap): the library's present() waits a
// frame before it mounts the sheet, and its first onAnimate came 50 to 100 ms after present() returned. A Back in that gap
// went to the session layer, which closed under a sheet that then slid in over the list (5 of 8 trials at 0 and 50 ms).

test("present() owns the screen at once: the sheet is `presenting` before the library has mounted it", () => {
    const id = fresh();
    let presented = 0;
    assert.equal(S.presentSheet(id, true, () => { presented++; }, () => {}), true);
    assert.equal(presented, 1, "the library's present() ran");
    assert.equal(S.sheetPhase(id), "presenting");
    assert.equal(S.anySheetOpen(), true, "a Back now must reach the sheet, not the session layer");
    clearAll(id);
});

test("Back while a sheet is `presenting` is the sheet's: it is taken, and the dismiss runs once the open animation starts", () => {
    const id = fresh();
    const ev = S.sheetEvents(id);
    let dismissed = 0;
    S.presentSheet(id, true, () => {}, () => { dismissed++; });
    assert.equal(S.backToSheet(), true, "Back is taken, so the session layer never sees it");
    assert.equal(dismissed, 0, "not yet: the library cannot dismiss a sheet it has not mounted");
    ev.onAnimate(-1, 0);
    assert.equal(dismissed, 1, "dismissed as soon as the library starts showing it");
    ev.onAnimate(0, -1);
    ev.onDismiss();
    assert.equal(S.anySheetOpen(), false);
    ev.onAnimate(-1, 0);
    assert.equal(dismissed, 1, "the queued dismiss ran once; a later open is not dismissed again");
    clearAll(id);
});

test("Back while a sheet is open or closing dismisses the newest sheet at once; with no sheet Back is not taken", () => {
    assert.equal(S.backToSheet(), false, "no sheet: Back goes on to the session layer");
    for (const phase of ["opening", "open", "closing"]) {
        const id = fresh();
        const ev = S.sheetEvents(id);
        let dismissed = 0;
        S.presentSheet(id, true, () => {}, () => { dismissed++; });
        ev.onAnimate(-1, 0);
        if (phase !== "opening") ev.onChange(0);
        if (phase === "closing") ev.onAnimate(0, -1);
        assert.equal(S.sheetPhase(id), phase);
        assert.equal(S.backToSheet(), true, phase);
        assert.equal(dismissed, 1, phase);
        clearAll(id);
    }
});

test("Back goes to the newest sheet when one was presented over another", () => {
    const a = fresh(), b = fresh();
    const hits = [];
    S.presentSheet(a, true, () => {}, () => hits.push("a"));
    S.sheetEvents(a).onAnimate(-1, 0);
    S.presentSheet(b, true, () => {}, () => hits.push("b"));
    S.sheetEvents(b).onAnimate(-1, 0);
    S.backToSheet();
    assert.deepEqual(hits, ["b"]);
    clearAll(a, b);
});

test("tap, Back, tap inside one presenting gap: the Back still closes the sheet when it starts to show", () => {
    // A second present() while the first has not mounted is the same request, not a new one: the queued dismiss is
    // kept, so the sheet closes for the Back between the taps. Only a present() from closed (the fallback, or a
    // dismissed sheet) starts a new request and drops it.
    const id = fresh();
    const ev = S.sheetEvents(id);
    let dismissed = 0;
    let presented = 0;
    const tap = () => S.presentSheet(id, true, () => { presented++; }, () => { dismissed++; });
    tap();
    assert.equal(S.backToSheet(), true);
    tap();
    assert.equal(S.sheetPhase(id), "presenting");
    assert.equal(presented, 2, "both taps reach the library, which shows the sheet once");
    ev.onAnimate(-1, 0);
    assert.equal(dismissed, 1, "dismissed as it starts to show");
    clearAll(id);
});

test("present() on a sheet whose host is closed is refused: a tap that lands after Back closed the session opens nothing", () => {
    // The order seen once in 4 trials at 0 ms: Back reached JS 6 ms BEFORE the tap's onPress, closed the layer, and the
    // menu's present() then slid a sheet in over the list.
    const id = fresh();
    let presented = 0;
    assert.equal(S.presentSheet(id, false, () => { presented++; }, () => {}), false);
    assert.equal(presented, 0);
    assert.equal(S.sheetPhase(id), "closed");
    assert.equal(S.anySheetOpen(), false);
});

test("present() on a sheet already on screen leaves its phase alone", () => {
    const { id } = sheetIn("open");
    S.presentSheet(id, true, () => {}, () => {});
    assert.equal(S.sheetPhase(id), "open");
    clearAll(id);
});

test("a sheet that never starts animating gives the screen back after PRESENT_TIMEOUT_MS: Back and the screen reader are released", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const id = fresh();
        S.presentSheet(id, true, () => {}, () => {});
        S.backToSheet();
        mock.timers.tick(S.PRESENT_TIMEOUT_MS - 1);
        assert.equal(S.anySheetOpen(), true, "still waiting for the library");
        mock.timers.tick(1);
        assert.equal(S.sheetPhase(id), "closed");
        assert.equal(S.anySheetOpen(), false, "Back reaches the session layer again, and the screen behind is readable");
        assert.equal(S.backToSheet(), false);

        const late = fresh();
        let dismissed = 0;
        S.presentSheet(late, true, () => {}, () => { dismissed++; });
        S.sheetEvents(late).onAnimate(-1, 0);
        mock.timers.tick(S.PRESENT_TIMEOUT_MS);
        assert.equal(S.sheetPhase(late), "opening", "a sheet that did start animating is left alone by the fallback");
        assert.equal(dismissed, 0);
        clearAll(late);
    } finally {
        mock.timers.reset();
    }
});

test("a Back taken while presenting still closes the sheet when its animation starts after the fallback", () => {
    // The fallback gives Back and the screen reader back; it must not also forget the Back it already took, or a sheet
    // the library mounts late slides in and stays though Back was pressed for it.
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const id = fresh();
        const ev = S.sheetEvents(id);
        let dismissed = 0;
        S.presentSheet(id, true, () => {}, () => { dismissed++; });
        assert.equal(S.backToSheet(), true);
        mock.timers.tick(S.PRESENT_TIMEOUT_MS);
        assert.equal(S.anySheetOpen(), false, "the fallback released the screen");
        ev.onAnimate(-1, 0);
        assert.equal(dismissed, 1, "the late sheet is dismissed as it starts to show");
        clearAll(id);
    } finally {
        mock.timers.reset();
    }
});

test("presenting again after the fallback drops the Back queued for the earlier present", () => {
    // A tap after the fallback is a new request to see the sheet: the old Back must not close it.
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const id = fresh();
        let dismissed = 0;
        S.presentSheet(id, true, () => {}, () => { dismissed++; });
        S.backToSheet();
        mock.timers.tick(S.PRESENT_TIMEOUT_MS);
        S.presentSheet(id, true, () => {}, () => { dismissed++; });
        S.sheetEvents(id).onAnimate(-1, 0);
        assert.equal(dismissed, 0);
        assert.equal(S.sheetPhase(id), "opening");
        clearAll(id);
    } finally {
        mock.timers.reset();
    }
});

test("a sheet unmounted and presented again is timed from its new present, not the old one", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        const id = fresh();
        S.presentSheet(id, true, () => {}, () => {});
        mock.timers.tick(S.PRESENT_TIMEOUT_MS - 10);
        S.dropSheet(id);
        S.presentSheet(id, true, () => {}, () => {});
        mock.timers.tick(10);
        assert.equal(S.sheetPhase(id), "presenting", "the first present's timer is gone with the unmount");
        mock.timers.tick(S.PRESENT_TIMEOUT_MS);
        assert.equal(S.sheetPhase(id), "closed");
    } finally {
        mock.timers.reset();
    }
});

test("an unmounted sheet forgets a queued dismiss", () => {
    const id = fresh();
    let dismissed = 0;
    S.presentSheet(id, true, () => {}, () => { dismissed++; });
    S.backToSheet();
    S.dropSheet(id);
    S.presentSheet(id, true, () => {}, () => { dismissed++; });
    S.sheetEvents(id).onAnimate(-1, 0);
    assert.equal(dismissed, 0, "the dismiss was for the sheet that unmounted");
    clearAll(id);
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

test("the Sheet's ref presents through presentSheet(id, …) with its host's state, so every caller's present() is seen at once", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("mobile/src/ui.tsx", "utf8");
    assert.match(src, /useImperativeHandle\(ref,/, "the Sheet hands its callers its own handle, not the library's");
    // The whole call: with either library call replaced by a no-op every behaviour row above still passes, yet Back
    // would close nothing (dismiss) or no sheet would ever show (present).
    assert.match(src, /presentSheet\(id, hostOpen\(\), \(\) => inner\.current\?\.present\(\), \(\) => inner\.current\?\.dismiss\(\)\)/,
        "present() goes through presentSheet with the host layer's state and the library's own present and dismiss");
    assert.match(src, /<BottomSheetModal ref=\{inner\}/, "the library's sheet is the inner ref the handle calls, not the caller's ref");
    assert.match(src, /const hostOpen = useContext\(SheetHost\)/);
});

test("Android's Back: the sheet handler is registered once at mount and decides at press time; the layer yields while a sheet is on screen", async () => {
    const { readFileSync } = await import("node:fs");
    const app = readFileSync("mobile/App.tsx", "utf8");
    // Registered when a sheet opened, it came after React re-rendered: 3 to 10 ms after `opening` on the emulator, which
    // a Back could fall into. Registered at mount and deciding with the phases, it is never late.
    assert.match(app, /useEffect\(\(\) => \{\s*const sub = BackHandler\.addEventListener\("hardwareBackPress", backToSheet\);\s*return \(\) => sub\.remove\(\);\s*\}, \[\]\)/);
    assert.doesNotMatch(app, /useBottomSheetModal/, "no second way to dismiss: the provider cannot see a sheet that is only presenting");
    const layer = readFileSync("mobile/src/layer.tsx", "utf8");
    assert.match(layer, /addEventListener\("hardwareBackPress", \(\) => \{ if \(anySheetOpen\(\)\) return false; layer\.close\(\); return true; \}\)/,
        "the layer's handler, asked first, passes Back on while a sheet is on screen");
    assert.match(layer, /<SheetHost\.Provider value=\{layer\.isOpen\}>/, "the layer's sheets know when it has closed");
    assert.match(layer, /close: \(\) => \{ open\.current = null;/, "close() marks the layer shut before React re-renders");
    assert.match(layer, /open: \(k, approval\) => \{ open\.current = k;/, "open() marks the layer open, or every sheet in it refuses to present");
});
