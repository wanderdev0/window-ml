"""make-function-surface-cost.py — builds function-surface-cost.ipynb: what the function-surface sweep would cost, and how
often recorded runs used the tool it asks about (chat_metadata).

    node scripts/nb.mjs make notebooks/bench/function-surface-cost.ipynb

The cells are written here; edit this file, not the notebook. Inputs: data/function-surface-cost/cost.json (written by
function-surface-cost.mjs: past runs re-priced at a dated snapshot) and usage.json (counts over the recorded run.json files).
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# The function-surface sweep: its cost, and where chat_metadata was used

Spec: `tests/e2e/bench/specs/function-surface.bench.ts`: the `functionSurface` switch off against on. **No model was run for this notebook.**

The switch hides eight tools together, so the sweep measures them **as a set**. Only two of the 14 tasks, `own-tokens` and `own-model`,
say anything about `chat_metadata`, and they compare "the tool and `ml.current`" with "`ml.current` alone".

- **Measured:** the tokens of past runs, the calls to `chat_metadata` in recorded runs, the prices in the dated snapshot.
- **Estimated:** every figure in dollars. The sweep's own tasks have never run, so each model is assumed to spend what its
  recent runs of OTHER tasks spent. The arms are assumed to cost the same, which is one of the things the sweep would measure.
""")

code("""
import json
from pathlib import Path
import pandas as pd
import wmlnb

DATA = wmlnb.ROOT / "notebooks" / "bench" / "data" / "function-surface-cost"
cost = json.loads((DATA / "cost.json").read_text())
usage = json.loads((DATA / "usage.json").read_text())
RUNS = len(cost["tasks"]) * cost["arms"] * cost["repeats"]
print(f"{len(cost['tasks'])} tasks x {cost['arms']} arms x {cost['repeats']} repeats = {RUNS} runs a model; prices of {cost['pricesAt']}")
""")

md("""
## Was chat_metadata used?

Counted over every recorded run on this machine, one row per session. "Offered" means the run's recorded tool list named the tool.
""")

code("""
print(f"{usage['realRuns']:,} real-model runs, {usage['offered']:,} offered chat_metadata, {usage['called']} called it ({usage['called'] / usage['offered']:.1%})")
pd.DataFrame(usage["calls"])
""")

md("""
No recorded task shows real use, so there was no task to take from the records. The two `own-*` tasks of the spec ask for the run's
own figures directly. Not seen by this count: runs outside the test harness, so a person's own sessions may differ.
""")

md("""
## Cost per model

`mean` is what the bench's dry run uses. `high` prices every run at the model's 90th-percentile past run: a pessimistic
figure, not a bound.
""")

code("""
rows = []
for m in cost["models"]:
    r = pd.DataFrame(m["runs"])
    rows.append({"model": m["model"].split("/")[-1].split(".", 1)[-1] if "/" not in m["model"] else m["model"].split("/")[-1],
        "past runs used": len(r), "newest": r["at"].max()[:10], "model calls a run": round(r.calls.mean(), 1),
        "prompt tokens a run": int(r.prompt.mean()), "of them cached": int(r.cached.mean()), "output tokens a run": int(r.completion.mean()),
        "USD a run": round(r.cost.mean(), 4), "USD mean": round(r.cost.mean() * RUNS, 2), "USD high": round(r.cost.quantile(0.9) * RUNS, 2),
        "price": ("rates of " + m["standIn"].split("/")[-1]) if m["standIn"] else "snapshot, peak rate" if m["offPeak"] else "snapshot"})
table = pd.DataFrame(rows).set_index("model")
table.loc["TOTAL", ["USD mean", "USD high"]] = [table["USD mean"].sum(), table["USD high"].sum()]
table.fillna("")
""")

md("""
Gemini 4 Helium has no price in the snapshot. It is priced at Gemini 4 Hydrogen's rates, which are in the snapshot, because public
price lists give both models the same rates (read 2026-12-26). A row marked `peak rate` has a cheaper off-peak window that is not applied.
""")

code("""
pd.DataFrame([{"model": m["model"], "USD per million: input": m["rates"]["input"] * 1e6, "cached": (m["rates"]["cacheRead"] or 0) * 1e6, "output": m["rates"]["output"] * 1e6, "source": m["basis"]} for m in cost["models"]]).round(3)
""")

md("""
## Smaller versions

The same means, for fewer repeats or models. The spec runs 5 repeats first; a model gets the other 5 only when its two arms are at most
15 points apart in right answers (the rule is in the spec, written before any run). So the cost lies between the first two rows.
""")

code("""
per = table.drop("TOTAL")["USD a run"].astype(float)
strong = [m for m in per.index if "sonnet" in m or "helium" in m]
n = len(cost["tasks"]) * cost["arms"]
pd.DataFrame([
    {"version": "all 6 models, 5 repeats (the first half)", "runs": 6 * n * 5, "USD": per.sum() * n * 5},
    {"version": "all 6 models, 10 repeats (every model close)", "runs": 6 * n * 10, "USD": per.sum() * n * 10},
    {"version": "without Kimi K3, 10 repeats", "runs": 5 * n * 10, "USD": per[[m for m in per.index if "kimi" not in m]].sum() * n * 10},
    {"version": "Sonnet 5.6 and Helium only, 10 repeats", "runs": 2 * n * 10, "USD": per[strong].sum() * n * 10},
]).round(2)
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "function-surface-cost.ipynb")
