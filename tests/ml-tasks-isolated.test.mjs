// ml-tasks-isolated.test.mjs — `ml.tasks` from an isolated exec (docs/spec/ASYNC_CALLS.md "(b)"): the world's member and what crosses from it, the channel's `tasks` op, and what the model reads of an exec that waited.

// The table's own rules are task-from-code.test.mjs; the Python cell's wire is ml-tasks-wire.test.mjs; what a hostile page must
// not get from it is the red team's file.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runOn } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const { isolatedWrapper, isolatedMembers } = await import("../src/sw/sw-isolated-exec.ts");
const { isoServer, ISO_REFUSED, ISO_ASK_MAX } = await import("../src/sw/iso-channel.ts");

const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/** Run a script's body in the wrapper with a channel that records each request and answers `answer`. */
async function inWorld(inner, bindings = { reads: [], tasks: true }, answer = { ok: { id: "t1", status: "done", text: "42" } }) {
    const asked = [];
    const ctx = vm.createContext({ console: QUIET, __ask: async (req) => { asked.push(JSON.parse(JSON.stringify(req))); return answer; } });
    const out = await vm.runInContext(isolatedWrapper(`{ ${inner} }`, bindings, "N1", "", "__ask"), ctx);
    return { value: JSON.parse(out.v), asked };
}

// --- the member, and what crosses ---

test("ml.tasks is a member only when the worker bound it; unbound, it throws the sentence and asks the worker nothing", async () => {
    assert.ok(isolatedMembers({ reads: [], tasks: true }).includes("tasks"));
    assert.ok(!isolatedMembers({ reads: [], sh: true, fs: true, view: true, dynamicTools: true }).includes("tasks"), "no other binding brings it");
    const { value, asked } = await inWorld(`try { await ml.tasks.wait("t1"); return ["ran"]; } catch (e) { return [e.message]; }`, { reads: [], sh: true });
    assert.match(value[0], /^ml\.tasks is not available in this exec/);
    assert.equal(asked.length, 0);
});

test("each call is one request with the id and its option, and the member is read-only", async () => {
    const { value, asked } = await inWorld(`const r = await ml.tasks.wait("t1", { timeoutMs: 5 });
        await ml.tasks.wait("t1"); await ml.tasks.cancel("t1"); await ml.tasks.tail("t1", { lines: 3 });
        ml.tasks.wait = 1; ml.tasks = 1;
        return [r.text, typeof ml.tasks.wait];`);
    assert.deepEqual(value, ["42", "function"]);
    assert.deepEqual(asked, [
        { op: "tasks", call: "wait", args: ["t1", { timeoutMs: 5 }] }, { op: "tasks", call: "wait", args: ["t1"] },
        { op: "tasks", call: "cancel", args: ["t1"] }, { op: "tasks", call: "tail", args: ["t1", { lines: 3 }] },
    ]);
});

test("a refused call throws with its code and the task still running", async () => {
    const { value } = await inWorld(`try { await ml.tasks.wait("t1", { timeoutMs: 5 }); } catch (e) { return [e.message, e.code, e.task]; }`, undefined, { error: "still running", code: "StillRunning", task: "t1" });
    assert.deepEqual(value, ["still running", "StillRunning", "t1"]);
});

// --- the channel's op ---

const DEPS = { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }) };

test("the tasks op passes a known call with one or two arguments, and refuses every other shape without calling it", async () => {
    const got = [];
    const serve = isoServer("r1", [], { ...DEPS, tasks: async (c, a) => { got.push([c, a]); return { ok: 1 }; } });
    assert.deepEqual(await serve({ op: "tasks", call: "wait", args: ["t1", { timeoutMs: 5 }] }), { ok: 1 });
    assert.deepEqual(await serve({ op: "tasks", call: "cancel", args: ["t1"] }), { ok: 1 });
    assert.equal(got.length, 2);
    for (const bad of [{ call: "await", args: ["t1"] }, { call: "constructor", args: ["t1"] }, { args: ["t1"] }, { call: "wait" }, { call: "wait", args: "t1" }, { call: "wait", args: [] }, { call: "wait", args: ["t1", {}, 1] }, { call: "cancel", args: ["t1", {}] }])
        assert.deepEqual(await serve({ op: "tasks", ...bad }), { error: ISO_REFUSED.malformed }, JSON.stringify(bad));
    assert.equal(got.length, 2);
});

