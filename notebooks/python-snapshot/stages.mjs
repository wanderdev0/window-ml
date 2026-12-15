// stages.mjs — the python-snapshot measurement's stages (packages + the cells that build state) and the checks run after a restore.
//
// A stage's `check` is one Python expression evaluated to a JSON string, run in the process that MADE the image (after
// the image was taken: the expected values) and in the process that RESTORED it (the actual values); the notebook
// compares the two strings. Every check does work on the restored values: arithmetic, the generator's next, a closure
// call, a fresh library call that goes through the library's function table.

import { PY_PACKAGE_LOADS, PY_STARTUP_PREPARE } from "../../src/python/python-env.ts";

const PURE = `
x = 41
d = {"a": [1, 2, 3], "b": {"c": 2.5}}
class K:
    def __init__(self, v): self.v = v
    def twice(self): return self.v * 2
k = K(21)
def mk(n):
    def add(y): return y + n
    return add
clo = mk(100)
def gen():
    i = 0
    while True:
        yield i
        i += 1
g = gen(); next(g); next(g)
big = list(range(200_000))
`;
const PURE_CHECK = `{"x": x + 1, "d": d["b"]["c"] * 2 + sum(d["a"]), "k": k.twice(), "clo": clo(1), "gen": next(g), "big": sum(big), "cls": type(k).__name__}`;
const J = (expr) => `import json as _j\n_j.dumps(${expr}, sort_keys=True, default=str)`;

export const STAGES = {
    a: { label: "pure Python state", pkgs: [[]], setup: PURE, check: J(PURE_CHECK) },
    a2: { label: "pure Python state past the initial 30 MiB heap", pkgs: [[]], setup: PURE + "blob = bytearray(range(256)) * (40 * 4096)\n", check: J(`{**${PURE_CHECK}, "blob": [len(blob), sum(blob[:1024]), blob[-1]]}`) },
    b: {
        label: "a pure-Python package (sympy)", pkgs: [["sympy"]],
        setup: PURE + `import sympy\nX = sympy.Symbol("X")\ne = sympy.expand((X + 1) ** 3)\n`,
        check: J(`{**${PURE_CHECK}, "subs": str(e.subs(X, 2)), "diff": str(sympy.diff(e, X)), "integrate": str(sympy.integrate(e, X)), "solve": str(sympy.solve(X**2 - 4, X))}`),
    },
    c: {
        label: "numpy with arrays", pkgs: [["numpy"]],
        setup: PURE + `import numpy as np\narr = np.arange(2_000_000, dtype=np.float64)\nrng = np.random.default_rng(7)\nm = rng.random((200, 200))\n`,
        check: J(`{**${PURE_CHECK}, "sum": float(arr.sum()), "last2": float((arr * 2)[-1]), "slogdet": round(float(np.linalg.slogdet(m @ m.T + np.eye(200))[1]), 6), "fft": round(float(np.fft.fft(arr[:1024]).real.sum()), 3), "rng": float(rng.random())}`),
    },
    d: {
        label: "pandas with a DataFrame", pkgs: [["pandas"]],
        setup: PURE + `import numpy as np, pandas as pd\ndf = pd.DataFrame({"k": np.arange(100_000) % 7, "v": np.arange(100_000, dtype=float)})\ns = df.groupby("k")["v"].sum()\n`,
        check: J(`{**${PURE_CHECK}, "vsum": float(df.v.sum()), "means": df.groupby("k").v.mean().round(3).tolist(), "s": s.tolist(), "dtypes": str(df.dtypes.to_dict()), "merge": len(df.head(50).merge(df.head(10), on="k")), "csv": df.head(3).to_csv()}`),
    },
    e: {
        label: "the sandbox's start-up set (PY_PACKAGE_LOADS)", pkgs: [PY_PACKAGE_LOADS], prepare: PY_STARTUP_PREPARE,
        setup: PURE + `import numpy as np, pandas as pd, io
from PIL import Image
from scipy import ndimage
import pyarrow as pa, pyarrow.compute as pc
import sympy
import matplotlib.pyplot as plt
from bs4 import BeautifulSoup
lab, nlab = ndimage.label(np.eye(50) > 0)
img = Image.new("RGB", (64, 64), (10, 20, 30))
tbl = pa.table({"a": [1, 2, 3]})
df = pd.DataFrame({"k": np.arange(1000) % 7, "v": np.arange(1000, dtype=float)})
fig, ax = plt.subplots(); ax.plot([1, 2, 3])
soup = BeautifulSoup("<p>hi</p>", "html5lib")
`,
        check: J(`{**${PURE_CHECK}, "nlab": int(nlab), "lab": int(lab.sum()), "fresh_label": int(ndimage.label(np.ones((5, 5)))[1]), "px": img.getpixel((1, 1)), "resized": img.resize((8, 8)).getpixel((0, 0)), "rows": tbl.num_rows, "pcsum": pc.sum(tbl["a"]).as_py(), "parquet": (lambda b: (df.to_parquet(b), len(pd.read_parquet(io.BytesIO(b.getvalue()))))[1])(io.BytesIO()), "png": (lambda b: (fig.savefig(b, format="png"), b.getvalue()[:8].hex())[1])(io.BytesIO()), "soup": soup.p.text, "sym": str(sympy.factor(sympy.Symbol("y")**2 - 1)), "dfsum": float(df.v.sum())}`),
    },
    r: {
        label: "restricted mode: the dialect's allow tables loaded", pkgs: [["numpy", "pillow", "pandas"]],
        setup: PURE, check: J(PURE_CHECK),
    },
    x: { label: "what breaks: files, JS references, random, asyncio", pkgs: [[]], setup: PURE, check: J(PURE_CHECK) },
};

