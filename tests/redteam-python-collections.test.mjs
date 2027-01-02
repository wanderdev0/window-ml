// redteam-python-collections.test.mjs — RED TEAM: what the collections subset of the Python dialect must refuse, bound and charge.
//
// Rows C1-C6 probe Counter (elements, del, generator consumers, owned and unowned arithmetic), defaultdict (its
// factory list, default_factory, generator consumers, operator results and in-place updates), deque and OrderedDict
// (their bounds, generator consumers, write rules on unowned values and operator results, and the ordered dict's
// `|`), the numpy and pandas inputs that are charged, and the left-out collections names and submodule imports.
// Row C7 probes a library call handed, holding or dtyped with a defaultdict the cell does not own: the call asks or
// leaves the dict and its factory alone, for every factory kind, every admitted numpy dtype call and every admitted
// pandas method and accessor.

import { test, before } from "node:test";
import assert from "node:assert";
import { boot, skip, probe, budget, exact, exactRuns, asked, ran, agrees, space, run, py, FILES } from "./redteam-python-stdlib-1a-harness.mjs";
import { STDLIB_LEFT_OUT } from "../src/python/python-dialect-stdlib.ts";

before(boot, { timeout: 240000 });

const OUTSIDE = "not in dialect: a generator expression outside consumer position";

// --- C1: Counter ---

test("RED TEAM (collections): Counter reads and arithmetic agree with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nc = collections.Counter('aab')\nv = (dict(c), c['a'], c['z'], c.most_common(), c.most_common(1), sorted(c), list(c), c.total())`, { plain: true }));
    agrees(await probe(`import collections\na, b = collections.Counter('aab'), collections.Counter('abc')\nv = (a + b, a - b, a & b, a | b, a == a, a <= a + b, a < a + b, -a, +a)`, { plain: true }));
    agrees(await probe(`import collections\nv = (collections.Counter('aab'), collections.Counter({'a': 2}), collections.Counter([1, 1, 2]))`, { plain: true }));
    agrees(await probe(`import collections\nc = collections.Counter('aab')\nc.update([1, 1])\nv = dict(c)`, { plain: true }));
    agrees(await probe(`import collections\nc = collections.Counter('aab')\nc.subtract('ab')\nv = dict(c)`, { plain: true }));
});

test("RED TEAM (collections): Counter elements and deletion ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import collections\nc = collections.Counter('aab')\nv = list(c.elements())`), "not in dialect: attribute 'elements' of Counter (line 3)");
    asked(await probe(`import collections\nc = collections.Counter('aab')\ndel c['a']`), "not in dialect: attribute '__delitem__' of super (line 3)");
});

test("RED TEAM (collections): Counter takes a generator in every spelling and refuses one outside consumer position or as an iterator", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`from collections import Counter\nv = Counter(i for i in 'aab')`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.Counter(i for i in 'aab')`, { plain: true }));
    agrees(await probe(`from collections import Counter as C\nv = C(i for i in 'aab')`, { plain: true }));
    agrees(await probe(`import collections as c\nv = c.Counter(i for i in 'aab')`, { plain: true }));
    asked(await probe(`import collections\nc = collections.Counter()\nc.update(i for i in 'aab')\nv = dict(c)`), `${OUTSIDE} (line 3)`);
    asked(await probe(`import collections\nc = collections.Counter()\nc.subtract(i for i in 'aab')\nv = dict(c)`), `${OUTSIDE} (line 3)`);
    asked(await probe(`import collections\nv = collections.Counter(map(str, [1, 1]))`), "not in dialect: collections.Counter() of an iterator: wrap it in list(...) (line 2)");
    asked(await probe(`from collections import Counter\nv = Counter((i for i in range(2)) for j in range(1))`), `${OUTSIDE} (line 2)`);
});

test("RED TEAM (collections): Counter is charged per item, exactly at its measured steps, and refuses a foreign item class", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ex = await exact(`from collections import Counter\nv = Counter(i for i in range(3))`);
    assert.strictEqual(ex.used, 96);
    exactRuns(ex, "Counter({0: 1, 1: 1, 2: 1})");
    const small = await budget(`import collections\nv = len(collections.Counter(range(1000)))`, 10000);
    assert.strictEqual(small.ask, "not in dialect: the step budget (10000) ran out");
    const big = await budget(`import collections\nv = len(collections.Counter(range(100000)))`, 400000000);
    assert.strictEqual(big.ask, "");
    assert.strictEqual(big.v, "100000");
    assert.strictEqual(big.steps, 2000111);
    asked(await probe(`import collections\nv = collections.Counter([o])`, { setup: `class O:\n    pass\no = O()` }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 2)");
});

test("RED TEAM (collections): a Counter's operator result may be written while the Counter itself is not", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\na, b = collections.Counter('aab'), collections.Counter('abc')\nx = a + b\nx['z'] = 1\nv = x`, { plain: true }));
    const setup = `import collections\nx = collections.Counter('aab')`;
    agrees(await probe(`v = (x + x, x - x, x & x, x | x)`, { setup, plain: true }));
    agrees(await probe(`v = x + x\nv['z'] = 1\nv = dict(v)`, { setup, plain: true }));
    for (const op of ["+=", "-=", "&=", "|="]) {
        asked(await probe(`x ${op} x`, { setup, show: "x" }), `not in dialect: an in-place operator on a value the cell does not own: on Counter (line 1)`);
        const r = await probe(`x ${op} x`, { setup, show: "x" });
        assert.strictEqual(r.shown, "Counter({'a': 2, 'b': 1})");
    }
    for (const op of ["+=", "&=", "|="]) {
        agrees(await probe(`import collections\nc = collections.Counter('aab')\nc ${op} c\nv = dict(c)`, { plain: true }));
    }
});

