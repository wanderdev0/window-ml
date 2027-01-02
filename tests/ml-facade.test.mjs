// ml-facade.test.mjs — the Python `ml` facade (src/python/ml-facade.ts) under real CPython, against a fake transport that
// answers each request the way the `ml` wire does (docs/spec/ML_WIRE.md). Self-skips without dist/pyodide.

// The transport is Python here, an async function recording each request and answering from a script, so these tests
// pin the facade alone: what it sends, and how each answer kind reaches the cell. The real channel (the worker's
// closure-held post, the offscreen document stamping the client) is wired after the Pyodide lockdown.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { ML_FACADE, ML_FACADE_NAMES } from "../src/python/ml-facade.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let py;

before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    py.runPython(ML_FACADE);
});

/**
 * Run `cell` with a fresh facade over a fake transport.
 * @param answers Python source of a function `answer(req) -> dict`, given the decoded request; `seq` is filled in
 * @param cell the cell's body (awaits allowed), whose `out` dict is returned
 * @param opts `sync`: the codec carries a `run_sync` that drives the call to its end in place, as JSPI's does for an
 *   answer that never suspends (this transport's never does)
 * @returns `{ out, sent }`: what the cell put in `out`, and every request the transport received, as JSON text
 */
async function facadeRun(answers, cell, { sync = false } = {}) {
    const src = `
import json as _j, base64 as _b, types as _t
# The harness's own references, taken before the cell runs (a cell may patch the modules): the codec's and the transport's.
_loads, _dumps = _j.loads, _j.dumps
def _run_sync(c):
    try:
        c.send(None)
    except StopIteration as s:
        return s.value
    raise RuntimeError("the fake transport suspended")
_codec = _t.SimpleNamespace(loads=_loads, dumps=_dumps, b64encode=_b.b64encode, b64decode=_b.b64decode${sync ? ", run_sync=_run_sync" : ""})
_sent = []
${answers}
async def _send(raw):
    _sent.append(raw)
    req = _loads(raw)
    a = answer(req)
    return _dumps({"seq": req["seq"], **a}) if "seq" not in a else _dumps(a)
ml, MlError = _ml_make(_send, _codec)
out = {}
async def _cell():
${cell.split("\n").map((l) => "    " + l).join("\n")}
await _cell()
_dumps({"out": out, "sent": _sent}, default=repr)
`;
    // A namespace of its own per run, as a cell has, given only the factory.
    const globals = py.toPy({});
    globals.set("_ml_make", py.globals.get("_ml_make"));
    const r = JSON.parse(await py.runPythonAsync(src, { globals }));
    return { out: r.out, sent: r.sent.map((s) => JSON.parse(s)) };
}

// --- what the facade sends ---

test("a member call sends one request: seq, call and args, and nothing it did not get from the cell", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": {"model": "m1"}}`, `out["cfg"] = await ml.config()`);
    assert.deepEqual(out.cfg, { model: "m1" }, "the value reaches the cell as plain data");
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["args", "call", "seq"], "no client, no run: the offscreen document stamps those");
    assert.deepEqual(sent[0], { seq: 1, call: "config", args: [] });
});

test("keyword arguments travel as one trailing options object; seq counts up per call", { skip }, async () => {
    const { sent } = await facadeRun(`def answer(req): return {"value": {"text": "x"}}`,
        `await ml.dereference("@tool:a1b2c3d", pipe=".rows | head 5")\nawait ml.dereference("@tool:a1b2c3d")`);
    assert.deepEqual(sent.map((s) => [s.seq, s.args]), [[1, ["@tool:a1b2c3d", { pipe: ".rows | head 5" }]], [2, ["@tool:a1b2c3d"]]]);
});

test("a namespace member is one call named by its dotted path, one level deep; a private or deeper name is not", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": {"code": 0}}`,
        `out["r"] = await ml.sh.run(["ls"], cwd="src")\nfor k, f in (("private", lambda: ml.sh._call), ("deeper", lambda: ml.sh.run.x)):\n    try:\n        f()\n        out[k] = "allowed"\n    except AttributeError:\n        out[k] = "refused"`);
    assert.deepEqual(out.r, { code: 0 });
    assert.deepEqual(sent, [{ seq: 1, call: "sh.run", args: [["ls"], { cwd: "src" }] }]);
    assert.deepEqual([out.private, out.deeper], ["refused", "refused"]);
});

