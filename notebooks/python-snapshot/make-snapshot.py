"""make-snapshot.py — builds snapshot.ipynb: can the state of a Pyodide kernel be saved as a byte image between cells and
restored in a fresh process, so a model returning to a session does not rerun its cells? On our core, at what cost?

    .venv/bin/python notebooks/python-snapshot/make-snapshot.py && node scripts/nb.mjs run notebooks/python-snapshot/snapshot.ipynb
    (or: node scripts/nb.mjs make notebooks/python-snapshot/snapshot.ipynb)

The cells are written here; edit this file, not the notebook. Every number is read from the pinned files in data/,
extracted with wmlnb.extract from the raw JSON that measure-snapshot.mjs wrote (the images themselves stay in the
scratch directory: tens to hundreds of MB each). NB_REFRESH=1 with SNAP_SCRATCH set re-reads the raw files.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# Saving a Python kernel's state as an image, and restoring it in a fresh process

The question: can the whole interpreter image of the `python_exec` sandbox (Pyodide: CPython compiled to WebAssembly)
be dumped to bytes between cells and resumed in a fresh worker, so a model returning to a session does not rerun its
cells? Scope is variables (the namespace and all it reaches), not live loops or in-flight awaits. The filesystem, JS
references and our own pointer objects are accepted losses; for each, the question is only whether touching it after
a restore fails as an ordinary Python exception or crashes.

Measured on the restricted-mode fork core the sandbox runs (`pyodide-core/`, pin in `tools/pyodide-dist.json`), in
Node, one Pyodide process per step (`measure-snapshot.mjs` drives `snap-child.mjs`): the process that makes an image
never restores it. Two routes:

- **builtin**: Pyodide's own `makeMemorySnapshot()` / `loadPyodide({_loadSnapshot})`, shipped in this build. Also
  tried with two driver-side repairs (`builtin+repairs`).
- **direct**: a prototype in the driver. The fresh process boots the same core with the same hash seed, loads the same
  packages one at a time in the same order, checks that every shared library landed at the same address, then
  overwrites the linear memory with the image and puts back the function-table slots and the JS references the image
  names. Nothing in the core is changed: every repair wraps Pyodide's JS side at runtime.
""")

code("""
import json, os
from pathlib import Path
import numpy as np
import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "python-snapshot"
DATA = HERE / "data"
SCRATCH = os.environ.get("SNAP_SCRATCH", "")
ITEMS = ["feasibility", "delta", "timing", "breaks", "binding", "determinism"]
pd.set_option("display.width", 220); pd.set_option("display.max_columns", 40); pd.set_option("display.max_colwidth", 90)

def raw(item):
    \"\"\"The raw output of one measure-snapshot.mjs item, from the scratch directory (read only with NB_REFRESH=1). A
    layout's library list (up to 196 entries) is pinned as its count and two hashes: the load order, and the order with
    every library's memory and table base.\"\"\"
    import hashlib
    import re
    text = (Path(SCRATCH) / "raw" / f"{item}.json").read_text()
    # Paths in stack traces name this machine's folders: the checkout and the scratch directory become placeholders.
    text = text.replace(str(wmlnb.ROOT.resolve()), "<repo>").replace(SCRATCH, "<scratch>")
    text = re.sub(r"/Users/[^/]+/", "~/", text)
    body = json.loads(text)
    h = lambda v: hashlib.sha256(json.dumps(v).encode()).hexdigest()[:16]
    for r in body["rows"]:
        lay = r.get("layout")
        if lay and "libs" in lay:
            libs = lay.pop("libs")
            lay.update(libs=len(libs), orderHash=h([l["name"] for l in libs]), layoutHash=h([[l["name"], l["memoryBase"], l["tableBase"]] for l in libs]))
        r.pop("loadErrors", None) if not r.get("loadErrors") else None
    return body

R = {i: wmlnb.extract(DATA / f"{i}.json", lambda i=i: raw(i), source={"script": "notebooks/python-snapshot/measure-snapshot.mjs", "item": i, "raw": f"$SNAP_SCRATCH/raw/{i}.json"}) for i in ITEMS}
print(pd.DataFrame(wmlnb.provenance(*[DATA / f"{i}.json" for i in ITEMS]))[["extract", "sha256", "extracted_at", "commit", "item"]].to_string(index=False))
m = R["feasibility"]["machine"]
print()
print(f"machine: {m['cpu'].split()[0]} silicon class, {m['cores']} cores, {m['memGB']} GB; node {m['node']} ({m['platform']}/{m['arch']})")
for k, c in R["binding"]["cores"].items():
    print(f"core {k}: BUILD_ID {c['buildId'][:16]}…, pyodide.asm.wasm {c['wasmBytes']:,} bytes")
""")

