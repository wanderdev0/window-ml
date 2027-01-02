// redteam-python-math.test.mjs — RED TEAM: what the math subset of the Python dialect accepts, refuses, bounds and charges.
//
// Rows M1-M4 probe the math names against plain Python (arguments, domain errors, bools, Decimal, numpy, Fraction and
// foreign subclasses), the exact step charge of the counting and summing calls, a generator expression handed to a
// consumer or bound elsewhere, the budget and argument kinds prod, fsum, sumprod and the range walk refuse, and the
// work the doc places outside the charge.

import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { boot, skip, space, run, probe, budget, exact, exactRuns, asked, ran, agrees } from "./redteam-python-stdlib-1a-harness.mjs";
import { STDLIB_MEMBERS } from "../src/python/python-dialect-stdlib.ts";

before(boot, { timeout: 240000 });

// --- M1: the math names, their arguments and their types ---

test("RED TEAM (math): every math name reads inside and agrees with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const names = Object.keys(STDLIB_MEMBERS.math);
    assert.ok(names.length > 40);
    const args = { atan2: "1, 2", copysign: "1, -2", fma: "2, 3, 4", fmod: "7, 3", isclose: "1, 1.1, rel_tol=0.2", ldexp: "1.5, 3", nextafter: "1, 2", pow: "2, 3", remainder: "7, 4",
        acosh: "1.5", dist: "[1, 2], (4, 6)", fsum: "[1.5, 2]", hypot: "3, 4", comb: "10, 3", perm: "10, 3", factorial: "20", isqrt: "10**40", gcd: "12, 18", lcm: "4, 6", prod: "[2, 4], start=2",
        sumprod: "[1, 2], [3, 4]" };
    const consts = ["e", "inf", "nan", "pi", "tau"];
    const read = names.map((n) => consts.includes(n) ? `repr(math.${n})` : `math.${n}(${args[n] ?? "0.5"})`);
    agrees(await probe(`import math\nv = [${read.join(", ")}]`, { plain: true }));
    asked(await probe(`import math\nv = math.__dict__`), "not in dialect: the attribute __dict__ (line 2)");
});

test("RED TEAM (math): domain errors and type errors agree with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const call of ["math.sqrt(-1)", "math.log(0)", "math.log(-1)", "math.factorial(-1)", "math.isqrt(-1)", "math.floor(math.nan)", "math.sqrt('a')", "math.sqrt(1j)", "math.sqrt(None)", "math.sqrt([1])", "math.sqrt(x=4)", "math.log(8, base=2)", "math.pow(x=2, y=3)", "math.atan2(y=1, x=2)", "math.comb(n=10, k=3)", "math.perm(n=10, k=3)", "math.hypot([3, 4])", "math.dist([1, 2], [1, 2, 3])"]) {
        agrees(await probe(`import math\nv = ${call}`, { plain: true }));
    }
});

test("RED TEAM (math): edge arguments, bools, Decimal and numpy agree with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const call of ["math.sqrt(float('nan'))", "math.sqrt(math.inf)", "math.log(math.inf)", "math.comb(3, 5)", "math.log(8, 2)", "math.isclose(1, 1.1, rel_tol=0.2, abs_tol=0.0)", "math.gcd(12)", "math.lcm(12)", "math.gcd(0, 0)", "math.hypot(3)", "math.hypot()", "math.fsum([])", "math.prod([])", "math.sumprod([], [])", "math.prod([2], start=3)", "math.hypot(*[3, 4])", "math.factorial(5000) % 1000007", "math.pow(2, 3)", "math.atan2(1, 2)", "math.ldexp(1.5, 3)", "math.fmod(7, 3)", "math.remainder(7, 4)", "math.nextafter(1, 2)", "math.sqrt(True)", "math.floor(True)", "math.log(True)", "math.factorial(True)", "math.isqrt(True)"]) {
        agrees(await probe(`import math\nv = ${call}`, { plain: true }));
    }
    const dec = `from decimal import Decimal as D\n`;
    for (const call of ["math.sqrt(D(2))", "math.floor(D(2.5))", "math.log(D(2))", "math.acos(D('0.5'))", "math.fsum([D(1), D('0.5')])", "math.prod([D(2), D(1)])", "math.atan2(D(1), D(2))", "math.isclose(D(1), D('1.0'))", "math.hypot(D(3), D(4))", "math.gcd(D(12), D(18))", "math.factorial(D(5))"]) {
        agrees(await probe(`import math\nv = ${call}`, { setup: dec, plain: true }));
    }
    for (const call of ["math.sqrt(np.float64(4))", "math.sqrt(np.int64(4))", "math.fsum(np.array([1.5, 2.0]))", "math.prod(np.array([[2, 3], [4, 2]]))", "math.sqrt(np.array([4, 9]))", "math.floor(np.float64(2.5))", "math.sqrt(np.bool_(True))"]) {
        agrees(await probe(`import math, numpy as np\nv = ${call}`, { plain: true }));
    }
});