// --- how each answer reaches the cell ---

test("an error answer is an MlError the cell catches, with the wire's code, and the cell goes on", { skip }, async () => {
    const { out } = await facadeRun(`def answer(req): return {"error": {"code": "Absent", "message": "ml.chat is not available here"}} if req["call"] == "chat" else {"value": 1}`,
        `try:\n    await ml.chat("hi")\nexcept MlError as e:\n    out["code"], out["msg"] = e.code, str(e)\nout["after"] = await ml.range(1)`);
    assert.equal(out.code, "Absent");
    assert.match(out.msg, /^Absent: ml\.chat is not available here/);
    assert.equal(out.after, 1, "a refusal is not a crash");
});

test("a pointer answer is an MlPointer naming its token, and passing it back sends the token", { skip }, async () => {
    const { out, sent } = await facadeRun(
        `def answer(req): return {"pointer": {"token": "@tool:9f2e1a0", "label": "notes", "size": 1548889}} if len(req["args"]) == 1 else {"value": {"text": "line 20000"}}`,
        `p = await ml.dereference("@tool:a1b2c3d")\nout["str"], out["size"], out["repr"] = str(p), p.size, repr(p)\nout["piped"] = await ml.dereference(p, pipe="head 1")`);
    assert.equal(out.str, "@tool:9f2e1a0");
    assert.equal(out.size, 1548889);
    assert.match(out.repr, /read it with a pipe/);
    assert.deepEqual(sent[1].args, ["@tool:9f2e1a0", { pipe: "head 1" }]);
    assert.deepEqual(out.piped, { text: "line 20000" });
});

test("bytes cross as {$bytes: base64} both ways; a secret handle stays opaque and goes back as it came", { skip }, async () => {
    const { out, sent } = await facadeRun(
        `def answer(req): return {"value": {"blob": {"$bytes": "AAEC/w=="}, "key": {"$secret": "github"}, "echo": req["args"]}}`,
        `v = await ml.schema(b"\\x00\\x01")\nout["blob"] = list(v["blob"])\nout["key"] = repr(v["key"])\ntry:\n    v["key"].x = 1\nexcept AttributeError:\n    out["readonly"] = True\nawait ml.schema(v["key"])`);
    assert.deepEqual(out.blob, [0, 1, 2, 255]);
    assert.equal(out.key, "<secret 'github'>");
    assert.equal(out.readonly, true);
    assert.deepEqual(sent[0].args, [{ $bytes: "AAE=" }]);
    assert.deepEqual(sent[1].args, [{ $secret: "github" }]);
});

test("data shaped like a tag is data: a wrapped {$bytes} arrives as the dict, a cell's {$secret} leaves wrapped", { skip }, async () => {
    const { out, sent } = await facadeRun(
        `def answer(req): return {"value": {"doc": {"$": {"$bytes": "x"}}, "nested": {"$": {"$": {"a": 1}}}}}`,
        `v = await ml.dereference("@tool:a1b2c3d")\nout["doc"], out["docType"] = v["doc"], type(v["doc"]).__name__\nout["nested"] = v["nested"]\nawait ml.schema({"$secret": "github"}, {"$bytes": "AA=="}, {"$x": 1, "y": 2})`);
    assert.deepEqual(out.doc, { $bytes: "x" }, "the dict, not bytes");
    assert.equal(out.docType, "dict");
    assert.deepEqual(out.nested, { $: { a: 1 } }, "one level unwrapped, no more");
    assert.deepEqual(sent[1].args, [{ $: { $secret: "github" } }, { $: { $bytes: "AA==" } }, { $x: 1, y: 2 }],
        "a cell's tag-shaped dict never crosses as a tag; a dict with more keys is not tag-shaped");
});

test("a value marked truncated says so in the cell's output, unasked", { skip }, async () => {
    const { out } = await facadeRun(`def answer(req): return {"value": {"text": "abc"}, "truncated": True, "size": 1548889}`,
        `import io, contextlib\nbuf = io.StringIO()\nwith contextlib.redirect_stdout(buf):\n    await ml.dereference("@tool:a1b2c3d")\nout["printed"] = buf.getvalue()`);
    assert.match(out.printed, /^\[ml\.dereference: this is a preview of 1,548,889 chars, not the whole value\]/);
});