/** State whose loss is accepted; the question is whether touching it after a restore fails as an ordinary exception. */
export const BREAKS = {
    setup: `
import io, os, random, time, js
os.makedirs("/home/pyodide", exist_ok=True)
with open("/home/pyodide/data.txt", "w") as _f:
    _f.write("line1\\nline2\\nline3\\n")
fr = open("/home/pyodide/data.txt"); fr.readline()
fw = open("/home/pyodide/out.txt", "w"); fw.write("pending")
fd_r, fd_w = fr.fileno(), fw.fileno()
random.seed(12345); random.random()
jo = js.Object.new(); jo.x = 5
jd = js.Date
jf = js.JSON.parse
t_wall = time.time()
`,
    sync: {
        fileRead: `fr.readline()`,
        fileWrite: `fw.write("more"); fw.flush(); "flushed"`,
        fileFresh: `open("/home/pyodide/data.txt").read()`,
        fileSeekRead: `fr.seek(0)\nfr.read()`,
        // A file opened AFTER the restore takes the lowest free descriptor, which may be one a dead file object still names.
        fdReuse: `import os
os.makedirs("/home/pyodide", exist_ok=True)
with open("/home/pyodide/other.txt", "w") as _o:
    _o.write("OTHER FILE")
h = open("/home/pyodide/other.txt")
fr.seek(0)
repr((h.fileno(), fr.fileno(), fr.read()))`,
        jsObject: `str(jo.x)`,
        jsGlobalPath: `str(type(jd.now()).__name__)`,
        jsMethod: `str(jf('{"a": 1}').a)`,
        jsNew: `import js\nstr(js.Object.new() is not None)`,
        random: `import random, json\njson.dumps([random.random() for _ in range(3)])`,
        timeMoves: `import time\nstr(time.time() > t_wall)`,
    },
    // Which file descriptors the restored process's FS has open; a dead Python file object may name one of them.
    fsReplay: `
import os
os.makedirs("/home/pyodide", exist_ok=True)
with open("/home/pyodide/data.txt", "w") as _f:
    _f.write("line1\\nline2\\nline3\\n")
`,
    async: `
import asyncio, json
await asyncio.sleep(0.8)
json.dumps({n: (t.done() and not t.cancelled() and repr(t.result())) or ("cancelled" if t.cancelled() else "pending") for n, t in [("sleep", t_sleep), ("jsPromise", t_js)]})
`,
    newTask: `
import asyncio
async def _fresh():
    await asyncio.sleep(0.05)
    return "fresh task ran"
await asyncio.get_event_loop().create_task(_fresh())
`,
    restricted: `
import json, restricted, _restricted
open("/tmp/plain-path", "w").close()
_ns = {}
_out = {}
try:
    restricted.run_cell("y = sum([1, 2, 3]) * 2", _ns)
    _out["inside"] = _ns.get("y")
except Exception as _e:
    _out["inside"] = "raised " + type(_e).__name__ + ": " + str(_e)[:120]
try:
    restricted.run_cell("open('/tmp/z', 'w')", {})
    _out["outsideRefused"] = False
except Exception as _e:
    _out["outsideRefused"] = type(_e).__name__ + ": " + str(_e)[:120]
try:
    restricted.run_cell("import os\\nos.remove('/tmp/plain-path')", {})
    _out["osRemoveRefused"] = False
except Exception as _e:
    _out["osRemoveRefused"] = type(_e).__name__ + ": " + str(_e)[:120]
_out["fileSurvived"] = __import__("os").path.exists("/tmp/plain-path")
open("/tmp/plain-path-2", "w").close()
_out["plainPathUnrestricted"] = True
_out["cellBinding"] = _rns.get("z")
json.dumps(_out, sort_keys=True)
`,
};

/** Two tasks left pending when the image is taken: one on a timer, one on a JS promise. */
export const ASYNC_SETUP = `
import asyncio, js
loop = asyncio.get_event_loop()
async def _sleeper():
    await asyncio.sleep(0.3)
    return "woke"
_pending = js.Function.new("return new Promise((r) => setTimeout(() => r(7), 300))")
async def _jsawait():
    return await _pending()
t_sleep = loop.create_task(_sleeper())
t_js = loop.create_task(_jsawait())
`;
/** The clean alternative: cancel every pending task, and let the cancellations run, before the image is taken. */
export const ASYNC_CANCEL = `
import asyncio
for _t in asyncio.all_tasks(asyncio.get_event_loop()):
    if _t is not asyncio.current_task():
        _t.cancel()
await asyncio.sleep(0)
`;
/** A namespace built inside the dialect before the image, so the restore checks a cell's own bindings too. */
export const RESTRICTED_SETUP = `
import restricted
_rns = {}
restricted.run_cell("z = [i * i for i in range(10)]", _rns)
`;
