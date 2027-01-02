// worker-ml-answers.test.mjs — every answer of every `ml` member a read-only exec has in the worker, walked to its leaves: the only
// functions in one are the few methods named here.

// The names come from the built worker, so a new member fails until it has an entry. The answers are the source modules', composed as the
// worker composes them. Two are stand-ins for what the process host and a task say (`ml.sh`, `ml.tasks.tail`), and a stored table
// (`ml.vars.get`) is the same kind of table `ml.dereference` answers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { runOn } from "./isolated-harness.mjs";
import { fsOver } from "./ml-fs-harness.mjs";

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
const area = (held = {}) => ({ get: async (d) => (d && typeof d === "object" && !Array.isArray(d) ? { ...d, ...held } : {}), set: async () => {}, remove: async () => {} });
globalThis.chrome = {
    runtime: { id: "ext-id", getURL: (p) => p, onMessage: { addListener() {} } },
    storage: { sync: area({ model: "m1" }), local: area(), session: area(), onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
};
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
/** The server behind the members that ask it: one model, loaded, and one server tool. */
globalThis.fetch = async (url) => {
    const u = String(url);
    if (/\/api\/ps/.test(u)) return json({ models: [{ name: "m1", model: "m1", size: 10, size_vram: 5, details: { family: "f" }, expires_at: "2027-01-01T00:00:00Z" }] });
    if (/\/api\/show/.test(u)) return json({ capabilities: ["tools"], model_info: { "f.context_length": 8192 }, details: { family: "f" } });
    if (/\/tools/.test(u)) return json([{ id: "t1", name: "T1", meta: { description: "d" } }]);
    if (/\/models/.test(u)) return json({ data: [{ id: "m1", name: "M1" }] });
    if (/\/api\/info/.test(u)) return json({ compute: { system_compute: { total_memory: 1 } } });
    return json({});
};

const { evalReadonly, NotInDialect, Denied } = await import("../src/readonly-exec.ts");
const { workerReadonlyMl } = await import("../src/sw/worker-readonly-ml.ts");
const { snapshotCurrent, UNRECORDED } = await import("../src/agent/current-context.ts");
const { usageOf } = await import("../src/agent/current-usage.ts");
const { surveyFs } = await import("../src/sw/sw-fs-survey.ts");
const { surveySh } = await import("../src/sw/sw-survey-sh.ts");
const { surveyVars } = await import("../src/sw/sw-vars-door.ts");
const { execViews } = await import("../src/sw/sw-view-exec.ts");
const { execNames } = await import("../src/sw/exec-routing.ts");

// --- what each member answers ---

const TEMPLATE = "({ data }) => <Stack><Text>{data.a}</Text></Stack>";
const DATA = "https://data.example/t.csv";
const META = { tool: "fetch_url", seq: 1, table: { columns: ["a", "b"], rows: [["1", "2"]], shape: [1, 2], dtypes: { a: "object", b: "object" }, delimiter: "," } };
const NOTES = "/files/attached/h1/notes.txt";
/** One expression per member: a call of it, or the member itself where it is data. */
const ANSWERS = {
    getModel: `ml.getModel()`, config: `ml.config()`, models: `ml.models()`, capabilities: `ml.capabilities("m1")`, ps: `ml.ps()`, serverTools: `ml.serverTools()`, info: `ml.info()`,
    settings: `ml.settings()`, range: `ml.range(3)`, schema: `ml.schema({ a: [1] })`, pipe: `ml.pipe("a\\nb", "head 1")`, jsonPath: `ml.jsonPath({ a: [1] }, "$.a")`,
    dereference: `ml.dereference("abc1234")`, fetch: `ml.fetch("${DATA}")`,
    "fs.readFile": `ml.fs.readFile("${NOTES}", "utf8")`, "fs.readdir": `ml.fs.readdir("/files/attached/h1", { withFileTypes: true })`, "fs.stat": `ml.fs.stat("${NOTES}")`, "fs.lstat": `ml.fs.lstat("${NOTES}")`,
    "fs.access": `ml.fs.access("${NOTES}")`, "fs.statfs": `ml.fs.statfs("/files")`, "fs.realpath": `ml.fs.realpath("${NOTES}")`, "fs.constants": `ml.fs.constants`,
    "sh.run": `ml.sh.run(["git"])`, "sh.read": `ml.sh.read("h")`, "tasks.tail": `ml.tasks.tail("t")`,
    "vars.set": `ml.vars.set("a", { x: [1, "b"] })`, "vars.get": `ml.vars.get("a")`, "vars.keys": `ml.vars.keys()`, "vars.delete": `ml.vars.delete("a")`,
    "view.compile": `ml.view.compile(${JSON.stringify(TEMPLATE)}, "@tool:abc1234")`,
    "current.run": `ml.current.run`, "current.messages": `ml.current.messages`, "current.meta": `ml.current.meta`, "current.log": `ml.current.log`, "current.usage": `ml.current.usage`,
};
/** The questions a file's `Stats` or `Dirent` answers (policy.ts `fsNode`). */
const FILE_QUESTIONS = ["isFile", "isDirectory", "isSymbolicLink", "isBlockDevice", "isCharacterDevice", "isFIFO", "isSocket"].map((n) => `Object.${n}`);
/** What a table answers to. */
const TABLE = ["col", "select", "records", "head", "copy"].map((n) => `Object.${n}`);
/** The functions of ours an answer has, by member; a member that is not here answers none. */
const FUNCTIONS = { dereference: ["DerefText.pipe", "DerefText.schema", ...TABLE], "fs.readdir": FILE_QUESTIONS, "fs.stat": FILE_QUESTIONS, "fs.lstat": FILE_QUESTIONS };
const questions = (at) => Object.fromEntries(FILE_QUESTIONS.map((n) => [n, { call: `${at}.${n.slice("Object.".length)}()`, has: [] }]));
/** Each of them that takes no argument: how a script calls it on the answer, and the functions of ours its own answer `has`; `asks` for one the dialect refuses. */
const CALLED = {
    dereference: {
        "DerefText.schema": { call: ".schema()", asks: true }, "Object.records": { call: ".table.records()", has: [] },
        "Object.head": { call: ".table.head()", has: TABLE }, "Object.copy": { call: ".table.copy()", has: TABLE },
    },
    "fs.readdir": questions("[0]"), "fs.stat": questions(""), "fs.lstat": questions(""),
};
/** The rest, which are not called here, each with the argument it needs. */
const NEEDS_ARGUMENT = { dereference: { "DerefText.pipe": "the pipe", "Object.col": "a column's name", "Object.select": "the columns' names" } };
/** The members that answer nothing when they work. */
const NOTHING = new Set(["fs.access", "vars.set", "vars.delete"]);
/** The members a survey names and may not call: each puts the script to the person. */
const ASKS = {
    fs: "opendir readlink symlink link open writeFile appendFile truncate chmod utimes lutimes chown lchown mkdir rmdir unlink rm rename copyFile cp mkdtemp createWriteStream watch watchFile unwatchFile fchmod createReadStream".split(" "),
    tasks: ["wait", "cancel"],
};
/** Fields of `ml.current` the worker's host adds: read in the built worker, by what a script can list. */
const HOST_ADDED = ["debug", "client", "env", "runtime"];
/** The members of `ml` that are there only for a script that names them, each holding members of its own. */
const ROOTS = Object.keys(execNames("")).filter((n) => !["pointers", "settings"].includes(n));

/** The one output the run holds, as a view reads it. */
const HELD = { pointer: () => ({ id: "abc1234", tool: "fetch_url", kind: "json", t: 0, step: 1, out: `{"a":1}` }), readStored: async () => "", forms: async () => [] };

/** The composition a survey is given for a run the worker built (sw-run-host.ts `tryReadonly`), over stand-ins for the run's stores. */
function surveyMl() {
    const files = fsOver({ sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "alpha\n" }] }, writes: true, quotaBytes: 1 << 30 });
    const send = async (m) => (m.type === "FS_CALL" ? files.server.call(m.key, m.session, m.op, m.args) : files.server.end(m.key));
    const output = async () => ({ ok: { ok: true, code: 0, stdout: { text: "out", truncated: false }, stderr: { text: "" } } });
    const ctx = { runId: "s1", seq: 1, local: { seq: 1, step: 1 }, signal: new AbortController().signal, tokens: {} };
    return {
        ...workerReadonlyMl("https://site.example/", () => ({ value: "a,b\n1,2", meta: META }), "s1", [], true),
        fs: surveyFs("s1", async () => null, { send }).host, sh: surveySh(ctx, undefined, { run: output, read: output }).host,
        tasks: { tail: async () => ({ id: "t", status: "running", text: "x" }) }, vars: surveyVars("s1").host,
        view: execViews({ runHash: "s1", seq: 1 }, HELD, async () => ({ changed: false }), async (e) => String(e?.message ?? e)).survey(async () => null),
        _fetchCached: () => ({ status: 200, contentType: "text/csv", text: "a,b\n1,2", url: DATA }),
    };
}
const current = () => snapshotCurrent({ run: { id: "s1", model: "m1", step: 1, maxSteps: 5, startedTs: 1 }, messages: [{ role: "user", content: "hi" }], recorded: [{ ...UNRECORDED, ts: 1, step: 0 }], log: [], usage: usageOf([]), now: 2 });
/** What a script holds after evaluating `expr`, as it holds it: handed to a member replaced by the test's own, since a returned value is a copy for printing. */
async function answer(expr) {
    const ml = surveyMl(), by = expr.startsWith("ml.schema") ? "range" : "schema";
    let held = null;
    ml[by] = (v) => { held = { value: v }; return 1; };
    await evalReadonly(`await ml.vars.set("a", { x: [1, "b"] }); const answer = await ${expr}; ml.${by}(answer); return 1`, null, ml, undefined, { realm: "worker", current: current() });
    assert.ok(held, expr);
    return held.value;
}

