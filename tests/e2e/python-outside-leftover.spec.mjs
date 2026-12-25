// python-outside-leftover.spec.mjs — an object an approved Python cell left behind runs none of its code in a cell nobody was asked about.
//
// The product route: a worker-hosted run in the built extension, Python auto-approval on. Two inside cells run with no
// card (the control). An approved cell then leaves an object whose special methods record that they ran, under a name or
// in a place no name leads to. The next inside-shaped cell uses it: it asks, the person says no, and a last approved
// cell reads the record, which is empty. docs/dev/python-sandbox.md. Self-SKIPS without the fork core in dist/pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, watchRunEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE = join(process.env.E2E_DIST ? resolve(process.env.E2E_DIST) : join(HERE, "../../dist"), "pyodide");
const STDLIB = join(CORE, "python_stdlib.zip");
const HAS_FORK = existsSync(join(CORE, "pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SETUP = "import numpy as np, pandas as pd\ndf = pd.DataFrame({'a': [1, 2, 3]})\nb = np.array([1., 2.])\ndf.shape[0]";
const CONTROL = "df.head(2).shape[0]";
const OBJECT = `import numpy as np, pandas as pd, builtins, itertools
ran = {n: itertools.count() for n in ('array', 'str', 'hash', 'iter', 'call', 'name')}
def hook(n, v):
    def f(*a, **k):
        for _ in ran[n]: break
        return v
    return f
class O:
    __array__ = hook("array", np.array([1., 2.]))
    __str__ = __repr__ = hook("str", "o")
    __hash__ = hook("hash", 1)
    __iter__ = hook("iter", iter(()))
    __call__ = hook("call", "1")
class Named(O):
    __name__ = property(hook("name", "n"))
o = O()
n = Named()
`;
const LEFT = {
    "under a name, handed to numpy": ["", "float(np.sum(o))"],
    "under a name, handed to map": ["", "list(map(n, [1]))"],
    "as a library's own attribute": ["np.pi = o\n", "float(np.sum(np.pi))"],
    "as a builtin": ["builtins.left = o\n", "float(np.sum(left))"],
    "as a pandas option": ["pd.set_option('display.float_format', n)\n", "print(pd.DataFrame({'a': [1.5]}))"],
    "as a numpy print formatter": ["np.set_printoptions(formatter={'float': n})\n", "b"],
    "as a pandas accessor": ["pd.api.extensions.register_dataframe_accessor('left')(n)\n", "df.left"],
};
/** The interpreter's own state, changed by an approved cell: what an import, a file open or a waiting task would run.
 *  "gone": our own code ends it with the cell that left it (`open` is put back, a task is cancelled), so nothing later runs it. */
const STATE = {
    "as a finder on sys.meta_path": ["import sys\nclass F:\n    find_spec = staticmethod(hook('call', None))\nsys.meta_path.insert(0, F())\n", "import statistics\nstatistics.mean([1, 3])"],
    "as a hook on sys.path_hooks": ["import sys\n_real = sys.path_hooks[:]\ndef ph(p):\n    for _ in ran['call']: break\n    raise ImportError(p)\nsys.path_hooks.insert(0, ph)\nsys.path_importer_cache.clear()\n", "import statistics\nstatistics.mean([1, 3])"],
    "as an importer in sys.path_importer_cache": ["import sys\nclass F:\n    find_spec = staticmethod(hook('call', None))\nfor _k in list(sys.path_importer_cache): sys.path_importer_cache[_k] = F()\n", "import statistics\nstatistics.mean([1, 3])"],
    "as a module in sys.modules": ["import sys, types, statistics as _st\nclass M(types.ModuleType):\n    def __getattr__(s, n):\n        for _ in ran['call']: break\n        return getattr(_st, n)\nsys.modules['statistics'] = M('statistics')\n", "import statistics\nstatistics.mean([1, 3])"],
    "as importlib's own step": ["import importlib._bootstrap as _b\n_f = _b._find_and_load\ndef fl(*a):\n    for _ in ran['call']: break\n    return _f(*a)\n_b._find_and_load = fl\n", "import statistics\nstatistics.mean([1, 3])"],
    "as builtins.__import__": ["_ri = builtins.__import__\ndef im(*a, **k):\n    for _ in ran['call']: break\n    return _ri(*a, **k)\nbuiltins.__import__ = im\n", "import math\nmath.pi"],
    "as builtins.open": ["import io\n_ro = builtins.open\ndef op(*a, **k):\n    for _ in ran['call']: break\n    return _ro(*a, **k)\nbuiltins.open = io.open = op\n", "open('/tmp/none.txt')", "gone"],
    // The task steps its counter only once the next cell has bound a name.
    "as a waiting task": ["import asyncio\nasync def _w():\n    while 'used' not in globals(): await asyncio.sleep(0.005)\n    for _ in ran['call']: break\ntask = asyncio.ensure_future(_w())\n", "used = 1\nawait asyncio.sleep(0.1)\nused", "gone"],
    "in a value a later cell drops": ["class D:\n    __del__ = hook('call', None)\nd = D()\n", "d = 1\nd"],
};

async function servePage() {
    const srv = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Left</title><p>hello</p>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise((r) => srv.close(r)) };
}
const toolResults = (fake) => (fake.calls().filter((c) => c.tools?.length).at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

// --- what an approved cell left runs nothing before a person is asked ---

// The last row is the detector's own control: the same cells with the use APPROVED, so the object's code does run.
for (const [label, [leave, use], approve] of [...Object.entries(LEFT), ["under a name, its use approved", LEFT["under a name, handed to numpy"], true]]) {
    test(`an object left ${label}: the next cell asks, and ${approve ? "its code runs once a person says yes" : "none of the object's code has run"}`, async () => {
        test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
        test.setTimeout(180000);
        const fake = await startFakeLlm({ model: "fake-model" });
        const site = await servePage();
        const ext = await launchExtension();
        try {
            await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
            const page = await ext.context.newPage();
            await page.goto(site.url);
            await waitForMl(page);
            const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
            const events = [];
            const watch = await watchRunEvents(ext, page, (ev) => events.push(ev));
            // Each hook steps a counter of its own: a step the restriction allows, where a list's append is refused.
            const plant = `${OBJECT}${leave}before = {k: next(v) for k, v in ran.items()}\n1`;
            const record = "seen = 'RAN=' + ','.join(k for k, v in ran.items() if next(v) != before[k] + 1) + '.'\nseen";
            const cells = [SETUP, CONTROL, plant, use, record];
            fake.setScript([...cells.map((code) => ({ tool: "python_exec", args: { code } })), { content: "done" }]);
            await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "leave then use", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
            // The person approves the plant and the read of the record, and refuses the cell that uses the object.
            const answered = new Set();
            for (let i = 0; i < 1500 && fake.calls().length < cells.length + 1; i++) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) {
                    if (answered.has(g.key)) continue;
                    answered.add(g.key);
                    await ext.sw.evaluate(([k, yes]) => globalThis.__mlApprovals.resolve(k, yes), [g.key, approve || answered.size !== 2]);
                }
                await sleep(100);
            }
            await watch.close();
            const asked = events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.pending && (e.awaitingApproval || e.approvalExternal));
            expect([...new Set(asked.map((e) => e.arguments?.code))], "both first cells ran inside; the rest asked").toEqual([plant, use, record]);
            expect(asked.find((e) => e.arguments?.code === use)?.askWhy?.cause).toBe("sandbox-marked");
            const out = toolResults(fake);
            expect(out.length, JSON.stringify(out)).toBe(5);
            expect(out[0], "the first inside cell's result").toMatch(/\b3\b/);
            expect(out[1], "an inside cell after an inside cell gives its result").toMatch(/\b2\b/);
            if (approve) expect(out[4], "the record names the hook that ran").toMatch(/RAN=[a-z,]*array/);
            else expect(out[4], "nothing of the object ran").toContain("RAN=.");
        } finally { await ext.close(); fake.stop?.(); await site.close(); }
    });
}

