// task-output.test.mjs — a task's output box in its open detail (src/chat/task-output.tsx): what each read sends and
// keeps, when it asks again, the line times, the "not shown" sentence, the find, a phone's pane, and finding a reader's line again
// (src/chat/keep-place.ts). docs/spec/CHAT_PAGE.md, "The data: TASK_TAIL".
"use strict";
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";

const { JSDOM } = await import("jsdom");
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter; globalThis.ShadowRoot = dom.window.ShadowRoot;
globalThis.history = dom.window.history;
globalThis.addEventListener = dom.window.addEventListener.bind(dom.window);
globalThis.removeEventListener = dom.window.removeEventListener.bind(dom.window);
globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };
const nodeRequire = (await import("node:module")).createRequire(import.meta.url);
const { h, render } = nodeRequire("preact");
const { act } = nodeRequire("preact/test-utils");
const L = await import("../src/chat/task-list.tsx");
const K = await import("../src/chat/keep-place.ts");
const SV = await import("../src/sidebar/services.ts");
const ST = await import("../src/sidebar/store.ts");
const UK = await import("../src/sidebar/ui-kit.tsx");

const NOW = 1_795_100_000_000;
const KEY = "laptop:3f9a0c21";
const row = (over = {}) => ({ id: "t1", kind: "python", lifetime: "background", summary: "x", status: "running", startedMs: NOW - 1000,
    owner: { session: KEY, run: "r1", step: 2, gone: false, title: null }, waiting: false, stopCost: "may-reset-python", ...over });
const summary = { id: { runtime: "laptop", hash: "3f9a0c21" }, kind: "agent", status: "running", title: "t", createdTs: 0, lastTs: 0, pendingApprovals: 0, saved: true };
const base = SV.services();
const root = () => document.getElementById("root");
const box = () => root().querySelector(".task-out");
const times = () => root().querySelector(".task-out-times");
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

/** The tasks tab with one running row whose output `read` answers, its detail open; timers faked. `end` puts all back. */
async function openDetail(read) {
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    let clock = 0;
    mock.method(performance, "now", () => clock);
    const calls = [], saved = [];
    const taskTail = async (session, run, id, rev) => { calls.push(rev); const a = await read(calls.length, (ms) => { clock += ms; }); if (!a) throw new Error("no"); return a; };
    SV.installServices({ ...base, tasks: async () => ({ rows: [row()], at: NOW }), cancelTask: null, taskTail, tasksRuntime: "laptop", savePref: (k, v) => saved.push([k, v]) });
    const { TasksTab } = L;
    await act(async () => { render(null, root()); render(h(TasksTab, { s: summary }), root()); });
    await flush();
    const toggle = async () => { await act(async () => { root().querySelector("button.task-disc").click(); }); await flush(); };
    await toggle();
    const tick = async (ms) => { mock.timers.tick(ms); await flush(); };
    const end = () => { render(null, root()); mock.timers.reset(); mock.restoreAll(); SV.installServices(base); ST.showOutTimes.value = true; };
    return { calls, saved, tick, toggle, end };
}

/** A row drawn open with a given output state. */
async function draw(output, over = {}) {
    await act(async () => { render(null, root()); render(h("ul", null, h(L.TaskRowView, { row: row(over), now: NOW, onToggle() {}, open: true, output })), root()); });
}

const running = (over) => ({ status: "running", ...over });

// --- the reads: the revision, and when the next one is asked ---

test("task output reads: no revision first; then the one drawn; `same` keeps text, times, sentence and revision", async () => {
    let answer = running({ text: "a\nb", marks: [[0, NOW]], earlier: true, rev: "r1" });
    const t = await openDetail(() => answer);
    try {
        assert.deepEqual(t.calls, [undefined]);
        answer = running({ same: true });
        await t.tick(1000);
        await t.tick(1000);
        assert.deepEqual(t.calls, [undefined, "r1", "r1"]);
        assert.ok(box().textContent.includes("b"));
        assert.ok(times(), "the times stand");
        assert.ok(root().querySelector(".task-out-earlier"), "the sentence stands");
        answer = running({ text: "c", rev: "r2" });
        await t.tick(1000);
        assert.equal(box().textContent, "c");
        sameNode(times(), null, "a text answer replaces the times");
        sameNode(root().querySelector(".task-out-earlier"), null, "and the sentence");
        await t.tick(1000);
        assert.equal(t.calls.at(-1), "r2");
    } finally { t.end(); }
});

