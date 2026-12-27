// Where a Python name may have been defined (src/sidebar/code/py-definitions.ts): the sites, "sure" or "may" each, and
// whether the list is complete, over a run's cells and their `names` records. In a source below, `§` marks the name asked
// about.
import { test } from "node:test";
import assert from "node:assert/strict";

const { definitionResolver, DEFINITION_LIMITS } = await import("../src/sidebar/code/py-definitions.ts");

/** A recorded cell: `rec(source, { set: ["x"] })`; `ns` and `order` default to one namespace in list order. */
const rec = (source, names = {}) => ({ source, names: { ns: "a", set: [], gone: [], ...names } });
const bare = (source) => ({ source });

const lineColumn = (source, offset) => {
    const lines = source.slice(0, offset).split(/\r\n|\r|\n/);
    return { line: lines.length, column: lines.at(-1).length };
};

/** Resolves the `§` in the cells and answers `[["sure"|"may", "cell:line:column"], …]` with the flag. */
const ask = (...cells) => {
    let at;
    const clean = cells.map((c, i) => {
        const offset = c.source.indexOf("§");
        const source = c.source.replace("§", "");
        if (offset >= 0) at = { cell: i, ...lineColumn(source, offset) };
        return { source, names: c.names && { order: i, ...c.names } };
    });
    assert.ok(at, "no § in the cells");
    const answer = definitionResolver(clean)(at);
    return answer && {
        sites: answer.sites.map((s) => [s.certainty, `${s.cell}:${s.line}:${s.column}`]),
        incomplete: answer.incomplete,
    };
};
const only = (...sites) => ({ sites, incomplete: false });
const partly = (...sites) => ({ sites, incomplete: true });
const sure = (at) => ["sure", at];
const may = (at) => ["may", at];
/** One recorded cell on its own. */
const one = (source, names) => ask(rec(source, names));

// --- the same cell ---

test("one earlier top-level site that ran is sure", () => {
    assert.deepEqual(one("x = 1\nprint(§x)"), only(sure("0:1:0")));
});

test("a later unconditional site shadows an earlier one, and a site after the read is not one", () => {
    assert.deepEqual(one("x = 1\nx = 2\nprint(§x)\nx = 3"), only(sure("0:2:0")));
});

test("a conditional site is listed beside the earlier one, the latest first, both may", () => {
    assert.deepEqual(one("x = 1\nif c:\n    x = 2\n§x"), only(may("0:3:4"), may("0:1:0")));
});

test("a read in the same block as the binding is sure of it", () => {
    assert.deepEqual(one("if c:\n    x = 2\n    §x"), only(sure("0:2:4")));
    assert.deepEqual(one("try:\n    x = 2\n    §x\nexcept E:\n    pass"), only(sure("0:2:4")));
});

test("an assignment's own value does not see its target, a later target does", () => {
    assert.deepEqual(one("x = 1\nx = §x + 1"), only(sure("0:1:0")));
    assert.deepEqual(one("a = d[§a] = 1"), only(sure("0:1:0")));
});

test("a plain assignment's name, an attribute, a keyword and a keyword argument are not reads", () => {
    assert.equal(one("§x = 1"), null);
    assert.equal(one("o.§x = 1"), null);
    assert.equal(one("§for x in y: pass"), null);
    assert.equal(one("f(§key=1)"), null);
    assert.equal(one("x = 1\ny = 2 §"), null);
    assert.equal(one("@a.§b(c)\ndef f(): pass"), null);
});

test("a position past the cell or past the line has no name", () => {
    const resolve = definitionResolver([bare("x = 1\nx")]);
    assert.equal(resolve({ cell: 3, line: 1, column: 0 }), null);
    assert.equal(resolve({ cell: 0, line: 9, column: 0 }), null);
    assert.equal(resolve({ cell: 0, line: 1, column: 6 }), null);
    assert.equal(resolve({ cell: 0, line: 2, column: -1 }), null);
});

