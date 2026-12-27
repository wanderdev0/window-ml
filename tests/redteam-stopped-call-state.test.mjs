// redteam-stopped-call-state.test.mjs — what a call stopped mid-turn leaves the run's next turn.

// Stop ends a turn at once and does not wait for the call that is running (agent-loop.ts `orStopped`), so the call can
// go on beside the next turn. Each row holds a call of a run the worker built at one place, stops its turn, lets it on,
// and asks what the run's next turn finds: the JavaScript bridge mark a cell's run carries (`ml_py_bridged`, sw-python.ts),
// the run's fetch cache and the approvals recorded for it (worker-tools.ts `RunCtx`), and the per-turn sheets and
// nested-ask fetch grants its code named (sw-run-host.ts `approvedSheets`, sw-ml-fetch.ts `fetchCall`). The built worker
// in node:vm (tests/ml-wire-harness.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun, wireCall } from "./ml-wire-harness.mjs";

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(2); } };
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { open, wait }; };
const py = (s) => `import js\nprint('${s}')`;
const PLAIN = "print('plain')";
const HTML = "https://data.example/page.html";

/** Stops the run and waits for its turn to end. */
async function stopTurn(bg, hash) {
    void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
    await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended");
}
const goOn = async (bg, hash) => assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
const live = (bg, hash) => bg.context.__mlRunStateForTest().controllers.includes(hash);
/** The runs stored as bridged (`ml_py_bridged`, storage.session), or undefined when none is. */
const bridgedStored = async (bg) => (await bg.context.chrome.storage.session.get(["ml_py_bridged"])).ml_py_bridged;
/** Holds `chrome.webNavigation.getFrame` on one call's `documentOn` inside `runTool` (after its approval, before its tool starts). */
const holdDocumentOn = (w, held) => {
    const nav = w.context.chrome.webNavigation, getFrame = nav.getFrame;
    nav.getFrame = async (...x) => {
        const st = String(new Error().stack);
        if (!held.done && !held.on && st.includes("at documentOn") && st.includes("runTool")) { held.on = true; held.done = true; await held.wait; }
        return getFrame.apply(nav, x);
    };
};
/** Holds `chrome.storage.session.set` while the run's JavaScript bridge mark is being stored. */
const holdBridgeMark = (w, held) => {
    const area = w.context.chrome.storage.session, set = area.set;
    area.set = async (...a) => {
        if (!held.done && !held.on && /bridged/i.test(Object.keys(a[0] ?? {}).join())) { held.on = true; held.done = true; await held.wait; }
        return set.apply(area, a);
    };
};
/** Holds `chrome.runtime.sendMessage` on a fetch's HTML-to-Markdown conversion (the answer is in, nothing is stored yet). */
const holdHtmlToMarkdown = (w, held) => {
    const rt = w.context.chrome.runtime, send = rt.sendMessage;
    rt.sendMessage = async (...a) => {
        if (!held.done && !held.on && a[0]?.type === "HTML_TO_MD") { held.on = true; held.done = true; await held.wait; }
        return send.apply(rt, a);
    };
};

// --- the JavaScript bridge mark a bridged cell gives its run ---

/**
 * A run whose first cell is bridged code, stopped at its card (`card`), while its mark is being stored (`mark`),
 * or after its approval before the cell runs (`document`), then asked with a plain next-turn cell; or not stopped (`ran`).
 */
async function markedRun(mode) {
    let hash, holdGate = mode === "card";
    const g = gate(), held = { on: false, done: false, wait: g.wait }, cards = [];
    const calls = mode === "ran"
        ? [{ name: "python_exec", args: { code: py("one") } }, { name: "python_exec", args: { code: py("two") } }]
        : [{ name: "python_exec", args: { code: py("one") } }, { name: "python_exec", args: { code: PLAIN } }];
    const { bg, pyRuns } = await wireRun(async () => {}, {
        calls,
        onEvent: (e) => {
            hash ??= e?.id;
            if (e?.awaitingApproval && e.tool === "python_exec") cards.push({ seq: e.seq, bridged: e.askWhy?.bridged === true });
            if (holdGate && cards.length >= 1) held.on = true;
        },
        holdGates: (e) => holdGate && e.tool === "python_exec",
        stopped: () => held.on,
        beforeModel: (n, w) => {
            if (n !== 0) return;
            if (mode === "mark") holdBridgeMark(w, held);
            else if (mode === "document") holdDocumentOn(w, held);
        },
    });
    try {
        if (mode === "ran") {
            await until(() => pyRuns.length >= 2 && !live(bg, hash), "both cells ran");
        } else if (mode === "card") {
            await until(() => cards.length >= 1, "the bridged cell's card is shown");
            await stopTurn(bg, hash);
            holdGate = false; held.on = false;
            await goOn(bg, hash);
            await until(() => pyRuns.some((m) => m.code === PLAIN) && cards.length >= 2 && !live(bg, hash), "the next turn's cell ran and its turn ended");
        } else {
            await until(() => held.on, `the call is held (${mode})`);
            await stopTurn(bg, hash);
            held.on = false;
            g.open();
            await sleep(300);
            await goOn(bg, hash);
            await until(() => pyRuns.some((m) => m.code === PLAIN) && cards.length >= 2 && !live(bg, hash), "the next turn's cell ran and its turn ended");
        }
        return { pyRuns: pyRuns.map((m) => m.code), cards, stored: await bridgedStored(bg), hash };
    } finally { g.open(); await bg.context.__mlCancelAllRunsForTest(); }
}

