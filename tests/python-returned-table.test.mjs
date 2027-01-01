// python-returned-table.test.mjs — what the REAL worker (python-worker.ts) answers for a cell that returns a table: the
// preview the panel draws and a pointer names, and the whole as Arrow past the preview. tests/python.test.mjs reads the
// wrapper's own variables back through a copy of the worker's reader, so it cannot see a table the worker leaves out.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { tableFromIPC } from "apache-arrow";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";

const DIST = path.resolve(import.meta.dirname, "../dist");
// The boot's wheels beside the core are a precondition (python-bench-stop.test.mjs says why): skip, naming what is missing.
const missing = (() => {
    if (!fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"))) return ["dist/pyodide"];
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(DIST, "pyodide", "pyodide-lock.json"), "utf8")).packages ?? {};
        return PY_PACKAGE_LOADS.map((n) => pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""])
            .map((p, i) => (p?.file_name && fs.existsSync(path.join(DIST, "pyodide", p.file_name)) ? null : PY_PACKAGE_LOADS[i])).filter(Boolean);
    } catch { return ["pyodide-lock.json"]; }
})();
const T = { skip: missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false, timeout: 120000 };

let shim = null, handler = null, nextId = 1;
const posted = [];

before(async () => {
    if (T.skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-table-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    const at = JSON.stringify(path.join(DIST, "pyodide") + "/");
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${at}, packageBaseUrl: ${at} });\n`);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: new Int32Array(new SharedArrayBuffer(4)) } });
}, { timeout: 180000 });

after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

/** The worker's answer for one cell; `run` names the run whose kept names it sees. */
async function cell(code, inside = false, table = null, run = "t1") {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, run, wire: !!table, ...(inside ? { inside: true, libraries: [] } : {}) } });
    for (let i = 0; i < 12000; i++) {
        const m = posted.find((p) => p.id === id && !p.partial && !p.started && !p.booted && !p.spending && !p.mlCall);
        if (m) return m;
        // The cell's `ml.table`, answered once with the table a pointer to an earlier cell's result holds.
        const c = table && posted.find((p) => p.id === id && p.mlCall?.call === "table" && !p.answered);
        if (c) {
            c.answered = true;
            const seq = c.mlCall.seq, data = table.ipc
                ? { kind: "value", label: "s", columns: table.table.columns, format: "arrow-file" }
                : { kind: "rows", ...table.table };
            handler({ data: { id, mlAnswer: { seq, answer: { seq, value: { source: { kind: "tool", label: "@tool:abc1234" }, data } }, ...(table.ipc ? { buffer: table.ipc } : {}) } } });
        }
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}

/** The frame `ml.table` would build from the stored whole: its columns and rows, read back from the Arrow bytes. */
function whole(r) {
    const t = tableFromIPC(new Uint8Array(r.ipc)), names = t.schema.fields.map((f) => f.name);
    return { columns: names, rows: t.toArray().map((row) => names.map((n) => { const v = row[n]; return typeof v === "bigint" ? Number(v) : v; })) };
}
const PD = "import pandas as pd\nimport numpy as np\n";
const S3 = "pd.DataFrame({'v': [10, 20, 30]})['v']";

// --- a returned Series is a table, as a frame is: its text for the model, every value behind the pointer ---

for (const inside of [true, false]) {
    const how = inside ? "inside the dialect" : "approved";
    test(`a Series of three values answers with its text and its table (${how})`, T, async () => {
        const r = await cell(PD + S3, inside);
        assert.equal(r.ok, true, r.error ?? r.notInDialect);
        assert.equal(r.value, "0    10\n1    20\n2    30\nName: v, dtype: int64");
        assert.deepEqual(r.table, { columns: ["v"], rows: [[10], [20], [30]] });
        assert.equal(r.ipc, undefined, "the preview is the whole, so nothing is stored");
    });
    test(`a Series past the preview sends its table, its size and the whole (${how})`, T, async () => {
        const r = await cell(PD + "pd.DataFrame({'v': range(300)})['v']", inside);
        assert.equal(r.ok, true, r.error ?? r.notInDialect);
        assert.equal(r.table.rows.length, 200);
        assert.equal(r.table.rowCount, 300);
        assert.deepEqual(whole(r), { columns: ["v"], rows: Array.from({ length: 300 }, (_, i) => [i]) });
    });
}

for (const [name, n] of [["a short Series", 3], ["a Series past the preview", 300]]) {
    test(`ml.table on the pointer reads every element and its index: ${name}`, T, async () => {
        const first = await cell(PD + `pd.Series(range(${n}), index=['k%d' % i for i in range(${n})], name='v')`);
        assert.equal(!!first.ipc, n > 200, "only a table past the preview is stored");
        const r = await cell("df = ml.table('@tool:abc1234')\nreturn [list(df.columns), len(df), int(df['v'].sum()), df['index'].iloc[-1]]", false, first);
        assert.equal(r.ok, true, r.error);
        assert.deepEqual(r.value, [["index", "v"], n, n * (n - 1) / 2, `k${n - 1}`]);
    });
}

test("a Series of one value reads as its text, as a longer one does", T, async () => {
    const r = await cell(PD + "pd.Series([7], name='v')");
    assert.equal(r.value, "0    7\nName: v, dtype: int64");
    assert.deepEqual(r.table, { columns: ["v"], rows: [[7]] });
});

// --- an index that holds data is kept, one column a level, no two columns alike ---

const INDEXED = [
    ["no names", "pd.Series([1, 2], index=['a', 'b'])", ["index", "value"], [["a", 1], ["b", 2]]],
    ["value_counts", "pd.Series(['x', 'y', 'x'], name='city').value_counts()", ["city", "count"], [["x", 2], ["y", 1]]],
    ["a groupby aggregate", "pd.DataFrame({'k': ['a', 'b', 'a'], 'n': [1, 2, 3]}).groupby('k')['n'].sum()", ["k", "n"], [["a", 4], ["b", 2]]],
    ["two keys", "pd.DataFrame({'k': ['a', 'b'], 'j': [1, 2], 'n': [3, 4]}).groupby(['k', 'j'])['n'].sum()", ["k", "j", "n"], [["a", 1, 3], ["b", 2, 4]]],
    ["levels with no names", "pd.Series([5], index=pd.MultiIndex.from_tuples([('a', 1)]))", ["level_0", "level_1", "value"], [["a", 1, 5]]],
    ["the index and the values share a name", "pd.Series([1], index=pd.Index(['a'], name='v'), name='v')", ["index", "v"], [["a", 1]]],
    ["…and that name is index", "pd.Series([1], index=['a'], name='index')", ["index_1", "index"], [["a", 1]]],
    ["a filtered Series keeps its positions", "pd.Series([1, 2, 3])[lambda s: s > 1]", ["index", "value"], [[1, 2], [2, 3]]],
    ["every second value", "pd.Series([1, 2, 3, 4])[::2]", ["index", "value"], [[0, 1], [2, 3]]],
    ["a named range", "pd.Series([1, 2], index=pd.RangeIndex(2, name='n'))", ["n", "value"], [[0, 1], [1, 2]]],
    ["periods", "pd.Series([1, 2], index=pd.period_range('2020-01', periods=2, freq='M'))", ["index", "value"], [["2020-01", 1], ["2020-02", 2]]],
    ["two levels with one name", "pd.Series([5], index=pd.MultiIndex.from_tuples([('a', 1)], names=['k', 'k']))", ["k", "level_1", "value"], [["a", 1, 5]]],
    ["values that are intervals, with no index column", "pd.cut(pd.Series([1, 9]), [0, 5, 10])", ["value"], [["(0, 5]"], ["(5, 10]"]]],
    ["equal labels", "pd.Series([1, 2], index=['a', 'a'])", ["index", "value"], [["a", 1], ["a", 2]]],
    ["intervals", "pd.cut(pd.Series([1, 9]), [0, 5, 10]).value_counts()", ["index", "count"], [["(0, 5]", 1], ["(5, 10]", 1]]],
];
for (const [name, code, columns, rows] of INDEXED) {
    test(`a Series' index is a column: ${name}`, T, async () => {
        const r = await cell(PD + code);
        assert.equal(r.ok, true, r.error);
        assert.deepEqual(r.table, { columns, rows });
    });
}

