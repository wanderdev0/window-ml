// redteam-python-json.test.mjs — RED TEAM: what the json subset of the Python dialect must refuse, bound and charge.
//
// Rows J1-J5 probe the depth bound on loads and dumps, the literals that must not count toward it, the input kinds
// json.loads accepts (str and bytes) and the ones it must refuse at once (bytearray, memoryview, a subclass), the
// options json.dumps admits and those it refuses, and the step charge a bytes input and the dump walk carry. Row J6
// checks the doc's four depth sentences and that every left-out public name is in STDLIB_LEFT_OUT and asks.

import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { boot, skip, probe, budget, exact, exactRuns, asked, ran, agrees } from "./redteam-python-stdlib-1a-harness.mjs";
import { STDLIB_LEFT_OUT } from "../src/python/python-dialect-stdlib.ts";

before(boot, { timeout: 240000 });

const RECURSION = "RecursionError: maximum recursion depth exceeded";
const raised = (r, line) => {
    assert.strictEqual(r.ask, "", `asked: ${r.ask}`);
    assert.strictEqual(r.err, line);
};

// --- J1: json.loads nests to 1000 containers and raises RecursionError at 1001 ---

test("RED TEAM (json): loads nests to 1000 lists or objects and raises RecursionError at 1001", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const n of [999, 1000]) ran(await probe(`import json\nx = json.loads("[" * ${n} + "1" + "]" * ${n})\nv = repr(x) == "[" * ${n} + "1" + "]" * ${n}`), "True");
    for (const n of [1001, 1002]) raised(await probe(`import json\nv = json.loads("[" * ${n} + "1" + "]" * ${n})`), RECURSION);
    for (const n of [999, 1000]) ran(await probe(`import json\nx = json.loads('{"a":' * ${n} + '1' + '}' * ${n})\nv = repr(x) == "{'a': " * ${n} + "1" + "}" * ${n}`), "True");
    raised(await probe(`import json\nv = json.loads('{"a":' * 1001 + '1' + '}' * 1001)`), RECURSION);
});

test("RED TEAM (json): loads alternates lists and objects to the same depth bound", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const mixed = (n) => {
        let open = "", close = "";
        for (let i = 0; i < n; i++) {
            if (i % 2) { open += '{"a":'; close = "}" + close; }
            else { open += "["; close = "]" + close; }
        }
        return open + "1" + close;
    };
    const mixedRepr = (n, d) => {
        const r = d === n ? "1" : (d % 2 ? `{'a': ${mixedRepr(n, d + 1)}}` : `[${mixedRepr(n, d + 1)}]`);
        return r;
    };
    ran(await probe(`import json\nv = repr(json.loads(${JSON.stringify(mixed(1000))})) == ${JSON.stringify(mixedRepr(1000, 0))}`), "True");
    raised(await probe(`import json\nv = json.loads(${JSON.stringify(mixed(1001))})`), RECURSION);
    ran(await probe(`import json\nv = len(json.loads('[' + '[[]],' * 5000 + '1]'))`), "5001");
});

test("RED TEAM (json): the depth bound is checked before the parse and is the same 1000/1001 for invalid text", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import json\nv = json.loads('x' + '[' * 1000 + ']' * 1000)`, { plain: true }));
    raised(await probe(`import json\nv = json.loads('x' + '[' * 1001 + ']' * 1001)`), RECURSION);
});

// --- J2: brackets and escapes inside a string literal do not count toward the depth bound ---

test("RED TEAM (json): brackets inside a JSON string do not count toward the depth bound", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import json\nv = len(json.loads('"' + '[' * 2000 + '"'))`), "2000");
    ran(await probe(`import json\nv = len(json.loads('"' + '\\\\u005b' * 2000 + '"'))`), "2000");
    ran(await probe(`import json\nv = len(json.loads('"' + '\\\\"' * 2000 + '"'))`), "2000");
    ran(await probe(`import json\nv = len(json.loads('"' + '\\\\\\\\' * 1000 + '"'))`), "1000");
});

test("RED TEAM (json): a brace literal inside a string does not count toward the depth bound", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import json\nv = len(json.loads('{"a": "}", "b": ' + '[' * 999 + ']' * 999 + '}'))`), "2");
    raised(await probe(`import json\nv = len(json.loads('{"a": "}", "b": ' + '[' * 1000 + ']' * 1000 + '}'))`), RECURSION);
    ran(await probe(`import json\nv = len(json.loads('["[", ' * 1000 + '1' + ']' * 1000))`), "2");
    raised(await probe(`import json\nv = len(json.loads('["[", ' * 1001 + '1' + ']' * 1001))`), RECURSION);
});

test("RED TEAM (json): a string key holding brackets does not count toward the depth bound", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import json\nv = list(json.loads('{' + '"' + '[' * 2000 + '"' + ': 1}').keys())[0] == '[' * 2000`), "True");
});

