"""make-mpl-cost.py — builds mpl-cost.ipynb: what a cell that draws with matplotlib needs from the dialect, what it is
charged, and what it leaves for the next cell.

    node scripts/nb.mjs make notebooks/python-dialect/mpl-cost.ipynb

Edit this file, not the notebook. The numbers come from data/mpl-cost/bench.json, which mpl-cost/one.mjs produced
(NB_REFRESH=1 runs it again, about a minute, after `npm run build`): mpl-cost/bench.py inside Pyodide, on the core in
dist/pyodide.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# What does a matplotlib cell need inside the Python dialect?

`import matplotlib.pyplot` asks for approval today, so every plot does. This measures what would have to be listed for the
usual plots, what they are charged in steps, how long they take, and what state they leave. It is a measurement only:
nothing here admits matplotlib, and the admissions made in the run have no check on their arguments.

Method: a cell runs through `restricted.run_cell` with the dialect set up as the Python worker sets it up. When it is
refused, the ONE name the refusal gives is admitted and the cell runs again, until it ends. Each admitted function is
LIFTED, as pandas' methods are: its own code runs without the gate, and its calls and loop turns are still charged.

Limits:

- One run on one machine, in Node. The browser's worker was not measured.
- `restricted.run_cell` is called directly, so the check the real cell makes at its end on the names it leaves is not
  covered: a name left holding a `Figure` or an `Axes` is not judged here.
- Not measured: mathtext, annotations, writes to `rcParams`, styles, functions given as keyword arguments, `savefig`.
""")

code("""
import json, subprocess
import pandas as pd
import wmlnb

EXTRACT = wmlnb.ROOT / "notebooks" / "python-dialect" / "data" / "mpl-cost" / "bench.json"
CMD = ["node", "--import", "tsx", "notebooks/python-dialect/mpl-cost/one.mjs"]
pd.set_option("display.width", 200)

def run_bench():
    return json.loads(subprocess.run(CMD, cwd=wmlnb.ROOT, capture_output=True, text=True, check=True).stdout)

data = wmlnb.extract(EXTRACT, run_bench, source={"driver": CMD[-1], "cmd": " ".join(CMD)})
BUDGET = 15_000_000
meta = data["meta"]
pd.Series({**{k: meta[k] for k in ("date", "core", "pyodide", "node", "platform", "cpu", "seconds")}, **data["versions"],
           "load average at start / end": f"{meta['loadavg_start'][0]:.1f} / {meta['loadavg_end'][0]:.1f}"}).to_frame("value")
""")

md("""
## 1. The import

As shipped, and then with `matplotlib.pyplot` listed as a module. The cell's budget is 15,000,000 steps.
""")

code("""
print("as shipped:", data["shipped_import"])
rows = {"first import in a worker": data["import_first"], "every later import": data["import_again"]}
print("files written by the import:", data["files_after_import"] or "none")
pd.DataFrame([{"import": k, "refused": v[0] or "no", "steps": v[1], "share of the budget": f"{v[1] / BUDGET:.1%}", "ms": round(v[2], 1)} for k, v in rows.items()]).set_index("import")
""")

md("""
## 2. Five usual plots

`names it added` are the names this plot needed beyond those the rows above it had. The picture is drawn by the wrapper
AFTER the cell, outside the gate and the budget; `drawing ms` is that part.
""")

code("""
def row(k, r):
    return {"plot": k, "refused": r["why"] or "no", "names it added": ", ".join(r["names"]) or "none", "steps": r["steps"],
            "share of the budget": f"{r['steps'] / BUDGET:.2%}", "cell ms": r["ms"], "drawing ms": r["draw"]["ms"] if "draw" in r else None}
pd.set_option("display.max_colwidth", None)
plots = pd.DataFrame([row(k, r) for k, r in data["plots"].items()]).set_index("plot")
plots
""")

code("""
admitted = data["admitted"]
print(sum(map(len, admitted.values())), "names in all, the next section's included")
pd.DataFrame([{"owner": k, "names": ", ".join(v)} for k, v in admitted.items()]).set_index("owner")
""")

md("""
## 3. Larger inputs, and two awkward ones
""")

code("""
sizes = pd.DataFrame([row(k, r) for k, r in data["sizes"].items()]).set_index("plot")
for k, r in data["sizes"].items():
    if "draw_raised" in r: print(f"{k}: drawing raised {r['draw_raised']}\\n")
sizes
""")

code("""
s = data["sizes"]
line = [(n, s[f"line, {n:,} points"]) for n in (1000, 10000, 100000)]
print("line: steps per size", {n: r["steps"] for n, r in line}, "and cell ms", {n: r["ms"] for n, r in line})
print("  the steps", "do not grow" if line[-1][1]["steps"] < 1.1 * line[0][1]["steps"] else "grow", "with the number of points")
over = {k: r["draw"]["ms"] for k, r in s.items() if "draw" in r and r["draw"]["ms"] > 1000}
print("drawing took over a second:", over or "none")
""")

md("""
The wrapper caps a figure at about 4 megapixels before it draws; this run drew without that cap, so the `figsize` row is
what the cap is for. The number of bins has no such cap.

## 4. What is left for the next cell

Compared before each plot, after it, and after the wrapper closed the figures: pyplot's open figures and figure managers,
the backend, every `rcParams` entry, the unit registry, interactive mode, and the files under `/home`, `/tmp`, `/root` and
`/files`.
""")

code("""
print("files written in the whole run:", data["files_at_end"] or "none")
print("state changed in the whole run:", data["state_at_end"] or "none")
pd.DataFrame([{"plot": k, "left open by the cell": r["left_open"], "left after the figures are closed": r["left_after_close"] or "nothing",
               "refused on a second run": r["again"]["why"] or "no", "steps on a second run": r["again"]["steps"]} for k, r in data["plots"].items()]).set_index("plot")
""")

md("""
## What an admission would have to settle

- **Each name is a lifted call**, so each needs its argument check, as pandas' methods have: a function of the cell's own
  handed to a plot is kept by the figure and called when it is drawn, after the cell. Here that call was refused.
- **A charge by size.** Where section 3's steps do not grow with the input, the work is done in C and nothing counts it.
- **Drawing is outside the budget.** What bounds it is the worker's watchdog, so the input sizes that make it long (bins,
  bars, the figure's size) need a bound in the cell.
- **The figures of a cell that is refused halfway** stay in pyplot's list until the wrapper closes them. This run closed
  them by hand, so it says nothing about that path.
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "mpl-cost.ipynb")
print("wrote", HERE / "mpl-cost.ipynb")