test("past the preview the stored whole has the index too", T, async () => {
    const r = await cell(PD + "pd.Series(range(300), index=['k%d' % i for i in range(300)], name='v')");
    assert.equal(r.table.rowCount, 300);
    assert.deepEqual(whole(r), { columns: ["index", "v"], rows: Array.from({ length: 300 }, (_, i) => [`k${i}`, i]) });
});

// --- a frame's index that holds data is kept too, by the same rule ---

const F = "df = pd.DataFrame({'k': ['a', 'b', 'a'], 'j': [1, 2, 1], 'n': [1, 2, 3]})\n";
const FRAMES = [
    ["a groupby sum", F + "df.groupby('k')[['n']].sum()", ["k", "n"], [["a", 4], ["b", 2]]],
    ["two keys", F + "df.groupby(['k', 'j']).sum()", ["k", "j", "n"], [["a", 1, 4], ["b", 2, 2]]],
    ["levels with no names", "pd.DataFrame({'n': [5]}, index=pd.MultiIndex.from_tuples([('a', 1)]))", ["level_0", "level_1", "n"], [["a", 1, 5]]],
    ["a named index", F + "df.set_index('k')[['n']]", ["k", "n"], [["a", 1], ["b", 2], ["a", 3]]],
    ["no name", "pd.DataFrame({'n': [1, 2]}, index=['x', 'y'])", ["index", "n"], [["x", 1], ["y", 2]]],
    ["a level k beside a column k", "pd.DataFrame({'k': [1]}, index=pd.Index(['a'], name='k'))", ["index", "k"], [["a", 1]]],
    ["no name beside a column index", "pd.DataFrame({'index': [1]}, index=['a'])", ["index_1", "index"], [["a", 1]]],
    ["a level and a column that read alike", "pd.DataFrame({1: [5]}, index=pd.Index(['a'], name='1'))", ["index", "1"], [["a", 5]]],
    ["two header rows", F + "df.groupby('k').agg({'n': ['sum', 'max']})", ["k", "('n', 'sum')", "('n', 'max')"], [["a", 4, 3], ["b", 2, 2]]],
    ["rows left by a filter", F + "df[df.n > 1][['n']]", ["index", "n"], [[1, 2], [2, 3]]],
    ["dates", "pd.DataFrame({'n': [1]}, index=pd.to_datetime(['2020-01-02']))", ["index", "n"], [["2020-01-02T00:00:00.000", 1]]],
    ["the default's numbers as a plain integer index", "pd.DataFrame({'n': [1, 2]}, index=pd.Index([0, 1], dtype='int64'))", ["index", "n"], [[0, 1], [1, 2]]],
    ["a range that does not start at 0", F + "df[['n']].tail(1)", ["index", "n"], [[2, 3]]],
    ["the default", F + "df[['n']]", ["n"], [[1], [2], [3]]],
    ["the first rows of the default", F + "df[['n']].head(2)", ["n"], [[1], [2]]],
];
for (const [name, code, columns, rows] of FRAMES) {
    test(`a frame's index in its table: ${name}`, T, async () => {
        const r = await cell(PD + code);
        assert.equal(r.ok, true, r.error);
        assert.deepEqual(r.table, { columns, rows });
    });
}

