"""make-op-cost.py — builds op-cost.ipynb: how long can a whole step budget of ONE read-only dialect operation take?

    .venv/bin/python notebooks/readonly/make-op-cost.py && node scripts/nb.mjs run notebooks/readonly/op-cost.ipynb

Edit this file, not the notebook. The numbers come from data/op-cost/before.json and after.json, which
`op-cost-bench.mjs` printed.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# How long can a whole step budget of one operation take?

The read-only dialect stops a script after `STEP_BUDGET` = 3,000,000 steps, and charges a host call for the elements or
characters it works through (`docs/dev/readonly-exec.md`, "Halting"). If an operation takes t microseconds of CPU and is
charged s steps, a script that does nothing else runs for 3 t / s seconds before it is stopped. A rate is sound for a target
T when 3 t / s <= T for every operation; the target is 10 s.

Every operation of `tests/fixtures/dialect-ops.mjs` is called in a loop over a large value (900,000 elements, 7.2 million
characters, 100,000 keys), its set-up subtracted. *Before* is main at abc5c3ab3 (the four rows that print a
string: main at da7b9cce0), *after* is the branch that set the rates.

Re-run: `node --import tsx notebooks/readonly/op-cost-bench.mjs [--root <a checkout of main>]`. CPU time, one machine
(M-series laptop), other work running beside it: read a factor of two as noise.
""")

code("""
import json
import pandas as pd
import matplotlib.pyplot as plt
from pathlib import Path

D = Path("data/op-cost") if Path("data/op-cost").exists() else Path("notebooks/readonly/data/op-cost")
TARGET = 10
load = lambda f: pd.DataFrame(json.loads((D / f).read_text())["rows"]).set_index("name")
before, after = load("before.json"), load("after.json")
df = before.add_suffix("_before").join(after.add_suffix("_after"))
print(len(df), "operations;", int((df.budgetSeconds_before > TARGET).sum()), "over the target before,", int((df.budgetSeconds_after > TARGET).sum()), "after")
print("slowest before: %.0f s   slowest after: %.1f s" % (df.budgetSeconds_before.max(), df.budgetSeconds_after.max()))
""")

md("## Every operation: seconds of CPU a whole budget of it takes")

code("""
pd.set_option("display.max_rows", None)
t = df[["budgetSeconds_before", "budgetSeconds_after", "us_after", "steps_before", "steps_after"]].sort_values("budgetSeconds_before", ascending=False)
t.round(2)
""")

md("""
## Before against after

A point under the diagonal got cheaper for the person waiting; one under the horizontal line meets the target. A call on a Set
or a Map moved without a change of its charge: what a receiver is was asked by tests that throw, several times a call, and is
now remembered per object.
""")

code("""
fig, ax = plt.subplots(figsize=(6, 4), dpi=80)
p = df[(df.budgetSeconds_before > 0) & (df.budgetSeconds_after > 0)]
ax.scatter(p.budgetSeconds_before, p.budgetSeconds_after, s=12, c="#7570b3")
lo, hi = 0.02, 20_000
ax.plot([lo, hi], [lo, hi], color="#8c8c8c", lw=1)
ax.axhline(TARGET, color="k", ls="--", lw=1)
ax.set_xscale("log"); ax.set_yscale("log")
ax.set_xlabel("before (s of CPU a budget)"); ax.set_ylabel("after")
fig.tight_layout()
display(fig)
plt.close(fig)
""")

md("""
## Could a script that finishes today be stopped by the new rates?

`charge-recount.mjs` bounds each recorded cell's new cost from its recorded steps and per-call charges. Over the bench's 8,167
distinct run exports (2026-11-29 to 2026-12-25): 1,063 JavaScript cells ran inside the dialect, 499 of them recorded their
steps, and none of the 499 could reach the budget. The most any used was 418 steps, the median 8.

What this does not show:

- **Tables.** None of the 499 called a table method, so the recount says nothing about their new charge. By arithmetic, the
  largest call (1,000,000 cells) costs 31,250 steps, so a script may make 96 of them, and 960 over a table of 100,000 cells.
- **Cells on a page.** The other 564 inside cells ran in the page, where no step count is kept.
- **Large real pages.** Bench tasks run mostly on small ones.
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "op-cost.ipynb")
print("wrote", HERE / "op-cost.ipynb")