test("task output reads: none after a failed read, and none when the detail is opened again", async () => {
    let answer = running({ text: "a", rev: "r1" });
    const t = await openDetail(() => answer);
    try {
        answer = null;
        await t.tick(1000);
        answer = running({ text: "a", rev: "r2" });
        await t.tick(1000);
        assert.deepEqual(t.calls, [undefined, "r1", undefined]);
        await t.toggle();
        await t.toggle();
        assert.equal(t.calls.at(-1), undefined);
        assert.equal(t.calls.length, 4);
    } finally { t.end(); }
});

test("task output reads: a read over 100 ms makes the next wait ten times as long, at most 5 s", async () => {
    const took = [100, 400, 900, 0];
    const t = await openDetail((n, pass) => { pass(took[n - 1] ?? 0); return running({ text: `read ${n}` }); });
    try {
        const nextAfter = async (ms) => {
            const n = t.calls.length;
            await t.tick(ms - 1);
            assert.equal(t.calls.length, n, `not before ${ms} ms`);
            await t.tick(1);
            assert.equal(t.calls.length, n + 1, `at ${ms} ms`);
        };
        await nextAfter(1000);   // 100 ms: not over
        await nextAfter(4000);   // 400 ms
        await nextAfter(5000);   // 900 ms: capped
        await nextAfter(1000);
    } finally { t.end(); }
});

test("task output reads: an answer with neither text, sentence nor revision takes the drawn output away and says nothing", async () => {
    const d = await openDetail((n) => n === 2 ? running({ text: null }) : running({ text: "one\ntwo", rev: "a", marks: [[0, NOW]] }));
    try {
        assert.match(box().textContent, /two/);
        await d.tick(1000);
        sameNode(box(), null, "the output an earlier read drew stayed on screen");
        assert.doesNotMatch(root().textContent, /two|Reading output|Could not read/);
        await d.tick(1000);
        assert.deepEqual(d.calls, [undefined, "a", undefined], "the revision of the output taken away was sent again");
        assert.match(box().textContent, /two/, "the next read's output is drawn");
    } finally { d.end(); }
});

// --- line times ---

test("line times: a toggle only with marks, drawing and hiding the gutter, and saving the panel's own setting", async () => {
    const t = await openDetail(() => running({ text: "one\ntwo", marks: [[0, NOW], [4, NOW + 2000]] }));
    try {
        assert.equal(box().querySelectorAll(".r-ts").length, 2);
        assert.equal(times().getAttribute("aria-pressed"), "true");
        assert.equal(times().getAttribute("aria-label"), "Hide the time each line was printed");
        await act(async () => { times().click(); }); await flush();
        assert.equal(box().querySelectorAll(".r-ts").length, 0);
        assert.equal(box().textContent, "one\ntwo");
        assert.equal(times().getAttribute("aria-label"), "Show the time each line was printed", "still there to turn them back on");
        await act(async () => { times().click(); }); await flush();
        assert.equal(box().querySelectorAll(".r-ts").length, 2);
        assert.deepEqual(t.saved, [["ml_debug_outts", false], ["ml_debug_outts", true]]);
    } finally { t.end(); }
});

test("line times: marks that cannot be used draw no toggle and no gutter, and the text stands", async () => {
    const bad = { none: undefined, empty: [], notAList: "x", nanTime: [[0, NaN]], nanOffset: [[NaN, NOW]], negativeOffset: [[-1, NOW]],
        pastTheText: [[0, NOW], [99, NOW]], descending: [[4, NOW], [0, NOW]], noSuchDate: [[0, NOW], [4, 1e20]], notPairs: [[0]] };
    for (const [name, marks] of Object.entries(bad)) {
        const t = await openDetail(() => running({ text: "one\ntwo", marks }));
        try {
            assert.equal(box().textContent, "one\ntwo", name);
            sameNode(times(), null, name);
            sameNode(box().querySelector(".r-ts"), null, name);
        } finally { t.end(); }
    }
    // A time before 1970 is still a time a clock shows.
    const t = await openDetail(() => running({ text: "one", marks: [[0, -1]] }));
    try { assert.equal(box().querySelectorAll(".r-ts").length, 1); } finally { t.end(); }
});