// guards: a cell that ran with the JavaScript bridges lifted marks the run, and the run's next card says so.
test("control: a cell that ran with the JavaScript bridges lifted marks the run, and the run's next card says so", T, async () => {
    const r = await markedRun("ran");
    assert.deepEqual(r.pyRuns, [py("one"), py("two")], "both cells ran");
    assert.equal(r.cards.length, 2, "each cell asked on its own card");
    assert.equal(r.cards[0].bridged, false, "control: the run is unmarked when the first cell is asked");
    assert.equal(r.cards[1].bridged, true, "the next cell's card says the run ran a bridged cell");
    assert.ok(r.stored?.includes(r.hash), "the mark is stored (storage.session), so it outlives an evicted worker");
});
// guards: a bridged cell stopped at its card leaves the run unmarked: the next turn's card does not say bridged, and the stopped cell was not sent.
test("a bridged cell stopped at its card leaves the run unmarked: the next turn's card does not say bridged, and no cell was sent", T, async () => {
    const r = await markedRun("card");
    assert.deepEqual(r.pyRuns, [PLAIN], "the stopped cell was never sent; the next turn's plain cell ran");
    assert.equal(r.cards.length, 2);
    assert.equal(r.cards[1].bridged, false, "the next turn's card does not say the run ran a bridged cell");
    assert.equal(r.stored, undefined, "no mark is stored");
});
// guards: a bridged cell stopped while its mark is being stored writes no mark after its stop: the next turn's card does not say bridged and no mark is stored.
test("a bridged cell stopped while its mark is being stored writes no mark after its stop: the next turn's card does not say bridged and no mark is stored", T, async () => {
    const r = await markedRun("mark");
    assert.deepEqual(r.pyRuns, [PLAIN], "the stopped cell was never sent; the next turn's plain cell ran");
    assert.equal(r.cards.length, 2);
    assert.equal(r.cards[1].bridged, false, "the next turn's card does not say the run ran a bridged cell");
    assert.ok(!r.stored?.includes(r.hash), `the run is not among the stored marks after the stop: ${JSON.stringify(r.stored)}`);
});
// guards: a bridged cell stopped after its approval, before its cell ran, leaves no mark: the next turn's card does not say bridged and no mark is stored.
test("a bridged cell stopped after its approval, before its cell ran, leaves no mark: the next turn's card does not say bridged and no mark is stored", T, async () => {
    const r = await markedRun("document");
    assert.deepEqual(r.pyRuns, [PLAIN], "the stopped cell was never sent; the next turn's plain cell ran");
    assert.equal(r.cards.length, 2);
    assert.equal(r.cards[1].bridged, false, "the next turn's card does not say the run ran a bridged cell");
    assert.ok(!r.stored?.includes(r.hash), `a cell that never ran left no mark: ${JSON.stringify(r.stored)}`);
});

// --- what a stopped fetch leaves the run's fetch cache ---

