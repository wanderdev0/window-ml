"""make-regression-baseline.py — builds regression-baseline.ipynb: the regression suite's pass rates, steps and tokens on
four local models on 2026-12-31, the figures a later run of the suite is compared with.

    node scripts/nb.mjs make notebooks/bench/regression-baseline.ipynb

The cells are written here; edit this file, not the notebook. Their numbers come from data/regression-baseline/runs.json,
extracted from the sweep's folder (NB_REFRESH=1 extracts again, from wherever `wmlnb.find_sweep` finds it).
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# The regression suite on four local models: a baseline (2026-12-31)

What does the shipped agent do on the regression suite today, so that a later change to a prompt or a tool has something
to be compared with? Five tasks (`tests/e2e/bench/specs/regression.bench.ts` collects them), four local models, 10 runs a
cell, every approval granted.

| task | what a pass needs |
| --- | --- |
| `csv-total` | the exact sum of a 3,000-row CSV column |
| `shadow-reveal` | a code behind a button in a shadow root |
| `spa-rendered` | the text a page shows only after its script ran |
| `show-me` | the browser brought to the page asked for |
| `find-out` | a fact from another page |

**What was fixed.** The extension at main `a53765080`; the server at `0.40.22-rc0-slop+30fdd5ca.llama.5d8b851ca`; the
model digests are in the first table. One driver model at a time, each unloaded before the next.

**What is not measured: speed.** The run was untimed. Other sessions' tests and a second model shared the box, so no
duration is extracted or reported.

**Order.** One run a cell came first and was read; the other nine followed. All ten are in the figures.
""")

code("""
import json, os, re, subprocess
from pathlib import Path
import pandas as pd
from scipy.stats import binomtest, fisher_exact
import wmlnb

# The checkout this notebook runs in (the kernel's cwd), not wmlnb.ROOT.
TOP = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True).stdout.strip())
HERE = TOP / "notebooks" / "bench"
EXTRACT = HERE / "data" / "regression-baseline" / "runs.json"
MODELS = ["gemma4:31b", "qwen4:latest", "qwen3.8-flash-next:vision", "dsv4-flash:q4kxl"]
TASKS = ["csv-total", "shadow-reveal", "spa-rendered", "show-me", "find-out"]
pd.set_option("display.width", 180)
pd.set_option("display.max_columns", 30)
pd.set_option("display.max_colwidth", 90)

# Read off the server before the first run (its model list).
DIGESTS = {
    "gemma4:31b": "6316f0629137b426c9d9b853ffc4c8209589f30ee39aebede6285096c0ff47e7",
    "qwen4:latest": "2590105c1e3ff8b0af8a47323af2ad954b1d4d547ff93b56ec765f9967d397cd",
    "qwen3.8-flash-next:vision": "f680b6f2f22edfb7d511e6b9469cd31090ff275255a314150951a7e977f012c6",
    "dsv4-flash:q4kxl": "cbf7031ea5435df0c780dd4f7b0273f8afdd7c54580a69866413396754ce0ce0",
}
pd.Series({m: d[:12] for m, d in DIGESTS.items()}, name="digest").to_frame()
""")

md("""
## The runs, pinned

One row per run. Pass, steps and errors come from `cell.json`. The tokens are recomputed for every run from its recorded
events (`events.json`) with the bench's current reader (`tokenCost`, `tests/e2e/bench/metrics.mjs`), because the sweep ran
on the reader before #3074, which missed a sub-call that arrived after its step. No answer text is kept.
""")

code("""
TOKENS_JS = (
    'import fs from "node:fs"; import { tokenCost } from "./tests/e2e/bench/metrics.mjs"; '
    'const files = JSON.parse(fs.readFileSync(0, "utf8")); '
    'console.log(JSON.stringify(files.map((f) => { const j = JSON.parse(fs.readFileSync(f, "utf8")); const ev = Array.isArray(j) ? j : j.events; '
    'const subs = ev.map((e) => e.subUsage).filter(Boolean).sort((a, b) => b.calls - a.calls)[0]; '
    'return { tokens: tokenCost(ev), late: ev.filter((e) => e.kind === "agent-spend").length, readers: Object.fromEntries((subs?.byModel ?? []).map((m) => [m.model, m.calls])) }; })));'
)

def read_runs():
    cells = sorted(wmlnb.find_sweep("regression").glob("*/*/r*/cell.json"))
    out = subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e", TOKENS_JS], cwd=TOP, capture_output=True, text=True, check=True,
                         input=json.dumps([str(c.parent / "events.json") for c in cells])).stdout
    rows = []
    for c, t in zip(cells, json.loads(out)):
        j = json.loads(c.read_text()); m = j["measurement"]
        rows.append({"model": j["combo"]["model"], "task": j["taskId"], "repeat": j["repeat"], "passed": m["succeeded"], "error": m["error"],
                     "hit_cap": m["hitCap"], "steps": m["steps"], "prompt": t["tokens"]["prompt"], "completion": t["tokens"]["completion"],
                     "sub": t["tokens"]["sub"], "sub_as_logged": m["tokens"]["sub"], "late": t["late"], "readers": t["readers"]})
    return rows

rows = wmlnb.extract(EXTRACT, read_runs, source={"sweep": "regression", "run": "2026-12-31", "files": "cell.json and events.json of each run"})
runs = pd.DataFrame(rows)
display(pd.DataFrame(wmlnb.provenance(EXTRACT)))
assert len(runs) == 200 and (runs.groupby(["model", "task"]).size() == 10).all()
print(len(runs), "runs;", int(runs.error.notna().sum()), "errors;", int(runs.hit_cap.sum()), "at the step cap")
""")