test("line times: the chat page's stored preference turns them off", async () => {
    const { installViewPrefs } = await import("../src/chat/view-mode.tsx");
    const prefs = (stored) => ({ get: (k) => (k === "ml_debug_outts" ? stored : undefined), set() {} });
    installViewPrefs(prefs(false));
    assert.equal(ST.showOutTimes.value, false);
    installViewPrefs(prefs(undefined));
    assert.equal(ST.showOutTimes.value, true);
});

// --- output that does not reach back to the start ---

test("earlier output: said above the box, outside the output, also when no output is shown", async () => {
    for (const text of ["tail", ""]) {
        const t = await openDetail(() => running({ text, earlier: true }));
        try {
            const p = root().querySelector(".task-out-earlier");
            assert.equal(p.textContent, "Earlier output is not shown.");
            assert.equal(box().textContent, text);
            sameNode(p.closest(".task-out"), null);
            assert.equal(p.parentElement.firstElementChild === p, true, "first in the frame");
        } finally { t.end(); }
    }
});

// --- the dot ---

test("task dot: a running task says it runs in the background; a queued one keeps its own words", async () => {
    await draw({ kind: "loading" });
    assert.equal(root().querySelector(".dot-tip-line").textContent, "Running in the background.");
    await draw({ kind: "loading" }, { queuedBehind: "t0" });
    assert.equal(root().querySelector(".dot-tip-line").textContent, "Queued behind t0: nothing of it has run.");
});

// --- addresses and marked characters ---

test("output links: http(s) only, opened by the surface; printed markup and javascript: stay text", async () => {
    const opened = [];
    SV.installServices({ ...base, openLink: (u) => opened.push(u) });
    try {
        await draw({ kind: "text", text: 'see https://example.com/a?b=1 then javascript:alert(1) <a href="https://evil.example">x</a> <img src=x onerror=alert(1)> data:text/html,hi' });
        const links = [...box().querySelectorAll("a")];
        assert.deepEqual(links.map((a) => a.getAttribute("href")), ["https://example.com/a?b=1", "https://evil.example/"]);
        assert.equal(links[1].textContent, "https://evil.example", "the printed tag is text; only the address in it is a link");
        sameNode(box().querySelector("img"), null);
        assert.ok(box().textContent.includes('<a href="') && box().textContent.includes("javascript:alert(1)"));
        await act(async () => { links[0].click(); });
        assert.deepEqual(opened, ["https://example.com/a?b=1"]);
    } finally { render(null, root()); SV.installServices(base); }
});

test("output marks: a control, direction or invisible character shows as its marker, inside an address too, with and without times", async () => {
    for (const marks of [null, [[0, NOW]]]) {
        await draw({ kind: "text", text: "go https://example.com/a\u202egpj.exe now\u200b", marks });
        assert.equal(box().querySelectorAll(".r-ts").length, marks ? 1 : 0);
        const marked = [...box().querySelectorAll(".ctl-mark")].map((e) => e.textContent);
        assert.deepEqual(marked, ["\u27e8U+202E\u27e9", "\u27e8U+200B\u27e9"]);
        assert.ok(!box().textContent.includes("\u202e") && !box().textContent.includes("\u200b"));
        sameNode(box().querySelector("a"), null, "an address holding such a character is no link (output-links.ts)");
        assert.ok(box().textContent.includes("https://example.com/a\u27e8U+202E\u27e9gpj.exe"));
        render(null, root());
    }
});

// --- the find over the output ---

const key = (el, k, over = {}) => act(async () => { el.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...over })); });
const type = async (text) => { const q = root().querySelector(".r-find-q"); await act(async () => { q.value = text; q.dispatchEvent(new window.Event("input", { bubbles: true })); }); await flush(); };
const counted = () => root().querySelector(".r-find-n").textContent;