test("a loop's later binding may reach an earlier read on the next pass", () => {
    assert.deepEqual(one("x = 0\nfor i in r:\n    §x\n    x = i"), only(may("0:4:4"), may("0:1:0")));
    assert.deepEqual(one("x = 0\nwhile §x < 3:\n    x = 4"), only(may("0:3:4"), may("0:1:0")));
});

test("a del ends the earlier sites, and one that may not have run leaves them may", () => {
    assert.deepEqual(one("x = 1\ndel x\n§x"), only());
    assert.deepEqual(one("x = 1\nif c:\n    del x\n§x"), only(may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("if c:\n    del x\n§x")), partly(may("0:1:0")));
});

test("a del through global by a function already defined leaves the name in doubt", () => {
    assert.deepEqual(one("x = 1\ndef f():\n    global x\n    del x\nf()\n§x"), partly(may("0:1:0")));
});

test("a decorator's arguments are read", () => {
    assert.deepEqual(one("x = 1\n@a.b(§x)\ndef f(): pass"), only(sure("0:1:0")));
});

// --- binding statements ---

test("imports and aliases bind the name they leave in the namespace", () => {
    assert.deepEqual(one("import os\n§os"), only(sure("0:1:7")));
    assert.deepEqual(one("import a.b\n§a"), only(sure("0:1:7")));
    assert.deepEqual(one("import a.b as c, d\n§c"), only(sure("0:1:14")));
    assert.deepEqual(one("import a.b as c, d\n§d"), only(sure("0:1:17")));
    assert.deepEqual(one("from .m import x as y, z\n§y"), only(sure("0:1:20")));
    assert.deepEqual(one("from q import (p)\n§p"), only(sure("0:1:15")));
    assert.deepEqual(one("import a.b as c\n§a"), only());
    assert.deepEqual(one("from m import x as y\n§x"), only());
});

test("tuple, star, chained, annotated and augmented targets", () => {
    assert.deepEqual(one("a, *b = c\n§b"), only(sure("0:1:4")));
    assert.deepEqual(one("(e, [f, g]) = h\n§g"), only(sure("0:1:8")));
    assert.deepEqual(one("a = b = 1\n§b"), only(sure("0:1:4")));
    assert.deepEqual(one("x: int = 1\n§x"), only(sure("0:1:0")));
    assert.deepEqual(one("x: int\n§x"), only());
    assert.deepEqual(one("x = 1\nx += 2\n§x"), only(sure("0:2:0")));
    assert.deepEqual(one("x = 1\n§x += 2"), only(sure("0:1:0")));
    assert.deepEqual(one("o = 1\no.p = 2\n§o"), only(sure("0:1:0")));
    assert.deepEqual(one("type T = int\n§T"), only(sure("0:1:5")));
});

test("def and class bind their names", () => {
    assert.deepEqual(one("def f(): pass\n§f()"), only(sure("0:1:4")));
    assert.deepEqual(one("@d\nclass C: pass\n§C"), only(sure("0:2:6")));
});

test("a walrus binds, and one behind a short circuit may not have run", () => {
    assert.deepEqual(one("if (n := f()):\n    pass\n§n"), only(sure("0:1:4")));
    assert.deepEqual(one("a and (n := 1)\n§n"), only(may("0:1:7")));
    assert.deepEqual(one("(n := 1) if c else 0\n§n"), only(may("0:1:1")));
    assert.deepEqual(one("if a:\n    pass\nelif (n := 1):\n    pass\n§n"), only(may("0:3:6")));
});

// --- the order Python runs a statement in, where a walrus is read in it ---

test("a walrus run before text written ahead of it is seen there", () => {
    assert.deepEqual(one("y = 1\nf(§y) if (y := 2) else 0"), only(sure("0:2:9")));
    assert.deepEqual(one("y = 1\nd[§y] = (y := 2)"), only(sure("0:2:8")));
    assert.deepEqual(one("y = 1\nf(y) if c else §y\n(y := 2) if c else 0"), only(sure("0:1:0")));
});