test("unbound, the op is refused; bound, it spends the exec's one count of requests", async () => {
    assert.deepEqual(await isoServer("r1", [], DEPS)({ op: "tasks", call: "wait", args: ["t1"] }), { error: ISO_REFUSED.noTasks });
    let n = 0;
    const serve = isoServer("r1", [], { ...DEPS, tasks: async () => { n++; return { ok: 1 }; } });
    for (let i = 0; i < ISO_ASK_MAX; i++) await serve({ op: "tasks", call: "tail", args: ["t1"] });
    assert.deepEqual(await serve({ op: "tasks", call: "tail", args: ["t1"] }), { error: ISO_REFUSED.budget });
    assert.equal(n, ISO_ASK_MAX);
});

// --- a whole run: what the model reads ---

const HT = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
/** The start of each script: a program that detaches at once, its task id in `t`. */
const DETACH = `let t; try { await ml.sh.run(["ls"], { expectMs: 1 }); } catch (e) { t = e.task; } `;
/** Run the scripts as execs; `inbox` is what the run's messages hold of the first task outside the tool results. */
async function played(path, scripts, over = {}) {
    const host = fakeNativeHost({ done: () => ({ out: "built\n", err: "", code: 0 }), doneDelayMs: 60 });
    const r = await runOn(path, scripts.map((s) => () => s), { fetches: [], configExtra: ON, onNative: host.onNative, ticks: 20000, ...over });
    const said = r.bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1).body.messages.filter((m) => m.role === "user").map((m) => String(m.content));
    return { ...r, inbox: said.filter((m) => /\[task t[0-9a-f]+ /.test(m)) };
}

for (const path of ["userScripts", "cdp"]) {
    test(`${path}: an exec that waited and ended well ends with the collected line, and no [task …] message follows`, HT, async () => {
        const { results, log, inbox } = await played(path, [`${DETACH}const r = await ml.tasks.wait(t); return [r.status, r.text, r.id === t];`]);
        assert.match(results[0], /^\["done",".*built.*",true\]/);
        assert.match(results[0], /\n\ncollected task t[0-9a-f]+: done(, @tool:[0-9a-f]{7})?$/, "after the note, the last line");
        assert.equal(log.at(-1).reason, "sh", "ml.sh outranks it");
        assert.deepEqual(inbox, []);
    });
}

test("an exec that waited and then threw has no collected line, and the result reaches the model once on its own", HT, async () => {
    const { results, inbox } = await played("userScripts", [`${DETACH}await ml.tasks.wait(t); throw new Error("after");`]);
    assert.match(results[0], /^Error: The exec threw: Error: after/);
    assert.doesNotMatch(results[0], /collected task/);
    assert.equal(inbox.length, 1);
});

test("an unknown id throws UnknownTask, and a script naming only ml.tasks runs isolated for it", HT, async () => {
    const { results, log } = await played("userScripts", [`try { await ml.tasks.wait("t000000"); } catch (e) { return [e.code, typeof ml.tasks.tail]; }`]);
    assert.match(results[0], /^\["UnknownTask","function"\]/);
    assert.deepEqual([log.at(-1).kind, log.at(-1).reason], ["exec-isolated", "tasks"]);
});

test("with no isolated world a script naming ml.tasks is refused, and names the task tool", HT, async () => {
    const { results, log } = await played("none", [`return await ml.tasks.tail("t000000");`]);
    assert.match(results[0], /^Error: this exec reads or ends tasks through ml\.tasks, .*The task tool awaits, tails and cancels them\./);
    assert.deepEqual([log.at(-1).kind, log.at(-1).reason], ["exec-refused", "tasks"]);
});

test("the read-only survey: wait and cancel go to the person, and neither is served without a card", HT, async () => {
    for (const c of [`ml.tasks.wait("t000000")`, `ml.tasks.cancel("t000000")`]) {
        const cards = [];
        await played("readonly", [`return await ${c};`], { onApproval: (ev) => { cards.push(ev.tool); return false; } });
        assert.deepEqual(cards, ["exec"], c);
    }
});

test("the read-only survey answers a tail with no card: a task of this run, and an unknown id as an error with its code", HT, async () => {
    const cards = [], onApproval = (ev) => { cards.push(ev.tool); return false; };
    const { results } = await played("readonly", [`try { await ml.tasks.tail("t000000"); } catch (e) { return [e.code, e.message]; }`], { onApproval });
    assert.match(results[0], /UnknownTask/);
    assert.deepEqual(cards, []);
});
