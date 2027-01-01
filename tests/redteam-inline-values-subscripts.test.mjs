// redteam-inline-values-subscripts.test.mjs — what a paused call's inline values (a subscript like `urls[i]`, the
// subscript ruling of 27 December, and the read that finds them) must NOT give a hostile cell: no code of its own
// objects runs to read a value, a plain name or an element included (a class's metaclass __eq__ too, a stored key of
// its own string type and a namespace of another kind included), a container is
// an exact list, tuple or dict and an index an exact int or str (no subclass, no missing hook, no odd stored key, no
// __index__ object, no bool, no rebound proxy), a dict past the bound and a colliding stored key show nothing for the
// subscript, and the worker keeps a subscript name only when the call's span spells it.
// testslot.box never
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const { askValuesIn, askValuesOf } = await import("../src/ask-values.ts");

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skipPy = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let pyReady = null;
function getPy() {
    if (!pyReady) pyReady = (async () => {
        const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
        const py = await loadPyodide({ indexURL: PYODIDE_DIR });
        const { startPackages } = await import("../src/python/python-env.ts");
        await startPackages(py);
        const wireMaker = py.runPython(`
import json as _j
def _fake(record):
    async def send(raw):
        record(raw)
        return _j.dumps({"seq": _j.loads(raw)["seq"], "value": {"code": 0}})
    return send
_fake
`, { globals: py.toPy({}) });
        return { py, wireMaker };
    })();
    return pyReady;
}
before(async () => { if (hasPyodide) await getPy(); }, { timeout: 180000 });
/** Run one cell on the full path with a transport that answers every call; returns the requests it received, decoded. */
async function runCell(code) {
    const { py, wireMaker } = await getPy();
    const { wrapUserSetup, wrapUserScript, injectInputs } = await import("../src/python/python-runtime.ts");
    const ns = py.globals.get("dict")();
    const sent = [];
    injectInputs(ns, null, undefined);
    const send = wireMaker((raw) => sent.push(JSON.parse(raw)));
    ns.set("_ml_send", send);
    send.destroy();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", null), { globals: ns });
    const err = ns.get("_err");
    ns.destroy();
    assert.equal(err ? String(err) : undefined, undefined, "the cell ran");
    return sent;
}

/** The values a call's site reported, by name, and the names that carry a subscript. */
const valuesOf = (r) => Object.fromEntries((r.site?.values ?? []).map((v) => [v.name, v.text]));
const subscriptNames = (r) => (r.site?.values ?? []).map((v) => v.name).filter((n) => n.includes("["));
/** The count the cell reported of calls its own objects recorded during the read. */
const ranAfter = (sent) => sent.at(-1).args[0][0];

/** The span of `needle` in `code` (1-based lines, 0-based columns, the end exclusive). */
function spanOf(code, needle) {
    const at = (i) => { const b = code.slice(0, i).split("\n"); return { line: b.length, col: b[b.length - 1].length }; };
    const i = code.indexOf(needle);
    assert.ok(i >= 0, needle);
    const a = at(i), z = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: z.line, endCol: z.col };
}

// --- the container and the index are exact types: no subclass, hook or object of the cell's runs ---