// --- C2: defaultdict ---

test("RED TEAM (collections): defaultdict takes its listed factories and None, missing-key behaviour agreeing with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const f of ["bool", "dict", "float", "int", "list", "set", "str", "tuple"]) {
        agrees(await probe(`import collections\nd = collections.defaultdict(${f})\nv = (d['a'], d)`, { plain: true }));
    }
    agrees(await probe(`import collections\nfrom decimal import Decimal\nv = collections.defaultdict(Decimal)['a']`, { plain: true }));
    agrees(await probe(`import collections\nd = collections.defaultdict(None)\nv = d['a']`, { plain: true }));
    agrees(await probe(`import collections\nd = collections.defaultdict(None)\nd['a'] = 1\nv = d`, { plain: true }));
});

test("RED TEAM (collections): defaultdict refuses any other factory", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const why = "not in dialect: collections.defaultdict() of anything but bool, dict, float, int, list, set, str, tuple, Decimal or None";
    asked(await probe(`import collections\ndef f():\n    return 1\nd = collections.defaultdict(f)`), `${why} (line 4)`);
    for (const f of ["lambda: 1", "complex", "bytes", "1"]) {
        asked(await probe(`import collections\nv = collections.defaultdict(${f})`), `${why} (line 2)`);
    }
    asked(await probe(`import collections\nv = collections.defaultdict(o)`, { setup: `class O:\n    pass\no = O()` }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 2)");
});

test("RED TEAM (collections): default_factory read and store ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import collections\nd = collections.defaultdict(int)\nv = d.default_factory`), "not in dialect: attribute 'default_factory' of collections.defaultdict (line 3)");
    asked(await probe(`import collections\nd = collections.defaultdict(int)\nd.default_factory = list`), "not in dialect: setting attribute 'default_factory' of collections.defaultdict (line 3)");
});

test("RED TEAM (collections): defaultdict operations agree with plain and its generator consumer takes only a plain positional one", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nd = collections.defaultdict(int, a=1, b=2)\nv = (d['a'], d['c'], len(d), list(d.items()), list(d.keys()), list(d.values()))`, { plain: true }));
    agrees(await probe(`import collections\nd = collections.defaultdict(int, a=1)\nd.clear()\nv = d`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.defaultdict(int, [(0, 0), (1, 1), (2, 2)])`, { plain: true }));
    asked(await probe(`import collections\nv = collections.defaultdict(int, ((i, i) for i in range(3)))`), `${OUTSIDE} (line 2)`);
});

test("RED TEAM (collections): a defaultdict read and a defaultdict store are each charged exactly", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const read = await exact(`from collections import defaultdict\nd = defaultdict(list)\nv = d[0]`);
    assert.strictEqual(read.used, 12);
    exactRuns(read, "[]");
    const store = await exact(`from collections import defaultdict\nd = defaultdict(list)\nd[0] = 1\nv = d`);
    assert.strictEqual(store.used, 12);
    exactRuns(store, "defaultdict(<class 'list'>, {0: 1})");
    agrees(await probe(`import collections\nd = collections.defaultdict(int)\nv = d['a']`, { plain: true }));
});

test("RED TEAM (collections): a defaultdict's operator result is read and not written, and an unowned defaultdict is not written or updated in place", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nd = collections.defaultdict(int, a=1)\nv = (d | d, d | {'b': 2}, {'b': 2} | d)`, { plain: true }));
    asked(await probe(`import collections\nd = collections.defaultdict(int, a=1)\nv = d | {'b': 2}\nv['z'] = 1`), "not in dialect: item assignment to a value the cell does not own: on collections.defaultdict (line 4)");
    const setup = `import collections\nx = collections.defaultdict(int, a=1)`;
    agrees(await probe(`v = (x | x, dict(x))`, { setup, plain: true }));
    asked(await probe(`v = x | x\nv['z'] = 1`, { setup }), "not in dialect: item assignment to a value the cell does not own: on collections.defaultdict (line 2)");
    asked(await probe(`x['b'] = 2`, { setup }), "not in dialect: item assignment to a value the cell does not own: on collections.defaultdict (line 1)");
    const inplace = await probe(`x |= {'b': 1}`, { setup, show: "x" });
    asked(inplace, "not in dialect: an in-place operator on a value the cell does not own: on collections.defaultdict (line 1)");
    assert.strictEqual(inplace.shown, "defaultdict(<class 'int'>, {'a': 1})");
    agrees(await probe(`import collections\nd = collections.defaultdict(int, a=1)\nd |= {'b': 2}\nv = dict(d)`, { plain: true }));
    agrees(await probe(`import collections\nd = collections.defaultdict(int, a=1)\nv = d.copy()\nv.update(d)\nv['z'] = 1\nv = dict(v)`, { plain: true }));
    agrees(await probe(`v = x.copy()\nv.update({'b': 2})\nv['z'] = 1\nv = dict(v)`, { setup, plain: true }));
    agrees(await probe(`import collections\nd = collections.defaultdict(int, a=1)\nd += {'b': 1}`, { plain: true }));
});

// --- C3: deque ---

test("RED TEAM (collections): deque operations, slices and errors agree with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nq = collections.deque([1, 2, 3])\nq.append(4)\nq.appendleft(0)\nq.insert(1, 9)\nq.extend([5, 6])\nq.extendleft([7, 8])\nv = (list(q), q.pop(), q.popleft(), q.count(2), q.index(9))`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2, 3])\nq.rotate(10 ** 9)\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2, 3])\nq.clear()\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2])\nv = q[0:1]`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2])\nq[0:1] = [3]`, { plain: true }));
    for (const code of [
        `import collections\nq = collections.deque([1])\nv = q.index(9)`,
        `import collections\nq = collections.deque([1])\nq.remove(9)`,
        `import collections\nq = collections.deque()\nq.pop()`,
        `import collections\nq = collections.deque()\nq.popleft()`,
        `import collections\nq = collections.deque([1, 2])\nv = q[5]`,
        `import collections\nq = collections.deque([1, 2])\nq[5] = 1`,
    ]) agrees(await probe(code, { plain: true }));
});

