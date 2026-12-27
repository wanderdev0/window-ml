// stopped-call-slots.test.mjs — what a stopped turn's call still clears when it ends: its own state, never the next call's.

// Stop ends a turn at once and does not wait for the call that is running (agent-loop.ts `orStopped`), so that call's
// clean-up runs whenever its tool answers, which can be while the next turn's call is on its way. These rows hold the
// next call between its approval and its cell, and let the stopped one end there. The built worker in node:vm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
import { MAX_TABLE_ROWS } from "../src/table/table-data.ts";

const { jsonResponse, streamResponse } = createRequire(import.meta.url)("./helpers");

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 10000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };
const LOOP = "import js\nwhile True: pass";
const NEXT = "import js\nprint('kept')";

/**
 * A run whose first cell is stopped while it runs, and whose next turn's cell is held once its approval is recorded.
 * @param endThere whether the stopped cell ends while the next one is held (else before the next turn starts)
 * @returns the code of every cell the sandbox was sent, and the last tool result the model read
 */
async function stoppedThenNext(endThere) {
    let hash, second = false, held = false, endFirst;
    const firstEnds = new Promise((r) => { endFirst = r; });
    const r = await wireRun(async (_wire, _bg, msg) => { if (msg.code === LOOP) await firstEnds; }, {
        calls: [{ name: "python_exec", args: { code: LOOP } }, { name: "python_exec", args: { code: NEXT } }],
        onEvent: (e) => { hash ??= e?.id; },
        stopped: () => true,
        beforeModel: (n, bg) => {
            if (n !== 0) return;
            const nav = bg.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = async (...a) => {
                const st = String(new Error().stack);
                // The host asks which document the tab holds after it recorded the call's approval and before it sends the cell.
                if (second && !held && st.includes("at documentOn") && st.includes("runTool")) {
                    held = true;
                    if (endThere) { endFirst(); await sleep(100); }
                }
                return getFrame.apply(nav, a);
            };
        },
    });
    const { bg, pyRuns, toolResults } = r;
    try {
        await until(() => pyRuns.some((m) => m.code === LOOP), "the first cell runs");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its cell still running");
        if (!endThere) { endFirst(); await sleep(100); }
        second = true;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => toolResults.length >= 2, "the model read the second cell's result");
        assert.ok(held, "control: the second cell was held after its approval");
        return { sent: pyRuns.map((m) => m.code), last: toolResults.at(-1) };
    } finally { endFirst(); await bg.context.__mlCancelAllRunsForTest(); }
}

// --- the approval of a Python cell ---

test("control: the stopped cell ended before the next turn, and the next approved cell runs", { timeout: 60000 }, async () => {
    const { sent, last } = await stoppedThenNext(false);
    assert.deepEqual(sent, [LOOP, NEXT]);
    assert.match(last, /cell ran/);
});

test("a stopped cell that ends while the next approved cell is on its way leaves that cell its approval", { timeout: 60000 }, async () => {
    const { sent, last } = await stoppedThenNext(true);
    assert.deepEqual(sent, [LOOP, NEXT], `the approved cell was not run; the model read: ${last}`);
    assert.match(last, /cell ran/);
});

// --- the live output of a page tool ---

/**
 * A run whose first cell is stopped while it runs, and whose next turn calls a page tool that streams one line.
 * @param endThere whether the stopped cell ends while the page tool runs (else before the next turn starts)
 * @returns the live output the run's step events carried in the second turn
 */