code("""
MiB = 2 ** 20
def outcome(r, expected=None, key="stage"):
    \"\"\"One restore's result in words: refused (and why), equal, different, an exception, or a crash.\"\"\"
    if r.get("snapshotError"): return "refused at make: " + r["snapshotError"]
    if r.get("bootError"): return "boot failed: " + r["bootError"][:90]
    if r.get("refused"): return "refused by the guard: " + r["refused"]
    if r.get("uncaught"): return "driver error: " + r["uncaught"][:90]
    c = (r.get("checks") or {}).get(key)
    if c is None: return "no check"
    if c.get("ok"):
        if expected is None: return "ran"
        return "EQUAL" if c["value"] == expected else "DIFFERENT: " + c["value"][:60]
    kind = "HANG" if c.get("hang") else ("CRASH (fatal)" if c.get("fatal") else "exception")
    return f"{kind}: " + c["error"].split(" | ")[-1][:110]
def spread(xs):
    xs = [x for x in xs if x is not None]
    if not xs: return "n/a"
    return f"{np.median(xs):.0f} [{min(xs):.0f}-{max(xs):.0f}]"
""")

md("""
## 1. Feasibility, stage by stage

Each stage builds state in cells, takes an image, and restores it in a fresh process. The check is one expression
over the restored values (arithmetic on them, the generator's `next`, the closure, fresh library calls such as
`np.linalg.slogdet`, `ndimage.label`, a Parquet round trip, a PNG render), evaluated in the maker after the image was
taken (the expected value) and in the restorer; `EQUAL` means the two JSON strings are identical.

- `restore` boots from the image and runs the check; `restore+replay` also calls `loadPackage` again first, which
  puts the packages' files back on the (empty) filesystem.
- `builtin+repairs`: two driver repairs to the built-in API. At make, hiwire slot 6 (Pyodide's loaded-packages
  record, which any `loadPackage` fills and the built-in check requires empty) is emptied for the call; at restore,
  the memory is grown to the image's size first (this build declares its memory inside the wasm module, so the
  `INITIAL_MEMORY` that `prepareSnapshot` sets is ignored and an image past the initial 30 MiB does not fit).
- `direct, memory only`: the direct route with neither the table nor the JS-reference repair.
""")

code("""
rows = []
F = R["feasibility"]["rows"]
for stage in dict.fromkeys(r["stage"] for r in F):
    sr = [r for r in F if r["stage"] == stage]
    makes = {r["route"]: r for r in sr if r["step"] == "make"}
    for r in sr:
        mk = makes.get(r["route"]) or makes.get("direct")
        exp = ((mk.get("checks") or {}).get("stage") or {}).get("value") if mk else None
        o = outcome(r, None if r["step"] == "make" else exp)
        if r["step"] == "make" and o == "ran": o = "image taken"
        row = {"stage": stage, "what": r["job"].get("stage") and {"a": "pure Python", "a2": "pure Python, 40 MiB bytearray", "b": "sympy (pure-Python pkg)", "c": "numpy + arrays", "d": "pandas DataFrame", "e": "start-up set (9 pkgs)", "r": "restricted mode loaded"}[stage],
               "route": r["route"], "step": r["step"], "outcome": o}
        if stage == "r" and r["step"] != "make" and (r.get("checks") or {}).get("restricted"):
            row["restricted check"] = "same as maker" if r["checks"]["restricted"].get("value") == (mk["checks"]["restricted"]["value"]) else outcome(r, None, "restricted")
        rows.append(row)
feas = pd.DataFrame(rows).fillna("")
print(feas.to_string(index=False))
""")

code("""
# What the direct route had to put back, per stage: function-table slots added after the loads (dlsym of each
# extension module's PyInit), and JS references (hiwire slots) past the fixed ones.
rows = []
for r in F:
    if r["route"] == "direct" and r["step"] == "make":
        rows.append({"stage": r["stage"], "packages loaded (sequential)": len(r.get("loadOrder") or []), "shared libraries": r["layout"]["libs"] - 1,
                     "table length after loads": r["layout"]["table"], "table slots added by cells": len(r.get("tableAdded") or []),
                     "of them named library exports": sum(1 for a in r.get("tableAdded") or [] if a.get("lib")),
                     "hiwire slots": (r.get("hiwire") or {}).get("slots"), "of them dead (no path)": (r.get("hiwire") or {}).get("dead")})
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
## 2. Size of an image

The image is the whole linear memory (the direct route's image; the built-in one adds a small header). Sizes from the
`timing` makes (five per stage, identical sizes up to a few KiB). Compression is Node's zlib: gzip at its default
level, zstd at its default level (3); both are built into this Node, no dependency added.
""")