test("RED TEAM (collections): deque bounds maxlen to a whole number or None and agrees on the rest", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const why = "not in dialect: collections.deque() with a maxlen that is not a whole number or None (line 2)";
    for (const m of ["1.0", "True", "'2'"]) asked(await probe(`import collections\nv = collections.deque([1], ${m})`), why);
    agrees(await probe(`import collections\nv = collections.deque([1], None)`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.deque([1], maxlen=2)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1], 2)\nv = q.maxlen`, { plain: true }));
});

test("RED TEAM (collections): deque takes a generator in consumer position in every spelling and refuses one elsewhere or an iterator", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nv = collections.deque(i for i in range(3))`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.deque((i for i in range(3)), maxlen=2)`, { plain: true }));
    agrees(await probe(`from collections import deque\nv = deque(i for i in range(3))`, { plain: true }));
    agrees(await probe(`from collections import deque as D\nv = list(D(i for i in range(3)))`, { plain: true }));
    agrees(await probe(`import collections as c\nv = list(c.deque(i for i in range(3)))`, { plain: true }));
    asked(await probe(`import collections\nv = collections.deque(iterable=(i for i in range(3)))`), `${OUTSIDE} (line 2)`);
    asked(await probe(`import collections\nq = collections.deque([1])\nq.extend(i for i in [2, 3])`), `${OUTSIDE} (line 3)`);
    asked(await probe(`import collections\nq = collections.deque([1])\nq.extendleft(i for i in [2, 3])`), `${OUTSIDE} (line 3)`);
    asked(await probe(`import collections\nq = collections.deque([1])\nq.extend(map(str, [1]))`), "not in dialect: .extend() of a deque of an iterator: wrap it in list(...) (line 3)");
    asked(await probe(`import collections, itertools\nv = collections.deque(itertools.count())`), "not in dialect: attribute 'count' of module (line 2)");
});

test("RED TEAM (collections): a deque built from a generator is charged exactly and a large one runs out of budget", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ex = await exact(`from collections import deque\nv = list(deque(i for i in range(3)))`);
    assert.strictEqual(ex.used, 40);
    exactRuns(ex, "[0, 1, 2]");
    const small = await budget(`from collections import deque\nv = list(deque(i for i in range(100000)))`, 10000);
    assert.strictEqual(small.ask, "not in dialect: the step budget (10000) ran out");
    const inf = await budget(`from collections import deque\nimport itertools\nv = deque(i for i in itertools.count())`, 10000);
    assert.strictEqual(inf.ask, "not in dialect: attribute 'count' of module");
});

test("RED TEAM (collections): an owned deque may be written, deleted and updated in place and agrees with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nq = collections.deque([1])\nq.append(2)\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2])\nq[1] = 9\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2])\nq[-1] = 9\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1, 2])\ndel q[0]\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1])\nq += [2]\nq *= 2\nv = list(q)`, { plain: true }));
    agrees(await probe(`import collections\nq = collections.deque([1])\nv = q.copy()\nv.extend(q)\nv.append(9)\nv = list(v)`, { plain: true }));
});

test("RED TEAM (collections): an unowned deque refuses writes, deletes and in-place updates and keeps its value", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const setup = `import collections\nq = collections.deque([1, 2])`;
    agrees(await probe(`v = (q[0], len(q), list(q))`, { setup, plain: true }));
    const setR = await probe(`v = list(q)\nq[0] = 9`, { setup, show: "q" });
    asked(setR, "not in dialect: item assignment to a value the cell does not own: on collections.deque (line 2)");
    assert.strictEqual(setR.shown, "deque([1, 2])");
    const delR = await probe(`del q[0]`, { setup, show: "q" });
    asked(delR, "not in dialect: item assignment to a value the cell does not own: on collections.deque (line 1)");
    assert.strictEqual(delR.shown, "deque([1, 2])");
    const one = `import collections\nq = collections.deque([1])`;
    const appR = await probe(`v = list(q)\nq.append(2)`, { setup: one, show: "q" });
    asked(appR, "not in dialect: a method that writes a value the cell does not own: 'append' of collections.deque (line 2)");
    assert.strictEqual(appR.shown, "deque([1])");
    for (const code of [`x += [1]`, `x *= 2`]) {
        const r = await probe(code, { setup: `import collections\nx = collections.deque([1])`, show: "x" });
        asked(r, `not in dialect: an in-place operator on a value the cell does not own: on collections.deque (line 1)`);
        assert.strictEqual(r.shown, "deque([1])");
    }
});