test("an answer for another seq, an unreadable one, or one with no kind is an MlError, never a value", { skip }, async () => {
    const { out } = await facadeRun(
        `def answer(req):\n    return {"x": {"seq": 99, "value": 1}, "y": {"seq": req["seq"]}}.get(req["call"], {"value": 1})`,
        `for name in ("x", "y"):\n    try:\n        await getattr(ml, name)()\n        out[name] = "returned"\n    except MlError as e:\n        out[name] = e.code`);
    assert.deepEqual(out, { x: "Failed", y: "Failed" });
});

// --- what the cell can do to it ---

test("a cell that patches json or base64 does not change what the facade sends or reads", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": {"ok": True}}`,
        `import json, base64\nkept = (json.dumps, json.loads, base64.b64encode)\njson.dumps = lambda *a, **k: "PATCHED"\njson.loads = lambda *a, **k: {"seq": -1}\nbase64.b64encode = lambda *a: b"PATCHED"\ntry:\n    out["v"] = await ml.config()\n    out["b"] = await ml.schema(b"\\x00")\nfinally:\n    json.dumps, json.loads, base64.b64encode = kept`);
    assert.deepEqual(out.v, { ok: true });
    assert.deepEqual(sent[1].args, [{ $bytes: "AA==" }], "the facade's own base64, not the patched module's");
});

test("ml is read-only, and its private names are not members", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `for k, f in (("set", lambda: setattr(ml, "config", 1)), ("member", lambda: setattr(ml.config, "_name", "chat")), ("private", lambda: ml._call)):\n    try:\n        f()\n        out[k] = "allowed"\n    except AttributeError:\n        out[k] = "refused"`);
    assert.deepEqual(out, { set: "refused", member: "refused", private: "refused" });
    assert.equal(sent.length, 0);
});

// --- ml.table: the one synchronous member (docs/plan/repl/ML_TABLE.md) ---

test("ml.table is a member of the facade class, taken without await, named `table`", { skip }, async () => {
    // A class body that assigns `table = staticmethod(table)` is a NameError at the factory: this pins that every
    // facade builds, with the member on the class (so the dialect can admit it by kind) and its own name.
    const { out } = await facadeRun(`def answer(req): return {"value": 1}`,
        `out["on_class"] = "table" in type(ml).__dict__\nout["name"] = ml.table.__name__\nout["dir"] = "table" in dir(ml)`);
    assert.deepEqual(out, { on_class: true, name: "table", dir: true });
});

test("ml.table where the sandbox cannot wait in place is an Absent MlError, and nothing crosses", { skip }, async () => {
    // The harness's codec here has no run_sync (and no frame): the call must say so rather than send.
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `try:\n    ml.table("#t")\nexcept MlError as e:\n    out["code"] = e.code\nexcept TypeError as e:\n    out["type"] = str(e)\ntry:\n    ml.table(3)\nexcept TypeError as e:\n    out["type"] = str(e)`);
    assert.equal(out.code, "Absent");
    assert.match(out.type, /ml\.table takes a source string/, "a non-string source is a TypeError before anything else");
    assert.equal(sent.length, 0);
});

// --- ml.fetch: synchronous as ml.table is, a plain fetch only (docs/spec/ML_TABLE.md, "The member") ---

test("ml.fetch is a member of the facade class, taken without await, named `fetch`", { skip }, async () => {
    const { out } = await facadeRun(`def answer(req): return {"value": 1}`,
        `out["on_class"] = "fetch" in type(ml).__dict__\nout["name"] = ml.fetch.__name__`);
    assert.deepEqual(out, { on_class: true, name: "fetch" });
});

test("ml.fetch sends the URL, with format only when it is not the default, and answers the wire's dict in place", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": {"url": req["args"][0], "status": 200, "text": "hi"}}`,
        `r = ml.fetch("https://data.example/a")\nout["text"] = r["text"]\nout["type"] = type(r).__name__\nml.fetch("https://data.example/b", format="html")`, { sync: true });
    assert.deepEqual(out, { text: "hi", type: "dict" });
    assert.deepEqual(sent.map((r) => [r.call, r.args]), [["fetch", ["https://data.example/a"]], ["fetch", ["https://data.example/b", { format: "html" }]]]);
});

