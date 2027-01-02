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
ITEMS = ["feasibility", "delta", "timing", "breaks", "binding", "determinism", "fs-state", "first-import"]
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

md("""
# Chrome (slice 0)

The same direct route, measured in Chromium instead of Node. A stand-in worker (`chrome/snap-worker.ts`, driven by
`chrome-harness.mjs`) runs the product's own boot pieces (the lockdown in `getPyodide`'s order, the `/files` mount, the
lazy tooling loads) as a dedicated worker at the extension's origin, in Playwright's Chromium with the built extension
loaded. One laptop, one browser build; the same stages and the same sequential package order as the Node sections.
Every figure below is read from `data/chrome-<item>.json`, pinned by `pin_chrome.py`; milliseconds unless a column says
otherwise.
""")

code("""
import sys
sys.path.insert(0, str(HERE))
from pin_chrome import pinned
CH = {i: pinned(i) for i in ["reach", "layout", "feasibility", "lockdown", "breaks", "compress", "timing"]}
CHR = pinned("restricted") if (DATA / "chrome-restricted.json").exists() else None
CHR_NAMES = ["reach", "layout", "feasibility", "lockdown", "breaks", "compress", "timing"] + (["restricted"] if CHR else [])
print(pd.DataFrame(wmlnb.provenance(*[DATA / f"chrome-{i}.json" for i in CHR_NAMES]))[["extract", "sha256", "extracted_at", "commit", "item"]].to_string(index=False))
e, m = CH["reach"]["env"], CH["reach"]["machine"]
print()
print("env:", json.dumps(e)[:300])
print(f"machine: {m['cpu'].split()[0]} silicon class, {m['cores']} cores, {m['memGB']} GB; node {m.get('node', '-')} ({m['platform']}/{m['arch']}); extension renderer pids sampled: {CH['timing']['pids']}")
med = lambda xs: float(np.median([x for x in xs if x is not None])) if any(x is not None for x in xs) else float("nan")
mm = lambda xs: f"{min(xs):.0f} / {np.median(xs):.0f} / {max(xs):.0f}"
""")

md("""
### Reach: which internals the worker can touch

One row per internal name the snapshot code needs (`py._module`, `py._api`, `FS`, and the web-platform globals),
and what `typeof` says about it in the worker, after the lockdown ran and with no lockdown.
""")

code("""
rr = {r["lockdown"]: r["out"]["reach"] for r in CH["reach"]["runs"]}
reach = pd.DataFrame({"name": list(rr[True]), "after lockdown": list(rr[True].values()), "no lockdown": [rr[False].get(k) for k in rr[True]]})
print(reach.to_string(index=False))
""")

md("""
### Layout: does one build give one layout across boots

The start-up set (stage e) booted in fresh workers under the product boot, in the four combinations of one package per
call or one call, and a pinned or a random hash seed. `distinct` counts different hashes among the boots; load time is
boot-to-loaded-packages (boot + load), min / median / max.
""")

code("""
rows = []
for v in dict.fromkeys(r["variant"] for r in CH["layout"]["runs"]):
    rr = [r["out"] for r in CH["layout"]["runs"] if r["variant"] == v]
    rows.append({"variant": v, "boots": len(rr), "distinct layoutHash": len({o["layout"]["layoutHash"] for o in rr}),
                 "distinct orderHash": len({o["layout"]["orderHash"] for o in rr}),
                 "load ms min/median/max": mm([o["t"]["load"] for o in rr])})
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### Seeds: one layout per random seed, and what slice 1's start costs

Slice 1 of the spec. The start-up set booted under three random non-zero seeds with one package per call (`seq`), and as
it was before slice 1 (`today`: one call, random seed). Taken in turn, every second round in the opposite order. A layout
here is the function table's length, the heap's size, every library with its bases, and the address of `__main__`'s dict.
Times are min / median / max in ms; `start` is boot + load + lockdown.
""")