test("a conditional inside another's test: the inner walrus runs before both bodies", () => {
    assert.deepEqual(one("y = 1\nf(§y) if (g(y) if (y := 2) else 0) else 0"), only(sure("0:2:18")));
    assert.deepEqual(one("y = 1\nf(y) if (g(§y) if (y := 2) else 0) else 0"), only(sure("0:2:18")));
    assert.deepEqual(one("y = 1\nd[§y] = f(0) if (y := 2) else 0"), only(sure("0:2:16")));
    assert.deepEqual(one("y = 1\nf(§y) if (g(0) if (0 if (y := 2) else 1) else 1) else 0"), only(sure("0:2:24")));
    assert.deepEqual(one("y = 1\nf(§y) if (0 if c else (y := 2)) else 1"), only(may("0:2:22"), may("0:1:0")));
});

test("an assignment runs its value, then its targets left to right", () => {
    assert.deepEqual(one("y = 1\nd[§y] = (y := 2)"), only(sure("0:2:8")));
    assert.deepEqual(one("y = 1\nd[(y := 2)] = §y"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nd[§y] = d[(y := 2)] = 0"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nd[(y := 2)] = d[§y] = 0"), only(sure("0:2:3")));
    assert.deepEqual(one("y = 1\nd[(y := 2)]: int = §y"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nv: (y := 2) = §y"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nd[§y] += (y := 2)"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nd[(y := 2)] += §y"), only(sure("0:2:3")));
    assert.deepEqual(one("y = 1\nfor d[§y] in [(y := 2)]:\n    pass"), only(sure("0:2:14")));
    assert.deepEqual(one("y = 1\nfor d[(y := 2)] in [§y]:\n    pass"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\ndel d[§y], d[(y := 2)]"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\ndel d[(y := 2)], d[§y]"), only(sure("0:2:7")));
});

test("a comprehension runs its clauses before its element", () => {
    assert.deepEqual(one("y = 1\n[§y for i in r if (y := 2)]"), only(sure("0:2:18")));
    assert.deepEqual(one("y = 1\n{§y: 0 for i in r if (y := 2)}"), only(sure("0:2:21")));
    assert.deepEqual(one("y = 1\n[(y := 2) for i in r if §y]"), only(may("0:2:2"), may("0:1:0")));
    assert.deepEqual(one("y = 1\n[(y := 2) if c else 0 for i in r]\n§y"), only(may("0:2:2"), may("0:1:0")));
    assert.deepEqual(one("y = 1\n[((y := 2) if c else 0, §y) for i in r]"), only(may("0:2:3"), may("0:1:0")));
    assert.deepEqual(one("y = 1\n[([(y := 2) for j in ()], §y) for i in r]"), only(may("0:2:4"), may("0:1:0")));
});

test("a def runs its decorators, then every default, then every annotation", () => {
    assert.deepEqual(one("y = 1\n@dec(§y)\ndef f(a=(y := 2)):\n    pass"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\n@dec((y := 2))\ndef f(a=§y):\n    pass"), only(sure("0:2:6")));
    assert.deepEqual(one("y = 1\ndef f(a: §y = (y := 2)):\n    pass"), only(sure("0:2:14")));
    assert.deepEqual(one("y = 1\ndef f(a: (y := 2) = §y):\n    pass"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\ndef f(a: §y, b=(y := 2)):\n    pass"), only(sure("0:2:15")));
    assert.deepEqual(one("y = 1\ndef f(a=0) -> (y := 2):\n    pass\n§y"), only(sure("0:2:15")));
    assert.deepEqual(one("y = 1\nlambda a=(y := 2), b=§y: 0"), only(sure("0:2:10")));
});

test("a call runs every positional and * argument before any keyword one", () => {
    assert.deepEqual(one("y = 1\nf(k=§y, *[(y := 2)])"), only(sure("0:2:10")));
    assert.deepEqual(one("y = 1\nf(k=(y := 2), *[§y])"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nf(**{'a': §y}, b=(y := 2))"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nclass C(k=§y, *[(y := 2)][:0]):\n    pass"), only(sure("0:2:16")));
});

test("text order where Python keeps it: comparisons, dicts, f-strings", () => {
    assert.deepEqual(one("y = 1\n§y < (y := 2)"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\n0 < (y := 2) < §y"), only(may("0:2:5"), may("0:1:0")));
    assert.deepEqual(one("y = 1\n{§y: (y := 2)}"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\n{(y := 2): §y}"), only(sure("0:2:2")));
    assert.deepEqual(one("y = 1\nf'{(y := 2)}{§y}'"), only(sure("0:2:4")));
    assert.deepEqual(one("y = 1\nf'{§y}{(y := 2)}'"), only(sure("0:1:0")));
    assert.deepEqual(one("y = 1\nf'{§y:{(y := 2)}}'"), only(sure("0:1:0")));
});

test("a walrus in a loop is seen by an earlier read on the next pass", () => {
    assert.deepEqual(one("y = 1\nfor i in r:\n    f(§y)\n    [(y := 2) for j in r]"), only(may("0:4:6"), may("0:1:0")));
});

test("an augmented assignment binds after its value has run", () => {
    assert.deepEqual(one("y = 1\ny += (y := 2)\n§y"), only(sure("0:2:0")));
});

// --- loops, contexts and handlers ---

test("a for target is sure in the body and may after the loop", () => {
    assert.deepEqual(one("for i, (j) in k:\n    §j"), only(sure("0:1:8")));
    assert.deepEqual(one("for i in k:\n    pass\n§i"), only(may("0:1:4")));
    assert.deepEqual(one("x = 1\nfor x in §x:\n    pass"), only(sure("0:1:0")));
});

test("a with target is sure when reached, and its body may be cut short by the context manager", () => {
    assert.deepEqual(one("with open(a) as f, g() as h:\n    pass\n§f"), only(sure("0:1:16")));
    assert.deepEqual(one("with s:\n    x = 1\n§x"), only(may("0:2:4")));
    assert.deepEqual(one("with a as f, g() as h:\n    pass\n§h"), only(may("0:1:20")));
});

test("an except name lives in its handler only", () => {
    assert.deepEqual(one("try:\n    pass\nexcept E as e:\n    §e"), only(sure("0:3:12")));
    assert.deepEqual(one("try:\n    pass\nexcept E as e:\n    pass\n§e"), only());
    assert.deepEqual(ask(rec("try:\n    pass\nexcept E as e:\n    pass"), rec("§e")), only());
});

test("try, else and finally", () => {
    assert.deepEqual(one("try:\n    x = 1\nexcept E:\n    x = 2\n§x"), only(may("0:4:4"), may("0:2:4")));
    assert.deepEqual(one("try:\n    pass\nfinally:\n    x = 1\n§x"), only(sure("0:4:4")));
});

test("match captures may have bound, and are sure inside their case", () => {
    const src = "match v:\n    case [a, *r] if a:\n        pass\n    case {'k': w, **rest}:\n        pass\n    case P(x=px) as pt:\n        pass\n";
    assert.deepEqual(one(src + "§r"), only(may("0:2:14")));
    assert.deepEqual(one(src + "§rest"), only(may("0:4:20")));
    assert.deepEqual(one(src + "§px"), only(may("0:6:13")));
    assert.deepEqual(one(src + "§pt"), only(may("0:6:20")));
    assert.deepEqual(one("match v:\n    case [a] if §a:\n        pass"), only(sure("0:2:10")));
    assert.deepEqual(one("match v:\n    case _:\n        §_"), partly());
});

// --- functions, classes and comprehensions ---

test("a function's parameters and locals never lead to another cell", () => {
    const before = rec("a = 1\nb = 2\nk = 3", { set: ["a", "b", "k"] });
    assert.deepEqual(ask(before, rec("def f(a, /, b: int = 0, *c, d=1, **k):\n    return §b")), only(sure("1:1:12")));
    assert.deepEqual(ask(before, rec("def f(*c, **k):\n    return §k")), only(sure("1:1:12")));
    assert.deepEqual(ask(before, rec("def f():\n    a = 2\n    return §a")), only(sure("1:2:4")));
    assert.deepEqual(ask(before, rec("def f():\n    §a\n    a = 2")), only());
    assert.deepEqual(ask(before, rec("def f():\n    §a\n    a: int")), only());
    assert.deepEqual(ask(before, rec("g = lambda a: §a")), only(sure("1:1:11")));
});

test("a default and an annotation are read outside the function", () => {
    assert.deepEqual(one("a = 1\ndef f(a=§a): pass"), only(sure("0:1:0")));
    assert.deepEqual(one("T = 1\ndef f(x: §T): pass"), only(sure("0:1:0")));
});

test("a global read in a body is sure only when one site precedes the def and nothing later changes it", () => {
    assert.deepEqual(one("x = 1\ndef f():\n    return §x"), only(sure("0:1:0")));
    assert.deepEqual(one("x = 1\ndef f():\n    return §x\nx = 2"), only(may("0:4:0"), may("0:1:0")));
    assert.deepEqual(one("def f():\n    return §g\ndef g(): pass"), only(may("0:3:4")));
    assert.deepEqual(one("def f():\n    return §f"), only(sure("0:1:4")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("def f():\n    return §x")), only(sure("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("def f():\n    return §x"), rec("x = 2", { set: ["x"] })),
        partly(may("0:1:0")));
});

test("a closure reads the enclosing function's name", () => {
    assert.deepEqual(one("def o():\n    y = 1\n    def i():\n        return §y"), only(sure("0:2:4")));
    assert.deepEqual(one("def o():\n    def i():\n        return §y\n    y = 1\n    y = 2"), only(may("0:5:4"), may("0:4:4")));
});

test("global and nonlocal writes are possible sites of the name they name", () => {
    assert.deepEqual(one("x = 1\ndef f():\n    global x\n    x = 2\nf()\n§x"), only(may("0:4:4"), may("0:1:0")));
    assert.deepEqual(one("def o():\n    y = 1\n    def i():\n        nonlocal y\n        y = 2\n    i()\n    §y"),
        only(may("0:5:8"), may("0:2:4")));
});

test("a global writer in an earlier cell leaves a later jump incomplete", () => {
    const helper = rec("def f():\n    global x\n    x = 2", { set: ["f"] });
    assert.deepEqual(ask(helper, rec("x = 1\nf()", { set: ["x"] }), rec("§x")), partly(may("1:1:0")));
    assert.deepEqual(ask(helper, rec("x = 1\nf()\n§x")), partly(may("1:1:0")));
    assert.deepEqual(ask(bare("def f():\n    global x\n    x = 2"), rec("x = 1\nf()", { set: ["x"] }), rec("§x")), partly(may("1:1:0")));
});

test("an earlier cell that can write names no syntax shows leaves every later jump incomplete", () => {
    for (const body of ["globals()['x'] = 2", "exec('x = 2', globals())"]) {
        const source = `def h():\n    ${body}`;
        assert.deepEqual(ask(rec(source, { set: ["h"] }), rec("x = 1\nh()", { set: ["x"] }), rec("§x")), partly(may("1:1:0")), body);
        assert.deepEqual(ask(bare(source), rec("x = 1\nh()", { set: ["x"] }), rec("§x")), partly(may("1:1:0")), body);
        assert.deepEqual(ask(rec(source, { set: ["h"] }), rec("x = 1\nh()\n§x")), partly(may("1:1:0")), body);
    }
    // A star import writes when it runs and never again.
    assert.deepEqual(ask(rec("from m import *", { others: 3 }), rec("x = 1", { set: ["x"] }), rec("§x")), only(sure("1:1:0")));
});

test("an earlier cell that cannot be read may hold such a writer, unless its record says it changed nothing", () => {
    const next = [rec("x = 1", { set: ["x"] }), rec("§x")];
    assert.deepEqual(ask(rec("def f(:", { set: ["f"] }), ...next), partly(may("1:1:0")));
    assert.deepEqual(ask(bare("def f(:"), ...next), partly(may("1:1:0")));
    assert.deepEqual(ask(rec("def f(:"), ...next), only(sure("1:1:0")));
});

test("a dynamic write is known as an attribute, in an import and by a word in a string too", () => {
    for (const line of ["builtins.exec('x=2')", "f.__globals__['x'] = 2", "sys._getframe().f_globals['x'] = 2", "from builtins import exec as run",
        "getattr(f, '__globals__')['x'] = 2", "getattr(b, f'exec')('x=2')", "getattr(b, 'a' 'exec')"]) {
        assert.deepEqual(one(`x = 1\n${line}\n§x`), partly(may("0:1:0")), line);
    }
    // A whole word only, and not in a comment.
    assert.deepEqual(one("x = 1\nprint('executed, evaluated') # exec\n§x"), only(sure("0:1:0")));
});

test("a name the setup binds again before every cell is never sure of an earlier cell's site", () => {
    for (const name of ["np", "pd", "Image", "img", "img_np", "H", "W", "ml", "INJECTED_IMAGE_B64"]) {
        const set = rec(`${name} = 3`, { set: [name] });
        assert.deepEqual(ask(set, rec(`§${name}`)), partly(may("0:1:0")), name);
        // Its own cell set it after the setup.
        assert.deepEqual(one(`${name} = 3\n§${name}`), only(sure("0:1:0")), name);
        // A body can run in a later cell, after the setup.
        assert.deepEqual(ask(rec(`${name} = 3\ndef f():\n    return §${name}`), rec("f()")), partly(may("0:1:0")), name);
    }
});

test("a name no record holds is unknown to every record", () => {
    assert.deepEqual(ask(rec("exec('_y = 1')"), rec("§_y")), partly());
    assert.deepEqual(ask(rec("exec('result = 1')"), rec("§result")), partly());
    assert.deepEqual(ask(rec("1"), rec("§_y")), partly());
    assert.deepEqual(ask(rec("1"), rec("§result")), partly());
    assert.deepEqual(one("_y = 1\n§_y"), only(sure("0:1:0")));
    assert.deepEqual(ask(rec("_y = 1\ndef f():\n    return §_y"), rec("1")), partly(may("0:1:0")));
});

test("every alternative of an or-pattern may have bound the name", () => {
    assert.deepEqual(one("def f(v):\n    match v:\n        case [a] | (a, 1): return §a"), only(may("0:3:20"), may("0:3:14")));
});

test("a cell with the reader's own order cannot be placed before or after it", () => {
    assert.equal(ask(rec("x = 1", { set: ["x"], order: 5 }), rec("§x", { order: 5 })).incomplete, true);
});

test("a class body reads its own names first, and its methods do not see them", () => {
    assert.deepEqual(one("x = 0\nclass C:\n    x = 1\n    y = §x"), only(sure("0:3:4")));
    assert.deepEqual(one("x = 0\nclass C:\n    y = §x\n    x = 1"), only(sure("0:1:0")));
    assert.deepEqual(one("x = 0\nclass C:\n    x = 1\n    def m(self):\n        return §x"), only(sure("0:1:0")));
    assert.deepEqual(one("x = 0\nclass C:\n    if c:\n        x = 1\n    §x"), only(may("0:4:8"), may("0:1:0")));
});

test("a type parameter is the site wherever its function, class or alias names it", () => {
    assert.deepEqual(one("T = 1\ndef f[T](a: §T): pass"), only(sure("0:2:6")));
    assert.deepEqual(one("def f[T](a):\n    return §T"), only(sure("0:1:6")));
    assert.deepEqual(one("class C[T](B[§T]): pass"), only(sure("0:1:8")));
    assert.deepEqual(one("type A[U] = list[§U]"), only(sure("0:1:7")));
});

test("a comprehension's names are its own", () => {
    assert.deepEqual(one("i = 0\n[§i for i in xs]"), only(sure("0:2:7")));
    assert.deepEqual(one("i = 0\n{§i: 1 for i in xs}"), only(sure("0:2:10")));
    assert.deepEqual(one("i = 0\nsum(§i for i in xs)"), only(sure("0:2:10")));
    assert.deepEqual(one("i = 0\n[i for i in xs]\n§i"), only(sure("0:1:0")));
    assert.deepEqual(one("x = 0\n[x for x in §x]"), only(sure("0:1:0")));
    assert.deepEqual(one("t = 0\n[y for y in r if y > §t]"), only(sure("0:1:0")));
});

test("a walrus in a comprehension binds outside it, and may not have run", () => {
    assert.deepEqual(one("[(y := i) for i in xs]\n§y"), only(may("0:1:2")));
});

// --- earlier cells and their records ---

test("the nearest earlier cell that set the name ends the walk", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("x = 2", { set: ["x"] }), rec("§x")), only(sure("1:1:0")));
});

test("two sites in the cell that set it are both may: the cell may have raised between them", () => {
    assert.deepEqual(ask(rec("x = 1\nboom()\nx = 2", { set: ["x"] }), rec("§x")), only(may("0:3:0"), may("0:1:0")));
});

test("a conditional site in an earlier cell is may, though the cell set the name", () => {
    assert.deepEqual(ask(rec("if c:\n    x = 1", { set: ["x"] }), rec("§x")), only(may("0:2:4")));
});

test("a silent cell with a site is listed as may and the walk goes on", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("x = 1"), rec("§x")), only(may("1:1:0"), may("0:1:0")));
});

test("the walk goes by order, not by step, and order may have gaps", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"], order: 9 }), rec("x = 2", { set: ["x"], order: 2 }),
        rec("§x", { order: 40 })), only(sure("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"], order: 9 }), rec("§x", { order: 4 })), only());
});

test("two cells with one order cannot be placed, so the list is incomplete", () => {
    assert.equal(ask(rec("x = 1", { set: ["x"], order: 1 }), rec("x = 2", { set: ["x"], order: 1 }),
        rec("§x", { order: 2 })).incomplete, true);
});

test("a cell in another namespace is never linked", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"], ns: "b" }), rec("§x")), only());
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("x = 2", { set: ["x"], ns: "b" }), rec("§x")), only(sure("0:1:0")));
});

