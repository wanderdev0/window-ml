// redteam-page-tool-python.test.mjs — ADVERSARIAL slice D, the Python facade's `ml.dynamicTools["@page"].<name>(args)`
// (docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under @page"): the bundle and function travel only as data on
// the one `dynamicTools(bundle, fn, args)` wire call, a hostile page-written name is never an attribute or a listing,
// and the worker's refusal reaches the cell with its code and sentence intact. Self-skips without dist/pyodide.

import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { ML_FACADE } from "../src/python/ml-facade.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let py;

before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    py.runPython(ML_FACADE);
});

async function facadeRun(answers, cell) {
    const src = `
import json as _j, base64 as _b, types as _t
_loads, _dumps = _j.loads, _j.dumps
_codec = _t.SimpleNamespace(loads=_loads, dumps=_dumps, b64encode=_b.b64encode, b64decode=_b.b64decode)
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
    const globals = py.toPy({});
    globals.set("_ml_make", py.globals.get("_ml_make"));
    const r = JSON.parse(await py.runPythonAsync(src, { globals }));
    return { out: r.out, sent: r.sent.map((s) => JSON.parse(s)) };
}

// --- what the facade sends for @page ---

test("row 5 facade parity: ml.dynamicTools[\"@page\"].<name>(args) is one dynamicTools wire call with the bundle, name and args as data; hostile names and keys pass unchanged", { skip }, async () => {
    const { out, sent } = await facadeRun(
        `def answer(req): return {"value": {"text": "ok"}}`,
        `out["a"] = await ml.dynamicTools["@page"].my_tool({"a": 1})
await ml.dynamicTools["@page"].my_tool(a=2)
await ml.dynamicTools["@page"]["weird\\nname\\u0007"]({"__proto__": 3, "a.b": 4})
await ml.dynamicTools["@page"].empty()
await ml.dynamicTools["@Page"].other({"x": 5})`,
    );
    assert.deepEqual(out.a, { text: "ok" });
    assert.deepEqual(sent.map((s) => [s.seq, s.call, s.args]), [
        [1, "dynamicTools", ["@page", "my_tool", { a: 1 }]],
        [2, "dynamicTools", ["@page", "my_tool", { a: 2 }]],
        [3, "dynamicTools", ["@page", "weird\nname\u0007", { ["__proto__"]: 3, "a.b": 4 }]],
        [4, "dynamicTools", ["@page", "empty", {}]],
        [5, "dynamicTools", ["@Page", "other", { x: 5 }]],
    ]);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["args", "call", "seq"]);
});

test("row 5 facade parity: a worker refusal reaches the cell as MlError with its code and sentence, and the cell goes on", { skip }, async () => {
    const name = `my_${Date.now().toString(36)}`;
    const sentence = `ml.dynamicTools: "@page.${name}": the page didn't respond while running "${name}" (timed out). It may be mid-navigation. Re-check the page (look / pageInfo) and retry, or navigate to a different page.`;
    const { out, sent } = await facadeRun(
        `def answer(req):\n    return {"error": {"code": "Failed", "message": ${JSON.stringify(sentence)}}} if req["call"] == "dynamicTools" else {"value": 1}`,
        `try:\n    await ml.dynamicTools["@page"][${JSON.stringify(name)}]({})\nexcept MlError as e:\n    out["code"], out["str"] = e.code, str(e)\nout["after"] = await ml.range(1)`,
    );
    assert.equal(out.code, "Failed");
    assert.equal(out.str, `Failed: ${sentence}`);
    assert.equal(out.after, 1, "a refusal is not a crash");
    assert.deepEqual(sent[0].args, ["@page", name, {}]);
});

test("row 5 facade parity: @page and its tool names are never facade attributes or listed by dir/help; private names are refused before anything crosses", { skip }, async () => {
    const { out, sent } = await facadeRun(
        `def answer(req): return {"value": "ok"}`,
        `import pydoc
out["dir"] = "@page" in dir(ml) or "dynamicTools" in dir(ml)
out["vars"] = "dynamicTools" in vars(type(ml)) or "@page" in vars(type(ml))
out["help"] = "@page" in pydoc.render_doc(ml)
out["top"] = repr(ml.dynamicTools)
out["bundle"] = repr(ml.dynamicTools["@page"])
out["fn"] = repr(ml.dynamicTools["@page"].my_tool)
out["errs"] = []
for f in (lambda: ml.dynamicTools["@page"]._private, lambda: ml.dynamicTools._page.tool, lambda: ml.dynamicTools["@page"].my_tool.x):
    try:
        f()
        out["errs"].append("allowed")
    except AttributeError:
        out["errs"].append("refused")
out["ok"] = await ml.dynamicTools["@page"]["__proto__"]({})`,
    );
    assert.equal(out.dir, false);
    assert.equal(out.vars, false);
    assert.equal(out.help, false);
    assert.equal(out.top, "<ml.dynamicTools: ml.dynamicTools.<bundle>.<fn>({...})>");
    assert.equal(out.bundle, "<ml.dynamicTools.@page>");
    assert.equal(out.fn, "<ml.dynamicTools.@page.my_tool: await it>");
    assert.deepEqual(out.errs, ["refused", "refused", "refused"]);
    assert.equal(out.ok, "ok");
    assert.deepEqual(sent, [{ seq: 1, call: "dynamicTools", args: ["@page", "__proto__", {}] }]);
});