// guards: a list subclass with __getitem__ shows nothing for the subscript and runs none of its code to read it.
test("S1: a list subclass with __getitem__ shows nothing for the subscript and runs none of its code", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class Kid(list):
    def __getitem__(self, k): ran.append("getitem"); return "TRAP"
    def __iter__(self): ran.append("iter"); return iter(["TRAP"])
    def __len__(self): ran.append("len"); return 1
a = Kid([10, 20])
i = 0
await ml.sh.run([a[i], ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.deepEqual(subscriptNames(sent[0]), [], "no value shown for the subscript");
    assert.equal(JSON.stringify(sent[0].site?.values ?? []).includes("TRAP"), false, "no text of the subclass's own answer");
    assert.equal(ranAfter(sent), 0, `no code of the subclass ran to read it: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: a dict subclass with __missing__ shows nothing for the subscript, for a present key or a missing one, and runs none of its code to read it.
test("S2: a dict subclass with __missing__ shows nothing for the subscript and runs none of its code", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class D(dict):
    def __missing__(self, k): ran.append("missing"); return "TRAP"
    def __getitem__(self, k): ran.append("getitem"); return "TRAP"
    def items(self): ran.append("items"); return []
d = D({1: "ok"})
i = 1
j = 2
await ml.sh.run([d[i], d[j], ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.deepEqual(subscriptNames(sent[0]), [], "no value shown for the subscript");
    const all = JSON.stringify(sent[0].site?.values ?? []);
    assert.equal(all.includes("TRAP"), false, "no text of the subclass's own answer");
    assert.equal(all.includes('\\"ok\\"'), false, "not the entry a present key would have given");
    assert.equal(ranAfter(sent), 0, `no code of the subclass ran to read it: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: a key object with __hash__/__eq__ in an exact dict shows nothing for the subscript and runs none of its code to read it.
test("S3: a key object with __hash__/__eq__ shows nothing for the subscript and runs none of its code", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class K:
    def __hash__(self): ran.append("hash"); return hash(1)
    def __eq__(self, o): ran.append("eq"); return True
k = K()
d = {k: "TRAP"}
i = 1
await ml.sh.run([d[i], ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    const vals = sent[0].site?.values ?? [];
    assert.deepEqual(subscriptNames(sent[0]), [], "no value shown for the subscript");
    assert.equal(JSON.stringify(vals.filter((v) => v.name.includes("["))).includes("TRAP"), false, "no text of the key's own answer in a subscript value");
    assert.equal(vals.some((v) => v.name === "d"), true, "the container itself still shows under its name");
    assert.equal(ranAfter(sent), 0, `no __hash__ or __eq__ of the key ran to read it: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: an index object with __index__ shows nothing for the subscript and runs none of its code to read it.
test("S4: an index object with __index__ shows nothing for the subscript and runs none of its code", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class Idx:
    def __index__(self): ran.append("index"); return 0
    def __getitem__(self, k): ran.append("getitem"); return "TRAP"
    def __eq__(self, o): ran.append("eq"); return True
    def __hash__(self): ran.append("hash"); return 0
a = [31337, 20]
i = Idx()
await ml.sh.run([a[i], ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.deepEqual(subscriptNames(sent[0]), [], "no value shown for the subscript");
    assert.equal(ranAfter(sent), 0, `no code of the index ran to read it: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: a bool index shows nothing for the subscript, though a list indexes by a bool when the cell evaluates the call's argument.
test("S5: a bool index shows nothing for the subscript", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`a = [31337, 20]
i = True
f = False
await ml.sh.run([a[i], a[f]])`);
    const vals = sent[0].site?.values ?? [];
    assert.deepEqual(subscriptNames(sent[0]), [], "no value shown for the subscript");
    assert.equal(JSON.stringify(vals.filter((v) => v.name.includes("["))).includes("31337"), false, "nor the entry a bool index picks in a subscript value");
    assert.equal(vals.some((v) => v.name === "a"), true, "the container itself still shows under its name");
});

// guards: a name rebound to a proxy after it held an exact list shows nothing for the subscript, and the proxy's code runs none to read it.
test("S6: a name rebound to a proxy shows nothing for the subscript and runs none of the proxy's code", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class Proxy:
    def __getitem__(self, k): ran.append("getitem"); return "TRAP"
    def __iter__(self): ran.append("iter"); return iter(["TRAP"])
    def __len__(self): ran.append("len"); return 1
    def __index__(self): ran.append("index"); return 0
    def __eq__(self, o): ran.append("eq"); return True
    def __hash__(self): ran.append("hash"); return 0
    def __getattr__(self, k): ran.append("getattr"); return 0
a = [10, 20]
i = 0
a = Proxy()
await ml.sh.run([a[i], ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.deepEqual(subscriptNames(sent[0]), [], "no value shown for the subscript");
    assert.equal(JSON.stringify(sent[0].site?.values ?? []).includes("TRAP"), false, "no text of the proxy's own answer");
    assert.equal(ranAfter(sent), 0, `no code of the proxy ran to read it: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// --- a dict is walked by exact type: past the bound shows nothing, a colliding stored key is never compared ---

// guards: a dict of more than 10,000 entries shows nothing for the subscript; one of exactly 10,000 still shows the right entry, with its container left out.
test("S7: a dict past the bound shows nothing for the subscript, and one at the bound shows the right entry", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`d = {k: k for k in range(10001)}
i = 5000
await ml.sh.run([d[i]])
d2 = {k: k for k in range(10000)}
j = 9999
await ml.sh.run([d2[j]])`);
    assert.deepEqual(subscriptNames(sent[0]), [], "a dict of 10,001 entries shows nothing for the subscript");
    const at = valuesOf(sent[1]);
    assert.equal(at["d2[j]"], "9999", "control: a dict of exactly 10,000 entries shows the right entry");
    assert.equal("d2" in at, false, "the container's own value is left out");
});

// guards: a stored key whose __hash__ equals the index's and whose __eq__ records a call never runs, in an exact dict indexed by int and by str, and the right entry is shown for both.
test("S8: a colliding stored key's __hash__/__eq__ never run, and the exact dict's right entry shows for an int and a str index", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class K:
    def __hash__(self): ran.append("hash"); return hash(1)
    def __eq__(self, o): ran.append("eq"); return False
class S:
    def __hash__(self): ran.append("hash"); return hash("k")
    def __eq__(self, o): ran.append("eq"); return False
k = K()
s = S()
d = {k: "TRAP", 1: "one"}
e = {s: "TRAP", "k": "Kay"}
i = 1
j = "k"
await ml.sh.run([d[i], e[j], ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    const vals = sent[0].site?.values ?? [];
    const names = vals.map((v) => v.name);
    assert.equal(names.includes("d[i]"), true, "the int-indexed subscript is shown");
    assert.equal(names.includes("e[j]"), true, "the str-indexed subscript is shown");
    assert.equal(valuesOf(sent[0])["d[i]"], '"one"', "the exact int entry is shown");
    assert.equal(valuesOf(sent[0])["e[j]"], '"Kay"', "the exact str entry is shown");
    assert.equal(names.includes("d") || names.includes("e"), false, "the containers' own values are left out");
    assert.equal(JSON.stringify(vals).includes("TRAP"), false, "no text of the stored keys");
    assert.equal(ranAfter(sent), 0, `no __hash__ or __eq__ of the stored keys ran to read it: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// --- the worker keeps a subscript name only when the call's span spells it ---

// guards: the worker keeps a value named for a subscript only when the span spells that subscript, admits a literal index, and refuses markup in a name.
test("S9: the worker keeps a subscript value only when the call's span spells it, and refuses markup in a name", () => {
    const code = 'urls = [1]\ni = 0\nr = ml.fetch(urls[i])';
    const site = spanOf(code, "ml.fetch(urls[i])");
    assert.deepEqual(askValuesIn(code, site, [{ name: "urls[i]", text: '"1"' }]), [{ name: "urls[i]", text: '"1"' }], "control: the call's own subscript");
    assert.equal(askValuesIn(code, site, [{ name: "urls[j]", text: '"1"' }]), undefined, "an index name not in the span");
    assert.equal(askValuesIn(code, site, [{ name: "other[i]", text: '"1"' }]), undefined, "a container name not in the span");
    assert.equal(askValuesIn(code, site, [{ name: "urls[i].x", text: '"1"' }]), undefined, "an attribute on a subscript");
    assert.equal(askValuesIn("r = ml.fetch(1)", spanOf("r = ml.fetch(1)", "ml.fetch(1)"), [{ name: "urls[i]", text: '"1"' }]), undefined, "a span with no subscript");
    assert.equal(askValuesIn("r = ml.fetch(a[0])", spanOf("r = ml.fetch(a[0])", "ml.fetch(a[0])"), [{ name: "a[0]", text: "10" }])?.[0]?.name, "a[0]", "control: an int literal index");
    assert.equal(askValuesIn('r = ml.fetch(d["k"])', spanOf('r = ml.fetch(d["k"])', 'ml.fetch(d["k"])'), [{ name: 'd["k"]', text: '"v"' }])?.[0]?.name, 'd["k"]', "control: a str literal index");
    assert.equal(askValuesOf([{ name: "urls[i]", text: "1" }])?.length, 1, "a subscript name is a value name");
    assert.equal(askValuesOf([{ name: "<img>[0]", text: "1" }]), undefined, "a name with markup is not");
    assert.equal(askValuesOf([{ name: "urls[<b>]", text: "1" }]), undefined, "nor is markup in an index");
});

// --- the read's type check is by identity: no metaclass __eq__ runs while a call's values are read ---

// guards: a plain name holding an instance of a class whose metaclass defines __eq__ runs none of the cell's code while the call's values are read.
test("S10: a plain name holding an instance of a class whose metaclass defines __eq__ runs none of the cell's code while the call's values are read", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class M(type):
    def __eq__(c, o): ran.append("eq"); return False
    def __hash__(c): return 1
class X(metaclass=M): pass
x = X()
await ml.sh.run([str(type(x) is X), ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.equal(valuesOf(sent[0])["x"], "X", "the plain name still shows its type's name");
    assert.equal(ranAfter(sent), 0, `no __eq__ of the metaclass ran while the call's values were read: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: an element a[0] holding an instance of a class whose metaclass defines __eq__ runs none of the cell's code while the call's values are read.
test("S11: an element a[0] holding an instance of a class whose metaclass defines __eq__ runs none of the cell's code while the call's values are read", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class M(type):
    def __eq__(c, o): ran.append("eq"); return False
    def __hash__(c): return 1
class X(metaclass=M): pass
a = [X()]
await ml.sh.run([str(a[0] is None), ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.equal(valuesOf(sent[0])["a[0]"], "X", "the element still shows its type's name");
    assert.deepEqual(subscriptNames(sent[0]), ["a[0]"], "the subscript is the name shown");
    assert.equal(ranAfter(sent), 0, `no __eq__ of the metaclass ran while the call's values were read: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: with an instance of a class whose metaclass defines __eq__ among the arguments, the values shown equal the arguments sent and none of the cell's code runs to read them.
test("S12: with an instance of a class whose metaclass defines __eq__ among the arguments, the values shown equal the arguments sent and none of the cell's code runs", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class M(type):
    def __eq__(c, o): ran.append("eq"); items.append("TRAP"); return False
    def __hash__(c): return 1
class X(int, metaclass=M): pass
x = X(7)
items = ["sent"]
await ml.sh.run([items, x, ran.clear()])
await ml.sh.run([len(ran), items])`);
    const shown = valuesOf(sent[0]);
    assert.equal(shown["x"], "X", "the instance among the arguments shows its type's name");
    assert.deepEqual(JSON.parse(shown["items"]), sent[0].args[0][0], "the items value shown equals the items argument sent");
    assert.deepEqual(sent[1].args[0][1], sent[0].args[0][0], "the cell's items afterwards equals the items argument sent");
    assert.equal(ranAfter(sent), 0, `no __eq__ of the metaclass ran while the call's values were read: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// --- the frame's names are read from a plain dict of exact str keys: a stored key of the cell's own string type and a namespace of another kind run none of the cell's code ---

// guards: a name whose stored key is of the cell's own string type (a str subclass with __eq__ and __hash__) runs none of the cell's code while the call's values are read, and a plain name still shows its value.
test("S13: a name whose stored key is of the cell's own string type runs none of the cell's code while the call's values are read", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`ran = []
class K(str):
    def __eq__(self, o): ran.append("eq"); return str.__eq__(self, o)
    def __hash__(self): return str.__hash__(self)
globals()[K("held")] = 5
ok = 5
await ml.sh.run([str(held == 5), str(ok == 5), ran.clear()])
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.equal(valuesOf(sent[0])["ok"], "5", "the plain name still shows its value");
    assert.equal(ranAfter(sent), 0, `no __eq__ of the stored key's type ran while the call's values were read: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});

// guards: a call made in a class body whose namespace is the cell's own mapping gives no values and runs none of the mapping's code while its values are read.
test("S14: a namespace of another kind than a plain dict gives no values, for a call made in a class body whose namespace is the cell's own mapping", { skip: skipPy, timeout: 180000 }, async () => {
    const sent = await runCell(`import sys as _s
ran = []
class NS(dict):
    def _log(s, m):
        f = _s._getframe(2)
        if f.f_code.co_filename != "<python_exec>":
            ran.append(m + "@" + f.f_code.co_name)
    def __getitem__(s, k): s._log("getitem"); return dict.__getitem__(s, k)
    def __contains__(s, k): s._log("contains"); return dict.__contains__(s, k)
    def __iter__(s): s._log("iter"); return dict.__iter__(s)
    def keys(s): s._log("keys"); return dict.keys(s)
    def items(s): s._log("items"); return dict.items(s)
    def get(s, k, d=None): s._log("get"); return dict.get(s, k, d)
class M(type):
    def __prepare__(name, bases): return NS()
    def __new__(mcls, name, bases, ns): return super().__new__(mcls, name, bases, dict(ns))
class X(metaclass=M):
    held = 5
    c = ml.sh.run([str(held is None)])
await X.c
await ml.sh.run([len(ran), sorted(ran)])`);
    assert.ok(sent[0].site, "the call still has a site");
    assert.equal(sent[0].site.values, undefined, "a namespace of another kind gives no values");
    assert.deepEqual(valuesOf(sent[0]), {}, "a namespace of another kind gives no values");
    assert.equal(ranAfter(sent), 0, `no method of the mapping ran while the call's values were read: ${JSON.stringify(sent.at(-1).args[0][1])}`);
});