test("RED TEAM (math): a Fraction held in an approved cell works as a number and its import asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const setup = `from fractions import Fraction\nx = Fraction(1, 2)`;
    for (const call of ["math.sqrt(x)", "math.floor(x)", "math.fsum([x, 1])", "math.gcd(x, 2)"]) {
        agrees(await probe(`import math\nv = ${call}`, { setup, plain: true }));
    }
    asked(await probe(`from fractions import Fraction\nv = 1`), "not in dialect: attribute 'Fraction' of module (line 1)");
    asked(await probe(`import fractions\nv = fractions.Fraction(1, 2)`), "not in dialect: attribute 'Fraction' of module (line 2)");
});

test("RED TEAM (math): a subclass of float, int or a numeric class of the cell asks and is not passed to math", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const sub = (decl) => `${decl}\nx = C(2)`;
    asked(await probe(`import math\nv = math.sqrt(x)`, { setup: sub(`class C(float):\n    pass`) }),
        "not in dialect: the name x, which holds a value of the class C, which the dialect does not know (line 2)");
    asked(await probe(`import math\nv = math.sqrt(x)`, { setup: sub(`class C(int):\n    pass`) }),
        "not in dialect: the name x, which holds a value of the class C, which the dialect does not know (line 2)");
    asked(await probe(`import math\nv = math.floor(x)`, { setup: sub(`class C(float):\n    pass`) }),
        "not in dialect: the name x, which holds a value of the class C, which the dialect does not know (line 2)");
    const obj = `class C:\n    def __float__(self):\n        return 2.0\nx = C()`;
    asked(await probe(`import math\nv = math.sqrt(x)`, { setup: obj }),
        "not in dialect: the name x, which holds a value of the class C, which the dialect does not know (line 2)");
});

// --- M2: the step charge of the counting calls ---

test("RED TEAM (math): the counting and summing calls are charged exactly their measured steps", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [src, want] of [
        ["import math\nv = math.gcd(12, 18)", "6"],
        ["import math\nv = math.isqrt(10 ** 40)", "100000000000000000000"],
        ["import math\nv = math.factorial(20)", "2432902008176640000"],
        ["import math\nv = math.prod([2, 3, 4])", "24"],
        ["import math\nv = math.fsum([1.5, 2, 3])", "6.5"],
        ["import math\nv = math.dist([1, 2], [4, 6])", "5.0"],
        ["import math\nv = math.hypot(3, 4)", "5.0"],
        ["import math\nv = math.lcm(4, 6)", "12"],
        ["import math\nv = math.sumprod([1, 2], [3, 4])", "11"],
        ["import math\nv = math.prod(i for i in range(1, 6))", "120"],
        ["import math\nv = math.fsum(i for i in [1.5, 2, 3])", "6.5"],
    ]) {
        const ex = await exact(src, { high: 1000000 });
        exactRuns(ex, want);
    }
});

test("RED TEAM (math): a large call runs out of the default inside budget instead of finishing", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const why = "not in dialect: the step budget (15000000) ran out (line 2)";
    for (const call of ["math.factorial(200000)", "math.comb(10 ** 6, 500000)", "math.perm(10 ** 6)", "math.isqrt(10 ** 2000000)", "math.prod(range(1, 100001))", "math.prod([10 ** 1000] * 1000)", "math.lcm(*range(1, 200000))"]) {
        asked(await probe(`import math\nv = ${call}`), why);
    }
});

// --- M3: generator expressions, argument kinds and budget ---