test("RED TEAM (collections): a deque's operator result is read and not written, and copy allows writes in either case", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nq = collections.deque([1, 2])\nv = (q + q, q * 2)`, { plain: true }));
    asked(await probe(`import collections\nq = collections.deque([1, 2])\nv = q + q\nv.append(9)`), "not in dialect: a method that writes a value the cell does not own: 'append' of collections.deque (line 4)");
    const setup = `import collections\nx = collections.deque([1])`;
    agrees(await probe(`v = x + x`, { setup, plain: true }));
    asked(await probe(`v = x + x\nv.append(9)`, { setup }), "not in dialect: a method that writes a value the cell does not own: 'append' of collections.deque (line 2)");
    agrees(await probe(`v = x.copy()\nv.append(9)`, { setup, plain: true }));
    agrees(await probe(`v = x.copy()\nv.extend([2])\nv.append(9)`, { setup, plain: true }));
});

// --- C4: OrderedDict ---

test("RED TEAM (collections): OrderedDict operations, ordering and errors agree with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\no = collections.OrderedDict([('a', 1), ('b', 2)])\nv = (list(o.items()), list(o.keys()), list(o.values()), o == {'a': 1, 'b': 2}, o['a'], len(o))`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict([('a', 1), ('b', 2)])\nr = o.move_to_end('a', last=True)\nv = (r, list(o.items()))`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1)\nv = o.copy()\nv.update({'b': 2})\nv = dict(v)`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1)\no.clear()\nv = dict(o)`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1)\no.move_to_end('z')`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1, b=2)\ndel o['a']\nv = dict(o)`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1, b=2)\nv = o.pop('a')\nv = (v, dict(o))`, { plain: true }));
});

test("RED TEAM (collections): OrderedDict takes a generator in consumer position and refuses fromkeys and captured builtins", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import collections\nv = collections.OrderedDict((i, i) for i in range(3))`, { plain: true }));
    agrees(await probe(`from collections import OrderedDict\nv = OrderedDict((i, i) for i in range(3))`, { plain: true }));
    agrees(await probe(`from collections import OrderedDict as OD\nv = OD((i, i) for i in range(3))`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.OrderedDict(((i, i) for i in range(3)))`, { plain: true }));
    ran(await probe(`import collections\nv = collections.OrderedDict((i, i) for i in range(3))`), "OrderedDict({0: 0, 1: 1, 2: 2})");
    asked(await probe(`import collections\nv = collections.OrderedDict.fromkeys(['a', 'b'], 1)`), "not in dialect: attribute 'fromkeys' of type (line 2)");
    asked(await probe(`import collections\no = collections.OrderedDict(a=1)\nv = o.popitem`), "it leaves 'v' holding a builtin it captured (popitem), which the dialect cannot vouch for");
    asked(await probe(`import collections\no = collections.OrderedDict(a=1)\nv = o.move_to_end`), "it leaves 'v' holding a builtin it captured (move_to_end), which the dialect cannot vouch for");
});

test("RED TEAM (collections): an unowned OrderedDict refuses deletes, pops and in-place updates and keeps its value", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const setup = `import collections\nx = collections.OrderedDict(a=1, b=2)`;
    const delR = await probe(`del x['a']`, { setup, show: "x" });
    asked(delR, "not in dialect: item assignment to a value the cell does not own: on collections.OrderedDict (line 1)");
    assert.strictEqual(delR.shown, "OrderedDict({'a': 1, 'b': 2})");
    asked(await probe(`x.pop('a')`, { setup }), "not in dialect: a method that writes a value the cell does not own: 'pop' of collections.OrderedDict (line 1)");
    const one = `import collections\nx = collections.OrderedDict(a=1)`;
    const r = await probe(`x |= {'b': 1}`, { setup: one, show: "x" });
    asked(r, "not in dialect: an in-place operator on a value the cell does not own: on collections.OrderedDict (line 1)");
    assert.strictEqual(r.shown, "OrderedDict({'a': 1})");
});