test("a cell that removed the name ends the walk", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("del x", { gone: ["x"] }), rec("§x")), only());
});

test("a set cell with no site in its source ends the walk, incomplete", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("globals()['x'] = 2", { set: ["x"] }), rec("§x")), partly());
    assert.deepEqual(ask(rec("from m import *", { set: ["x"] }), rec("§x")), partly());
});

test("a cell that writes names no syntax shows makes its sites may", () => {
    assert.deepEqual(ask(rec("x = 1\nglobals()['x'] = 2", { set: ["x"] }), rec("§x")), partly(may("0:1:0")));
    assert.deepEqual(one("x = 1\nexec(code)\n§x"), partly(may("0:1:0")));
    assert.deepEqual(one("x = 1\nfrom m import *\n§x"), partly(may("0:1:0")));
});

test("a record saying this cell changed the name, with no site for it, is incomplete", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("f()\n§x", { set: ["x"] })), partly(may("0:1:0")));
});

test("changes outside a cell's source leave the walk past it incomplete", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("f()", { others: 1 }), rec("§x")), partly(may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"], others: 1 }), rec("§x")), only(sure("0:1:0")));
});

test("a cut record on the walk is incomplete, whether or not it names the name", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("pass", { cut: 3 }), rec("§x")), partly(may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"], cut: 1 }), rec("§x")), partly(may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("§x", { cut: 1 })), partly(may("0:1:0")));
});