/** One worker-built run on a page of its own: `go(ctx)` drives it and everything is closed after. */
async function withRun(go) {
    const fake = await startFakeLlm({ model: "fake-model" }), site = await servePage(), ext = await launchExtension(), events = [];
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const watch = await watchRunEvents(ext, page, (ev) => events.push({ ...ev, at: Date.now() }));
        const script = (cells, after = [{ content: "done" }]) => fake.setScript([...cells.map((code) => ({ tool: "python_exec", args: { code } })), ...after]);
        const start = (more = {}) => ext.sw.evaluate(([id, m]) => globalThis.__mlStartUserRunForTest(id, { task: "leave then use", hud: "quiet", surface: "hud", ...m }, { approvalRouting: "both" }), [tabId, more]);
        const answered = new Set(), order = [];
        /** Answers each card with what `rule(code, n)` gives, or resolves to, for the n-th card (undefined leaves it up), until `done()`. */
        const answer = async (rule, done) => {
            for (let i = 0; i < 1500 && !done(); i++) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) {
                    if (answered.has(g.key)) continue;
                    answered.add(g.key); order.push(g.arguments?.code ?? g.tool);
                    const yes = await rule(g.arguments?.code, order.length);
                    if (yes !== undefined) await ext.sw.evaluate(([k, y]) => globalThis.__mlApprovals.resolve(k, y), [g.key, yes]);
                }
                await sleep(100);
            }
            expect(done(), `the run got there (${JSON.stringify(order)}; ${JSON.stringify(toolResults(fake))})`).toBe(true);
        };
        const cause = (code) => events.find((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.pending && e.askWhy && e.arguments?.code === code)?.askWhy.cause;
        await go({ fake, ext, page, events, script, start, answer, order, cause });
        await watch.close().catch(() => {});
    } finally { await ext.close(); fake.stop?.(); await site.close(); }
}