code("""
SD = pinned("seeds")
lay = lambda o: json.dumps(o["layout"], sort_keys=True)
rows = []
def seed_row(name, runs):
    o = [r["out"] for r in runs]
    rows.append({"variant": name, "boots": len(o), "distinct layouts": len({lay(x) for x in o}), "load ms": mm([x["t"]["load"] for x in o]),
                 "start ms": mm([x["t"]["boot"] + x["t"]["load"] + x["t"]["lockdown"] for x in o])})
for v in dict.fromkeys(r["variant"] for r in SD["runs"]):
    seed_row(v, [r for r in SD["runs"] if r["variant"] == v])
for parity, order in ((0, "first order"), (1, "opposite order")):
    seed_row(f"today, {order}", [r for r in SD["runs"] if r["variant"] == "today" and r["round"] % 2 == parity])
    seed_row(f"seq, {order}", [r for r in SD["runs"] if r["variant"] != "today" and r["round"] % 2 == parity])
print(pd.DataFrame(rows).to_string(index=False))
print("load average when it started:", SD["machine"]["load1"])
""")

md("""
### Restart: an image restored in another launch of the browser

Each image is made under its own random seed, written to IndexedDB, the browser closed, and restored in a new worker of
a second launch on the same profile. The last row is the control: the restoring boot used another seed.
""")

code("""
RS = pinned("restart")
rows = []
for r in RS["runs"]:
    t = r["out"]["t"]
    rows.append({"kind": r["kind"], "stage": r["stage"], "verdict": r["verdict"][:60], "gzip MB": round(r["bytes"] / 1e6, 1) if r.get("bytes") else None,
                 "take ms (copy + gzip)": round(r["make"]["t"]["copy"] + r["make"]["t"]["gzip"]) if r.get("make") else None,
                 "restore ms over a boot": round(t["decompress"] + t["overwrite"] + t["check"]) if "overwrite" in t else None})
print(pd.DataFrame(rows).to_string(index=False))
print("same extension id in both launches:", RS["idFirst"] == RS["idSecond"])
""")

md("""
### Feasibility: make, then restore twice

Per stage, one image taken and restored in two fresh workers, no lockdown and no `/files` (the Node driver's conditions);
the verdict compares the restore's check expression with the maker's.
""")

code("""
rows = [{"stage": r["stage"], "restore 1": r["verdict"][0], "restore 2": r["verdict"][1]} for r in CH["feasibility"]["runs"]]
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### Lockdown: the product boot in both workers

Stages a, c and e under the product boot (lockdown, `/files`, lazy loads). `keepBoot` true keeps the restoring
worker's own boot-time JS references, false rebinds by path or makes them dead; `lockdown-late` reaches the internals
through `py` after the lockdown. Columns joined by `/` are the two restores; `filesFresh`, `filesDead` and
`lockdownHolds` are the restore's check values (cut to 24 characters).
""")

code("""
def cv(o, k):
    c = (o.get("checks") or {}).get(k)
    return "not run" if c is None else (c["value"] if c.get("ok") else "ERR " + str(c.get("error")))[:24].replace("\\n", "⏎")
rows = []
for r in CH["lockdown"]["runs"]:
    o = [x["out"] for x in r["restores"]]
    j = lambda f: " / ".join(str(f(x)) for x in o)
    rows.append({"kind": r["kind"], "stage": r["stage"], "verdicts": " / ".join(r["verdict"]),
                 "bootHiwireSame": j(lambda x: x.get("bootHiwireSame")), "harnessPtrSame": j(lambda x: x.get("harnessPtrSame")),
                 "filesFresh": j(lambda x: cv(x, "filesFresh")), "filesDead": j(lambda x: cv(x, "filesDead")),
                 "lockdownHolds": j(lambda x: cv(x, "lockdownHolds")), "fdsTaken": j(lambda x: x.get("fdsTaken"))})
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### Breaks: README's what-breaks rows, under the product boot

One check per restoring worker (stage x); the verdict is the restore's outcome against the maker's, then the check's own
value. The `noKeepBoot` rows rebind the boot's JS references by path only.
""")

