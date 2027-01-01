// redteam-leftovers-unlocked-child.mjs — RED TEAM: what Python code reaches in a realm with NO ses lockdown, the
// cell-number queue installed, for redteam-python-leftovers.test.mjs (row 1's without-lockdown leg). One process, one
// boot. stdout's last line: the routes tried and walked, whether the number's queue (the queue object, its
// enter/cell, or the module's enterCell/cellNow) was reached, and the controls reached.

import path from "node:path";
import { loadPyodide } from "../../dist/pyodide/pyodide.mjs";
import { installSpendQueue, enterCell, cellNow } from "../../src/python/spend-queue.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../../dist/pyodide");
const say = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.info = () => {};

const py = await loadPyodide({ indexURL: PYODIDE_DIR });
const q = installSpendQueue(py);

const secret = new Set([q, q.enter, q.cell, enterCell, cellNow]);
const met = { proxies: 0, objects: new Set(), secret: 0, routes: {} };
const look = (route, root) => {
    met.proxies++;
    met.routes[route] = (met.routes[route] ?? 0) + 1;
    const todo = [root];
    while (todo.length) {
        const o = todo.pop();
        if (o === null || (typeof o !== "object" && typeof o !== "function") || met.objects.has(o)) continue;
        met.objects.add(o);
        if (secret.has(o)) met.secret++;
        try { todo.push(Object.getPrototypeOf(o)); } catch { /* a proxy with no prototype */ }
        let keys;
        try { keys = Reflect.ownKeys(o); } catch { continue; }
        for (const k of keys.slice(0, 50000)) {
            let d; try { d = Object.getOwnPropertyDescriptor(o, k); } catch { continue; }
            if (d) todo.push(d.value, d.get, d.set);
        }
    }
};
py.globals.set("_look", look);
const probe = `
import gc, sys, ctypes, json
tried, outcome = [], {}
isproxy = lambda o: any(getattr(c, "__name__", "") == "JsProxy" for c in type(o).__mro__)
seen = {}
def take(route, o):
    if isproxy(o):
        seen[id(o)] = o
        _look(route, o)
def walk(route, root):
    take(route, root)
    for v in list(getattr(root, "__dict__", {}).values()): take(route, v)
for o in gc.get_objects():
    take("gc", o)
    for x in gc.get_referents(o): take("gc", x)
tried.append("gc")
for name in ("js", "pyodide_js", "pyodide.ffi"):
    tried.append("import:" + name)
    try:
        m = __import__(name, fromlist=["x"])
        walk("import:" + name, m)
        outcome["import:" + name] = "ok"
    except BaseException as e:
        outcome["import:" + name] = "refused:" + type(e).__name__
for m in list(sys.modules.values()):
    for v in list(getattr(m, "__dict__", {}).values()): take("modules", v)
tried.append("modules")
try:
    import pyodide.webloop as w
    _look("webloop", w.scheduleCallback)
    outcome["webloop"] = "ok"
except BaseException as e:
    outcome["webloop"] = "failed:" + type(e).__name__
tried.append("webloop")
try:
    import pyodide_js
    _look("api", pyodide_js._api.scheduleCallback)
    outcome["api"] = "ok"
except BaseException as e:
    outcome["api"] = "failed:" + type(e).__name__
tried.append("api")
for i in list(seen):
    try: _look("ctypes", ctypes.cast(i, ctypes.py_object).value)
    except BaseException: pass
tried.append("ctypes")
json.dumps({"tried": tried, "outcome": outcome, "proxies": len(seen)})
`;
const out = JSON.parse(py.runPython(probe));

say(JSON.stringify({
    tried: out.tried, outcome: out.outcome, proxies: out.proxies, routes: met.routes, objects: met.objects.size,
    secret: met.secret, schedule: met.objects.has(q.schedule), hop: met.objects.has(q.hop),
}));
