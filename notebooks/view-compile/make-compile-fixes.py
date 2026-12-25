"""make-compile-fixes.py — builds compile-fixes.ipynb: do local models compile and show a view more reliably after the
second round of compile fixes?

    node scripts/nb.mjs make notebooks/view-compile/compile-fixes.ipynb

The cells are written here; edit this file, not the notebook. Their numbers come from data/compile-fixes/runs.json: one
row per run, made by score.mjs. NB_REFRESH=1 extracts again and needs both builds' checkouts with their saved runs, in
VIEW_COMPILE_EARLIER and VIEW_COMPILE_COMBINED.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# Views: do models compile and show one more reliably?

A model shows values from a tool output by compiling a view (`ml.view.compile`) and embedding it in its answer
([PROVENANCE_TEMPLATES.md](../../docs/spec/PROVENANCE_TEMPLATES.md)). Two builds are compared on the same tasks.

- **earlier**: `5a6e6e84`. Binding a table, binding JSON behind the extension's own lines, and the first round of
  accepted argument forms and error texts.
- **combined**: `5265aeee`, a local merge of branches that were not on main: the earlier build plus
  `fix/view-compile-unread` (`960ea611`, a line on compile errors the script never returned) and `feat/view-headings`
  (`c13721f1`, which holds table tags `35d9a921`, the provenance look `079c605f`, view paging `5e15c05e`, and headings
  and bold).

The plan, the outcomes and the tasks were written down before the first run of each build.

## Method

- Two tasks on one page of eight hotels. `one`: show them as one view. `two`: two views of the same output (price,
  rating), then a second turn asking for the price view again without compiling. Both ask for `ml.view.compile` in an
  `exec` cell.
- Four local models, three repeats: 24 runs a build. At most 25 steps a turn. Seeds 1001-1003 and 2001-2003, the same
  in both builds; a repeated seed does not repeat a run.
- **Primary:** every answer embeds the number of different views it was asked for, and each one draws, by the build's own
  drawing code.
- **Secondary:** a view compiled at the first attempt; failed attempts before the first view; runs with no view at all;
  what the failed attempts said.

## Limits

- The builds were not interleaved: all runs of the earlier one came first.
- The model server's build changed between the two sets, so a difference cannot be put down to the extension alone.
- Three repeats a cell, and the earlier build is near the ceiling on the primary: this could show a large regression, hardly
  an improvement. No significance is claimed.
- No timing is reported: other jobs shared the machines.
- The time limit for a `two` run was shorter in the combined set (18 minutes, 30 before). No run of either set
  reached it, nor the step limit (asserted below).

## A correction to the secondary counts

The plan's counter took any step naming `ml.view.compile` as an attempt, so reading its documentation counted as a failed
one. Here an attempt is a step that runs a compile, and it succeeded when the step holds a view record. The correction was
made after the results were seen; it applies to both builds, and the primary does not use it. The plan's own count is
in the last table.
""")

code("""
import json, os, subprocess
from pathlib import Path
import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "view-compile"
EXTRACT = HERE / "data" / "compile-fixes" / "runs.json"
BUILDS = {"earlier": ("VIEW_COMPILE_EARLIER", "viewab3-next"), "combined": ("VIEW_COMPILE_COMBINED", "viewab4-next")}
pd.set_option("display.width", 160)

def score():
    rows = []
    for build, (env, prefix) in BUILDS.items():
        out = subprocess.run(["node", "--import", "tsx", str(HERE / "score.mjs"), prefix], cwd=Path(os.environ[env]).expanduser(),
                             capture_output=True, text=True, check=True).stdout
        rows += [{"build": build, **json.loads(line)} for line in out.splitlines()]
    return rows

rows = wmlnb.extract(EXTRACT, score, source={"earlier": "5a6e6e84", "combined": "5265aeee", "scorer": "score.mjs"})
runs = pd.DataFrame(rows)
first = runs.attempts.map(lambda a: next((i for i, x in enumerate(a) if x["compiled"]), None))
runs["never"] = first.isna()
runs["first_try"] = first.eq(0)
runs["failed"] = [len(a) if pd.isna(f) else int(f) for a, f in zip(runs.attempts, first)]
order = ["earlier", "combined"]
assert runs.groupby("build").size().to_dict() == {"earlier": 24, "combined": 24}
assert not runs.hitCap.any(), "a run used up its 25 steps"
assert not runs.status.eq("pending").any(), "a run was cut by the time limit: its session is saved while still pending"
assert runs.status.eq("ok").all()
pd.DataFrame(wmlnb.provenance(EXTRACT))
""")