code("""
rows = [{"kind": r["kind"], "verdict": " | ".join(r["verdict"]).replace("\\n", "⏎")[:120]} for r in CH["breaks"]["runs"]]
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### Compress: the browser's compression formats on each image

Three makes per stage, each image compressed and decompressed with `CompressionStream` in all three formats; the
secret scan is 200 values; sha256 is `crypto.subtle` over the image. Median over the repeats.
""")

code("""
rows = []
for stage in ["a", "c", "d", "e"]:
    oo = [r["out"] for r in CH["compress"]["runs"] if r["stage"] == stage]
    f = lambda fmt, k: med([o["formats"][fmt][k] for o in oo])
    raw_, gz = med([o["size"]["raw"] for o in oo]), med([o["size"]["gzip"] for o in oo])
    rows.append({"stage": stage, "n": len(oo), "raw MiB": round(raw_ / MiB, 1), "gzip MiB": round(gz / MiB, 2), "ratio": f"{raw_ / gz:.1f}x",
                 "gzip comp ms": round(f("gzip", "compressMs")), "deflate comp ms": round(f("deflate", "compressMs")), "deflate-raw comp ms": round(f("deflate-raw", "compressMs")),
                 "gzip decomp ms": round(f("gzip", "decompressMs")), "deflate decomp ms": round(f("deflate", "decompressMs")), "deflate-raw decomp ms": round(f("deflate-raw", "decompressMs")),
                 "scan ms": round(med([o["scan"]["ms"] for o in oo]), 1), "scan % of gzip comp": f"{med([o['scan']['ms'] for o in oo]) / f('gzip', 'compressMs'):.0%}",
                 "sha256 ms": round(med([o["t"]["sha256"] for o in oo]), 1), "zero pages": f"{med([o['zeroPages']['zero'] / o['zeroPages']['pages'] for o in oo]):.0%}"})
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### Timing: make, restore and a cold start

Median over five make+restore pairs per stage (the restore runs the product boot with `keepBoot`). `make copy` is the
whole-memory copy, `make gzip` the compression of it; `chunked gzip` is a make that compresses the memory in pieces with
no whole copy. The cold role is today's path in the same browser: boot, the stage's packages in one call, the cells; it
records no total, so the last column is the sum of its parts.
""")

code("""
TM = CH["timing"]["runs"]
rows = []
for stage in ["a", "c", "d", "e"]:
    pr = [r for r in TM if r["kind"] == "timing" and r["stage"] == stage]
    ch = [r["out"] for r in TM if r["kind"] == "timing-chunked" and r["stage"] == stage]
    cd = [r["out"] for r in TM if r["kind"] == "timing-cold" and r["stage"] == stage]
    mk, rs = [r["make"]["t"] for r in pr], [r["restores"][0]["out"]["t"] for r in pr]
    cht, cdt = [x["t"] for x in ch], [x["t"] for x in cd]
    g = lambda xs, k: (lambda v: "-" if v != v else round(v))(med([x.get(k) for x in xs]))
    rows.append({"stage": stage, "pairs": len(pr), "make copy": g(mk, "copy"), "make gzip": g(mk, "gzip"),
                 "restore boot": g(rs, "boot"), "restore load": g(rs, "load"), "restore lockdown": g(rs, "lockdown"), "restore decompress": g(rs, "decompress"),
                 "restore overwrite": g(rs, "overwrite"), "restore check": g(rs, "check"), "restore total": g(rs, "total"),
                 "chunked gzip": g(cht, "gzip"),
                 "cold boot": g(cdt, "boot"), "cold load": g(cdt, "load"), "cold lockdown": g(cdt, "lockdown"), "cold setup": g(cdt, "setup"), "cold check": g(cdt, "check"),
                 "cold sum": round(med([sum(x["t"].get(k, 0) for k in ["boot", "load", "lockdown", "setup", "check"]) for x in cd]))})
print(pd.DataFrame(rows).set_index("stage").T.to_string())
print()
# Peak RSS of the extension renderer process (ps, 50 ms samples), the take's window: peak minus the last sample before it.
def grow(o):
    w = (o.get("rss") or {}).get("take")
    return None if not w or w.get("before") is None else (w["peak"] - w["before"]) / 1024
rows = []
for stage in ["a", "c", "d", "e"]:
    wh = [grow(r["make"]) for r in TM if r["kind"] == "timing" and r["stage"] == stage]
    ck = [grow(r["out"]) for r in TM if r["kind"] == "timing-chunked" and r["stage"] == stage]
    rows.append({"stage": stage, "whole copy: peak - before MB (median)": round(med(wh)), "whole n": sum(x is not None for x in wh),
                 "chunked: peak - before MB (median)": round(med(ck)), "chunked n": sum(x is not None for x in ck),
                 "raw image MB": round(med([r["make"]["size"]["raw"] for r in TM if r["kind"] == "timing" and r["stage"] == stage]) / 1e6)})
print("peak RSS growth during the take; method: ps rss of the extension renderer process, 50 ms samples (the sampler only counts samples inside the take marks, so a take shorter than the interval can read 0)")
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### The compressor, whole against chunked, and Node's zstd

Per stage: the seconds a take costs (a whole copy then gzip, or gzip in chunks), the gzip bytes, and the RSS growth
from the table above. The Node columns are the Node sections' own pinned makes (`data/timing.json`: the copy plus
zlib gzip, or the copy plus zstd, at default levels), a different engine on the same machine class; no zstd is
available in the extension.
""")