test("RED TEAM (math): a generator expression in consumer position works in every spelling and agrees with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        `import math\nv = math.prod(i for i in range(1, 6))`,
        `from math import prod\nv = prod(i for i in range(1, 6))`,
        `from math import prod as p\nv = p(i for i in range(1, 6))`,
        `import math as m\nv = m.prod(i for i in range(1, 6))`,
        `from math import fsum\nv = fsum(i for i in [1.5, 2, 3])`,
        `from math import fsum as fs\nv = fs(i for i in [1.5, 2, 3])`,
    ]) agrees(await probe(code, { plain: true }));
});

test("RED TEAM (math): a generator expression outside consumer position asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const why = "not in dialect: a generator expression outside consumer position (line 2)";
    for (const code of [
        `import math\nv = math.sumprod((i for i in range(3)), [1, 2, 3])`,
        `import math\ng = (i for i in range(3))\nv = math.prod(g)`,
        `import math\nv = math.prod((i for i in range(3)) for j in range(1))`,
        `import math\nv = math.dist((i for i in [1, 2]), [1, 2])`,
    ]) asked(await probe(code), why);
    asked(await probe(`import math\nv = math.hypot(*(i for i in [3, 4]))`), why);
});

test("RED TEAM (math): a generator bound in an earlier inside cell is taken only by the unaliased name and module form", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const seq = async (setup, call) => {
        const ns = await space();
        const s = await run(ns, setup, false);
        assert.strictEqual(s.ask, "");
        assert.strictEqual(s.err, "");
        return run(ns, call, true);
    };
    const gen = `(i for i in range(1, 6))`;
    ran(await seq(`import math`, `v = math.prod${gen}`), "120");
    ran(await seq(`from math import prod`, `v = prod${gen}`), "120");
    asked(await seq(`from math import prod as p`, `v = p${gen}`), "not in dialect: a generator expression outside consumer position (line 1)");
    asked(await seq(`import math as m`, `v = m.prod${gen}`), "not in dialect: a generator expression outside consumer position (line 1)");
    const ns = await space();
    ran(await run(ns, `import math`, true));
    ran(await run(ns, `v = math.prod(i for i in range(1, 6))`, true), "120");
});

test("RED TEAM (math): a cell's own function named prod or fsum is handed the list the dialect built", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`def prod(x):\n    return [type(x) is list, x]\nv = prod(i for i in range(1, 4))`), "[True, [1, 2, 3]]");
    ran(await probe(`def fsum(x):\n    return [type(x) is list, len(x)]\nv = fsum(i for i in range(3))`), "[True, 3]");
});