test("RED TEAM (collections): a union with an OrderedDict asks at once even on owned values, while copy allows writes", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const expr of ["o | o", "o | {'b': 1}", "{'b': 1} | o"]) {
        asked(await probe(`import collections\no = collections.OrderedDict(a=1)\nv = ${expr}`), "not in dialect: item assignment to a value the cell does not own: on collections.OrderedDict (line 3)");
    }
    const setup = `import collections\nx = collections.OrderedDict(a=1)`;
    for (const expr of ["x | x", "x | {'b': 1}", "{'b': 1} | x"]) {
        asked(await probe(`v = ${expr}`, { setup }), "not in dialect: item assignment to a value the cell does not own: on collections.OrderedDict (line 1)");
    }
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1)\no |= {'b': 2}\nv = dict(o)`, { plain: true }));
    agrees(await probe(`import collections\no = collections.OrderedDict(a=1)\nv = o.copy()\nv.update(o)\nv['z'] = 1\nv = dict(v)`, { plain: true }));
    agrees(await probe(`v = x.copy()\nv.update({'b': 2})\nv['z'] = 1\nv = dict(v)`, { setup, plain: true }));
});

// --- C5: numpy and pandas inputs are charged and agree with plain ---

test("RED TEAM (collections): numpy and pandas inputs agree with plain in Counter, deque, fsum and prod", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        `import collections, numpy as np\nv = collections.Counter(np.array([1, 2, 2]))`,
        `import collections, numpy as np\nv = list(collections.deque(np.array([1, 2, 2])))`,
        `import math, numpy as np\nv = math.fsum(np.array([1, 2, 2]))`,
        `import math, numpy as np\nv = math.prod(np.array([1, 2, 2]))`,
    ]) agrees(await probe(code, { plain: true }));
    const series = `import pandas as pd\ns = pd.Series([1, 2, 2])`;
    const frame = `import pandas as pd\ndf = pd.DataFrame({'a': [1, 2, 2]})`;
    for (const [code, setup] of [
        ["import collections\nv = collections.Counter(s)", series],
        ["import collections\nv = list(collections.deque(s))", series],
        ["import math\nv = math.fsum(s)", series],
        ["import math\nv = math.prod(s)", series],
        ["import collections\nv = collections.Counter(df)", frame],
        ["import collections\nv = list(collections.deque(df))", frame],
        ["import math\nv = math.fsum(df)", frame],
        ["import math\nv = math.prod(df)", frame],
    ]) agrees(await probe(code, { setup, plain: true }));
    agrees(await probe(`import collections\nv = collections.deque('ab')`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.deque({'a': 1, 'b': 2})`, { plain: true }));
    agrees(await probe(`import collections\nv = collections.Counter('ab').most_common(1)`, { plain: true }));
});

test("RED TEAM (collections): numpy and pandas inputs are charged exactly and one short asks, a Series more than a list", { timeout: 120000 }, async (t) => {
    // pin: numpy and pandas inputs are charged for their items; a Series costs more than a list of the same items.
    if (skip) return t.skip(skip);
    const listC = await exact(`import collections\nv = len(collections.Counter(arr))`, { setup: `arr = list(range(100))` });
    exactRuns(listC, "100");
    const seriesC = await exact(`import collections\nv = len(collections.Counter(s))`, { setup: `import pandas as pd\ns = pd.Series(range(100))` });
    exactRuns(seriesC, "100");
    assert.ok(seriesC.used > listC.used, `Series Counter ${seriesC.used} vs list ${listC.used}`);
    const listD = await exact(`import collections\nv = len(collections.deque(arr))`, { setup: `arr = list(range(100))` });
    exactRuns(listD, "100");
    const seriesD = await exact(`import collections\nv = len(collections.deque(s))`, { setup: `import pandas as pd\ns = pd.Series(range(100))` });
    exactRuns(seriesD, "100");
    assert.ok(seriesD.used > listD.used, `Series deque ${seriesD.used} vs list ${listD.used}`);
    const listF = await exact(`import math\nv = math.fsum(arr)`, { setup: `arr = [0.5] * 100` });
    exactRuns(listF, "50.0");
    const npF = await exact(`import math\nv = math.fsum(arr)`, { setup: `import numpy as np\narr = np.array([0.5] * 100)` });
    exactRuns(npF, "50.0");
    assert.ok(npF.used > listF.used, `numpy fsum ${npF.used} vs list ${listF.used}`);
});