code("""
NT = R["timing"]["rows"]
rows = []
for stage in ["a", "c", "d", "e"]:
    pr = [r for r in TM if r["kind"] == "timing" and r["stage"] == stage]
    ch = [r for r in TM if r["kind"] == "timing-chunked" and r["stage"] == stage]
    nm = [r for r in NT if r["stage"] == stage and r["kind"] == "make" and r.get("size")]
    ms = lambda xs: med(xs) / 1000
    row = {"stage": stage, "take s, whole (copy + gzip)": round(ms([r["make"]["t"]["copy"] + r["make"]["t"]["gzip"] for r in pr]), 2),
           "take s, chunked gzip": round(ms([r["out"]["t"]["gzip"] for r in ch]), 2),
           "gzip MiB, whole": round(med([r["make"]["size"]["gzip"] for r in pr]) / MiB, 2), "gzip MiB, chunked": round(med([r["out"]["size"]["gzip"] for r in ch]) / MiB, 2),
           "RSS growth MB, whole": round(med([grow(r["make"]) for r in pr])), "RSS growth MB, chunked": round(med([grow(r["out"]) for r in ch]))}
    if nm:
        row.update({"Node take s, copy + zstd": round(ms([r["t"]["copy"] + r["size"]["zstdMs"] for r in nm]), 2), "Node zstd MiB": round(med([r["size"]["zstd"] for r in nm]) / MiB, 2),
                    "Node take s, copy + gzip": round(ms([r["t"]["copy"] + r["size"]["gzipMs"] for r in nm]), 2)})
    rows.append(row)
print(pd.DataFrame(rows).to_string(index=False))
""")

md("""
### Restricted mode and a suspended coroutine

Takes with restricted mode loaded (stage r): between cells, while a restriction is in force (inside a restricted
`os.listdir`) and inside a lifted call (`glob.glob`); and a coroutine suspended on an await at the take (`coro-suspended`).
Each is restored twice under the product lockdown and probed by behaviour: a probe row is the probe's result in the maker
and in each restore of that take.
""")

code("""
if CHR is None:
    print("not pinned yet: data/chrome-restricted.json does not exist")
else:
    RR = CHR["runs"]
    print(pd.DataFrame([{"kind": r["kind"], "stage": r["stage"], "verdicts": " / ".join(v.replace("PythonError: Error in sys.excepthook:", "PythonError (excepthook)").replace("\\n", " ")[:50] for v in r["verdict"])} for r in RR]).to_string(index=False))
    print()
    # What the take cost where it was taken inside a call: the steps run so far, the copy, the heap copied.
    print(pd.DataFrame([{"kind": r["kind"], "steps at the take": r["make"]["takeInHook"]["steps"], "copy ms": r["make"]["takeInHook"]["copyMs"],
                         "heap MiB": round(r["make"]["takeInHook"]["heap"] / MiB, 1), "take cell": r["make"].get("takeCell", {}).get("value")}
                        for r in RR if r["make"].get("takeInHook")]).to_string(index=False))
""")