/** A script that goes to the person. */
const refused = (e) => e instanceof NotInDialect || e instanceof Denied;

const PLAIN = new Set([Object, Array, Map, Set, Date, RegExp, Promise, ArrayBuffer, Uint8Array, Error, Function, String, Number, Boolean].map((c) => c.prototype));
/** Every function reachable from `v`: its own fields, listed or not, and those of each prototype that is not the language's own. */
function functionsIn(v, seen = new Set(), out = new Set(), owner = "") {
    if (typeof v === "function") { out.add(owner); return out; }
    if (v === null || typeof v !== "object" || seen.has(v)) return out;
    seen.add(v);
    if (v instanceof Map || v instanceof Set) for (const x of [...v.entries()].flat()) functionsIn(x, seen, out, "entry");
    for (let at = v; at && !PLAIN.has(at); at = Object.getPrototypeOf(at)) for (const k of Reflect.ownKeys(at)) {
        if (k === "constructor") continue;
        const cls = Object.getPrototypeOf(v)?.constructor?.name ?? "null";
        const name = `${cls}.${String(k)}`;
        let field;
        try { field = Reflect.get(at, k, v); } catch { out.add(`${name} (throws)`); continue; }
        functionsIn(field, seen, out, name);
    }
    return out;
}

// --- the names, as the built worker has them ---