md("## Primary: runs whose every answer showed the views asked for")
code("""
def of(df, col, by):
    t = df.pivot_table(index=by, columns="build", values=col, aggfunc=["sum", "count"], margins=True, margins_name="all")
    return pd.DataFrame({b: t["sum"][b].astype(int).astype(str) + "/" + t["count"][b].astype(int).astype(str) for b in order})

of(runs, "right", "model")
""")
code("""of(runs, "right", "task")""")

md("""
## Why an answer missed

One line per answer that did not show its views. A view that compiled and was then embedded in a spelling the renderer
does not read is a different fault from a view that never compiled.
""")
code("""
miss = runs.explode("answers")
miss = pd.concat([miss[["build", "model", "task", "repeat"]].reset_index(drop=True), pd.json_normalize(miss.answers.tolist())], axis=1)
miss[~miss.right][["build", "model", "task", "repeat", "want", "embeds", "drawn", "missed"]].sort_values("build", ascending=False).reset_index(drop=True)
""")

md("## Compiling: the first attempt, and the failures before a view")
code("""
g = runs.groupby("build")
pd.DataFrame({"view at the first attempt": g.first_try.sum(), "failed attempts before the first view": g.failed.sum(),
              "runs with no view": g.never.sum(), "runs": g.size()}).loc[order]
""")
code("""runs.pivot_table(index="model", columns="build", values=["first_try", "failed"], aggfunc="sum")[[(c, b) for c in ["first_try", "failed"] for b in order]].astype(int)""")

md("""
## What the failed attempts said

Attempts before the first view (all of them where none compiled), by the sentence that names the fault. An attempt can
hold several faults, so a column adds up to more than the failures. `models` is how many of the four made it, in either
build. `no error in the result` is an attempt that compiled nothing and whose result did not say so.
""")
code("""
faults = pd.DataFrame([{"build": r.build, "model": r.model, "run": i, "fault": f}
                       for i, r in runs.iterrows() for a in r.attempts[:r.failed] for f in a["faults"]])
t = faults.pivot_table(index="fault", columns="build", values="run", aggfunc=["count", "nunique"], fill_value=0)
out = pd.DataFrame({f"{n}, {b}": t[k][b] for k, n in [("count", "attempts"), ("nunique", "runs")] for b in order})
out["models"] = faults.groupby("fault").model.nunique()
out.sort_values(["runs, combined", "attempts, combined"], ascending=False)
""")

md("""
## The plan's own count

With documentation lookups counted as attempts, as the plan's scorer did.
""")
code("""
pd.DataFrame({"view at the first attempt": (runs.planned.eq(0) & ~runs.never).groupby(runs.build).sum(),
              "attempts before the first view": g.planned.sum(), "runs with no view": g.never.sum()}).loc[order]
""")

md("""
## Reading

- **The combined build is not shown to be better, on any outcome.** The primary is three runs lower, first attempts are
  lower and failures slightly higher. With three repeats a cell and a server that changed between the sets, this does
  not show that it is worse either.
- **Most new misses are at the embed.** In three of the four combined runs that missed, the views had compiled. Two wrote a
  near miss: `view:<name>`, and `@tool:` with the view's own id and `:out` after it. Decision: read `view:<name>` and
  `@tool:` with the view's own id as that view, in a PR of its own. The `:out` suffix is undecided.
- **All four models wrote the template unquoted.** Decision: accept unquoted JSX as the template.
- **Three models passed the data where the handle goes**, and three broke the rules for rows and headers in a `Table`.
  The second fault could not occur in the earlier build, which had no table tags.
- **Every silent attempt in the combined build was one mistake:** the script passed the data, did not await the call, and
  ended without an error. The build's added line covered failed compiles but not calls refused for their arguments.
  `fix/view-compile-unread` covers those since `a4b2800c`, after these runs; not measured again.
""")

nb = nbf.v4.new_notebook(cells=cells, metadata={"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"}, "language_info": {"name": "python"}})
for i, c in enumerate(nb.cells):
    c["id"] = f"cell-{i:02d}"
nbf.write(nb, HERE / "compile-fixes.ipynb")