code("""
def errline(o):
    \"\"\"The first meaningful line of a restore's error: the one after 'Original exception was', else the first line.\"\"\"
    t = str(o.get("error") or o.get("workerError") or o.get("fatal") or "?")
    if "Original exception was" in t:
        lines = [l for l in t.split("Original exception was:", 1)[1].splitlines() if l.strip() and not l.startswith((" ", "Traceback"))]
        if lines: return lines[0][:110]
    return t.splitlines()[0][:110]
if CHR is None:
    print("not pinned yet")
else:
    take = [r for r in RR if r["kind"].startswith("restricted-")]
    mk_probes = [r["make"]["checks"]["probes"] for r in take]
    same = all(p == mk_probes[0] for p in mk_probes)
    print("maker's probes identical across the three takes:", same)
    sh = lambda v: ("-" if v is None else v).replace("\\n", "⏎")[:60]
    rows = []
    for p in mk_probes[0]:
        row = {"probe": p, "maker": sh(mk_probes[0][p])}
        for r in take:
            k = r["kind"].removeprefix("restricted-")
            for i, x in enumerate(r["restores"], 1):
                pr = (x["out"].get("checks") or {}).get("probes")
                row[f"{k} restore {i}"] = sh(pr.get(p)) if pr else f"(no checks: {errline(x['out'])})"[:60]
        rows.append(row)
    print(pd.DataFrame(rows).to_string(index=False))
    print()
    # The stage check of each restore (the same expression the maker ran), where the probes could not run.
    for r in take:
        for i, x in enumerate(r["restores"], 1):
            st = (x["out"].get("checks") or {}).get("stage")
            print(f"{r['kind']} restore {i}: stage check", "not run: " + errline(x["out"]) if st is None else ("ok" if st.get("ok") else ("FATAL " if st.get("fatal") else "") + str(st.get("error"))))
    print()
    co = next((r for r in RR if r["kind"] == "coro-suspended"), None)
    if co:
        c = lambda o: ((o.get("checks") or {}).get("coro") or {}).get("value")
        print("coroutine result, maker:   ", c(co["make"]))
        for i, x in enumerate(co["restores"], 1):
            print(f"coroutine result, restore {i}:", c(x["out"]), "(same as maker)" if c(x["out"]) == c(co["make"]) else "(DIFFERENT)")
    print()
    bt = next((r for r in take if r["kind"] == "restricted-between"), None)
    st = bt["make"].get("restrictedState") if bt else None
    if st:
        keys = ["changedBytes", "changedPages4k", "heapBase", "changedBelowHeapBase", "growth", "hiwireAdded"]
        print(pd.DataFrame([{k: st.get(k) for k in keys}]).to_string(index=False))
""")

md("""
# 8. Filesystem state and packages loaded after boot

Node, the shipped fork core, one Pyodide per step (`measure-snapshot.mjs fs-state`, `fs-state-child.mjs`): a whole-heap
image (`HEAP8`, written back over a fresh boot's memory, no other repair) and what the filesystem holds after it. The
`/files` mount of the real worker was not reproduced: it is built by the worker's own code over the session's file
tree, which this harness does not run (section 7 runs the mount in Chromium).
""")