test("output find: the button and Ctrl+F open it, and Escape closes it without reaching the page's listeners", async () => {
    await draw({ kind: "text", text: "alpha beta" });
    let outside = 0;
    const count = (e) => { if (e.key === "Escape") outside++; };
    document.addEventListener("keydown", count);
    try {
        const btn = () => root().querySelector(".task-out-find");
        assert.equal(btn().getAttribute("aria-label"), "Find in output");
        for (const [open, escapeFrom] of [[() => act(async () => { btn().click(); }), ".r-find-q"], [() => key(box(), "f", { ctrlKey: true }), ".task-out"], [() => key(box(), "f", { metaKey: true }), ".task-out-find"]]) {
            await open(); await flush();
            assert.ok(root().querySelector(".r-find"), "open");
            await key(root().querySelector(escapeFrom), "Escape"); await flush();
            sameNode(root().querySelector(".r-find"), null, `closed from ${escapeFrom}`);
        }
        assert.equal(outside, 0);
        await key(box(), "Escape");
        assert.equal(outside, 1, "control: with no find open, Escape goes on");
    } finally { document.removeEventListener("keydown", count); render(null, root()); }
});

test("output find: the times are not searched, and the current match stays it while lines drop off the start", async () => {
    let answer = running({ text: "x1 go\nx2 go\nx3 go", marks: [[0, NOW]] });
    const t = await openDetail(() => answer);
    try {
        await act(async () => { root().querySelector(".task-out-find").click(); });
        const hhmm = new Date(NOW).toTimeString().slice(0, 8);
        await type(hhmm.slice(3));
        assert.equal(counted(), "No results", "a time is not output");
        await type("go");
        await act(async () => { root().querySelector("[aria-label='Next match']").click(); });
        await act(async () => { root().querySelector("[aria-label='Next match']").click(); });
        assert.equal(counted(), "3 of 3", "on x3's");
        answer = running({ text: "x2 go\nx3 go\nx4 go\nx5 go", marks: [[0, NOW]] });
        await t.tick(1000);
        assert.equal(counted(), "2 of 4", "still x3's");
        answer = running({ text: "x4 go\nx5 go\nx6 go", marks: [[0, NOW]] });
        await t.tick(1000);
        assert.equal(counted(), "1 of 3", "x3's is gone: the next one");
    } finally { t.end(); }
});

// --- the two controls ---

test("line times: an icon button the find's size, with its name, pressed state and tooltip", async () => {
    await draw({ kind: "text", text: "one\ntwo", marks: [[0, NOW]] });
    try {
        const t = times(), find = root().querySelector(".task-out-find");
        for (const b of [t, find]) {
            assert.ok(b.classList.contains("hbtn") && b.classList.contains("task-out-btn"), b.className);
            assert.equal(b.textContent, "", "an icon and no word");
            assert.ok(b.querySelector("svg"));
        }
        const tip = async () => {
            await act(async () => { t.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true })); });
            const text = UK.cursorTip.value?.text ?? "";
            UK.cursorTip.value = null;
            return text;
        };
        const drawn = () => t.querySelector("svg").innerHTML;
        const on = drawn();
        assert.equal(t.getAttribute("aria-pressed"), "true");
        assert.equal(t.getAttribute("aria-label"), "Hide the time each line was printed");
        assert.match(await tip(), /Click to hide it/);
        await act(async () => { t.click(); });
        assert.equal(t.getAttribute("aria-pressed"), "false");
        assert.equal(t.getAttribute("aria-label"), "Show the time each line was printed");
        assert.match(await tip(), /Click to show/);
        assert.notEqual(drawn(), on, "the glyph says it is off too");
    } finally { ST.showOutTimes.value = true; render(null, root()); }
});

// --- on a phone: the last lines in the row, the rest in a pane ---