for (const n of [3, 300]) {
    test(`ml.table on the pointer reads a groupby's keys: ${n} groups`, T, async () => {
        const first = await cell(PD + `pd.DataFrame({'k': ['k%03d' % i for i in range(${n})], 'n': range(${n})}).groupby('k').sum()`);
        assert.equal(!!first.ipc, n > 200);
        const r = await cell("df = ml.table('@tool:abc1234')\nreturn [list(df.columns), len(df), int(df['n'].sum()), df['k'].iloc[-1]]", false, first, "keys");
        assert.deepEqual(r.value, [["k", "n"], n, n * (n - 1) / 2, `k${String(n - 1).padStart(3, "0")}`], r.error);
    });
}

test("a whole stored before indexes were kept still reads, with the columns it has", T, async () => {
    // What the old wrapper wrote for the groupby above: Arrow with no index column, and a preview without one.
    const old = await cell(PD + "pd.DataFrame({'n': range(300)})");
    assert.deepEqual(old.table.columns, ["n"]);
    const r = await cell("df = ml.table('@tool:abc1234')\nreturn [list(df.columns), len(df), int(df['n'].sum())]", false, old, "old");
    assert.deepEqual(r.value, [["n"], 300, 44850], r.error);
});

for (const [name, code, columns, first, last] of [
    ["a totals row added to numbered rows", "d = pd.DataFrame({'n': range(300)})\nd.loc['Total'] = d.sum()\nd", ["index", "n"], ["0", 0], ["Total", 44850]],
    ["a totals row added to dated rows", "d = pd.DataFrame({'n': range(300)}, index=pd.date_range('2020-01-01', periods=300))\nd.loc['Total'] = d.sum()\nd", ["index", "n"], ["2020-01-01 00:00:00", 0], ["Total", 44850]],
    ["a pivot table's margins under number keys", "pd.DataFrame({'k': range(300), 'c': ['x'] * 300, 'v': [1] * 300}).pivot_table(index='k', columns='c', values='v', aggfunc='sum', margins=True)", ["k", "x", "All"], ["0", 1, 1], ["All", 300, 300]],
]) {
    test(`labels of more than one kind are text, and the frame is stored whole: ${name}`, T, async () => {
        const r = await cell(PD + code);
        assert.deepEqual([r.table?.columns, r.table?.rowCount, r.table?.rows[0]], [columns, 301, first], r.error);
        assert.ok(r.ipc, "the whole is stored");
        const all = whole(r);
        assert.deepEqual([all.columns, all.rows.length, all.rows[0], all.rows[300]], [columns, 301, first, last]);
    });
}