code("""
FS = R["fs-state"]
row = lambda measure, role: next(r for r in FS["rows"] if r["measure"] == measure and r["role"] == role)
mk, rs = row("fs", "make"), row("fs", "restore")
print(f"core fork: BUILD_ID {FS['cores']['fork']['buildId'][:16]}…, wasm {FS['cores']['fork']['wasmBytes']:,} bytes; measured {FS['date']}")
print("mounts at boot:", mk["mountsAtBoot"], "| heap bytes:", f"{mk['heapBytes']:,}", "| marker bytes:", f"{mk['markerBytes']:,}")
print()
print(pd.DataFrame([
    {"question": "copies of a 64 KiB file's bytes in HEAP8 after Python wrote it", "value": mk["heapHitsAfterWrite"]},
    {"question": "copies of its first 32 bytes in HEAP8", "value": mk["heapHitsFirst32Bytes"]},
    {"question": "control: copies once Python also holds the bytes as an object", "value": mk["heapHitsControlPythonHoldsCopy"]},
    {"question": "the file reads back from MEMFS in the maker", "value": mk["markerReadsBackFromMemfs"]},
    {"question": "the MEMFS node's contents buffer is HEAP8's buffer", "value": mk["nodeContentsIsHeapBuffer"]},
]).to_string(index=False))
""")

code("""
paths = list(row("mounts", "make")["before"])
print(pd.DataFrame([{"path": p, "maker": row("mounts", "make")["before"][p], "after the restore": row("mounts", "restore")["after"][p]} for p in paths]).to_string(index=False))
print()
b, a = rs["before"], rs["after"]
print(pd.DataFrame([
    {"state": "files in /tmp", "maker": [t["p"] for t in mk["tree"] if t["p"].count("/") == 2 and t["p"].startswith("/tmp")], "fresh boot, before": b["tmp"], "after the restore": a["tmp"]},
    {"state": "working directory (FS.cwd / os.getcwd)", "maker": mk["cwd"], "fresh boot, before": b["cwd"], "after the restore": f"{a['cwd']} / {a['pyCwd']}"},
    {"state": "umask (Python)", "maker": mk["pyUmaskOctal"], "fresh boot, before": "-", "after the restore": a["pyUmaskOctal"]},
    {"state": "symlink /tmp/lnk exists", "maker": True, "fresh boot, before": False, "after the restore": a["symlinkExists"]},
    {"state": "next free descriptor (FS.nextfd)", "maker": mk["nextFd"], "fresh boot, before": b["nextFd"], "after the restore": a["nextFd"]},
]).to_string(index=False))
""")

code("""
print("descriptors the maker held:", json.dumps(mk["pyFds"]), "| after the restore Python still says:", a["pyFds"])
print()
print(pd.DataFrame([
    {"call": k, "maker would read": mk["expected"].get(k.split(" ")[0] + "_" + ("next" if k.startswith("rf") else "read")), "after the restore, no repair": a["reads"][k.split(" ")[0]]}
    for k in ["rf readline", "rb read(8)"]
] + [{"call": "af write + flush", "maker would read": "-", "after the restore, no repair": a["reads"]["af"]}]).to_string(index=False))
print()
print("after recreating files and reopening the descriptors at their numbers and positions:")
print(pd.DataFrame([{"check": k, "value": v} for k, v in rs["repaired"].items()]).to_string(index=False))
""")

code("""
lz = {r["role"]: r for r in FS["rows"] if r["measure"] == "lazy"}
print("maker: loadedPackages", lz["make"]["loadedPackages"], "| libraries", lz["make"]["libs"])
print()
print(pd.DataFrame([{
    "restoring boot": {"norepl": "does not load pytz", "replay": "loads pytz after boot, then overwrites"}[k],
    "layout identical to the image's": lz[k]["layoutIdentical"],
    "loadedPackages (JS)": lz[k]["loadedPackagesAfter"],
    "import pytz": lz[k]["importPytz"],
    "pytz.timezone('Pacific/Auckland')": lz[k]["timezoneLookup"],
    "import pytz.reference": lz[k]["importSubmodule"],
    "site-packages/pytz in MEMFS": lz[k]["sitePackagesPytz"],
} for k in ["norepl", "replay"]]).T.to_string(header=False))
""")

md("""
## 9. Libraries loaded after the start

Node, the shipped fork core (`measure-snapshot.mjs first-import`, `first-import-child.mjs`). An installed wheel's compiled
libraries load at their first import. Two wheels the core ships play the installed ones over a start that loaded numpy
only; each row compares the worker that would be saved with a fresh one repeating its loads. Then the shipped packages,
moved to `/shared/packages` as the worker moves them: does importing them load any library the start had not?
""")