test("an unsure record never ends the walk", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("x = 2", { set: ["x"], unsure: true }), rec("§x")),
        partly(may("1:1:0"), may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("pass", { gone: ["x"], unsure: true }), rec("§x")),
        partly(may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1\n§x", { unsure: true })), partly(may("0:1:0")));
});

test("a name too long to be recorded is unknown to every record", () => {
    const long = "n".repeat(121);
    assert.deepEqual(ask(rec(`${long} = 1`), rec(`§${long}`)), partly(may("0:1:0")));
});

test("__proto__ and constructor are ordinary names", () => {
    // It starts with "_", so no record holds it.
    assert.deepEqual(ask(rec("__proto__ = 1"), rec("§__proto__")), partly(may("0:1:0")));
    assert.deepEqual(one("__proto__ = 1\n§__proto__"), only(sure("0:1:0")));
    assert.deepEqual(ask(rec("constructor = 1", { set: ["constructor"] }), rec("§constructor")), only(sure("0:1:0")));
    assert.deepEqual(one("§constructor"), only());
});

// --- missing records ---

test("a missing record on the walk is unknown: its sites are may and the list incomplete", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), bare("x = 2"), rec("§x")), partly(may("1:1:0"), may("0:1:0")));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), bare("pass"), rec("§x")), partly(may("0:1:0")));
    assert.deepEqual(ask(bare("x = 2"), rec("§x")), partly(may("0:1:0")));
});