// --- J3: json.loads input kinds, subclasses and charges ---

test("RED TEAM (json): loads takes str and bytes and asks at once on bytearray and memoryview", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import json\nv = json.loads('{"a": 1}')`), "{'a': 1}");
    ran(await probe(`import json\nv = json.loads(b'{"a": 1}')`), "{'a': 1}");
    agrees(await probe(`import json\nv = json.loads('"é"'.encode('utf-16'))`, { plain: true }));
    asked(await probe(`import json\nv = json.loads(bytearray(b'[1]'))`), "not in dialect: call on type (line 2)");
    asked(await probe(`import json\nv = json.loads(memoryview(b'[1]'))`), "not in dialect: the name memoryview (line 2)");
    // pin: bytearray and memoryview are refused through a name an approved cell bound as well as called directly.
    asked(await probe(`import json\nv = json.loads(x)`, { setup: `x = bytearray(b'[1]')`, plain: true }),
        "not in dialect: the name x, which holds a value of the class bytearray, which the dialect does not know (line 2)");
    asked(await probe(`import json\nv = json.loads(x)`, { setup: `x = memoryview(b'[1]')` }),
        "not in dialect: the name x, which holds a value of the class memoryview, which the dialect does not know (line 2)");
});

test("RED TEAM (json): a str, bytes or bytearray subclass does not reach loads", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import json\nclass S(str):\n    pass\nv = json.loads(S('[1]'))`), "not in dialect: ClassDef (line 2)");
    asked(await probe(`import json\nv = json.loads(s)`, { setup: `class S(str):\n    pass\ns = S('[1]')` }),
        "not in dialect: the name s, which holds a value of the class S, which the dialect does not know (line 2)");
    asked(await probe(`import json\nv = json.loads(s)`, { setup: `class B(bytes):\n    pass\ns = B(b'[1]')` }),
        "not in dialect: the name s, which holds a value of the class B, which the dialect does not know (line 2)");
    asked(await probe(`import json\nv = json.loads(s)`, { setup: `class BA(bytearray):\n    pass\ns = BA(b'[1]')` }),
        "not in dialect: the name s, which holds a value of the class BA, which the dialect does not know (line 2)");
});

test("RED TEAM (json): loads refuses its hook keywords and agrees with plain on the rest", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const kw of ["parse_int=str", "parse_float=str", "parse_constant=str", "object_hook=dict", "object_pairs_hook=list", "cls=None"]) {
        const name = kw.split("=")[0];
        asked(await probe(`import json\nv = json.loads('[1]', ${kw})`), `not in dialect: json.loads() with ${name}= (line 2)`);
    }
    agrees(await probe(`import json\nv = json.loads(s='[1]')`, { plain: true }));
    agrees(await probe(`import json\nv = json.loads('NaN')`, { plain: true }));
    agrees(await probe(`import json\nv = json.loads('-Infinity')`, { plain: true }));
    for (const bad of ["v = json.loads(1)", "v = json.loads(None)", "v = json.loads([1])"]) {
        agrees(await probe(`import json\n${bad}`, { plain: true }));
    }
});

test("RED TEAM (json): loads bounds whole numbers at 4300 digits and agrees with plain on bad text and bad bytes", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import json\nv = len(str(json.loads('1' * 4300)))`), "4300");
    agrees(await probe(`import json\nv = json.loads('1' * 4301)`, { plain: true }));
    agrees(await probe(`import json\nv = json.loads('{')`, { plain: true }));
    agrees(await probe(`import json\nv = json.loads(b'\\xff\\xff')`, { plain: true }));
});

test("RED TEAM (json): loads charges a str by its characters and a bytes by its bytes", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const strEx = await exact(`import json\nv = json.loads('"aaaaaaaaaa"')`);
    exactRuns(strEx, "'aaaaaaaaaa'");
    const strE = await exact(`import json\nv = json.loads('"éééééééééé"')`);
    exactRuns(strE, "'éééééééééé'");
    assert.strictEqual(strE.used, strEx.used);
    const bAscii = await exact(`import json\nv = json.loads(b'"aaaaaaaaaa"')`);
    exactRuns(bAscii, "'aaaaaaaaaa'");
    const esc = "\\xc3\\xa9".repeat(10);
    const bE = await exact(`import json\nv = json.loads(b'"${esc}"')`);
    exactRuns(bE, "'éééééééééé'");
    // pin: a bytes literal is charged by its byte length before decoding (22 bytes against 10 characters).
    assert.strictEqual(bE.used, 116);
    assert.strictEqual(bAscii.used, 86);
    assert.strictEqual(strE.used, 71);
    assert.ok(bE.used > strE.used);
});

// --- J4: json.dumps options and subclasses ---

test("RED TEAM (json): dumps admits the listed keywords together and agrees with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import json\nv = json.dumps({'b': 1, 'a': [1, 2, 2.5, None, True]}, indent=2, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=True, skipkeys=True)`, { plain: true }));
    for (const kw of ["cls=None", "default=str", "check_circular=False"]) {
        const name = kw.split("=")[0];
        asked(await probe(`import json\nv = json.dumps([1], ${kw})`), `not in dialect: json.dumps() with ${name}= (line 2)`);
    }
});