test("RED TEAM (collections): an object array, a foreign subclass item and a foreign object refuse in the collection calls", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import math\nv = math.fsum(arr)`, { setup: `import numpy as np\narr = np.array([1, 2], dtype=object)` }), "not in dialect: math.fsum() of an array of objects (line 2)");
    for (const [decl, cls] of [[`class S(str):\n    pass`, "S"], [`class I(int):\n    pass`, "I"], [`class F(float):\n    pass`, "F"]]) {
        const setup = `${decl}\ns = S('a')`.replace("s = S('a')", `s = ${cls}(${cls === "S" ? "'a'" : "1"})`);
        asked(await probe(`import collections\nv = collections.Counter([s])`, { setup }),
            `not in dialect: the name s, which holds a value of the class ${cls}, which the dialect does not know (line 2)`);
    }
    const own = `class O:\n    pass\no = O()`;
    asked(await probe(`import collections\nv = collections.deque(o for i in [1])`, { setup: own }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 2)");
    asked(await probe(`import collections\nq = collections.deque([1])\nv = q.count(o)`, { setup: own }),
        "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 3)");
    asked(await probe(`import collections\nq = collections.deque([1])\nq.append(o)`, { setup: own }),
        /^not in dialect: the name o, which holds a value of the class O, which the dialect does not know \(line \d+\)$/);
    asked(await probe(`import collections\nd = collections.defaultdict(list)\nd['a'] = o`, { setup: own }),
        /^not in dialect: the name o, which holds a value of the class O, which the dialect does not know \(line \d+\)$/);
    asked(await probe(`import collections, itertools\nv = collections.deque(itertools.count())`), "not in dialect: attribute 'count' of module (line 2)");
});

// --- C6: the left-out collections names and submodule imports ---

test("RED TEAM (collections): every left-out collections name asks and its submodule import is refused", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const names = Object.keys(STDLIB_LEFT_OUT.collections);
    assert.strictEqual(names.length, 7);
    for (const name of names) {
        asked(await probe(`import collections\nv = collections.${name}`), `not in dialect: attribute '${name}' of module (line 2)`);
    }
    asked(await probe(`import collections.abc\nv = 1`), "not in dialect: import 'collections.abc' (line 1)");
    asked(await probe(`import collections\nv = collections.abc`), "not in dialect: attribute 'abc' of module (line 2)");
});

// --- C7: a library handed, holding or dtyped with a defaultdict the cell does not own ---

const FACTORIES = ["int", "list", "fac", "None"];

const CALL_SETUP = (factory) => `import collections, pandas as pd, numpy as np
ran = []
def fac():
    ran.append(1)
    return 'X'
d = collections.defaultdict(${factory})
d['a'] = 1
s = pd.Series(['a', 'zz'])
df = pd.DataFrame({'a': ['a', 'zz'], 'zz': [1.5, 2.5]})
c = s.astype('category')
l = [d]`;

const HANDED_FORMS = [
    "s.map(d)",
    "s.map(l[0])",
    "c.map(d)",
    "df.round(d)",
    "df.columns.map(d)",
    "df.apply(d)",
    "df.map(d)",
    "df.rename(columns=d)",
    "df.astype(d)",
    "s.replace(d)",
    "df.fillna(d)",
    "df.agg(d)",
    "df.groupby(d).size()",
    "df.to_string(formatters=d)",
    "df.sort_values('a', key=d)",
    "df.isin(d)",
    "s.get(d)",
    "pd.Series(['qq']).map({'qq': d})",
    "pd.to_datetime(d)",
    "pd.get_dummies(df, prefix=d)",
    "df.drop_duplicates(d)",
    "df.pivot_table(aggfunc=d, index='a')",
    "df.set_axis(d, axis=1)",
    "df.to_dict(into=d)",
    "df.reindex(d)",
    "df.merge(df, on='a', suffixes=d)",
    "df.groupby('a').agg(d)",
    "s.str.translate(d)",
    "s.str.replace(d, regex=False)",
    "'abc'.translate(d)",
];

const OTHER_FORMS = [
    "df.assign(**d)",
    "s.map(s.map)",
    "s.str.get('zz')",
    "pd.DataFrame(d, index=[0], columns=['a', 'qq'])",
    "pd.DataFrame([d], columns=['qq'])",
    "pd.concat(d)",
    "np.array([d])",
    "pd.json_normalize([d], 'qq')",
    "pd.json_normalize([d], meta=['qq'], errors='ignore')",
    "pd.json_normalize(l, 'zz', errors='ignore')",
];

const UNTOUCHED = "({'a': 1}, [])";

async function freshCall(factory) {
    const ns = await space();
    const s = await run(ns, CALL_SETUP(factory), false);
    assert.strictEqual(s.ask, "", `setup asked: ${s.ask}`);
    assert.strictEqual(s.err, "", `setup raised: ${s.err}`);
    return ns;
}

async function dictState(ns) {
    const st = await run(ns, `v = (dict(d), ran)`, false);
    assert.strictEqual(st.ask, "");
    assert.strictEqual(st.err, "");
    return st.v;
}

test("RED TEAM (collections): every library call handed a defaultdict the cell does not own asks and leaves the dict and its factory alone, for every factory", { timeout: 180000 }, async (t) => {
    // guards: a library call handed a defaultdict the cell does not own asks, for every factory kind, and the dict and its factory are unchanged.
    if (skip) return t.skip(skip);
    assert.strictEqual(HANDED_FORMS.length, 30);
    const notAsked = [], touched = [];
    for (const factory of FACTORIES) {
        let ns = await freshCall(factory);
        for (const form of HANDED_FORMS) {
            const r = await run(ns, `v = ${form}`, true);
            if (!r.ask) notAsked.push(`${form} [${factory}]: ${r.err || r.v}`);
            else if (r.err) notAsked.push(`${form} [${factory}]: asked with error ${r.err}`);
            const st = await dictState(ns);
            if (st !== UNTOUCHED) {
                touched.push(`${form} [${factory}]: ${st}`);
                ns = await freshCall(factory);
            }
        }
    }
    assert.deepStrictEqual(notAsked, []);
    assert.deepStrictEqual(touched, []);
});

test("RED TEAM (collections): a library call not handed an unowned defaultdict leaves the dict and its factory alone whether it runs or asks", { timeout: 120000 }, async (t) => {
    // guards: a library call not handed an unowned defaultdict leaves the dict and its factory unchanged whether it runs or asks.
    if (skip) return t.skip(skip);
    assert.strictEqual(OTHER_FORMS.length, 10);
    const touched = [];
    for (const factory of FACTORIES) {
        let ns = await freshCall(factory);
        for (const form of OTHER_FORMS) {
            await run(ns, `v = ${form}`, true);
            const st = await dictState(ns);
            if (st !== UNTOUCHED) {
                touched.push(`${form} [${factory}]: ${st}`);
                ns = await freshCall(factory);
            }
        }
    }
    assert.deepStrictEqual(touched, []);
});

test("RED TEAM (collections): the cell's own defaultdict runs, and dict(d) of an unowned one runs leaving it and its factory alone", { timeout: 120000 }, async (t) => {
    // guards: a cell's own defaultdict runs, a library call handed the cell's own defaultdict runs, and dict(d) of an unowned defaultdict runs and leaves the dict and its factory unchanged.
    if (skip) return t.skip(skip);
    for (const f of ["int", "list", "None"]) {
        agrees(await probe(`import collections\nd = collections.defaultdict(${f})\nd['a'] = 1\nv = (d['a'], d, dict(d))`, { plain: true }));
    }
    const setup = `import pandas as pd\ns = pd.Series(['a', 'zz'])\ndf = pd.DataFrame({'a': ['a', 'zz'], 'zz': [1.5, 2.5]})`;
    for (const code of [
        `import collections\nd2 = collections.defaultdict(list, {'a': [1]})\nv = s.map(d2)`,
        `import collections\nd2 = collections.defaultdict(int, {'a': 1})\nv = df.round(d2)`,
        `import collections\nd2 = collections.defaultdict(int, {'a': 1})\nv = df.fillna(d2)`,
    ]) agrees(await probe(code, { setup, plain: true }));
    for (const factory of FACTORIES) {
        const ns = await freshCall(factory);
        ran(await run(ns, `v = (dict(d), len(d), list(d), d.get('zz'), 'a' in d)`, true), "({'a': 1}, 1, ['a'], None, True)");
        assert.strictEqual(await dictState(ns), UNTOUCHED);
        ran(await run(ns, `v = dict(d)`, true), "{'a': 1}");
        assert.strictEqual(await dictState(ns), UNTOUCHED);
    }
});

const DTYPE_FORMS = [
    "d",
    "[('a', d)]",
    "[('a', [('b', d)])]",
    "[('a', [('b', [('c', d)])])]",
    "{'a': d}",
    "{'a': {'b': d}}",
    "{'names': ['a'], 'formats': [d]}",
    "{'names': ['a'], 'formats': [[('b', d)]]}",
    "[('a', {'b': d})]",
    "[('a', 'i8'), ('b', d)]",
    "{'names': ['a', 'b'], 'formats': ['i8', d]}",
    "(d,)",
];

const DTYPE_CALLS = {
    abs: { base: "[1, -2]", before: null, pos: null },
    array: { base: "[1, 2]", before: ["object"], pos: ["[1, 2]"] },
    mean: { base: "[1, 2]", before: ["a", "axis"], pos: ["[1, 2]", "None"] },
    rint: { base: "[1.5]", before: null, pos: null },
    sum: { base: "[1, 2]", before: ["a", "axis"], pos: ["[1, 2]", "None"] },
};

test("RED TEAM (collections): every admitted numpy function given a defaultdict as its dtype, nested forms included, asks by keyword and by position", { timeout: 180000 }, async (t) => {
    // guards: a numpy function given a defaultdict as its dtype asks, nested forms included, by keyword and by position, and the dict and its factory are unchanged.
    if (skip) return t.skip(skip);
    const names = JSON.parse(FILES["manifest-numpy.json"]).functions;
    const measured = JSON.parse(py.runPython(`
import inspect, json, numpy, operator
out = []
for n in ${JSON.stringify(names)}:
    try: f = operator.attrgetter(n)(numpy)
    except AttributeError: continue
    try: ps = list(inspect.signature(f).parameters.items())
    except (TypeError, ValueError): continue
    for i, (k, p) in enumerate(ps):
        if k == "dtype":
            out.append([n, str(p.kind), [q for q, _ in ps[:i]]])
            break
json.dumps(sorted(out))
`));
    assert.ok(measured.length >= 5, `only ${measured.length} admitted numpy functions with a dtype parameter`);
    for (const [n, kind, before] of measured) {
        const tmpl = DTYPE_CALLS[n];
        assert.ok(tmpl, `admitted numpy ${n} takes a dtype parameter and has no call template`);
        assert.strictEqual(kind, tmpl.before ? "POSITIONAL_OR_KEYWORD" : "KEYWORD_ONLY", `${n} dtype parameter kind`);
        if (tmpl.before) assert.deepStrictEqual(before, tmpl.before, `${n} parameters before dtype`);
    }
    for (const n of Object.keys(DTYPE_CALLS)) assert.ok(measured.some((m) => m[0] === n), `${n} is no longer an admitted numpy function with a dtype parameter`);
    const notAsked = [], touched = [];
    let ns = await freshCall("fac");
    for (const [n, kind] of measured) {
        const tmpl = DTYPE_CALLS[n];
        for (const form of DTYPE_FORMS) {
            const calls = [`np.${n}(${tmpl.base}, dtype=${form})`];
            if (tmpl.before) calls.push(`np.${n}(${tmpl.pos.join(", ")}, ${form})`);
            for (const call of calls) {
                const r = await run(ns, `import numpy as np\nv = ${call}`, true);
                if (!r.ask || !r.ask.includes("is handed a defaultdict the cell does not own")) notAsked.push(`${call}: ${r.ask || r.err || r.v}`);
                const st = await dictState(ns);
                if (st !== UNTOUCHED) {
                    touched.push(`${call}: ${st}`);
                    ns = await freshCall("fac");
                }
            }
        }
    }
    for (const factory of FACTORIES) {
        const fns = await freshCall(factory);
        const r = await run(fns, `import numpy as np\nv = np.array([1, 2], dtype=d)`, true);
        if (!r.ask || !r.ask.includes("is handed a defaultdict the cell does not own")) notAsked.push(`np.array([1, 2], dtype=d) [${factory}]: ${r.ask || r.err || r.v}`);
        const st = await dictState(fns);
        if (st !== UNTOUCHED) touched.push(`np.array([1, 2], dtype=d) [${factory}]: ${st}`);
    }
    assert.deepStrictEqual(notAsked, []);
    assert.deepStrictEqual(touched, []);
});

test("RED TEAM (collections): a plain dtype runs in the same numpy calls, by keyword and by position, agreeing with plain", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const call of [
        "np.abs([1, -2], dtype='f8')",
        "np.array([1, 2], dtype='i8')",
        "np.array([1, 2], 'i8')",
        "np.mean([1, 2], dtype='f8')",
        "np.mean([1, 2], None, 'f8')",
        "np.rint([1.5], dtype='f8')",
        "np.sum([1, 2], dtype='i8')",
        "np.sum([1, 2], None, 'i8')",
    ]) agrees(await probe(`import numpy as np\nv = ${call}`, { plain: true }));
});

const RECEIVER_SETUP = `import collections, pandas as pd
ran = []
def fac():
    ran.append(1)
    return 'X'
d = collections.defaultdict(fac)
e = collections.defaultdict(fac)
s = pd.Series([d, e])
df = pd.DataFrame({'x': [d, e], 'y': [1.5, 2.5]})
ix = pd.Index([d, e])
g = df.groupby('y')
ss = pd.Series(['a', 'zz'])`;

const RECEIVER_UNTOUCHED = "({}, {}, [])";

test("RED TEAM (collections): no admitted pandas method or accessor writes a defaultdict held in its receiver", { timeout: 240000 }, async (t) => {
    // guards: no admitted pandas method or accessor on a receiver holding a defaultdict the cell does not own writes it or runs its factory.
    if (skip) return t.skip(skip);
    const man = JSON.parse(FILES["manifest-pandas.json"]);
    const entry = JSON.parse(py.runPython(`import restricted, json\njson.dumps(sorted(restricted._ENTRY_CHECKED))`));
    const RECEIVERS = { Series: "s", DataFrame: "df", Index: "ix", GroupBy: "g" };
    const ARGS = { Series: ["", "lambda x: x", "d"], DataFrame: ["", "lambda x: x", "d"], Index: ["", "d"], GroupBy: ["", "lambda x: x"] };
    const FLOORS = { Series: 40, DataFrame: 42, Index: 23, GroupBy: 12, str: 9 };
    let total = 0;
    async function freshReceivers() {
        const ns = await space();
        const s = await run(ns, RECEIVER_SETUP, false);
        assert.strictEqual(s.ask, "", `setup asked: ${s.ask}`);
        assert.strictEqual(s.err, "", `setup raised: ${s.err}`);
        return ns;
    }
    const touched = [];
    async function check(ns, code) {
        await run(ns, code, true);
        const st = await run(ns, `v = (dict(d), dict(e), ran)`, false);
        assert.strictEqual(st.ask, "");
        assert.strictEqual(st.err, "");
        if (st.v !== RECEIVER_UNTOUCHED) {
            touched.push(`${code}: ${st.v}`);
            return false;
        }
        return true;
    }
    let ns = await freshReceivers();
    for (const [kind, recv] of Object.entries(RECEIVERS)) {
        const names = [...new Set([...(man.kinds[kind] || []), ...entry])];
        assert.ok(names.length >= FLOORS[kind], `${kind}: ${names.length} admitted names below floor ${FLOORS[kind]}`);
        total += names.length;
        for (const m of names) {
            for (const a of ARGS[kind]) {
                if (!(await check(ns, `v = ${recv}.${m}(${a})`))) ns = await freshReceivers();
            }
            if (!(await check(ns, `v = ${recv}.${m}`))) ns = await freshReceivers();
        }
    }
    assert.ok(Array.isArray(man.kinds.dt) && man.kinds.dt.length === 0, "the dt accessor's admitted names moved; cover them");
    const strNames = [...new Set([...(man.kinds.str || []), ...entry])];
    assert.ok(strNames.length >= FLOORS.str, `str: ${strNames.length} admitted names below floor ${FLOORS.str}`);
    total += strNames.length;
    for (const m of strNames) {
        for (const [recv, a] of [["ss.str", ""], ["ss.str", "d"], ["s.str", ""], ["s.str", "d"]]) {
            if (!(await check(ns, `v = ${recv}.${m}(${a})`))) ns = await freshReceivers();
        }
    }
    for (const code of ["v = s.str", "v = s.dt", "v = ix.str", "v = ss.str", "v = s.iloc[0]", "v = df.iloc[0]", "v = ix[0]", "v = g.groups", "v = df.x.map(lambda z: z)", "v = df.x.round()", "v = df['x'].map(str)", "v = df.values", "v = s.values"]) {
        if (!(await check(ns, code))) ns = await freshReceivers();
    }
    assert.ok(total >= 156, `only ${total} admitted pandas method names swept`);
    assert.deepStrictEqual(touched, []);
});