/** The window answers as a phone (narrow, a finger) until `set(false)`; `end` takes the mock away. */
function asPhone() {
    let on = true;
    const listeners = new Set();
    globalThis.matchMedia = (query) => ({ get matches() { return on && !query.includes("reduced-motion"); }, addEventListener: (_n, f) => listeners.add(f), removeEventListener: (_n, f) => listeners.delete(f) });
    return { set: (v) => act(async () => { on = v; for (const f of [...listeners]) f(); }), end: () => { delete globalThis.matchMedia; } };
}
const pane = () => document.querySelector(".chat-overlay-task");
const opener = () => root().querySelector(".task-out-open");
const open = async () => { await act(async () => { opener().click(); }); await flush(); };
/** Wait for jsdom to go back in its history, which it does on a timer of its own. */
const until = async (ok, what) => {
    for (let i = 0; i < 100 && !ok(); i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    assert.ok(ok(), what);
};
const lines = (from, to) => Array.from({ length: to - from }, (_, i) => `line ${from + i}`).join("\n");

test("phone row: the last lines and one button, with no find and no time switch", async () => {
    const phone = asPhone();
    try {
        await draw({ kind: "text", text: `${lines(0, 20)}\n`, marks: [[0, NOW]] });
        assert.equal(box().textContent, "line 16\nline 17\nline 18\nline 19\n".trimEnd());
        assert.deepEqual([...root().querySelectorAll(".task-outwrap button")].map((b) => b.getAttribute("aria-label")), ["Open output"]);
        sameNode(times(), null);
        sameNode(root().querySelector(".task-out-find"), null);
        sameNode(root().querySelector(".r-ts"), null, "no time gutter in the row");
        sameNode(pane(), null);
        await draw({ kind: "text", text: "", earlier: true });
        assert.equal(root().querySelector(".task-out-earlier").textContent, "Earlier output is not shown.", "never an empty frame");
        await draw({ kind: "loading" });
        sameNode(opener(), null, "nothing to open yet");
        assert.match(root().textContent, /Reading output/);
    } finally { render(null, root()); phone.end(); }
});

test("phone pane: opens with the whole output and its controls; Escape closes it, returns focus and reaches nothing under it", async () => {
    const phone = asPhone();
    let outside = 0;
    const count = (e) => { if (e.key === "Escape") outside++; };
    document.addEventListener("keydown", count);
    try {
        await draw({ kind: "text", text: lines(0, 20), marks: [[0, NOW]] });
        await open();
        assert.equal(pane().getAttribute("aria-label"), "Task output");
        assert.equal(pane().querySelector(".chat-overlay-name").textContent, "x", "the task's summary");
        assert.ok(pane().querySelector(".task-outbox .task-out").textContent.includes("line 0line 1"), "from the first line");
        assert.ok(pane().querySelector(".task-out-times") && pane().querySelector(".task-out-find"));
        assert.equal(document.activeElement.getAttribute("aria-label"), "Close");
        await act(async () => { pane().querySelector(".task-out-find").click(); }); await flush();
        await key(pane().querySelector(".r-find-q"), "Escape"); await flush();
        sameNode(pane().querySelector(".r-find"), null, "Escape in the find closes the find");
        assert.ok(pane(), "and the pane stays");
        await key(pane().querySelector(".task-out"), "Escape");
        sameNode(pane(), null);
        sameNode(document.activeElement, opener());
        assert.equal(outside, 0);
        await until(() => !window.history.state?.mlPane, "the pane's history entry is taken away");
    } finally { document.removeEventListener("keydown", count); render(null, root()); phone.end(); }
});

test("phone pane: Back and the close button close it, each returning focus", async () => {
    const phone = asPhone();
    try {
        await draw({ kind: "text", text: "a" });
        await open();
        assert.ok(window.history.state.mlPane, "an entry of its own for Back to take");
        await act(async () => { window.history.back(); });
        await until(() => !pane(), "Back closes the pane");
        sameNode(document.activeElement, opener());
        await open();
        await act(async () => { pane().querySelector("[aria-label='Close']").click(); });
        sameNode(pane(), null);
        sameNode(document.activeElement, opener());
        await until(() => !window.history.state?.mlPane, "closing by the button takes the entry away");
    } finally { render(null, root()); phone.end(); }
});

test("phone pane: one Back closes it over the entry a pane left in an earlier load of the page", async () => {
    const phone = asPhone();
    const shut = async () => {
        await act(async () => { pane().querySelector("[aria-label='Close']").click(); });
        await until(() => !window.history.state?.mlPane, "the entry is taken away");
    };
    try {
        await draw({ kind: "text", text: "a" });
        await open();
        const mark = window.history.state.mlPane;
        await shut();
        // What a reload with the pane open leaves: its entry, and marks that start again. A counted mark's next value is this one plus one.
        window.history.pushState({ mlPane: typeof mark === "number" ? mark + 1 : mark }, "");
        await open();
        await act(async () => { window.history.back(); });
        await until(() => !pane(), "Back closes the pane");
        sameNode(document.activeElement, opener());
    } finally { render(null, root()); window.history.replaceState(null, ""); phone.end(); }
});

test("phone pane: live lines keep arriving, a failed read leaves it open, and a turned screen does not close it", async () => {
    const phone = asPhone();
    let answer = running({ text: "one", rev: "r1" });
    const t = await openDetail(() => answer);
    try {
        await open();
        const out = () => pane().querySelector(".task-outbox .task-out");
        assert.equal(out().textContent, "one");
        answer = running({ text: "one\ntwo", rev: "r2" });
        await t.tick(1000);
        assert.equal(out().textContent, "one\ntwo");
        assert.equal(box().textContent, "one\ntwo", "and in the row behind");
        answer = null;
        await t.tick(1000);
        assert.match(pane().textContent, /Could not read the output; trying again\./);
        answer = running({ text: "three", rev: "r3" });
        await t.tick(1000);
        assert.equal(out().textContent, "three");
        await phone.set(false);
        assert.equal(out().textContent, "three");
        await act(async () => { pane().querySelector("[aria-label='Close']").click(); });
        sameNode(pane(), null);
        assert.ok(root().querySelector(".task-out-find"), "wide now: the box, with its controls, in the row");
    } finally { t.end(); phone.end(); }
});

// --- finding a line again in replaced output ---

test("findLine: a line is found after lines drop off the front, among equals by its neighbours, and -1 when gone", () => {
    const old = ["head (3)", "a", "tick", "b", "tick", "c"];
    assert.equal(K.findLine(old, 3, ["head (4)", "tick", "b", "tick", "c", "d"]), 2);
    assert.equal(K.findLine(old, 4, ["head (4)", "tick", "b", "tick", "c", "d"]), 3, "the second tick, not the first");
    assert.equal(K.findLine(old, 1, ["head (4)", "tick", "b"]), -1);
    assert.equal(K.findLine(old, 99, old), -1);
    assert.equal(K.findLine(["p", "step 4"], 1, ["p", "step 40 done"]), 1, "the line still being printed grew");
    assert.equal(K.findLine(["p", "s"], 1, ["p", "step", "s"]), 2, "an equal line wins over one that only starts with it");
    assert.equal(K.findLine(["p", "q", "r", "tick"], 3, ["tick", "z", "z", "z", "tick"]), 4, "a line with no neighbour alike: the nearest");
    assert.equal(K.findLine(["m", "tick", "n"], 1, ["tick", "m", "tick"]), 2, "the neighbour before counts");
    assert.equal(K.findLine(["m", "tick", "n"], 1, ["tick", "z", "tick", "n"]), 2, "the neighbour after counts");
});

test("shownText: rows with times read as their lines, without the times or the day dividers", () => {
    const el = document.createElement("div");
    el.innerHTML = '<pre><code><div class="r-ts-row"><span class="r-ts">10:00</span><span class="r-ts-line">one</span></div>'
        + '<div class="r-ts-day"><span class="r-ts-day-lbl">2027-01-01</span></div>'
        + '<div class="r-ts-row"><span class="r-ts"></span><span class="r-ts-line"></span></div>'
        + '<div class="r-ts-row"><span class="r-ts"></span><span class="r-ts-line">two</span></div></code></pre>';
    assert.deepEqual(K.shownText(el).lines, ["one", "", "two"]);
});