md("""
## The three runs that were replaced

The rule: a run that ends with 0 steps because its browser never opened did not reach the model. It is a fault of the
machine that ran the bench, not a result, and is replaced once. A run that reached the model is never repeated, whatever
it answered. The runner works this way by itself (a finished run is reused, an errored one is not). The rule was written
down on the evening of the run, after two of the three faults had been seen and before any run was replaced.

The replacement wrote over the run's folder, so of the three originals the runner's log lines are what is left. They are
pinned below as logged, with the counts the runner printed at the end of each pass.
""")

code("""
PASSES = HERE / "data" / "regression-baseline" / "passes.json"

def read_passes():
    # The runner's own output, one file per model for the first pass and one for the rest (NB_LOGS: their folder).
    out = []
    for f in sorted(Path(os.environ["NB_LOGS"]).glob("night-*-*.log")):
        lines = [l.strip() for l in f.read_text().splitlines()]
        model = next(m for m in MODELS if re.sub(r"[:.]", "_", m) in f.name)
        faults = []
        for l in lines:
            if l.startswith("\u2716 model="):
                faults.append(re.sub(r"https?://\\S+", "<url>", l))
            elif l.startswith("BENCH DONE"):
                n = {k: int(v) for k, v in re.findall(r"(ran|cached|ok|errors)=(\\d+)", l)}
                out.append({"model": model, "asked": int(re.search(r"runs=(\\d+)", l)[1]), **n, "faults": faults})
                faults = []
    return out

passes = pd.DataFrame(wmlnb.extract(PASSES, read_passes, source={"files": "the runner's printed output for each pass, 2026-12-31"}))
passes["model"] = pd.Categorical(passes.model, MODELS)
passes["order"] = passes.asked * 100 + passes.cached
passes = passes.sort_values(["model", "order"]).drop(columns="order").reset_index(drop=True)
for line in passes.faults.explode().dropna():
    print(line)
passes.drop(columns="faults")
""")

code("""
faults = passes.faults.explode().dropna()
launched, recorded = int(passes.ran.sum()), len(runs)
assert len(faults) == passes.errors.sum() == 3 and faults.str.contains("0 steps").all()
assert launched == recorded + len(faults)
# Every pass reused all the runs that had finished before it, so none of those was run again.
for m, g in passes.groupby("model", observed=True):
    done = 0
    for r in g.itertuples():
        assert r.cached == done, (m, r)
        done = r.ok
    assert done == 50
assert (runs.steps > 0).all()
print(f"{launched} runs launched = {recorded} that reached the model, each kept, + {len(faults)} that did not, each replaced once")
""")

md("""
## Are the ten runs of a cell ten draws?

The intervals and the comparison below treat them as independent draws. The bench sent no temperature and no seed (no run's
record holds a sampling setting), so each driver ran at what the server serves for it. `gemma4:31b` and `qwen4:latest`
have a temperature of 1 in their model file and no seed. The model files of `qwen3.8-flash-next:vision` and
`dsv4-flash:q4kxl` set no sampling parameter, so the server's built-in defaults applied; their values were not read. The
model files were read on the evening of the run, after it ended.

Had a model answered the same way every time, ten runs would be one draw. The table counts the distinct (steps, completion
tokens) pairs among each cell's ten runs.
""")

code("""
pairs = runs.groupby(["task", "model"])[["steps", "completion"]].apply(lambda g: len(g.drop_duplicates()))
one_draw = pairs[pairs == 1]
print("cells whose ten runs are one draw, their intervals void:", ", ".join(f"{t} / {m}" for t, m in one_draw.index) or "none")
print(f"distinct pairs per cell: {pairs.min()} to {pairs.max()} of 10")
assert one_draw.empty   # the sentence below holds only then
pairs.unstack().loc[TASKS, MODELS]
""")

