// records-python.test.mjs — the Python code a refused list of records suggests (records-table.ts, `recordsWayOut`), run on the real fork core.
//
// Each row asks for the sentence, takes the code out of it and runs that code in a python_exec cell through
// `wrapUserSetup` + `wrapUserScript`, with a fake wire answering `ml.fetch` and `ml.dereference` in the worker's shapes.
// Every row is OUTSIDE the read-only dialect, which refuses `json.loads`, `pd.json_normalize` and `await`. Self-SKIPS without the fork core, as python-table-charge.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { startPackages } from "../src/python/python-env.ts";
import { recordsTable, recordsHost, recordsWayOut, NotRecords } from "../src/table/records-table.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

// `fetch` answers the fetch's fields, the body as "text" (sw-ml-fetch.ts, `answerOf`); `dereference` answers
// `{ text, meta }`, not the bare text (sw-ml-wire.ts, `dereferenceOverWire`).
const WIRE = `
import json as _j
def _fake(answers_json, record):
    answers = _j.loads(answers_json)
    async def send(raw):
        req = _j.loads(raw)
        call, src = req.get("call"), req["args"][0]
        record(call)
        body = answers.get(src)
        if body is None or call not in ("fetch", "dereference"):
            return _j.dumps({"seq": req["seq"], "error": {"code": "Absent", "message": "the test gave no answer for this call"}})
        if call == "fetch":
            value = {"url": src, "status": 200, "ok": True, "type": "json", "contentType": "application/json", "text": body}
        else:
            value = {"text": body, "meta": {"id": "a1b2c3", "tool": "fetch_url", "label": "data.json"}}
        return _j.dumps({"seq": req["seq"], "value": value})
    return send
_fake
`;
let wireMaker = null;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    wireMaker = py.runPython(WIRE, { globals: py.toPy({}) });
}, { timeout: 240000 });

/** One cell in a fresh namespace with the fake wire answering `bodies` (source to JSON text). `calls` is what crossed. */
async function run(code, bodies) {
    const ns = py.globals.get("dict")();
    const calls = [];
    injectInputs(ns, null, undefined);
    const send = wireMaker(JSON.stringify(bodies), (c) => calls.push(String(c)));
    ns.set("_ml_send", send);
    send.destroy();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run"), { globals: ns });
    const err = ns.get("_err");
    const jr = ns.get("_json_result");
    let value; try { value = JSON.parse(jr); } catch { value = jr; }
    const out = { calls, value, error: err ? String(err) : undefined };
    ns.destroy();
    return out;
}

const SOURCES = {
    url: { src: { url: "https://data.example/records.json" }, key: "https://data.example/records.json", calls: ["fetch"] },
    pointer: { src: { pointer: "@tool:a1b2c3" }, key: "@tool:a1b2c3", calls: ["dereference"] },
    file: { src: { path: "/tmp/records.json" }, key: null, calls: [] },
};

/** The code in the sentence a refusal of `text` suggests for this source. */
function suggested(text, source) {
    let fault;
    assert.throws(() => recordsTable(JSON.parse(text)), (e) => { fault = e.fault; return e instanceof NotRecords; });
    const sentence = recordsWayOut(fault, recordsHost(SOURCES[source].src, "python"));
    const m = /^ After `import json`, use (.*?)(?:, which keeps every digit)?\.$/s.exec(sentence);
    assert.ok(m, `a sentence with code: ${JSON.stringify(sentence)}`);
    return m[1];
}

/** Run the suggested code as the cell's `df`, then `result`, and give the value; an error fails the row. */
async function answer(t, text, source, result) {
    const code = `import json\ndf = ${suggested(text, source)}\nreturn ${result}`;
    t.diagnostic(code);
    if (SOURCES[source].key === null) py.FS.writeFile(SOURCES[source].src.path, text);
    const r = await run(code, SOURCES[source].key === null ? {} : { [SOURCES[source].key]: text });
    assert.strictEqual(r.error, undefined, code);
    assert.deepStrictEqual(r.calls, SOURCES[source].calls);
    return r.value;
}

const LONG = '[{"id":9007199254740993,"n":1}]';
const NESTED = '[{"owner":{"login":"a"},"id":9007199254740993}]';
const WRAPPER = '{"results":[{"a":1}]}';
const HOSTILE_KEY = '");raise SystemExit("x';
const HOSTILE = JSON.stringify({ [HOSTILE_KEY]: [{ a: 1 }] });

// --- a fetched body and a pointer ---

for (const source of ["url", "pointer"]) {
    test(`${source}: a whole number past 2^53 keeps every digit`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        assert.strictEqual(await answer(t, LONG, source, 'str(df["id"][0])'), "9007199254740993");
    });

    test(`${source}: a nested object and a long number together give the inner column and the exact number`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        assert.deepStrictEqual(await answer(t, NESTED, source, '[str(df["owner.login"][0]), str(df["id"][0])]'), ["a", "9007199254740993"]);
    });

    test(`${source}: a wrapper object's list is read as the frame`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        assert.deepStrictEqual(await answer(t, WRAPPER, source, '[[str(c) for c in df.columns], int(df["a"][0])]'), [["a"], 1]);
    });

    test(`${source}: a wrapper key written to break out of its quotes only names the list`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        assert.deepStrictEqual(await answer(t, HOSTILE, source, '[[str(c) for c in df.columns], int(df["a"][0])]'), [["a"], 1]);
    });
}

// --- a file the cell opens ---

test("file: a whole number past 2^53 keeps every digit", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    assert.strictEqual(await answer(t, LONG, "file", 'str(df["id"][0])'), "9007199254740993");
});