test("a recordless cell before the one that set the name does not count", () => {
    assert.deepEqual(ask(bare("x = 0"), rec("x = 1", { set: ["x"] }), rec("§x")), only(sure("1:1:0")));
});

test("a recordless later step with a site may have run first", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("§x"), bare("x = 2")), partly(may("0:1:0")));
});

test("a cell with no record links to no recorded cell", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), bare("§x")), partly());
    assert.deepEqual(ask(bare("x = 1\n§x")), only(sure("0:1:0")));
});

test("a record of the wrong shape is a missing one", () => {
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), { source: "§x", names: { ns: "a", set: "x", gone: [] } }), partly());
});

// --- sources that cannot be read, and bounds ---

test("a source that does not parse gives no sites and says incomplete", () => {
    assert.deepEqual(one("x = 1\n§x\ny = ("), partly());
    assert.deepEqual(ask(rec("x = 1\ny = (", { set: ["x"] }), rec("§x")), partly());
    assert.deepEqual(ask(rec("x = 1", { set: ["x"] }), rec("y = ("), rec("§x")), partly(may("0:1:0")));
});

test("a valid statement the parser cannot read counts as one that does not parse", () => {
    assert.deepEqual(one("with g() as (a, b):\n    §a"), partly());
});

test("past the size, node and depth bounds there are no links", () => {
    assert.deepEqual(one(`x = 1\n§x\n#${"a".repeat(DEFINITION_LIMITS.cellChars)}`), partly());
    assert.deepEqual(one(`x = 1\n§x\n${"y;".repeat(DEFINITION_LIMITS.nodes / 2)}`), partly());
    assert.deepEqual(one(`x = 1\n§x\n${"(".repeat(5000)}1${")".repeat(5000)}`), partly());
});