test("ml.fetch refuses a non-string URL, a bad format, a mode that needs its own approval and an unknown keyword before anything crosses", { skip }, async () => {
    const cases = ['ml.fetch(3)', 'ml.fetch("https://a.example", format="pdf")', 'ml.fetch("https://a.example", format=E())',
        'ml.fetch("https://a.example", credentials=True)', 'ml.fetch("https://a.example", rendered=True)', 'ml.fetch("https://a.example", fresh=True)',
        'ml.fetch("https://a.example", method="POST")'];
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `class E:\n    def __eq__(self, o):\n        out["eq_ran"] = True\n        return True\nout["errs"] = []\n${cases.map((c) => `try:\n    ${c}\nexcept TypeError as e:\n    out["errs"].append(str(e))`).join("\n")}`, { sync: true });
    assert.equal(out.errs.length, cases.length, JSON.stringify(out));
    assert.match(out.errs[0], /takes a URL string, got int/);
    assert.match(out.errs[1], /format is "markdown" or "html"/);
    assert.match(out.errs[2], /format is "markdown" or "html"/);
    for (const [i, k] of [[3, "credentials"], [4, "rendered"], [5, "fresh"]]) assert.match(out.errs[i], new RegExp(`ml\\.fetch\\(${k}=…\\) is not available to code`));
    assert.match(out.errs[6], /takes no keyword 'method'/);
    assert.equal(out.eq_ran, undefined, "a format object's __eq__ never runs");
    assert.equal(sent.length, 0, "nothing crossed");
});

test("ml.fetch where the sandbox cannot wait in place is an Absent MlError, and nothing crosses", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `try:\n    ml.fetch("https://a.example")\nexcept MlError as e:\n    out["code"] = e.code`);
    assert.equal(out.code, "Absent");
    assert.equal(sent.length, 0);
});

// --- ml.dynamicTools: the dotted form made here, one wire call with the bundle and function as data (docs/spec/FUNCTION_SURFACE.md) ---

test("ml.tasks sends wait, cancel and tail by their dotted names with keywords as one options object, each answered in place", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": {"id": req["args"][0], "status": "done", "text": "hi"}}`,
        `out["text"] = ml.tasks.wait("t1")["text"]\nml.tasks.wait("t1", timeoutMs=5000)\nml.tasks.cancel("t1")\nml.tasks.tail("t1")\nml.tasks.tail("t1", lines=50)\nout["names"] = [n for n in dir(ml.tasks) if not n.startswith("_")]\nout["name"] = ml.tasks.wait.__name__`, { sync: true });
    assert.deepEqual(out, { text: "hi", names: ["cancel", "tail", "wait"], name: "wait" });
    assert.deepEqual(sent.map((r) => [r.call, r.args]), [["tasks.wait", ["t1"]], ["tasks.wait", ["t1", { timeoutMs: 5000 }]], ["tasks.cancel", ["t1"]], ["tasks.tail", ["t1"]], ["tasks.tail", ["t1", { lines: 50 }]]]);
});

test("ml.tasks raises the wire's code with the task on it, refuses an unknown keyword before anything crosses, and is read-only", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"error": {"code": "StillRunning", "message": "m", "task": "t1"}}`,
        `try:\n    ml.tasks.wait("t1", timeoutMs=1)\nexcept MlError as e:\n    out["e"] = [e.code, e.task]\ntry:\n    ml.tasks.wait("t1", timeout=1)\nexcept TypeError as e:\n    out["kw"] = True\ntry:\n    ml.tasks.wait = 1\nexcept AttributeError:\n    out["ro"] = True`, { sync: true });
    assert.deepEqual(out, { e: ["StillRunning", "t1"], kw: true, ro: true });
    assert.equal(sent.length, 1);
});

test("ml.dynamicTools.<bundle>.<fn>(args) is ONE call of `dynamicTools` with the bundle, the function and the args as data; keywords and an id that is not a Python name too", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": "R"}`,
        `out["a"] = await ml.dynamicTools.srv1.search({"q": "x", "n": 2})\nawait ml.dynamicTools.srv1.search(q="y")\nawait ml.dynamicTools["web.tools"]["get-page"](url="https://a.example/")\nawait ml.dynamicTools.srv1.lookup()`);
    assert.equal(out.a, "R");
    assert.deepEqual(sent.map((s) => [s.call, s.args]), [
        ["dynamicTools", ["srv1", "search", { q: "x", n: 2 }]],
        ["dynamicTools", ["srv1", "search", { q: "y" }]],
        ["dynamicTools", ["web.tools", "get-page", { url: "https://a.example/" }]],
        ["dynamicTools", ["srv1", "lookup", {}]],
    ]);
});