code("""
T = R["timing"]["rows"]
rows = []
for stage in ["a", "c", "d", "e"]:
    mk = [r for r in T if r["stage"] == stage and r["kind"] == "make" and r.get("size")]
    s = mk[0]["size"]
    rows.append({"stage": stage, "raw MiB": round(s["raw"] / MiB, 1), "64 KiB pages": s["pages"], "all-zero pages": f"{s['zeroPages'] / s['pages']:.0%}",
                 "gzip MiB": round(np.median([r["size"]["gzip"] for r in mk]) / MiB, 1), "zstd MiB": round(np.median([r["size"]["zstd"] for r in mk]) / MiB, 1),
                 "zstd ratio": f"{s['raw'] / np.median([r['size']['zstd'] for r in mk]):.1f}x"})
size = pd.DataFrame(rows)
print(size.to_string(index=False))
""")

md("""
## 3. What changes between consecutive cells

Stage c (numpy loaded, 16 MB array held), then one cell at a time, with a full copy of memory after each. Changed
pages and blocks are counted against the copy before; pages the memory grew by count as changed. `changed zstd` is
the changed 64 KiB pages concatenated and compressed: what a delta image would cost to write. Three repeats; the
spread is shown where they differ.
""")

code("""
D = R["delta"]["rows"]
steps = [d["step"] for d in D[0]["deltas"]]
rows = []
for i, step in enumerate(steps):
    xs = [r["deltas"][i] for r in D if r.get("deltas")]
    f = lambda k: [x[k] for x in xs]
    rows.append({"cell": step, "heap MiB after": round(np.median(f("heapAfter")) / MiB, 1),
                 "64 KiB pages changed": spread(f("pages")), "of": int(np.median(f("pagesTotal"))),
                 "4 KiB blocks changed": spread(f("blocks")), "of ": int(np.median(f("blocksTotal"))),
                 "changed zstd KiB": spread([v / 1024 for v in f("changedZstd")]), "full image zstd KiB": spread([v / 1024 for v in f("fullZstd")])})
delta = pd.DataFrame(rows)
print(delta.to_string(index=False))
""")

md("""
## 4. Time: taking an image, restoring it, versus starting cold

Milliseconds, median [min-max] over five processes per row. `cold` is what a returning model pays today: boot, the
packages loaded the production way (one `loadPackage` call), the stage's cells rerun (imports and recomputation).
`restore` is the direct route: boot, the same packages loaded one at a time, read and decompress the image, overwrite
and repair. Neither includes the check cell. The make columns are the cost of taking an image inside a live kernel:
a copy of the memory, then compression (gzip and zstd measured separately on the same copy).
""")

code("""
rows = []
for stage in ["a", "c", "d", "e"]:
    mk = [r for r in T if r["stage"] == stage and r["kind"] == "make" and r.get("size")]
    rs = [r for r in T if r["stage"] == stage and r["kind"] == "restore-direct" and r.get("checks")]
    cd = [r for r in T if r["stage"] == stage and r["kind"] == "cold" and r.get("checks")]
    t = lambda rr, *ks: [sum(r["t"].get(k, 0) for k in ks) for r in rr]
    ok = sum(1 for r in rs if outcome(r, (mk[0]["checks"]["stage"]["value"])) == "EQUAL")
    rows.append({"stage": stage, "make: copy": spread(t(mk, "copy")), "make: gzip": spread([r["size"]["gzipMs"] for r in mk]), "make: zstd": spread([r["size"]["zstdMs"] for r in mk]),
                 "restore: boot": spread(t(rs, "boot")), "restore: loads": spread(t(rs, "load")), "restore: read+unzstd": spread(t(rs, "read", "decompress")), "restore: overwrite+repair": spread(t(rs, "overwrite")),
                 "restore total": spread(t(rs, "boot", "load", "read", "decompress", "overwrite")),
                 "cold: boot": spread(t(cd, "boot")), "cold: loads": spread(t(cd, "load")), "cold: cells": spread(t(cd, "setup")),
                 "cold total": spread(t(cd, "boot", "load", "setup")), "restores equal": f"{ok}/{len(rs)}"})
timing = pd.DataFrame(rows).set_index("stage").T
print(timing.to_string())
bi = [r for r in T if r["kind"] == "restore-builtin" and r.get("checks")]
cold_a = [r for r in T if r["stage"] == "a" and r["kind"] == "cold"]
print()
print("built-in route, stage a (no packages): boot from the image", spread([r["t"]["boot"] for r in bi]), "ms; a cold boot", spread([r["t"]["boot"] for r in cold_a]), "ms")
""")