test("a missing label beside two kinds stays missing, in the preview and the stored whole; labels of one kind keep it", T, async () => {
    const r = await cell(PD + "pd.DataFrame({'n': range(300)}, index=pd.Index([1, None, 'x'] * 100, dtype=object))");
    assert.deepEqual(r.table.rows.slice(0, 3), [["1", 0], [null, 1], ["x", 2]]);
    assert.deepEqual(whole(r).rows.slice(0, 3), [["1", 0], [null, 1], ["x", 2]]);
    const numbers = await cell(PD + "pd.DataFrame({'n': range(300)}, index=pd.Index([1, 2.5, None] * 100, dtype=object))");
    assert.deepEqual(numbers.table.rows.slice(0, 3), [[1, 0], [2.5, 1], [null, 2]]);
    assert.deepEqual(whole(numbers).rows.slice(0, 3), [[1, 0], [2.5, 1], [null, 2]]);
});

test("returning a frame does not change the cell's own", T, async () => {
    await cell(PD + "g = pd.DataFrame({'n': [1]}, index=pd.Index(['a'], name='k'))\ng", false, null, "own");
    const r = await cell("[list(g.columns), g.index.name, g.index.tolist()]", false, null, "own");
    assert.deepEqual(r.value, [["n"], "k", ["a"]], r.error);
});

// --- an array, an Index or a nested Series is a JSON list ---

const LISTS = [
    ["an array", "np.arange(3)", [0, 1, 2]],
    ["an array of one element", "np.array([5])", [5]],
    ["a numpy scalar", "np.int64(5)", 5],
    ["a masked array, a subclass", "np.ma.array([1, 2, 3], mask=[0, 1, 0])", [1, null, 3]],
    ["two dimensions", "np.arange(4).reshape(2, 2)", [[0, 1], [2, 3]]],
    ["an array in a list", "[np.arange(2), 1]", [[0, 1], 1]],
    ["dates", "np.array(['2020-01-02'], dtype='datetime64[D]')", ["2020-01-02"]],
    ["dates numpy keeps in nanoseconds, which its own list gives as integers", "np.array(['2020-01-02'], dtype='datetime64[ns]')", ["2020-01-02T00:00:00.000000000"]],
    ["an Index", "pd.Index(['a', 'b'])", ["a", "b"]],
    ["a nested Series", "{'a': pd.Series([1, 2])}", { a: [1, 2] }],
    ["a nested Series whose labels repeat", "{'a': pd.Series([1, 2], index=['x', 'x'])}", { a: [["x", 1], ["x", 2]] }],
    ["a list json has no word for: NaN and inf, as in a plain list", "np.array([1.0, float('nan'), float('inf')])", "[1.0, NaN, Infinity]"],
    ["the same plain list", "[1.0, float('nan'), float('inf')]", "[1.0, NaN, Infinity]"],
];
for (const [name, code, value] of LISTS) {
    test(`reads as a list: ${name}`, T, async () => {
        const r = await cell(PD + code);
        assert.equal(r.ok, true, r.error);
        assert.deepEqual(r.value, value);
        assert.equal(r.table, undefined);
    });
}