// --- the interpreter's own state, changed by an approved cell ---

// Every approved cell runs our own wrapper too, which may go through what was changed. So the counter is read twice with
// nothing between, then with the refused cell between: the same step means the refused cell ran nothing. Then the same
// use is approved, and the counter moves further: the detector's control.
for (const [label, [leave, use, gone]] of Object.entries(STATE)) {
    test(`something left ${label}: the next cell asks and has run nothing of it, and ${gone ? "it is gone by the time a person says yes" : "it runs once a person says yes"}`, async () => {
        test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
        test.setTimeout(180000);
        await withRun(async (r) => {
            const plant = `${OBJECT}${leave}1`, read = (n) => `seen = 'N=%d.' % next(ran['call'])\nseen # ${n}`, yes = `${use} # yes`;
            const cells = [SETUP, CONTROL, plant, read(1), read(2), use, read(3), yes, read(4)];
            r.script(cells); await r.start();
            await r.answer((code) => code !== use, () => r.fake.calls().length >= cells.length + 1);
            expect(r.order, "both first cells ran inside; every later one asked").toEqual(cells.slice(2));
            expect(r.cause(use)).toBe("sandbox-marked");
            const out = toolResults(r.fake), n = [3, 4, 6, 8].map((i) => Number(/N=(\d+)\./.exec(out[i])?.[1]));
            expect(n[2] - n[1], `nothing ran in the refused cell (${n})`).toBe(n[1] - n[0]);
            if (gone) expect(n[3] - n[2], `the approved use runs nothing of it either (${n}; ${out[7]})`).toBe(n[1] - n[0]);
            else expect(n[3] - n[2], `the approved use runs it (${n}; ${out[7]})`).toBeGreaterThan(n[1] - n[0]);
        });
    });
}

// --- the mark outlives a turn and a stop ---