test("past the total bound a further cell is not read", () => {
    const filler = `#${"a".repeat(DEFINITION_LIMITS.cellChars - 1)}`;
    const many = Array.from({ length: Math.ceil(DEFINITION_LIMITS.totalChars / DEFINITION_LIMITS.cellChars) + 1 },
        (_, i) => rec(filler, { order: i + 1 }));
    assert.deepEqual(ask(rec("x = 1", { set: ["x"], order: 0 }), ...many, rec("§x", { order: 1000 })), partly());
});

// --- positions ---

test("columns are UTF-16 units of the stored source, after non-ASCII text too", () => {
    assert.deepEqual(one("s = 'é😀'; x = 1\nprint('ü😀', §x)"), only(sure("0:1:11")));
    assert.deepEqual(one("变量 = 1; 𝑥 = 2\n§𝑥"), only(sure("0:1:8")));
});

test("names are compared as Python normalises them, against the record too", () => {
    assert.deepEqual(ask(rec("ﬁ = 1", { set: ["fi"] }), rec("§fi")), only(sure("0:1:0")));
});

test("lines end at \\n, \\r\\n or \\r", () => {
    assert.deepEqual(one("a = 0\r\nb = 0\rx = 1\n§x"), only(sure("0:3:0")));
});

test("a resolver answers many positions of one run", () => {
    const resolve = definitionResolver([rec("x = 1", { set: ["x"], order: 0 }), rec("x\ny = x", { order: 1 })]);
    const first = resolve({ cell: 1, line: 1, column: 0 });
    assert.equal(first.name, "x");
    assert.deepEqual(resolve({ cell: 1, line: 2, column: 4 }).sites, first.sites);
});