async function streamAfterStop(endThere) {
    let hash, second = false, endFirst, live = "", asked = 0, turns = 0;
    const firstEnds = new Promise((r) => { endFirst = r; });
    const calls = [{ name: "python_exec", args: { code: LOOP } }, { name: "exec", args: { js: "document.title = 'next'" } }];
    const { bg, pyRuns } = await wireRun(async () => { await firstEnds; }, {
        local: { ml_site_always: ["https://site.example"] },   // approved, so the script runs in the page's own world
        stream: true,
        respond: (c) => {
            if (!c.url.includes("/chat/completions")) return undefined;
            const call = calls[turns++];
            const delta = call ? { tool_calls: [{ index: 0, id: `c${turns}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "done" };
            return streamResponse([`data: ${JSON.stringify({ choices: [{ delta }] })}\n`, "data: [DONE]\n"]);
        },
        onEvent: (e) => { hash ??= e?.id; if (second && typeof e?.streamOutput === "string") live += e.streamOutput; },
        stopped: () => true,
        pageAnswer: async (msg, worker) => {
            if (msg.payload?.name !== "exec" || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return { result: "" };
            asked++;
            if (endThere) { endFirst(); await sleep(100); }
            void worker.send({ type: "PAGE_TOOL_STREAM", runId: hash, chunk: "a live line\n" }, { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0 });
            await sleep(300);
            return { result: "ran" };
        },
    });
    try {
        await until(() => pyRuns.length, "the first cell runs");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its cell still running");
        if (!endThere) { endFirst(); await sleep(100); }
        second = true;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud", stream: true }), "turn");
        await until(() => turns >= 3, "the model read the page tool's result");
        assert.equal(asked, 1, "control: the page was sent the second call");
        return live;
    } finally { endFirst(); await bg.context.__mlCancelAllRunsForTest(); }
}

test("control: the stopped cell ended before the next turn, and the next page tool's output is shown live", { timeout: 60000 }, async () => {
    assert.match(await streamAfterStop(false), /a live line/);
});

test("a stopped cell that ends while the next page tool runs leaves that tool its live output", { timeout: 60000 }, async () => {
    assert.match(await streamAfterStop(true), /a live line/);
});

// --- the step a leased fetch is recorded under ---

/**
 * A run whose first fetch is stopped while it runs, and whose next turn's fetch detaches.
 * @param endThere whether the stopped fetch ends while the next one is held before it starts (else before the next turn)
 * @returns the step the detached fetch was recorded under
 */
async function fetchAfterStop(endThere) {
    const A = "https://data.example/first", B = "https://data.example/second";
    let hash, second = false, held = false, atFirst = false, endFirst, endSecond;
    const firstEnds = new Promise((r) => { endFirst = r; }), secondEnds = new Promise((r) => { endSecond = r; });
    const text = (t) => new Response(t, { status: 200, headers: { "content-type": "text/plain" } });
    const { bg, toolResults } = await wireRun(async () => {}, {
        calls: [{ name: "fetch_url", args: { url: A } }, { name: "fetch_url", args: { url: B, expect_ms: 100 } }],
        onEvent: (e) => { hash ??= e?.id; },
        stopped: () => true,
        respond: async (c) => {
            if (c.url === A) { atFirst = true; await firstEnds; return text("first"); }
            if (c.url === B) { await secondEnds; return text("second"); }
            return undefined;
        },
        beforeModel: (n, worker) => {
            if (n !== 0) return;
            const nav = worker.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = async (...a) => {
                const st = String(new Error().stack);
                if (second && !held && st.includes("at documentOn") && st.includes("runTool")) {
                    held = true;
                    if (endThere) { endFirst(); await sleep(100); }
                }
                return getFrame.apply(nav, a);
            };
        },
    });
    try {
        await until(() => atFirst, "the first fetch runs");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its fetch still running");
        if (!endThere) { endFirst(); await sleep(100); }
        second = true;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => toolResults.length >= 2, "the model read the second fetch's answer");
        assert.ok(held, "control: the second fetch was held after its step was named");
        const rows = (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.subsystem === "fetch" && e.kind === "detached");
        assert.equal(rows.length, 1, "control: the second fetch detached");
        return rows[0].detail.seq;
    } finally { endFirst(); endSecond(); await bg.context.__mlCancelAllRunsForTest(); }
}

test("a stopped fetch that ends while the next one is on its way leaves that one its step in the run log", { timeout: 60000 }, async () => {
    const control = await fetchAfterStop(false);
    assert.equal(typeof control, "number", "control: with nothing overlapping, the detached fetch names its step");
    assert.equal(await fetchAfterStop(true), control);
});

// --- the stored table an approved script named ---

/** One row more than a fetch parses, so the table is put in the value store and its pointer names a key. */
const STORED_ROWS = MAX_TABLE_ROWS + 1;

/**
 * A run that fetched a table, whose first script naming it is stopped while the page runs it, and whose next turn's
 * script names it too and reads a column. No isolated world is available, so both run in the approved page's own.
 * @param endThere whether the stopped script ends while the next one runs (else before the next turn starts)
 * @returns what the page was answered for the column the second script reads
 */
async function columnsAfterStop(endThere) {
    const URL_ = "https://data.example/table.csv";
    const csv = `region,total\n${"n,1\n".repeat(STORED_ROWS)}`;
    let hash, endFirst, turns = 0, scripts = 0, answer;
    const firstEnds = new Promise((r) => { endFirst = r; });
    const { bg } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] }, configExtra: { cdp: false }, store: true,
        onEvent: (e) => { hash ??= e?.id; },
        stopped: () => scripts > 0,
        respond: (c) => {
            if (c.url === URL_) return Object.defineProperty(new Response(csv, { status: 200, headers: { "content-type": "text/csv" } }), "url", { value: URL_ });
            if (!c.url.includes("/chat/completions")) return undefined;
            const n = turns++;
            if (n > 2) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            const call = n === 0 ? { name: "fetch_url", args: { url: URL_ } } : { name: "exec", args: { js: `const t = await ml.dereference("@tool:fetch_url"); document.title = "${n}" + t.length;` } };
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] });
        },
        pageAnswer: async (msg, worker) => {
            const p = msg.payload;
            if (p?.name !== "exec" || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            if (++scripts === 1) { await firstEnds; return { result: "first" }; }
            if (endThere) { endFirst(); await sleep(100); }
            const key = p.reads?.find((r) => r.meta?.table)?.meta.value;
            if (!key) { answer = { error: `control: the script was sent no table key: ${JSON.stringify(p.reads)?.slice(0, 600)}` }; return { result: "second" }; }
            answer = JSON.parse(JSON.stringify(await worker.send({ type: "VALUE_COLUMNS", runId: hash, key, names: ["total"] }, { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0 })));
            return { result: "second" };
        },
    });
    try {
        await until(() => scripts === 1, "the page runs the first script");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its script still running");
        if (!endThere) { endFirst(); await sleep(100); }
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => answer !== undefined, "the page read the column");
        return answer;
    } finally { endFirst(); await bg.context.__mlCancelAllRunsForTest(); }
}

test("control: the stopped script ended before the next turn, and the next script reads the stored table it named", { timeout: 60000 }, async () => {
    const got = await columnsAfterStop(false);
    assert.equal(got.columns?.total?.length, STORED_ROWS, `the page was answered: ${got.error}`);
});

test("a stopped script that ends while the next one runs leaves that one the stored table it named", { timeout: 60000 }, async () => {
    const got = await columnsAfterStop(true);
    assert.equal(got.columns?.total?.length, STORED_ROWS, `the page was answered: ${got.error}`);
});
