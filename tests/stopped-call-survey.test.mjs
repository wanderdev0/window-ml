// stopped-call-survey.test.mjs — a read-only try that was stopped writes nothing after its stop.

// guards: a call that was stopped writes nothing after its stop. The built worker in node:vm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { wireRun, SITE } from "./ml-wire-harness.mjs";

const { streamResponse } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
/** Promise steps enough for a try to reach the page; the row checks it. */
const STEPS = 40;
/** A read-only script of the page that declares a name. */
const DECLARES = "const t = document.title; t";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 10000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };

/**
 * Holds a try at one of its waits.
 * @param worker the run's worker @param at which wait: "worker" or "names"
 * @param reached called when the try is there @param goesOn what it waits for
 */
function holdTry(worker, at, reached, goesOn) {
    let held = false;
    const hold = async (fn) => { if (!held && new RegExp(`\\b${fn}\\b`).test(String(new Error().stack))) { held = true; reached(); await goesOn; } };
    if (at === "names") {
        const nav = worker.context.chrome.webNavigation, get = nav.getFrame;
        nav.getFrame = async (...a) => { await hold("here"); return get.apply(nav, a); };
        return;
    }
    for (const area of ["sync", "local"]) {
        const store = worker.context.chrome.storage[area], get = store.get;
        store.get = async (...a) => { await hold("cutSnapshot"); return get.apply(store, a); };
    }
}

/**
 * A run of one read-only try, stopped at a chosen point.
 * @param js the script tried
 * @param steps how many promise steps after the hold the Stop lands; null: once the page has the try
 * @param at where the try is held (holdTry)
 * @returns the try's routing lines, and how often the page was sent it
 */
async function linesAfterStop(js, steps, at = "worker") {
    let hash, held = false, watched = false, letOn, answer, sent = 0, turns = 0;
    const goesOn = new Promise((r) => { letOn = r; }), answers = new Promise((r) => { answer = r; });
    const { bg } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] },
        stream: true,
        respond: (c) => {
            if (!c.url.includes("/chat/completions")) return undefined;
            const delta = turns++ ? { content: "done" } : { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] };
            return streamResponse([`data: ${JSON.stringify({ choices: [{ delta }] })}\n`, "data: [DONE]\n"]);
        },
        onEvent: (e) => { hash ??= e?.id; },
        onStep: (worker) => {
            if (watched) return;
            watched = true;
            holdTry(worker, at, () => { held = true; }, goesOn);
        },
        stopped: () => held,
        pageAnswer: async (msg) => {
            if (msg.payload?.name !== "exec" || !msg.payload.readonlyTry) return { result: "" };
            sent++; await answers;
            return { result: "a title", readonly: true };
        },
    });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    try {
        await until(() => held, "the try is held in the worker");
        letOn();
        if (steps === null) await until(() => sent, "the page has the try");
        else for (let i = 0; i < steps; i++) await null;
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !live(), "the turn ended");
        answer(); await sleep(60);
        const log = await bg.context.__mlRunLog.all();
        return { lines: log.filter((e) => e.run === hash && e.subsystem === "routing" && /^readonly-/.test(e.kind)).map((e) => `${e.kind}:${e.reason}`), sent };
    } finally { letOn(); answer(); await bg.context.__mlCancelAllRunsForTest(); }
}

/**
 * A run whose first call is a stopped read-only try and whose next turn calls a page tool that streams one line.
 * @param beside whether the try goes on while the page tool runs @param at where it is held (holdTry)
 * @returns the live output of the second turn, and how often the page was sent the try
 */