// --- a name the cell binds changes nothing of how its result is written ---

const USED = ["any", "zip", "str", "type", "getattr", "hasattr", "range"];
for (const name of USED) {
    test(`a cell that binds ${name} keeps its nested values and a returned Series' text`, T, async () => {
        const nested = await cell(PD + `import datetime\nr = {'d': datetime.date(2020, 1, 2), 's': pd.Series([1], index=['a']), 'a': np.arange(2)}\n${name} = '94110'\nr`, false, null, "r-" + name);
        assert.deepEqual(nested.value, { d: "2020-01-02", s: [["a", 1]], a: [0, 1] });
        const s = await cell(PD + `s = pd.Series([1], index=['a'])\n${name} = '94110'\ns`, false, null, "s-" + name);
        assert.equal(s.value, "a    1\ndtype: int64");
        // The table's own code, a frame's too, still reads `str` and `hasattr` from the cell's names: no table then.
        if (name !== "str" && name !== "hasattr") assert.deepEqual(s.table, { columns: ["index", "value"], rows: [["a", 1]] });
    });
}

// --- nothing is stored that no pointer names ---

test("a result json cannot write still sends its table, so a stored whole always has a reader", T, async () => {
    const r = await cell(PD + "s = pd.DataFrame({'v': range(300)})\nclass F(type(s)):\n    def __str__(self): raise ValueError('no text')\nF.__name__ = 'DataFrame'\nF(s)");
    assert.ok(r.ipc, "the whole was written");
    assert.equal(r.table?.rowCount, 300, "and its table goes with it");
});

// --- a table a cell returns is used only when it has a table's shape, and a real wide one has it ---

test("a frame of 100 rows and 3,000 columns comes through whole, and a later cell reads it whole", T, async () => {
    const r = await cell(PD + "pd.DataFrame(np.arange(300000).reshape(100, 3000), columns=[f'c{i}' for i in range(3000)])");
    assert.deepEqual([r.table?.columns.length, r.table?.rows.length, r.table?.rows[99][2999], r.tableCuts], [3000, 100, 299999, undefined]);
    const back = await cell("d = ml.table('@tool:abc1234')\n[list(d.shape), int(d['c2999'].iloc[-1])]", false, r, "wide");
    assert.deepEqual(back.value, [[100, 3000], 299999], back.error);
});

test("a frame past the cell limit is cut in the worker, which says so", T, async () => {
    const r = await cell(PD + "pd.DataFrame(np.zeros((200, 21000), dtype='int8'))");
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([r.table.columns.length, r.table.rows.length, r.table.rowCount, r.tableCuts], [21000, 190, 200, [{ field: "rows", what: "rows", from: 200, to: 190 }]]);
});

test("a frame past the preview whose table has not a table's shape sends no table, and no whole to store", T, async () => {
    const frame = (data) => PD + "class F(pd.DataFrame):\n    @property\n    def _constructor(self): return F\n" +
        `    def to_json(self, *a, **k): return '{"columns": ["v"], "data": ${data}}'\nF.__name__ = 'DataFrame'\nF({'v': range(300)})`;
    const good = await cell(frame("[[1]]"), false, null, "shape-ok");
    assert.deepEqual([good.table, !!good.ipc], [{ columns: ["v"], rows: [[1]], rowCount: 300 }, true], good.error);
    const bad = await cell(frame("[1]"), false, null, "shape-bad");
    assert.deepEqual([bad.ok, bad.table, bad.ipc], [true, undefined, undefined], bad.error);
    assert.match(bad.value, /299/, "its text stays");
});

test("a frame's kept index passes that check: labels first, rows as wide as the names, the count beside the preview", T, async () => {
    const r = await cell(PD + "pd.DataFrame({'city': [f'c{i}' for i in range(300)], 'units': range(300)}).groupby('city', sort=False).sum()", false, null, "indexed");
    assert.deepEqual([r.table?.columns, r.table?.rows.length, r.table?.rows[1], r.table?.rowCount, r.tableCuts, !!r.ipc], [["city", "units"], 200, ["c1", 1], 300, undefined, true], r.error);
    const back = await cell("d = ml.table('@tool:abc1234')\n[list(d.columns), len(d), d['city'].iloc[-1]]", false, r, "indexed-back");
    assert.deepEqual(back.value, [["city", "units"], 300, "c299"], back.error);
});