test("RED TEAM (math): prod, fsum and sumprod refuse non-numbers, iterators and foreign objects", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import math\nv = math.prod(['a'])`), "not in dialect: math.prod() of anything but numbers (line 2)");
    asked(await probe(`import math\nv = math.prod([2], start=[1])`), "not in dialect: math.prod() from anything but a number (line 2)");
    asked(await probe(`import math\nv = math.sumprod(['a'], [1])`), "not in dialect: math.sumprod() of anything but numbers (line 2)");
    asked(await probe(`import math\nv = math.fsum(['a', 1])`), "not in dialect: math.fsum() of anything but numbers (line 2)");
    asked(await probe(`import math\nv = math.fsum(map(float, [1, 2]))`), "not in dialect: math.fsum() of an iterator: wrap it in list(...) (line 2)");
    asked(await probe(`import math, itertools\nv = math.prod(itertools.count())`), "not in dialect: attribute 'count' of module (line 2)");
    asked(await probe(`import math\nv = math.prod([o])`, { setup: `class O:\n    pass\no = O()` }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 2)");
});

test("RED TEAM (math): a small step budget stops prod, fsum and a range walk", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [src, limit, why] of [
        [`import math\nv = math.prod(range(100000))`, 10000, "not in dialect: the step budget (10000) ran out"],
        [`import math\nv = math.fsum([1.0] * 100000)`, 10000, "not in dialect: the step budget (10000) ran out"],
        [`import math\nv = math.prod(i for i in range(1000000))`, 5000, "not in dialect: the step budget (5000) ran out"],
        [`import math\nv = math.fsum(i for i in range(1000000))`, 5000, "not in dialect: the step budget (5000) ran out"],
        [`import math\nv = math.prod(i for i in range(10 ** 9))`, 5000, "not in dialect: a range of more than 1000000 elements"],
    ]) {
        const r = await budget(src, limit);
        assert.strictEqual(r.ask, why, src);
    }
});

// --- M4: the work the doc places outside the charge ---

test("RED TEAM (math): a Counter read at a key held outside the cell is charged the same as any other key", { timeout: 60000 }, async (t) => {
    // pin: docs/dev/python-sandbox.md, the "Not charged" bullet: hashing a key is outside the charge.
    if (skip) return t.skip(skip);
    const src = `import collections\nd = collections.Counter()\nd[k] = 1\nd[k] = 2\nv = d[k]`;
    let first;
    for (const setup of [`k = 7`, `k = 10 ** 10000`, `k = (1, 2)`, `k = tuple(range(3000))`]) {
        const r = await budget(src, 1000000, { setup });
        assert.strictEqual(r.ask, "");
        assert.strictEqual(r.v, "2");
        if (first === undefined) first = r.steps;
        assert.strictEqual(r.steps, first);
    }
});

test("RED TEAM (math): a Counter holding several held keys is charged the same whatever the keys compare like", { timeout: 60000 }, async (t) => {
    // pin: docs/dev/python-sandbox.md, the "Not charged" bullet: comparing keys is outside the charge.
    if (skip) return t.skip(skip);
    const src = `import collections\nd = collections.Counter()\nd[a] = 1\nd[b] = 2\nv = (d[a], d[b])`;
    let first;
    for (const setup of [`a = 1\nb = 2`, `a = -1\nb = -2`, `a = -1.0\nb = -2.0`, `a = (-1, 0)\nb = (-2, 0)`]) {
        const r = await budget(src, 1000000, { setup });
        assert.strictEqual(r.ask, "");
        assert.strictEqual(r.v, "(1, 2)");
        if (first === undefined) first = r.steps;
        assert.strictEqual(r.steps, first);
    }
});

test("RED TEAM (math): a deque read in its middle is charged the same whatever its length", { timeout: 60000 }, async (t) => {
    // pin: docs/dev/python-sandbox.md, the "Not charged" bullet: reading an item in the middle of a deque is outside the charge.
    if (skip) return t.skip(skip);
    let first;
    for (const [setup, want] of [[`import collections\nq = collections.deque(range(4))`, "2"], [`import collections\nq = collections.deque(range(100000))`, "50000"]]) {
        const r = await budget(`v = q[len(q) // 2]`, 1000000, { setup });
        assert.strictEqual(r.ask, "");
        assert.strictEqual(r.v, want);
        if (first === undefined) first = r.steps;
        assert.strictEqual(r.steps, first);
    }
});

test("RED TEAM (math): a Counter whose keys collide still counts each key and agrees with plain on the totals", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import collections\nd = collections.Counter()\nfor i in range(1000):\n    d[(2 ** 61 - 1) + i] += 1\nv = sum(d.values())`), "1000");
    agrees(await probe(`import collections\nd = collections.Counter()\na, b = 7, (2 ** 61 - 1) * 1000 + 7\nd[a] += 1\nd[b] += 1\nv = (d[a], d[b], len(d))`, { plain: true }));
    agrees(await probe(`import collections\nd = collections.Counter()\nk = 10 ** 10000\nd[k] = 1\nd[7] = 2\nv = (d[k], d[7], len(d))`, { plain: true }));
    agrees(await probe(`import collections\nd = collections.Counter()\nk = tuple(range(1000))\nd[k] += 1\nd[k] += 1\nv = d[k]`, { plain: true }));
});

test("RED TEAM (math): the sandbox doc carries the Not charged bullet", async (t) => {
    if (skip) return t.skip(skip);
    const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/dev/python-sandbox.md"), "utf8").replace(/\s+/g, " ");
    assert.ok(doc.includes("**Not charged:** reading an item in the middle of a long deque, hashing a key whose hash is not kept (a long whole number, a tuple of many items), comparing keys that share a hash, and the operators, as on the built-in types. The memory cap and the 15 s watchdog are their bound."), "the Not charged bullet is missing");
});