md("""
## 5. What breaks, and whether it breaks cleanly

Stage x: no packages, a file object open for reading (its 18 bytes already in Python's read buffer) and one open for
writing with unflushed data, `random` seeded, JS references (`js.Object.new()`, `js.Date`, `js.JSON.parse`), and two
asyncio tasks pending when the image is taken (one on `asyncio.sleep`, one awaiting a JS promise), or the same tasks
cancelled before the image. One check per restoring process, so a crash in one check cannot hide another.
`expected` is the maker's own value after the image was taken.
""")

code("""
B = R["breaks"]["rows"]
mk = {r["case"]: r for r in B if r["variant"] == "make (expected values)"}
rows = []
for r in B:
    if r["variant"].startswith("make"): continue
    if r["case"] == "builtin":
        rows.append({"case": "builtin API", "variant": r["variant"], "check": "-", "expected": "-", "outcome": outcome(r)}); continue
    k = r["only"]
    e = ((mk[r["case"]].get("checks") or {}).get(k) or {}).get("value")
    rows.append({"case": r["case"], "variant": r["variant"], "check": k, "expected": (e or "")[:40].replace("\\n", "⏎"), "outcome": outcome(r, e, k).replace("\\n", "⏎")})
brk = pd.DataFrame(rows)
print(brk.to_string(index=False))
""")

md("""
## 6. Version binding: what must match between the image and the process restoring it

The built-in route stamps the core's `BUILD_ID` into the image and refuses another build. The direct route's guard
compares the function table's length and every shared library's name, order, memory base and table base, and the
address of `__main__.__dict__`, before it writes anything; `guard: False` overwrites anyway, to show what the guard
prevents. The image is stage c made with numpy then pillow loaded in two calls, hash seed 0, on the fork core.
""")

code("""
# Expected values: the direct rows against the guarded control's (same image, same core, same order); the built-in rows
# against stage a's own maker in the feasibility run (the same cells).
ctrl = next(r for r in R["binding"]["rows"] if r["case"].startswith("same core") and r.get("guard"))
exp_c = ctrl["checks"]["stage"]["value"]
exp_a = next(r for r in F if r["stage"] == "a" and r["route"] == "builtin" and r["step"] == "make")["checks"]["stage"]["value"]
bind = pd.DataFrame([{"case": r["case"], "guard": r.get("guard", "-"), "outcome": outcome(r, exp_a if r["case"].startswith("builtin") else exp_c)} for r in R["binding"]["rows"]])
print(bind.to_string(index=False))
""")

code("""
# Determinism of where the shared libraries land: the start-up set (stage e) loaded in fresh processes. A layout is the
# ordered list of (library, memory base, table base); `distinct` counts different layouts among the runs.
rows = []
for how, seq in [("one loadPackage call (production)", False), ("one package per call", True)]:
    for seed in [0, False]:
        rr = [r for r in R["determinism"]["rows"] if (r["seed"] is False) == (seed is False) and r["job"].get("sequential") == seq and r.get("layout")]
        if not rr: continue
        lay = {r["layout"]["layoutHash"] for r in rr}
        order = {r["layout"]["orderHash"] for r in rr}
        rows.append({"loading": how, "hash seed": "pinned (0)" if seed == 0 else "random", "runs": len(rr), "distinct load orders": len(order), "distinct layouts": len(lay)})
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
## Reading

The README states the answer and what a design would have to record; these cells only keep the numbers. Node is not
Chrome: the boot and load times, and the compression times, would differ in an extension worker (a different
wasm compiler tier and code cache, `DecompressionStream` instead of zlib, and no zstd there); the layout and the
crash-or-exception results are properties of the core and its JS glue and should carry over, but were not measured in a
browser.
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
out = HERE / "snapshot.ipynb"
if out.exists():
    # Keep the executed cells' metadata (execution timestamps) when the source is unchanged: the trap in notebooks.md.
    old = nbf.read(out, as_version=4)
    for c, o in zip(nb.cells, old.cells):
        if c.cell_type == o.cell_type and c.source == o.source:
            c.metadata = o.metadata
            if c.cell_type == "code":
                c.outputs, c.execution_count = o.outputs, o.execution_count
nbf.write(nb, out)
print(f"wrote {out.relative_to(HERE.parent.parent)}")
