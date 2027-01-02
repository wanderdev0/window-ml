// stopped-call-names.test.mjs — a read-only try that was stopped writes nothing after its stop: names, answer set, cell lines.

// guards: a call that was stopped writes nothing after its stop. The built worker in node:vm. Each row over the waits holds
// the try at one of them, stops the turn there, lets it go on, and reads what it began to write after the stop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun } from "./ml-wire-harness.mjs";

const { streamResponse } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 120000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
/** A read-only script that declares a name, answered in the worker, and one the page answers. */
const IN_WORKER = "const t = 41 + 1; t", IN_PAGE = "const t = document.title; t";
/** More waits than a try has. */
const MOST = 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 10000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };

/**
 * One turn of one read-only try, stopped at its nth wait.
 * @param call the tool call
 * @param nth the wait it is held and stopped at; 0: it is not stopped
 * @param o `seed`: the names record the run holds before it; `inside`: what the sandbox answers a cell with; `last`: no wait after this one counts
 * @returns the wait it was held at (undefined: it has fewer), the names it held at each write begun before and after the
 *   stop, the names stored at the end, and its routing lines
 */
async function tryStoppedAt(call, nth, { seed, inside, last } = {}) {
    let hash, worker, letOn, turns = 0, seen = 0, at, over = false;
    const goesOn = new Promise((r) => { letOn = r; }), before = [], after = [];
    const hold = async (what) => { if (turns !== 1 || over || at !== undefined) return; over = what === last; if (++seen === nth) { at = what; await goesOn; } };
    const { bg } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] },
        stream: true,
        respond: async (c) => {
            if (!c.url.includes("/chat/completions")) return undefined;
            const delta = turns++ ? { content: "done" } : { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] };
            return streamResponse([`data: ${JSON.stringify({ choices: [{ delta }] })}\n`, "data: [DONE]\n"]);
        },
        onEvent: (e) => { hash ??= e?.id; },
        onStep: (w) => {
            if (worker) return;
            worker = w;
            if (seed) void w.context.chrome.storage.session.set({ [`ml_js_names:${hash}`]: seed });   // before the try reads it
            for (const area of ["local", "session", "sync"]) for (const op of ["get", "set"]) {
                const store = w.context.chrome.storage[area], real = store[op];
                store[op] = async (...a) => {
                    const names = op === "set" && Object.entries(a[0]).find(([k]) => k.startsWith("ml_js_names:"));
                    if (names && turns) (at === undefined ? before : after).push(Object.keys(names[1].names));
                    await hold(names ? "the names' write" : `${area}.${op}`);
                    return real.apply(store, a);
                };
            }
            const nav = w.context.chrome.webNavigation, frame = nav.getFrame;
            nav.getFrame = async (...a) => { await hold("getFrame"); return frame.apply(nav, a); };
        },
        stopped: () => at !== undefined || turns > 1,
        insideAnswer: async () => { await hold("the sandbox"); return inside; },
        pageAnswer: async (msg) => {
            if (msg.payload?.name !== "exec" || !msg.payload.readonlyTry) return { result: "" };
            await hold("the page");
            return { result: "42", readonly: true, names: { put: [["t", { v: 1, r: 42, n: [] }]], not: [], deleted: [] } };
        },
    });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    try {
        await until(() => at !== undefined || (turns > 1 && !live()), "the try is held, or the turn ended");
        if (at !== undefined) {
            void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
            // The turn's end may itself wait for the held write: then the try goes on first.
            await until(() => !live(), "", 300).catch(() => {});
            letOn();
            await until(() => !live(), `the turn stopped at wait ${nth}, ${at}, ended`);
        }
        await sleep(40);
        const key = `ml_js_names:${hash}`, stored = (await bg.context.chrome.storage.session.get(key))[key];
        const lines = (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.subsystem === "routing" && /^(python|readonly)-/.test(e.kind)).map((e) => e.kind);
        return { at, before, after, kept: Object.keys(stored?.names ?? {}), lines };
    } finally { letOn(); await bg.context.__mlCancelAllRunsForTest(); }
}

/** Every wait of a try, in order: `tryStoppedAt` at each, four at a time. */
async function everyWait(call, o) {
    const out = [];
    for (let n = 1; n <= MOST; n += 4) {
        const four = await Promise.all([0, 1, 2, 3].map((i) => tryStoppedAt(call, n + i, o)));
        out.push(...four.filter((r) => r.at !== undefined));
        if (four.some((r) => r.at === undefined)) return out;
    }
    throw new Error(`the try has more than ${MOST} waits`);
}
const exec = (js) => ({ name: "exec", args: { js } });