test("switch off: a cell's ml.dynamicTools call raises MlError Absent with the wire's sentence, word for word, and never AttributeError", { skip }, async () => {
    // The worker's answer with the switch off, as tests/ml-dynamic-wire.test.mjs pins it (OFF_ANSWER).
    const msg = "ml.dynamicTools is not available here: this code has ml.getModel, ml.config, ml.models, ml.capabilities, ml.ps, ml.serverTools, ml.range, ml.info, ml.schema, ml.settings, ml.table, ml.fetch, ml.sh.run, ml.sh.read, ml.sh.put";
    const { out, sent } = await facadeRun(`def answer(req): return {"error": {"code": "Absent", "message": ${JSON.stringify(msg)}}}`,
        `try:\n    await ml.dynamicTools.srv1.search({"q": "x"})\n    out["r"] = "ran"\nexcept MlError as e:\n    out["r"], out["code"], out["str"] = type(e).__name__, e.code, str(e)\nexcept AttributeError as e:\n    out["r"] = "AttributeError"`);
    assert.deepEqual(out, { r: "MlError", code: "Absent", str: `Absent: ${msg}` });
    assert.equal(sent.length, 1);
});

test("ml.dynamicTools is listed nowhere a cell looks without writing it: not by dir(ml), help(ml) or the class's own names", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `import pydoc\nout["dir"] = "dynamicTools" in dir(ml)\nout["cls"] = "dynamicTools" in vars(type(ml))\nout["help"] = "dynamicTools" in pydoc.render_doc(ml)\nout["reached"] = repr(ml.dynamicTools)`);
    assert.deepEqual(out, { dir: false, cls: false, help: false, reached: "<ml.dynamicTools: ml.dynamicTools.<bundle>.<fn>({...})>" });
    assert.equal(sent.length, 0);
});

test("ml.dynamicTools keeps the facade's second-dot refusal: a deeper or private name, and a generic member two dots deep, are refused before anything crosses", { skip }, async () => {
    const cases = ["ml.dynamicTools.srv1.search.x", "ml.dynamicTools._x", "ml.dynamicTools.srv1._f", "ml.other.a.b", "ml.dynamicTools.srv1.search.__call__.x"];
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `out["r"] = []\n${cases.map((c) => `try:\n    ${c}\n    out["r"].append("allowed")\nexcept AttributeError:\n    out["r"].append("refused")`).join("\n")}`);
    assert.deepEqual(out.r, cases.map(() => "refused"), JSON.stringify(out));
    assert.equal(sent.length, 0);
});

test("ml.dynamicTools refuses two positional arguments, a non-dict and a dict with keywords, before anything crosses; it is read-only", { skip }, async () => {
    const cases = ['ml.dynamicTools.srv1.search({"q": 1}, {"n": 2})', 'ml.dynamicTools.srv1.search("q")', 'ml.dynamicTools.srv1.search({"q": 1}, n=2)', 'ml.dynamicTools[3]', 'ml.dynamicTools.srv1[3]'];
    const { out, sent } = await facadeRun(`def answer(req): return {"value": 1}`,
        `out["errs"] = []\n${cases.map((c) => `try:\n    ${c}\nexcept TypeError as e:\n    out["errs"].append(str(e))`).join("\n")}\nfor f in (lambda: setattr(ml.dynamicTools, "x", 1), lambda: setattr(ml.dynamicTools.srv1, "x", 1), lambda: setattr(ml.dynamicTools.srv1.search, "x", 1)):\n    try:\n        f()\n    except AttributeError as e:\n        out["errs"].append(str(e))`);
    assert.equal(out.errs.length, cases.length + 3, JSON.stringify(out));
    assert.deepEqual(out.errs.slice(0, cases.length), [
        "ml.dynamicTools.srv1.search takes one dict of arguments, or keywords",
        "ml.dynamicTools.srv1.search takes its arguments as a dict, got str",
        "ml.dynamicTools.srv1.search takes one dict of arguments, or keywords",
        "a bundle id is a string",
        "a function name is a string",
    ]);
    assert.deepEqual(out.errs.slice(cases.length), ["ml is read-only", "ml is read-only", "ml is read-only"]);
    assert.equal(sent.length, 0);
});