test("RED TEAM (json): dumps bounds indent at 16 whole numbers or a text of 16 characters, not bools or floats", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import json\nv = json.dumps([1, 2], indent=16)`, { plain: true }));
    agrees(await probe(`import json\nv = json.dumps([1, 2], indent=' ' * 16)`, { plain: true }));
    const why = "not in dialect: json.dumps() with an indent= that is not a whole number up to 16 or a text up to 16 characters (line 2)";
    for (const ind of ["17", "' ' * 17", "True", "False", "1.0"]) asked(await probe(`import json\nv = json.dumps([1, 2], indent=${ind})`), why);
    for (const ind of ["-1", "0", "None"]) agrees(await probe(`import json\nv = json.dumps([1, 2], indent=${ind})`, { plain: true }));
});

test("RED TEAM (json): dumps refuses separators that are not two texts and flags that are not bools", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import json\nv = json.dumps([1], separators=[',', ':'])`, { plain: true }));
    agrees(await probe(`import json\nv = json.dumps([1], separators=None)`, { plain: true }));
    for (const sep of ["(',', 1)", "' ,'", "(',', ':', '')"]) {
        asked(await probe(`import json\nv = json.dumps([1], separators=${sep})`), "not in dialect: json.dumps() with separators= that are not two texts (line 2)");
    }
    for (const flag of ["sort_keys", "ensure_ascii", "allow_nan", "skipkeys"]) {
        asked(await probe(`import json\nv = json.dumps([1], ${flag}=1)`), `not in dialect: json.dumps() with a ${flag}= that is not True or False (line 2)`);
    }
    agrees(await probe(`import json\nv = json.dumps([1], indent=None, separators=None)`, { plain: true }));
});

test("RED TEAM (json): dumps takes no str subclass for indent or separators and no foreign class as a value", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import json\nclass S(str):\n    pass\nv = json.dumps([1], indent=S(' '))`), "not in dialect: ClassDef (line 2)");
    const cls = `class S(str):\n    pass\n`;
    asked(await probe(`import json\nv = json.dumps([1], indent=sp)`, { setup: `${cls}sp = S(' ')` }),
        "not in dialect: the name sp, which holds a value of the class S, which the dialect does not know (line 2)");
    asked(await probe(`import json\nv = json.dumps([1], separators=(sc, ': '))`, { setup: `${cls}sc = S(',')` }),
        "not in dialect: the name sc, which holds a value of the class S, which the dialect does not know (line 2)");
    const own = `class O:\n    pass\no = O()`;
    asked(await probe(`import json\nv = json.dumps(o)`, { setup: own }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 2)");
    asked(await probe(`import json\nv = json.dumps({'a': o})`, { setup: own }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 2)");
});

test("RED TEAM (json): dumps agrees with plain on its errors, skipkeys and the 4300-digit bound", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import json\nv = json.dumps({1, 2})`, { plain: true }));
    agrees(await probe(`import json\nv = json.dumps({1: 'a', 'b': 2}, sort_keys=True)`, { plain: true }));
    agrees(await probe(`import json\na = []\na.append(a)\nv = json.dumps(a)`, { plain: true }));
    agrees(await probe(`import json\nv = json.dumps({1: 2, 'a': 3}, skipkeys=True)`, { plain: true }));
    agrees(await probe(`import json\nv = json.dumps(float('nan'), allow_nan=False)`, { plain: true }));
    agrees(await probe(`import json\nv = len(json.dumps(10 ** 4300))`, { plain: true }));
    agrees(await probe(`import json\nv = json.dumps(10 ** 4301)`, { plain: true }));
});

test("RED TEAM (json): dumps charges ensure_ascii escapes more than raw text over the same string", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const tSrc = `import json\nv = json.dumps("é" * 1000)`;
    const fSrc = `import json\nv = json.dumps("é" * 1000, ensure_ascii=False)`;
    const wantT = ran(await probe(tSrc));
    const wantF = ran(await probe(fSrc));
    assert.notStrictEqual(wantT, wantF);
    const tEx = await exact(tSrc);
    exactRuns(tEx, wantT);
    const fEx = await exact(fSrc);
    exactRuns(fEx, wantF);
    // pin: the escaped text costs more steps than the raw text for the same string.
    assert.ok(tEx.used > fEx.used, `ensure_ascii=True ${tEx.used} vs False ${fEx.used}`);
});