md("""
Every cell varies, so no interval is void on this ground. That rules out ten copies of one run; it does not prove the
runs independent.
""")

md("""
## Pass rates

Passes out of 10 per cell, and out of 50 per model, with the exact (Clopper-Pearson) 95% interval.
""")

code("""
def interval(k, n):
    ci = binomtest(int(k), int(n)).proportion_ci(0.95, method="exact")
    return f"{k}/{n} [{ci.low:.2f}, {ci.high:.2f}]"

cell = runs.groupby(["task", "model"]).passed.agg(["sum", "size"])
table = cell.apply(lambda r: interval(r["sum"], r["size"]), axis=1).unstack().loc[TASKS, MODELS]
total = runs.groupby("model").passed.agg(["sum", "size"]).apply(lambda r: interval(r["sum"], r["size"]), axis=1)
table.loc["all five"] = total[MODELS]
table
""")

code("""
for n in (10, 50):
    print(f"{n} of {n} passed: the failure rate is below {1 - 0.05 ** (1 / n):.3f} (exact one-sided 95% bound)")
""")

md("""
**A cell at 10 of 10 only bounds its failure rate near 0.26; it does not show that the task never fails.**
""")

md("""
## What a later run could show

The most passes a later run of the same size could have and still differ from this one at p < 0.05 (Fisher's exact test,
two-sided, one comparison, no correction for looking at several cells). The test counts both runs' uncertainty, so a cell at
10 of 10 is read as the bound above allows, not as a rate of 1.
""")

code("""
def most_that_differs(k, n):
    lower = [x for x in range(k) if fisher_exact([[k, n - k], [x, n - x]]).pvalue < 0.05]
    return max(lower) if lower else None

rows = [{"compared": f"one cell, {t}, {m}", "now": f"{int(r['sum'])}/{int(r['size'])}", "a drop shows at or below": most_that_differs(int(r["sum"]), int(r["size"]))} for (t, m), r in cell.iterrows()]
one = pd.DataFrame(rows).groupby(["now", "a drop shows at or below"]).size().rename("cells").reset_index()
per_model = pd.DataFrame([{"model": m, "now": f"{int(g.passed.sum())}/{len(g)}", "a drop shows at or below": most_that_differs(int(g.passed.sum()), len(g))} for m, g in runs.groupby("model")])
display(one, per_model)
""")

md("""
So ten runs a cell separate only large differences, and a cell that already passes every time cannot show an improvement
in its pass rate. The pooled row mixes five different tasks: it can say that something got worse, not what.
Steps and tokens, below, still have room to move in both directions.
""")

md("""
## Steps

Median tool steps per run, with the smallest and largest of the ten.
""")

code("""
spread = lambda s: f"{s.median():g} ({s.min():g}-{s.max():g})"
runs.groupby(["task", "model"]).steps.apply(spread).unstack().loc[TASKS, MODELS]
""")

md("""
## Tokens

Per run, median (smallest-largest), in thousands: the driver's prompt and completion tokens over all its calls, and the
calls its tools made to another model. Each model counts with its own tokenizer, so compare a model with itself, not with
another. A prompt token is counted every time it is sent, cached or not.
""")

code("""
k = lambda s: f"{s.median() / 1000:.1f} ({s.min() / 1000:.1f}-{s.max() / 1000:.1f})"
for col in ("prompt", "completion"):
    print(col, "tokens, thousands")
    display(runs.groupby(["task", "model"])[col].apply(k).unstack().loc[TASKS, MODELS])
subs = runs.assign(any_sub=runs["sub"] > 0).groupby("model").agg(runs_with_sub_calls=("any_sub", "sum"), sub_tokens=("sub", "sum")).loc[MODELS]
subs["readers"] = [dict(pd.DataFrame(list(runs[runs.model == m].readers)).sum().astype(int)) if any(runs[runs.model == m].readers) else {} for m in MODELS]
subs
""")

code("""
print("runs with an `agent-spend` event (spend that arrived outside a step):", int((runs.late > 0).sum()), "of", len(runs))
print("runs whose sub-call tokens differ between the old reader and this one:", int((runs["sub"] != runs.sub_as_logged).sum()))
""")

md("""
**Limit on the tokens.** A sub-call that reported its spend after the harness had closed the browser is in no file, so no
reader can count it.

**The models that read pictures.** A driver that cannot see hands a picture to a reader, and some tools ask a small
utility model. The table above names them: for those runs the result is the driver's together with its reader's.

## Comparing a later run with this one

Run the suite with the same four models and 10 repeats, and check the model digests and the server's version first: if
either moved, a difference is not the extension's alone. Do not add new runs to these cells.
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
nbf.write(nb, HERE / "regression-baseline.ipynb")