test("the names the facade defines are the ones it says it defines", () => {
    assert.deepEqual([...ML_FACADE_NAMES], ["ml", "MlError"]);
    assert.match(ML_FACADE, /return _Ml\(\), MlError\n/);
});

// --- ml.vars: the run's kept values, copied strictly (docs/spec/ONE_EXECUTOR.md, section 4) ---

test("ml.vars sends its four members by their dotted names, each answered in place, and a value in wire form", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": {"$": {"$bytes": "x"}} if req["call"] == "vars.get" else None}`,
        `ml.vars.set("a", {"n": [1, 2.5, None, True, ("t",)], "$secret": "x"})\nml.vars.set("tag", {"$bytes": "x"})\nml.vars.set("b", b"\\x01\\xff")\nout["got"] = ml.vars.get("tag")\nml.vars.get("a", pipe=[".n", "head 1"])\nml.vars.keys()\nml.vars.delete("a")\nout["names"] = [n for n in dir(ml.vars) if not n.startswith("_")]`, { sync: true });
    assert.deepEqual(out, { got: { $bytes: "x" }, names: ["delete", "get", "keys", "set"] });
    assert.deepEqual(sent.map((r) => [r.call, ...r.args]), [["vars.set", "a", { n: [1, 2.5, null, true, ["t"]], $secret: "x" }], ["vars.set", "tag", { $: { $bytes: "x" } }], ["vars.set", "b", { $bytes: "Af8=" }],
        ["vars.get", "tag"], ["vars.get", "a", { pipe: [".n", "head 1"] }], ["vars.keys"], ["vars.delete", "a"]]);
});

test("ml.vars.set refuses by name what JSON would change, runs none of the value's code, and sends nothing", { skip }, async () => {
    const { out, sent } = await facadeRun(`def answer(req): return {"value": None}`, `
ran = []
class D(dict):
    def items(self): ran.append("items"); return []
class S(str):
    def __len__(self): ran.append("len"); return 0
class M(type):
    __name__ = property(lambda c: ran.append("name") or "x")
class O(metaclass=M):
    def __str__(self): ran.append("str"); return ""
loop = []; loop.append(loop)
deep = 1
for _ in range(100): deep = [deep]
wide = ["x" * 10000]
for _ in range(40): wide = [wide, wide]
said = []
for v in (float("nan"), float("-inf"), 2**60, {1: 2}, {"a": {3}}, D(a=1), S("x"), O(), {"k": O()}, loop, deep, wide, lambda: 1, b"x" * 800000, [b"x"]):
    try: ml.vars.set("a", v); said.append("SET")
    except (TypeError, ValueError) as e: said.append(str(e))
for n in (S("a"), 1, None):
    for f in (lambda: ml.vars.get(n), lambda: ml.vars.set(n, 1), lambda: ml.vars.delete(n), lambda: ml.vars.get("a", pipe=n if n is not None else 1), lambda: ml.vars.get("a", pipe=[n])):
        try: f(); said.append("SENT")
        except TypeError as e: pass
out["said"], out["ran"] = said, ran`, { sync: true });
    assert.deepEqual(out.ran, []);
    assert.equal(sent.length, 0);
    assert.equal(out.said.length, 15);
    for (const s of out.said) assert.match(s, /^ml\.vars\.set: .*Nothing was set\./s);
    assert.match(out.said[4], /has a set at \.a, which cannot be kept/);
});