test("every member of `ml` the built worker gives a survey is accounted for here, by name", { timeout: 60000 }, async () => {
    const LEAVES = `const out = []; const walk = (v, at) => { if (typeof v === "function") out.push(at); else if (v && typeof v === "object") for (const k of Object.keys(v)) walk(v[k], at + "." + k); };`;
    const { results } = await runOn("userScripts", [
        () => `return Object.keys(ml).join(" ")`, ...ROOTS.map((r) => () => `return Object.keys(ml.${r}).join(" ")`),
        () => `${LEAVES} walk(ml.current, "current"); return "functions: " + out.join(" ")`, () => `${LEAVES} walk({ a: [ml.range] }, "x"); return "functions: " + out.join(" ")`,
    ], { configExtra: { autoApproveReadonly: true } });
    const said = results.map((r) => String(r).replace(/^"|"$/g, ""));
    const top = said[0].split(" ");
    assert.ok(top.length > 10 && ROOTS.length > 4, said[0]);
    const names = (root) => Object.keys(ANSWERS).filter((n) => n.startsWith(`${root}.`)).map((n) => n.slice(root.length + 1));
    assert.deepEqual(top.sort(), Object.keys(ANSWERS).filter((n) => !n.includes(".")).sort());
    ROOTS.forEach((root, i) => {
        const has = said[i + 1].split(" ");
        assert.ok(has[0], root);
        assert.deepEqual(has.sort(), [...names(root), ...(ASKS[root] ?? []), ...(root === "current" ? HOST_ADDED : [])].sort(), root);
    });
    assert.deepEqual(said.slice(-2), ["functions: ", "functions: x.a.0"], "`ml.current` lists no function, and the walk does find one");
});

// --- what they answer ---

test("no answer of a member holds a function but the few methods of ours, in any field, listed or not", async () => {
    for (const [name, expr] of Object.entries(ANSWERS)) {
        const held = await answer(expr);
        assert.equal(held === undefined || held === null, NOTHING.has(name), `${name} answered ${held}`);
        assert.deepEqual([...functionsIn(held)].sort(), [...(FUNCTIONS[name] ?? [])].sort(), name);
    }
});

test("each method of ours that takes no argument is called, and its answer holds no function but those of ours", async () => {
    for (const [name, methods] of Object.entries(FUNCTIONS)) {
        assert.deepEqual([...Object.keys(CALLED[name]), ...Object.keys(NEEDS_ARGUMENT[name] ?? {})].sort(), [...methods].sort(), `${name}: each method is called, or listed with the argument it needs`);
        for (const [method, { call, has, asks }] of Object.entries(CALLED[name])) {
            const held = answer(`(await ${ANSWERS[name]})${call}`);
            if (asks) { await assert.rejects(held, refused, method); continue; }
            assert.ok((await held) !== undefined && (await held) !== null, `${name} ${method}`);
            assert.deepEqual([...functionsIn(await held)].sort(), [...has].sort(), `${name} ${method}`);
        }
    }
});

test("a member that is not a read puts the script to the person", async () => {
    for (const [root, members] of Object.entries(ASKS)) for (const m of members)
        await assert.rejects(answer(`ml.${root}.${m}("${NOTES}")`), refused, `${root}.${m}`);
});

test("the walk finds a function in a field that is not listed, under a symbol, on a prototype, behind a getter and in a collection", () => {
    class Own { method() {} get got() { return () => 1; } }
    const hidden = Object.defineProperty({}, "quiet", { value: () => 1 });
    const v = { own: new Own(), deep: [hidden], [Symbol("s")]: () => 1, map: new Map([["k", { inMap: () => 1 }]]), plain: [1, "a", new Date(0), null] };
    assert.deepEqual([...functionsIn(v)].sort(), ["Object.Symbol(s)", "Object.inMap", "Object.quiet", "Own.got", "Own.method"]);
    assert.deepEqual([...functionsIn(v.plain)], []);
});