code("""
FI = R["first-import"]
def case(rs):
    s = [r["same"] for r in rs]
    return {"repetitions": len(rs), "all the same answer": len({json.dumps({k: sorted(v) if isinstance(v, list) and v and isinstance(v[0], str) else v for k, v in x.items()}) for x in s}) == 1,
            "libraries (saved, fresh)": tuple(s[0]["count"]), "missing": len(s[0]["missing"]), "moved": len(s[0]["moved"]), "table length equal": s[0]["table"]}
by = {}
for r in FI["rows"]:
    if r.get("same"): by.setdefault(r["case"], []).append(r)
print(f"measured {FI['date']}")
print(pd.DataFrame([{"case": k, **case(v)} for k, v in by.items()]).to_string(index=False))
""")

code("""
sh = [r["shipped"] for r in FI["rows"] if r.get("shipped")]
print(pd.DataFrame([{"compiled files": x["soOnDisk"], "asked for": x["asked"], "refused": len(x["failed"]), "libraries before": x["libsBefore"], "after": x["libsAfter"], "new": len(x["newLibs"])} for x in sh]).to_string(index=False))
print()
print("refused:", ", ".join(sh[0]["failed"]))
""")

md("""
## 10. The shipped path by memory size

The built extension in headless Chromium (`product-sizes.mjs`): one cell fills memory, the turn ends, the worker is saved
and shut, and the next cell runs in another worker that was given the state. The two limits and the save's deadline were
raised in a scratch copy of the build; nothing else differs from what ships. `easy` holds consecutive integers, `hard`
random ones. The control is the same cell in a fresh worker with nothing to give back. Memory is the extension renderer's
RSS (`ps`, every 50 ms).
""")

code("""
PS = wmlnb.extract(DATA / "product-sizes.json", lambda: json.loads((Path(SCRATCH) / "raw" / "product-sizes.json").read_text()),
                   source={"script": "notebooks/python-snapshot/product-sizes.mjs", "raw": "$SNAP_SCRATCH/raw/product-sizes.json"})
done = [r for r in PS["runs"] if not r.get("error")]
def med(xs, k=1000, d=1): return f"{np.median(xs) / k:.{d}f} [{min(xs) / k:.{d}f}-{max(xs) / k:.{d}f}]"
rows = []
for size, fill in dict.fromkeys((r["targetMiB"], r["fill"]) for r in PS["runs"]):
    g = [r for r in done if (r["targetMiB"], r["fill"]) == (size, fill)]
    rows.append({"memory MiB": round(np.median([r["heapMiB"] for r in g])), "contents": fill, "equal": f"{sum(bool(r['same'] and r['restored']) for r in g)} of {sum((r['targetMiB'], r['fill']) == (size, fill) for r in PS['runs'])}",
                 "save s": med([r["takeMs"] for r in g]), "stored MiB": round(np.median([r["stored"] for r in g]) / MiB),
                 "restored first cell s": med([r["restoredCellMs"] for r in g]), "fresh first cell s": med([r["freshCellMs"] for r in g]),
                 "restore peak over no worker, MiB": med([r["restoreMem"]["renderer"]["peak"] - r["emptyMem"] for r in g], 1, 0), "save growth, MiB": med([r["takeMem"]["renderer"]["peak"] - r["takeMem"]["renderer"]["start"] for r in g], 1, 0)})
print(f"measured {PS['date']}, {PS['env']['chromium'][-60:]}, {PS['machine']['cores']} cores, {PS['machine']['memGB']} GB")
print(pd.DataFrame(rows).to_string(index=False))
print()
for r in PS["runs"]:
    if r.get("error"): print(f"not finished: {r['targetMiB']} MiB asked for, {r['fill']}, repetition {r['rep']}: {r['error']}")
print("the 1.6 GiB series was", PS["bigRunEnded"])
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