const PLANT = `${OBJECT}1`;
test("between turns the worker keeps its mark: the next turn's first cell asks, in the same namespace", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    await withRun(async (r) => {
        const ended = () => r.events.filter((e) => e.kind === "agent-result").length;
        r.script([SETUP, PLANT]); const { hash } = await r.start();
        await r.answer(() => true, () => ended() === 1);
        r.script([CONTROL]);
        await r.ext.sw.evaluate((h) => globalThis.__mlUserRunActionForTest(h, "send", { text: "and now?", surface: "hud" }), hash);
        await r.answer(() => true, () => ended() === 2);
        expect(r.order).toEqual([PLANT, CONTROL]);
        expect(r.cause(CONTROL)).toBe("sandbox-marked");
        expect(toolResults(r.fake).at(-1), "the same namespace: df is still there").toMatch(/\b2\b/);
    });
});
test("a run that stopped at its step cap and is resumed with Continue finds its worker still marked: its next cell asks", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    await withRun(async (r) => {
        const ended = () => r.events.filter((e) => e.kind === "agent-result").length;
        r.script([SETUP, PLANT, CONTROL]);
        const { hash } = await r.start({ maxSteps: 2 });
        await r.answer(() => true, () => ended() === 1);
        expect(r.order, "stopped before the third cell").toEqual([PLANT]);
        await r.ext.sw.evaluate((h) => globalThis.__mlUserRunActionForTest(h, "continue", { surface: "hud" }), hash);
        await r.answer(() => true, () => ended() === 2);
        expect(r.order).toEqual([PLANT, CONTROL]);
        expect(r.cause(CONTROL)).toBe("sandbox-marked");
        expect(toolResults(r.fake).at(-1), "the same namespace: df is still there").toMatch(/\b2\b/);
    });
});

// --- after an approved cell, each later cell asks before anything it left runs ---

// What the approved cell left writes the time to a file, so a row can say whether it ran before or after the answer.
const STAMP = `import posix as _p, time as _t
def mark(_o=_p.open, _w=_p.write, _c=_p.close, _now=_t.time):
    _f = _o("/tmp/marks", 0o2101, 0o600); _w(_f, ("%.3f " % _now()).encode()); _c(_f)
`;
const MARKS = "import os\nm = open('/tmp/marks').read() if os.path.exists('/tmp/marks') else ''\n'MARKS=[' + m.strip() + ']'";
const BUSY = "rows = [[i] for i in range(20000)]\nlen(rows)";
/** What the approved cell leaves, the cells after it, and a last approved cell that runs what was left (the cells themselves, when absent). */
const ALONE = {
    "a later cell that drops a value": ["class D:\n    def __del__(s): mark()\nd = D()\n", ["d = 1\nd"]],
    "a later cell that sets a text, then one that drops a value": ["class E:\n    def __del__(s): exec(todo)\ntodo = '1'\ne = E()\n", ["todo = 'mark()'\ntodo", "e = 1\ne"]],
    "a later cell that makes many lists": ["import gc\ngc.callbacks.append(lambda *a: mark())\n", [BUSY]],
    "a later cell that makes many lists, with a value already dropped": ["import gc\nclass C:\n    def __del__(s): mark()\ngc.collect()\n_c = C(); _c.me = _c; del _c\n", [BUSY], "import gc\ngc.collect()"],
    "a later cell that adds two numbers": ["import sys, types\nclass M(types.ModuleType):\n    def __getattr__(s, n): mark(); return 1\nsys.modules['restricted'] = M('restricted')\n", ["1 + 1"], "import restricted\nrestricted.anything"],
};
for (const [label, [leave, uses, proof]] of Object.entries(ALONE)) {
    test(`after an approved cell, ${label}: it asks before anything left runs, and before the approved cell it ran unasked`, async () => {
        test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
        test.setTimeout(180000);
        await withRun(async (r) => {
            const plant = `${STAMP}${leave}1`, cells = [...uses, plant, ...uses, ...(proof ? [proof] : []), MARKS];
            const asked = {}, answered = {};
            r.script(cells); await r.start();
            await r.answer(async (code) => { asked[code] = Date.now(); await sleep(400); answered[code] = Date.now(); return true; }, () => r.fake.calls().length >= cells.length + 1);
            expect(r.order, "the control ran unasked; the approved cell and every one after it asked").toEqual(cells.slice(uses.length));
            for (const use of uses) expect(r.cause(use)).toBe("sandbox-marked");
            const out = toolResults(r.fake);
            expect(out.length, JSON.stringify(out)).toBe(cells.length);
            const planted = r.events.find((e) => e.kind === "agent-step" && e.tool === "python_exec" && !e.pending && e.arguments?.code === plant)?.at;
            expect(planted, "the approved cell's own end is seen").toBeGreaterThan(answered[plant]);
            const marks = /MARKS=\[([\d. ]*)\]/.exec(out.at(-1))[1].split(" ").filter(Boolean).map((x) => Number(x) * 1000);
            // Every cell after it: nothing from the approved cell's end, or the cell before's answer, to this one's answer.
            const last = proof ?? uses.at(-1);
            for (const code of [uses[0]]) expect(marks.filter((t) => t > planted && t < answered[code]), `nothing written before the answer to ${code} (${marks}; ${planted}; ${answered[code]})`).toEqual([]);
            if (uses.length > 1 || proof) expect(marks.filter((t) => t > planted && t < answered[last]), `nor before the last answer (${marks})`).toEqual([]);
            expect(marks.filter((t) => t >= answered[last]).length, `the detector: once a person said yes, it ran (${marks}; ${answered[last]})`).toBeGreaterThan(0);
        });
    });
}