async function afterStoppedTry(beside, at = "worker") {
    let hash, second = false, held = false, watched = false, letOn, live = "", asked = 0, tries = 0, turns = 0;
    const goesOn = new Promise((r) => { letOn = r; });
    const calls = [{ name: "exec", args: { js: at === "names" ? DECLARES : "document.title" } }, { name: "exec", args: { js: "document.title = 'next'" } }];
    const { bg } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] },   // approved, so a script runs in the page's own world
        stream: true,
        respond: (c) => {
            if (!c.url.includes("/chat/completions")) return undefined;
            const call = calls[turns++];
            const delta = call ? { tool_calls: [{ index: 0, id: `c${turns}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "done" };
            return streamResponse([`data: ${JSON.stringify({ choices: [{ delta }] })}\n`, "data: [DONE]\n"]);
        },
        onEvent: (e) => { hash ??= e?.id; if (second && typeof e?.streamOutput === "string") live += e.streamOutput; },
        onStep: (worker) => {
            if (watched) return;
            watched = true;
            holdTry(worker, at, () => { held = true; }, goesOn);
        },
        stopped: () => held,
        pageAnswer: async (msg, worker) => {
            if (msg.payload?.name !== "exec" || msg.payload.renderOnly || msg.payload.precheck) return { result: "" };
            if (msg.payload.readonlyTry) { if (msg.payload.args?.js === calls[0].args.js) tries++; return { result: "", readonly: false }; }
            asked++;
            if (beside) { letOn(); await sleep(100); }
            void worker.send({ type: "PAGE_TOOL_STREAM", runId: hash, chunk: "a live line\n" }, { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0 });
            await sleep(300);
            return { result: "ran" };
        },
    });
    try {
        await until(() => held, "the try is held in the worker");
        void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended with its try still held");
        if (!beside) { letOn(); await sleep(100); }
        second = true;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud", stream: true }), "turn");
        await until(() => turns >= 3, "the model read the page tool's result");
        assert.equal(asked, 1, "control: the page was sent the second call");
        return { live, tries };
    } finally { letOn(); await bg.context.__mlCancelAllRunsForTest(); }
}

// --- the execution log ---

test("a try stopped in the worker writes no line after its stop", T, async () => {
    assert.deepEqual(await linesAfterStop("1 + 1", 0), { lines: [], sent: 0 });
});

test("a try the page answers after its stop writes no line", T, async () => {
    assert.deepEqual(await linesAfterStop("document.title", null), { lines: [], sent: 1 });
});

test("a try stopped on its way from the worker to the page writes no line, at whichever promise step the stop lands", T, async () => {
    const sent = [];
    for (let n = 0; n <= STEPS; n++) {
        const r = await linesAfterStop("document.title", n);
        assert.deepEqual(r.lines, [], `stopped ${n} steps on`);
        sent.push(r.sent);
    }
    assert.equal(sent[0], 0, "control: the earliest stop is before the page has the try");
    assert.equal(sent.at(-1), 1, "control: the latest stop is after it, so the steps cross the whole way");
});

test("a stopped try that declares a name writes no line", T, async () => {
    assert.deepEqual((await linesAfterStop(DECLARES, 0, "names")).lines, []);
});

test("a stopped try that declares a name is not sent to the page", T, async () => {
    assert.equal((await linesAfterStop(DECLARES, 0, "names")).sent, 0);
});

// --- the next call's live output ---

// guards: a call that was stopped writes nothing after its stop.
test("control: the stopped try went on before the next turn, and the next page tool's output is shown live", T, async () => {
    const { live, tries } = await afterStoppedTry(false);
    assert.match(live, /a live line/); assert.equal(tries, 0);
});

// guards: a call that was stopped writes nothing after its stop.
test("a stopped try writes nothing to a later call's live output", T, async () => {
    const { live, tries } = await afterStoppedTry(true);
    assert.match(live, /a live line/); assert.equal(tries, 0);
});

test("a stopped try that declares a name writes nothing to a later call's live output", T, async () => {
    const { live, tries } = await afterStoppedTry(true, "names");
    assert.match(live, /a live line/); assert.equal(tries, 0);
});

// --- a try that started a program and then needs the page ---

/** The kinds of the run-log lines of a script that runs a program and then reads the page, with a Stop as the program ends. */
async function linesOfProgramTry(stop, js) {
    let bg, hash, ended = false;
    const host = fakeNativeHost({ done: () => {
        if (stop) void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        ended = true;
        return { out: "ok\n", err: "", code: 0 };
    } });
    ({ bg } = await wireRun(async () => {}, {
        calls: [{ name: "exec", args: { js } }],
        configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
        onNative: host.onNative,
        beforeModel: (n, worker) => { bg ??= worker; },
        onEvent: (e) => { hash ??= e?.id; },
        stopped: () => ended,
        pageAnswer: async () => ({ result: "", readonly: false }),
    }));
    try {
        await until(() => ended, "the program ended");
        await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the run ended");
        await sleep(100);
        assert.equal(host.names().filter((n) => n === "start").length, 1, "the program started once");
        return (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.subsystem === "routing" && /^readonly-/.test(e.kind)).map((e) => `${e.kind}:${e.reason}`);
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
}

const RUNS_THEN = { "reads the page": 'await ml.sh.run(["ls"]); return document.title', "reads the page whatever the program gave": 'try { await ml.sh.run(["ls"]); } catch {} return document.title' };
for (const [what, body] of Object.entries(RUNS_THEN)) {
    // guards: a call that was stopped writes nothing after its stop.
    test(`a script stopped as its program ends, which then ${what}, writes no line`, T, async () => {
        assert.deepEqual(await linesOfProgramTry(true, `(async () => { ${body}; })()`), []);
    });
    test(`control: with no Stop, a script whose program ended and which then ${what} writes the line that says why it ended`, T, async () => {
        assert.deepEqual(await linesOfProgramTry(false, `(async () => { ${body}; })()`), ["readonly-sh-stopped:needs-page"]);
    });
}
