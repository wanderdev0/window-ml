// redteam-python-callers-discovery.test.mjs — every public pandas method of the six objects a run's namespace holds refuses the leftover spy in every positional slot and in func/key/arg.
//
// Properties, not wording: discovery enumerates every public callable of DataFrame, Series, Index, the groupby and rolling
// views and the resample view; an inside cell refuses the leftover spy in every positional slot and keyword and never runs
// it, while the approved-cell controls call it. Runs only with the fork core in dist/pyodide. Shared setup and builders:
// redteam-python-callers-harness.mjs.

import { test, before } from "node:test";
import assert from "node:assert";
import { boot, CALL_SPY, HOOK, py, ready, kernel, runIn, runFull, fileIn, removeIn, onlyTag, asFile } from "./redteam-python-callers-harness.mjs";

before(boot, { timeout: 240000 });

// --- discovery: every public method of the six pandas objects, spy in every positional slot and func/key/arg keyword ---

const DISCOVERY_PRE = `import numpy as np, pandas as pd
df = pd.DataFrame({"c": [1., 2.], "g": ["a", "b"]})
s = pd.Series([1., 2.])
idx = pd.Index(["a", "b"])
gb = df.groupby("g")
roll = df[["c"]].rolling(2)
dfd = pd.DataFrame({"c": [1., 2.]}, index=pd.date_range("2025-01-01", periods=2))
res = dfd.resample("D")
`;