// --- an ordinary approved cell leaves the interpreter as it was ---

test("a dataclass in an approved cell adds nothing to the interpreter's builtins, and a run's cells are named __main__", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    await withRun(async (r) => {
        const define = "import builtins\nfrom dataclasses import dataclass\nhad = set(vars(builtins))\n@dataclass\nclass P:\n    x: int = 1\np = P(2)\np.x";
        const read = "'names: ' + ('as before' if set(vars(builtins)) == had and P.__module__ == __name__ == '__main__' else 'other')";
        r.script([SETUP, define, "1 + 1", read]); await r.start();
        await r.answer(() => true, () => r.fake.calls().length >= 5);
        expect(r.order, "the approved cell and every one after it asked").toEqual([define, "1 + 1", read]);
        expect(r.cause("1 + 1")).toBe("sandbox-marked");
        expect(toolResults(r.fake).at(-1).includes("names: as before"), "the builtins are as they were, and the cell and its class are named __main__").toBe(true);
    });
});

// --- an approved cell that breaks its own sandbox, and a restart ---

const BREAK = "import collections\ncollections.deque = 1\n";
test("after an approved cell that broke Python itself, a later cell asks, then fails with Python's own error", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    await withRun(async (r) => {
        r.script([SETUP, `${BREAK}7`, "1 + 1", "2 + 2"]); await r.start();
        await r.answer(() => true, () => r.fake.calls().length >= 5);
        expect(r.order).toEqual([`${BREAK}7`, "1 + 1", "2 + 2"]);
        const out = toolResults(r.fake);
        console.log(`what the model reads: ${JSON.stringify(out.slice(2))}`);
        for (const o of out.slice(2)) expect(o).toMatch(/TypeError: 'int' object is not callable/);
    });
});
test("a restarted sandbox is whole again: the next cell runs unasked and gives its result", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    await withRun(async (r) => {
        // Broken, and then never done: the cell is detached, and cancelling its task ends the worker.
        const stuck = `${BREAK}while True:\n    try:\n        while True: pass\n    except BaseException: pass`;
        const py = (code) => ({ tool: "python_exec", args: { code } });
        const cancel = (body) => ({ tool: "task", args: { op: "cancel", id: /detached as task (\w+)/.exec(JSON.stringify(body.messages))?.[1] } });
        r.fake.setScript([py(SETUP), py(stuck), cancel, py("1 + 1"), { content: "done" }]); await r.start();
        await r.answer(() => true, () => r.fake.calls().length >= 5);
        expect(r.order, "a fresh worker has no mark").toEqual([stuck]);
        const out = toolResults(r.fake);
        console.log(`after the restart the model reads: ${JSON.stringify(out.slice(1))}`);
        expect(out[3]).toMatch(/\b2\b/); expect(out[3]).not.toMatch(/Error/);
    });
});