// --- J5: the step charge of dumps and its depth bound ---

test("RED TEAM (json): dumps of a doubling list is charged exactly its measured steps", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ex = await exact(`import json\na = [1]\nfor i in range(10):\n    a = [a, a]\nv = len(json.dumps(a))`, { high: 2000000 });
    assert.strictEqual(ex.used, 1023531);
    exactRuns(ex, "7164");
});

test("RED TEAM (json): dumps of a 16-deep list is charged exactly, and indent costs more at the same budget", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const src = (ind) => `import json\na = [1]\nfor i in range(16):\n    a = [a, a]\nv = len(json.dumps(a${ind}))`;
    const plainBig = await budget(src(""), 70000000);
    assert.strictEqual(plainBig.ask, "");
    assert.strictEqual(plainBig.v, "458748");
    assert.strictEqual(plainBig.steps, 65535537);
    const indBig = await budget(src(", indent=1"), 70000000);
    assert.strictEqual(indBig.ask, "");
    assert.strictEqual(indBig.v, "5767166");
    assert.strictEqual(indBig.steps, 66155950);
    const atPlain = await budget(src(""), plainBig.steps);
    assert.strictEqual(atPlain.ask, "");
    assert.strictEqual(atPlain.v, "458748");
    const shortPlain = await budget(src(""), plainBig.steps - 1);
    assert.strictEqual(shortPlain.ask, `not in dialect: the step budget (${plainBig.steps - 1}) ran out`);
    const indAtPlain = await budget(src(", indent=1"), plainBig.steps);
    assert.strictEqual(indAtPlain.ask, `not in dialect: the step budget (${plainBig.steps}) ran out`);
});

test("RED TEAM (json): dumps of a 20-deep doubling list runs out of a 400M step budget", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const src = `import json\na = [1]\nfor i in range(20):\n    a = [a, a]\nv = len(json.dumps(a))`;
    const r = await budget(src, 400000000);
    assert.strictEqual(r.ask, "not in dialect: the step budget (400000000) ran out");
});

test("RED TEAM (json): dumps nests to 1000 containers and raises RecursionError at 1001", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import json\na = [1]\nfor i in range(999):\n    a = [a]\nv = len(json.dumps(a))`), "2001");
    raised(await probe(`import json\na = [1]\nfor i in range(1000):\n    a = [a]\nv = len(json.dumps(a))`), RECURSION);
    ran(await probe(`import json\na = {'k': 1}\nfor i in range(999):\n    a = {'k': a}\nv = len(json.dumps(a))`), "7001");
    raised(await probe(`import json\na = {'k': 1}\nfor i in range(1000):\n    a = {'k': a}\nv = len(json.dumps(a))`), RECURSION);
});

// --- J6: the doc's depth sentences and every left-out public name ---

test("RED TEAM (json): the sandbox doc states the four depth sentences", async (t) => {
    if (skip) return t.skip(skip);
    const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/dev/python-sandbox.md"), "utf8").replace(/\s+/g, " ");
    for (const line of [
        `The words "maximum recursion depth exceeded" are ours, since 3.14 says "Stack overflow".`,
        "Stock Pyodide 314.0.3 ends at the same depths, tried in Node at 2,000, 4,000 and 7,000 levels; neither raises `RecursionError`.",
        "An approved cell that parses a deeply nested JSON text ends the interpreter, as stock Pyodide does.",
        "Native CPython 3.14 (so Jupyter) is fine with `repr` and `==` at 10,000 levels and raises `RecursionError` at 100,000.",
    ]) assert.ok(doc.includes(line), `missing from the doc: ${line}`);
});

test("RED TEAM (json): every left-out public name of collections, json and re is listed with its reason and asks", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const counts = Object.fromEntries(Object.entries(STDLIB_LEFT_OUT).map(([m, names]) => [m, Object.keys(names).length]));
    assert.strictEqual(counts.collections, 7);
    assert.strictEqual(counts.json, 10);
    assert.strictEqual(counts.re, 20);
    assert.strictEqual(counts.math, 0);
    let total = 0;
    for (const [mod, names] of Object.entries(STDLIB_LEFT_OUT)) {
        for (const [name, reason] of Object.entries(names)) {
            total++;
            assert.strictEqual(typeof reason, "string", `${mod}.${name} reason`);
            assert.ok(reason.length > 0, `${mod}.${name} has no reason`);
            asked(await probe(`import ${mod}\nv = ${mod}.${name}`), `not in dialect: attribute '${name}' of module (line 2)`);
        }
    }
    assert.strictEqual(total, 37);
});