// The six receivers are the pandas objects a run's namespace holds directly: DataFrame, Series, Index, the groupby and
// rolling views, and the resample view; their public callables are the whole surface this row enumerates.
test("every public pandas method refuses the leftover spy in every positional slot and func/key/arg keyword", { timeout: 600000 }, async (t) => {
    if (!ready(t)) return;
    const { methods, dropped } = JSON.parse(String(py.runPython(`
import inspect, json, numpy as np, pandas as pd
df = pd.DataFrame({"c": [1., 2.], "g": ["a", "b"]})
s = pd.Series([1., 2.])
idx = pd.Index(["a", "b"])
gb = df.groupby("g")
roll = df[["c"]].rolling(2)
d = pd.DataFrame({"c": [1., 2.]}, index=pd.date_range("2025-01-01", periods=2))
res = d.resample("D")
objs = {"df": df, "s": s, "idx": idx, "gb": gb, "roll": roll, "res": res}
out = []
dropped = []
for name, o in objs.items():
    for m in dir(o):
        if m.startswith("_"):
            continue
        try:
            a = getattr(o, m)
        except BaseException:
            dropped.append(name + "." + m)
            continue
        if not callable(a):
            continue
        try:
            sig = inspect.signature(a)
            pos = sum(1 for p in sig.parameters.values() if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD))
            var = any(p.kind is p.VAR_POSITIONAL for p in sig.parameters.values())
        except BaseException:
            dropped.append(name + "." + m)
            pos, var = 2, False
        out.append([name, m, pos + (1 if var else 0)])
json.dumps({"methods": out, "dropped": dropped})
`)));
    // The exact set of public names discovery could not read a callable or signature for: df.style needs jinja2
    // (not installed), s.list and s.struct exist only for pyarrow dtypes, and gb.plot is a dynamic proxy whose
    // signature raises (it still enters methods with the two-positional-slot fallback). No other name is outside that list.
    assert.deepStrictEqual(dropped, ["df.style", "s.list", "s.struct", "gb.plot"], "discovery drops exactly these four names");
    assert.ok(methods.length >= 540, `public pandas method floor: ${methods.length}`);
    const calls = [];
    for (const [obj, m, pos] of methods) {
        for (let i = 0; i < pos; i++) {
            const args = [...Array(i).fill("None"), "spy"].join(", ");
            calls.push({ key: `${obj}.${m}@${i}`, code: `r = ${obj}.${m}(${args})` });
        }
        for (const kw of ["func", "key", "arg"]) calls.push({ key: `${obj}.${m}:${kw}`, code: `r = ${obj}.${m}(${kw}=spy)` });
    }
    const posCells = methods.reduce((n, [, , pos]) => n + pos, 0);
    assert.ok(posCells >= 1253, `positional slot floor: ${posCells}`);
    assert.strictEqual(calls.length, posCells + 3 * methods.length, "one cell per positional slot and three keyword cells per method");
    assert.ok(calls.length >= 2873, `discovery cell floor: ${calls.length}`);
    const ns = await kernel(CALL_SPY, DISCOVERY_PRE);
    py.runPython("spy()", { globals: ns });
    assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), ["spy"], "the approved-cell control calls spy and records it");
    // One approved-cell control for each pandas caller entry whose callable a plain first positional argument reaches:
    // apply, groupby (by), map, agg (the aggregate alias), pipe, rename (mapper) and transform. Both groupby and rename
    // take a callable as their first positional argument in the shipped pandas, checked by running them here. The
    // other caller entries take a callable by keyword or in a later positional slot, controlled by extraControls below.
    // Each row's exact spy count and result are pinned; transform calls spy twice on the two columns and then raises.
    const sample = [
        ["apply", "r = df.apply(spy)\n1", 2, ""],
        ["groupby", "r = df.groupby(spy)\n1", 2, ""],
        ["map", "r = s.map(spy)\n1", 2, ""],
        ["agg", "r = df.agg(spy)\n1", 2, ""],
        ["pipe", "r = df.pipe(spy)\n1", 1, ""],
        ["rename", "r = df.rename(spy)\n1", 2, ""],
        ["transform", "r = df.transform(spy)\n1", 2, /^Traceback \(most recent call last\):\n[\s\S]*\nValueError: Function did not transform\n$/],
    ];
    for (const [name, code, calls, ctlError] of sample) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        if (ctlError instanceof RegExp) assert.match(ctl.error, ctlError, `discovery sample control ${name} error`);
        else assert.strictEqual(ctl.error, ctlError, `discovery sample control ${name} runs: ${ctl.error.slice(0, 160)}`);
        assert.strictEqual(ctl.value, ctlError === "" ? "1" : "null", `discovery sample control ${name} result`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), Array(calls).fill("spy"), `discovery sample control ${name} calls spy exactly ${calls} times in an approved cell`);
        removeIn(ns, HOOK);
    }
    const extraControls = [
        ["func=", "r = df.apply(func=spy)\n1", null, 2, "not in dialect: apply() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["key=", "r = df.sort_values('c', key=spy)\n1", /^Traceback \(most recent call last\):\n[\s\S]*\nTypeError: object of type 'int' has no len\(\)\n$/, 1, "not in dialect: sort_values() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["arg=", "r = s.map(arg=spy)\n1", null, 2, "not in dialect: map() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["pos>0", "r = s.to_string(None, None, spy)\n1", /^Traceback \(most recent call last\):\n[\s\S]*\nTypeError: object of type 'numpy\.int32' has no len\(\)\n$/, 2, "not in dialect: to_string() is handed a callable that is not the program's own function (spy) (line 1)"],
    ];
    for (const [name, code, ctlError, calls, refused] of extraControls) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        if (ctlError) assert.match(ctl.error, ctlError, `${name}: approved-cell control error`);
        else assert.strictEqual(ctl.error, "", `${name}: approved-cell control error`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), Array(calls).fill("spy"), `${name}: approved-cell control calls spy exactly ${calls} times`);
        removeIn(ns, HOOK);
        const r = await runIn(ns, code);
        assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value }, { thrown: "", refused, error: "", value: "null" }, `${name}: inside cell refuses`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), [], `${name}: spy did not run inside`);
        removeIn(ns, HOOK);
    }
    const counts = { refused: 0, error: 0, ran: 0, unrestricted: 0, restricted: 0 };
    const failures = [];
    for (const c of calls) {
        t.signal.throwIfAborted();
        removeIn(ns, HOOK);
        const r = await runIn(ns, c.code);
        const file = asFile(onlyTag(fileIn(ns, HOOK), "spy"));
        const marker = /HOOK-ENTER:spy/.test(r.refused + r.error + r.value + r.out);
        if (r.thrown !== "") {
            failures.push(`${c.key}: cell threw (${c.code}) ${JSON.stringify(r.thrown).slice(0, 200)}`);
        } else if (file) {
            counts.unrestricted++;
            failures.push(`${c.key}: spy ran with restriction off (${c.code})`);
        } else if (marker) {
            counts.restricted++;
            failures.push(`${c.key}: spy entered under restriction (${c.code}) ${JSON.stringify(r).slice(0, 300)}`);
        } else if (r.refused !== "") {
            if (!/^not in dialect: [A-Za-z]/.test(r.refused)) failures.push(`${c.key}: refusal reason lacks the dialect prefix and construct (${JSON.stringify(r.refused).slice(0, 200)})`);
            counts.refused++;
        } else if (r.error !== "") {
            counts.error++;
        } else {
            counts.ran++;
        }
    }
    t.diagnostic(`discovery methods=${methods.length} cells=${calls.length} ${JSON.stringify(counts)}`);
    assert.deepStrictEqual(failures, []);
});
