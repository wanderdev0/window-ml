// redteam-grant-slot.test.mjs — an approval covers only the cell it was given for, across a Stop that ends a call late.

// Stop ends a turn without waiting for the call that is running (agent-loop.ts `orStopped`), so that call's clean-up
// runs whenever its tool answers. The run keeps one Python grant (`ctx.pyCall`, worker-tools.ts), written before the
// cell is sent, and the wire judges a request from the cell's own client (sw-ml-wire.ts `onMlCall`). Row 1: a stopped
// cell still running while the next cell's grant is written gets nothing of that approval — its wire requests are
// refused as its own and raise no card, and the next approved cell still runs. Row 2: a stopped cell that ends late
// with no next call leaves no grant behind — the next call of the same code asks, and a card answered no runs nothing.
// The built worker in node:vm (tests/ml-wire-harness.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, wireCall, SITE } from "./ml-wire-harness.mjs";

const { jsonResponse } = createRequire(import.meta.url)("./helpers");

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 10000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };
const LOOP = "import js\nwhile True: pass";
const SHEET = "https://docs.google.com/spreadsheets/d/SHEETID123/edit";
const NEXT = `import js\nprint('kept')\n# ml.table("${SHEET}")`;
const DATA = "https://data.example/report.csv";

// --- the stopped cell still running while the next cell is approved ---

test("a stopped cell still running while the next cell is approved gets nothing of that approval: its requests are refused as its own and raise no card, and the next cell still runs", { timeout: 60000 }, async () => {
    let hash, second = false, held = false, releaseSecond, endFirst;
    const releaseHeld = new Promise((r) => { releaseSecond = r; });
    const firstEnds = new Promise((r) => { endFirst = r; });
    let w1;
    const cards = [];
    const { bg, pyRuns, toolResults } = await wireRun(async (wire, _bg, msg) => {
        if (msg.code === LOOP) { w1 = wire; await firstEnds; }
    }, {
        calls: [{ name: "python_exec", args: { code: LOOP } }, { name: "python_exec", args: { code: NEXT } }],
        onEvent: (e) => { hash ??= e?.id; if (e?.awaitingApproval) cards.push({ seq: e.seq, tool: e.tool }); },
        stopped: () => true,
        beforeModel: (n, w) => {
            if (n !== 0) return;
            const nav = w.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = async (...a) => {
                const st = String(new Error().stack);
                // The next call's approval is recorded and its cell not yet sent: the window the stopped cell overlaps.
                if (second && !held && st.includes("at documentOn") && st.includes("runTool")) { held = true; await releaseHeld; }
                return getFrame.apply(nav, a);
            };
        },
    });
    try {
        await until(() => pyRuns.some((m) => m.code === LOOP), "the first cell runs");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its cell still running");
        second = true;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => held, "the next call was held after its grant was written");
        assert.equal(pyRuns.length, 1, "control: the next cell has not been sent while its call is held");
        const cardsBefore = cards.length;
        // The stopped cell is still running. As its own client it asks for a fetch and for the sheet the NEXT call's
        // code names (its approval's sheets), and for the config a readonly call reads.
        const during = {};
        for (const [k, call, args] of [["fetch", "fetch", [DATA]], ["table", "table", [SHEET]], ["config", "config", []]]) during[k] = await wireCall(bg, w1, call, args);
        for (const [k, a] of Object.entries(during)) {
            assert.equal(a?.error?.code, "Denied", `while the next cell is approved, the stopped cell's ${k} request: ${JSON.stringify(a)}`);
            assert.ok(!("data" in a), `while the next cell is approved, the stopped cell's ${k} request was answered with data`);
        }
        assert.equal(cards.length, cardsBefore, "control: none of the stopped cell's requests raised a card");
        // It ends while the next call is still held.
        endFirst();
        await until(async () => (await wireCall(bg, w1, "config", []))?.error?.code === "Refused", "the stopped cell's wire closed");
        await sleep(100);   // its call's clean-up runs after the wire closes
        assert.equal(cards.length, cardsBefore, "control: the stopped cell ending raised no card");
        releaseSecond();
        await until(() => toolResults.length >= 2, "the model read the next cell's result");
        assert.deepEqual(pyRuns.map((m) => m.code), [LOOP, NEXT], "the next approved cell ran");
        assert.match(toolResults.at(-1), /cell ran/);
    } finally { endFirst(); releaseSecond(); await bg.context.__mlCancelAllRunsForTest(); }
});

// --- a stopped cell that ends late with no next call ---

test("a stopped cell that ends late with no next call leaves no grant behind: the next call of the same code asks, and a card answered no runs nothing", { timeout: 60000 }, async () => {
    let hash, releaseFirst, holdNext = false;
    const firstHeld = new Promise((r) => { releaseFirst = r; });
    const cards = [];          // every approval card the run raised
    const results = [];        // the tool results the model was handed, per model request
    const requests = [];       // what the model was asked, per model request
    const emit = (msg) => jsonResponse({ choices: [{ message: msg }] });
    const toolCall = (id, code) => ({ content: null, tool_calls: [{ id, type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code }) } }] });
    // Turn 1 calls LOOP; turn 2 (after the Stop) calls the same code and is answered no; turn 3 asks again and is approved.
    const script = [
        () => emit(toolCall("c0", LOOP)),
        () => emit(toolCall("c1", LOOP)),
        () => emit({ content: "done" }),
        () => emit(toolCall("c2", LOOP)),
        () => emit({ content: "done" }),
    ];
    let req = 0;
    const { bg, pyRuns } = await wireRun(async () => { await firstHeld; }, {
        respond: (c) => {
            if (!c.url.includes("/chat/completions")) return undefined;
            const msgs = c.body?.messages ?? [];
            requests.push(msgs);
            results.push(msgs.filter((m) => m.role === "tool").map((m) => String(m.content)));
            const f = script[req++];
            return f ? f() : emit({ content: "done" });
        },
        onEvent: (e) => { hash ??= e?.id; if (e?.awaitingApproval) cards.push({ seq: e.seq, tool: e.tool }); },
        holdGates: () => holdNext,
        stopped: () => true,
    });
    try {
        await until(() => pyRuns.some((m) => m.code === LOOP), "the first cell runs");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its cell still running");
        releaseFirst();
        await sleep(150);   // the stopped cell ends late with no next call, and its clean-up runs
        const before = cards.length;
        holdNext = true;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => cards.length > before, "the next call of the same code raised its own card");
        const card = cards.at(-1);
        assert.equal(card.tool, "python_exec", "the card is the next python_exec call's");
        assert.ok(card.seq > cards[0].seq, "the next call's card is a new ask, not the stopped call's");
        void bg.send({ type: "SET_APPROVAL", payload: { runId: hash, seq: card.seq, decision: false } }, { ...EXT });
        await until(() => req >= 3, "the model was handed the denied call's result");
        assert.match(results[2].join("\n"), /Denied by the user/, "the model reads the denial");
        assert.deepEqual(pyRuns.map((m) => m.code), [LOOP], "the denied call sent no cell to the sandbox");
        // Control: a later call of the same code, approved on its own card, does run.
        holdNext = false;
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the denied turn ended");
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "again", surface: "hud" }), "turn");
        await until(() => pyRuns.length >= 2 && req >= 5, "the approved call ran and the model read its result");
        assert.deepEqual(pyRuns.map((m) => m.code), [LOOP, LOOP], "only the approved call ran, and it ran the same code");
        assert.match(results[4].join("\n"), /cell ran/);
    } finally { releaseFirst(); await bg.context.__mlCancelAllRunsForTest(); }
});