// --- the names a script declares ---

for (const [where, js] of [["the worker", IN_WORKER], ["the page", IN_PAGE]]) {
    test(`control: a script answered in ${where} that is not stopped keeps its name`, T, async () => {
        const r = await tryStoppedAt(exec(js), 0);
        assert.deepEqual([r.kept, r.before.at(-1)], [["t"], ["t"]]);
    });
    let tries;
    const all = () => (tries ??= everyWait(exec(js)));
    test(`a stopped script answered in ${where} begins no write of its name, at whichever wait the stop lands`, T, async () => {
        const held = await all();
        assert.ok(held.some((r) => r.at === "the names' write"), `control: the waits cross the write (${held.map((r) => r.at).join(", ")})`);
        if (js === IN_PAGE) assert.ok(held.some((r) => r.at === "the page"), "control: and the page's answer");
        for (const [i, r] of held.entries()) assert.deepEqual(r.after, [], `stopped at wait ${i + 1}, ${r.at}`);
    });
    test(`a write of a name begun before the stop finishes: ${where}`, T, async () => {
        const begun = (await all()).filter((r) => r.at === "the names' write");
        assert.ok(begun.length);
        for (const r of begun) assert.deepEqual([r.before.at(-1), r.kept], [["t"], ["t"]]);
    });
}

// --- the names of a document that is gone ---

const GONE = { v: 1, names: { old: { kind: "const", step: 1 } }, world: { how: "userScripts", tabId: 3, documentId: "a document that is gone" }, lost: {}, untold: [], page: [], unkept: [], stale: [] };
test("control: a script that is not stopped takes a gone document's names off the record", T, async () => {
    const r = await tryStoppedAt(exec("1 + 1"), 0, { seed: GONE });
    assert.deepEqual([r.before.length > 0, r.kept], [true, []]);
});
test("a stopped script begins no write of the record of a gone document's names, at whichever wait the stop lands", T, async () => {
    const all = await everyWait(exec("1 + 1"), { seed: GONE });
    assert.ok(all.some((r) => r.at === "the names' write"), "control: the waits cross the write");
    for (const [i, r] of all.entries()) assert.deepEqual(r.after, [], `stopped at wait ${i + 1}, ${r.at}`);
});

// --- a Python cell tried inside the dialect ---

const cell = { name: "python_exec", args: { code: "print(1)" } };
for (const [what, inside, line] of [
    ["answered inside the dialect", { ok: true, value: "1", stdout: "" }, "python-inside"],
    ["refused by the dialect", { ok: false, stdout: "", notInDialect: "not in dialect: a call (line 1)" }, "python-outside"],
]) {
    test(`control: a cell ${what} that is not stopped has its line`, T, async () => {
        assert.ok((await tryStoppedAt(cell, 0, { inside })).lines.includes(line));
    });
    test(`a stopped cell ${what} writes no line, at whichever wait of the sandbox or before it the stop lands`, T, async () => {
        const all = await everyWait(cell, { inside, last: "the sandbox" }), there = all.findIndex((r) => r.at === "the sandbox");
        assert.ok(there >= 0, "control: the waits cross the sandbox's answer");
        for (const [i, r] of all.slice(0, there + 1).entries()) assert.deepEqual(r.lines, [], `stopped at wait ${i + 1}, ${r.at}`);
    });
}

// --- the answer set ---

test("a stopped script's report changes nothing in the answer set; one of a call that is not stopped does", async () => {
    const prev = globalThis.chrome, writes = [];
    globalThis.chrome = { storage: { session: { get: async () => ({}), set: async (o) => { writes.push(JSON.parse(JSON.stringify(o))); } } } };
    try {
        const { applyAnswerOps, answerShapeFor } = await import("../src/sw/worker-answer.ts");
        const report = [{ op: "add", item: { kind: "text", text: "a line" } }];
        let stopped = false;
        const waits = applyAnswerOps("stopped-run", report, () => stopped);
        stopped = true;
        assert.equal(await waits, undefined);
        assert.deepEqual([(await answerShapeFor("stopped-run")).length, writes.length], [0, 0]);
        assert.equal(await applyAnswerOps("other-run", report, () => false), undefined);
        assert.deepEqual([(await answerShapeFor("other-run")).length, writes.length], [1, 1], "control: the report is one that is applied");
    } finally { globalThis.chrome = prev; }
});