/** Turn 1 fetches `HTML`; the next turn's cell reads the URL with `ml.table`. @returns the URLs fetched and the table answers */
async function fetchedRun() {
    let hash;
    const fetched = [], answers = [];
    const { bg } = await wireRun(async (wire, w) => { answers.push(await wireCall(w, wire, "table", [HTML])); }, {
        calls: [{ name: "fetch_url", args: { url: HTML } }, { name: "python_exec", args: { code: py("next") } }],
        respond: (c) => {
            if (c.url === HTML) { fetched.push(c.url); return new Response("<html><body>hello</body></html>", { status: 200, headers: { "content-type": "text/html" } }); }
            return undefined;
        },
        onEvent: (e) => { hash ??= e?.id; },
    });
    try {
        await until(() => answers.length >= 1 && !live(bg, hash), "the next turn's table call was answered and its turn ended");
        return { fetched, answers: answers.map((a) => a?.error?.message ?? JSON.stringify(a?.value ?? a)) };
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
}

// guards: a fetch that ran is in the run's fetch cache, and the next turn's ml.table finds it and refuses it as no table.
test("control: a fetch that ran is in the run's fetch cache, and the next turn's ml.table finds it and refuses it as no table", T, async () => {
    const r = await fetchedRun();
    assert.deepEqual(r.fetched, [HTML], "control: the fetch went out once");
    assert.match(r.answers[0], /was fetched but is not a table \(type: html\)/, JSON.stringify(r.answers));
});

/** Turn 1 fetches `HTML` and is stopped while the answer's HTML-to-Markdown conversion is held; the next turn's cell reads the URL with `ml.table`. */
async function fetchedHeldRun() {
    let hash;
    const g = gate(), held = { on: false, done: false, wait: g.wait }, fetched = [], answers = [];
    const { bg } = await wireRun(async (wire, w) => { answers.push(await wireCall(w, wire, "table", [HTML])); }, {
        calls: [{ name: "fetch_url", args: { url: HTML } }, { name: "python_exec", args: { code: py("next") } }],
        respond: (c) => {
            if (c.url === HTML) { fetched.push(c.url); return new Response("<html><body>hello</body></html>", { status: 200, headers: { "content-type": "text/html" } }); }
            return undefined;
        },
        onEvent: (e) => { hash ??= e?.id; },
        stopped: () => held.on,
        beforeModel: (n, w) => { if (n === 0) holdHtmlToMarkdown(w, held); },
    });
    try {
        await until(() => held.on, "the fetch's answer waits on its HTML-to-Markdown conversion");
        await stopTurn(bg, hash);
        held.on = false;
        g.open();
        await sleep(300);
        await goOn(bg, hash);
        await until(() => answers.length >= 1 && !live(bg, hash), "the next turn's table call was answered and its turn ended");
        return { fetched, answers: answers.map((a) => a?.error?.message ?? JSON.stringify(a?.value ?? a)) };
    } finally { g.open(); await bg.context.__mlCancelAllRunsForTest(); }
}

// guards: a fetch stopped between its answer and what is stored from it leaves nothing in the run's fetch cache: the next turn's ml.table finds no fetch of that URL.
test("a fetch stopped between its answer and what is stored from it leaves nothing in the run's fetch cache: the next turn's ml.table finds no fetch of that URL", T, async () => {
    const r = await fetchedHeldRun();
    assert.deepEqual(r.fetched, [HTML], "the request went out once, before the stop");
    assert.match(r.answers[0], /is not among this run's fetches held now/, JSON.stringify(r.answers));
});

// --- the approvals a stopped call was given, and the sheets its code named ---

const A = "https://data.example/one.txt";
// guards: an approved fetch_url stopped before it went out makes no request; its approval is the run's for the next turn's fetch of that URL.
test("an approved fetch_url stopped before it went out makes no request; its approval is the run's for the next turn's fetch of that URL", T, async () => {
    let hash;
    const g = gate(), held = { on: false, wait: g.wait }, fetched = [], cards = [];
    const { bg } = await wireRun(async () => {}, {
        calls: [{ name: "fetch_url", args: { url: A } }, { name: "fetch_url", args: { url: A } }],
        respond: (c) => {
            if (c.url === A) { fetched.push(c.url); return new Response("one", { status: 200, headers: { "content-type": "text/plain" } }); }
            return undefined;
        },
        onEvent: (e) => { hash ??= e?.id; if (e?.awaitingApproval && e.tool === "fetch_url") cards.push(e.seq); },
        stopped: () => held.on,
        beforeModel: (n, w) => { if (n === 0) holdDocumentOn(w, held); },
    });
    try {
        await until(() => held.on, "the fetch is held after its approval, before it goes out");
        assert.deepEqual(fetched, [], "control: no request before the hold is released");
        await stopTurn(bg, hash);
        held.on = false;
        g.open();
        await sleep(300);
        assert.deepEqual(fetched, [], "a fetch_url stopped before it went out makes no request");
        assert.equal(cards.length, 1, "control: the approved call raised its card");
        await goOn(bg, hash);
        await until(() => fetched.length >= 1 && !live(bg, hash), "the next turn's fetch of the same URL went out and its turn ended");
        assert.equal(cards.length, 1, "the next turn's fetch of the URL the person approved raised no second card");
    } finally { g.open(); await bg.context.__mlCancelAllRunsForTest(); }
});

const SHEET = "https://docs.google.com/spreadsheets/d/SHEETID123/edit";
const SHEET_CODE = `import js\nprint('one')\nml.table("${SHEET}")`;
// guards: a stopped cell's approved Sheet is the turn's alone: the next turn's cell reading that Sheet raises its own sheet ask and fetches nothing.
test("a stopped cell's approved Sheet is the turn's alone: the next turn's cell reading that Sheet raises its own sheet ask and fetches nothing", T, async () => {
    let hash;
    const g = gate(), held = { on: false, wait: g.wait }, asks = [], csv = [];
    const { bg, pyRuns } = await wireRun(async (wire, w) => { await wireCall(w, wire, "table", [SHEET]).catch(() => {}); }, {
        calls: [{ name: "python_exec", args: { code: SHEET_CODE } }, { name: "python_exec", args: { code: py("next") } }],
        respond: (c) => {
            if (c.url.includes("docs.google.com")) { csv.push(c.url); return new Response("a,b\n1,2\n", { status: 200, headers: { "content-type": "text/csv" } }); }
            return undefined;
        },
        onEvent: (e) => { hash ??= e?.id; for (const a of e?.asks ?? []) if (a.kind === "sheet") asks.push({ seq: e.seq, sheet: a.facts?.id }); },
        stopped: () => held.on,
        beforeModel: (n, w) => { if (n === 0) holdDocumentOn(w, held); },
    });
    try {
        await until(() => held.on, "the cell is held after its approval, before it runs");
        await stopTurn(bg, hash);
        held.on = false;
        g.open();
        await sleep(300);
        assert.deepEqual(pyRuns.map((m) => m.code), [], "the stopped cell was never sent");
        await goOn(bg, hash);
        await until(() => asks.length >= 1, "the next turn's cell raised a sheet ask");
        assert.equal(asks[0].sheet, "SHEETID123", JSON.stringify(asks));
        assert.deepEqual(pyRuns.map((m) => m.code), [py("next")], "the next turn's cell ran");
        assert.deepEqual(csv, [], "the Sheet was not fetched before the person answered the ask");
    } finally { g.open(); await bg.context.__mlCancelAllRunsForTest(); }
});

const NESTED = "https://data.example/nested.txt";
const NESTED_CODE = `r = ml.fetch("${NESTED}")`;
// guards: a URL the person allowed on a stopped cell's nested ask is not remembered for the run: the next turn's cell asks again, and no request went out for the stopped one.
test("a URL allowed on a stopped cell's nested ask is not remembered for the run: the next turn's cell asks again, and no request went out for the stopped one", T, async () => {
    let hash, stopAt = false, cellNo = 0;
    const fetched = [], asks = [], answers = [];
    const { bg, pyRuns } = await wireRun(async (w, bg) => {
        cellNo++;
        const mine = cellNo;
        const call = wireCall(bg, w, "fetch", [NESTED]);
        if (mine === 1) {
            await until(() => asks.length >= 1, "the cell's ml.fetch raises its ask");
            const { e, a } = asks[0];
            stopAt = true;
            void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision: true } });
            void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        } else {
            await until(() => asks.length >= 2, "the next turn's cell raises its own ask");
            const { e, a } = asks[1];
            void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision: false } });
        }
        answers[mine - 1] = await call;
    }, {
        calls: [{ name: "python_exec", args: { code: NESTED_CODE } }, { name: "python_exec", args: { code: NESTED_CODE } }],
        respond: (c) => {
            if (c.url === NESTED) { fetched.push(c.url); return new Response("nested", { status: 200, headers: { "content-type": "text/plain" } }); }
            return undefined;
        },
        onEvent: (e) => {
            hash ??= e?.id;
            for (const a of e?.asks ?? []) if (a.kind === "fetch" && a.state === "pending" && !asks.some((x) => x.a.id === a.id)) asks.push({ e, a });
        },
        stopped: () => stopAt,
    });
    try {
        await until(() => !live(bg, hash), "the stopped turn ended");
        await until(() => answers[0], "the stopped cell's ml.fetch was answered");
        assert.ok(answers[0].error, `the stopped cell's ml.fetch was refused: ${JSON.stringify(answers[0])}`);
        await goOn(bg, hash);
        await until(() => answers.length >= 2 && !live(bg, hash), "the next turn's cell raised its ask, was answered, and its turn ended");
        assert.deepEqual(fetched, [], "no request went out: not for the stopped cell, not before the person answered the next cell's ask");
        assert.equal(asks.length, 2, `the next turn's cell asked again for the same URL: ${JSON.stringify(asks.map((x) => x.a.kind))}`);
        assert.equal(asks[1].a.facts?.url, NESTED, "the next turn's ask names the same URL");
        assert.deepEqual(pyRuns.map((m) => m.code), [NESTED_CODE, NESTED_CODE], "the next turn's cell ran");
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
});
