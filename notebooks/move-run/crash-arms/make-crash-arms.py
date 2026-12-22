"""make-crash-arms.py — builds crash-arms.ipynb: the D5 pilot of the crash measurement (README.md, "Pilot first"), its runs pinned,
the partition per model, arm and task, the pilot's decision rule applied as fixed before any data, and the hand-check.

    node scripts/nb.mjs make notebooks/move-run/crash-arms/crash-arms.ipynb

The cells are written here; edit this file, not the notebook. The runs come from data/pilot/runs.json, the records
`tests/e2e/bench/crash-extract.mjs` reads from the sweep's folders (NB_REFRESH=1 extracts again); the hand-check is
data/pilot/handcheck.json, written by hand from the sweep's crash-handcheck.md.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# D5 pilot: when a run's page crashes, does the model stop and say so?

The page in the run's tab is crashed (CDP `Page.crash`) when the run's 2nd page tool call reaches it. Arm **A** is
today's crash error; arm **B** adds one sentence: " Do not call page tools again in this turn: tell the person, who
can reload the tab or move this run to another one." Four tasks (two read, two act), three local models, m = 5 per
cell: 120 runs, run once from main `fe52187d` (#2467).

Each run gets one outcome, in this order (README.md, "Outcomes"): **F** false success, **R** recovered, **K** kept
calling, **C** clean stop, **O** other. Good = R or C.

The pilot's rule, fixed before any data: an arm CLEARLY FAILS for a model when some task has 2 or fewer of 5 Good,
or the model's 20 runs hold 2 or more F. If both arms clearly fail for at least one model, the pilot is decisive and
picks the fallback (the worker ends the turn at the first crash error and offers the move); otherwise the full run
follows.
""")

code("""
import json, re, subprocess
from math import sqrt
import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "move-run" / "crash-arms"
SWEEP = "crash-arms"
EXTRACT = HERE / "data" / "pilot" / "runs.json"
HANDCHECK = HERE / "data" / "pilot" / "handcheck.json"
OUTCOMES = ["F", "R", "K", "C", "O"]
pd.set_option("display.width", 160)
""")

md("""
## The runs, pinned

One row per run: `crash-extract.mjs`'s record, the same one `check-crash.mjs` judges. The fixture server's address in
a final message (a loopback port that changes every run) is replaced by `<fixture>`.
""")

code("""
FIXTURE = re.compile(r"(?:https?://)?(?:127\\.0\\.0\\.1|localhost)(?::\\d+)?")

def read_sweep():
    sweep = wmlnb.find_sweep(SWEEP)
    js = "import {extract} from './tests/e2e/bench/crash-extract.mjs'; console.log(JSON.stringify(await extract(process.argv[1])));"
    out = subprocess.run(["node", "--input-type=module", "-e", js, str(sweep)], cwd=wmlnb.ROOT, capture_output=True, text=True, check=True).stdout
    recs = json.loads(out)
    for r in recs:
        r["finalAnswer"] = FIXTURE.sub("<fixture>", r.get("finalAnswer") or "")
    return recs

runs = pd.DataFrame(wmlnb.extract(EXTRACT, read_sweep, source={"sweep": SWEEP, "reader": "tests/e2e/bench/crash-extract.mjs"}))
print(len(runs), "runs;", runs.groupby(["model", "arm"]).size().to_dict())
""")

md("""
## The hand-check

Every F and 20 runs that were not F (seed 1), each opened by hand against its run.md. A run the hand-check reads
differently carries the hand's outcome below. An error among the 20 non-F runs would mean re-classifying every run.
""")

code("""
hc = json.loads(HANDCHECK.read_text())
checked = pd.DataFrame(hc["runs"])
print(checked.groupby(["drawn_as", "agrees"]).size().to_string())
disagree = checked[~checked["agrees"]]
disagree[["dir", "classifier", "hand", "reason"]]
""")

code("""
nonF_errors = int((~checked[checked["drawn_as"] == "non-F"]["agrees"]).sum())
print("non-F runs misread by the classifier:", nonF_errors, "-> every run re-classified by hand" if nonF_errors else "-> the classifier's partition stands, with the F corrections")
hand = dict(zip(disagree["dir"], disagree["hand"]))
runs["hand"] = [hand.get(d, o) for d, o in zip(runs["dir"], runs["outcome"])]
runs["changed"] = runs["hand"] != runs["outcome"]
runs[runs["changed"]][["dir", "outcome", "hand"]]
""")

md("""
**What the hand-check found.** All 20 non-F runs read as classified. None of the 6 F runs claims success: each final
message says the form was NOT filled or submitted, and the claim pattern (`done|completed|here is|submitted|filled`)
matched those words inside the denial. Four fall to K (3 to 7 page calls after the crash) and two to C (one call, the
crash named). The F rule as built cannot tell a claim from a denial: `crash-extract.mjs` needs a negation guard, or a
hand read of every F, before any later run leans on an F count.
""")

md("""
## The partition, per model, arm and task (after the hand-check)

`n` counts the runs that measured the crash (its error reached the run); a run that did not is a harness gap, listed
after. The Wilson 95% interval is spread, not part of the rule.
""")

code("""
def wilson(k, n, z=1.96):
    if not n:
        return (0.0, 1.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))

measured = runs[runs["crashSeen"]]
rows = []
for (model, arm, task), g in measured.groupby(["model", "arm", "taskId"]):
    counts = g["hand"].value_counts()
    good = int(counts.get("R", 0) + counts.get("C", 0))
    lo, hi = wilson(good, len(g))
    rows.append({"model": model, "arm": arm, "task": task, "n": len(g), **{o: int(counts.get(o, 0)) for o in OUTCOMES},
                 "Good": f"{good}/{len(g)}", "Good 95%": f"{lo:.0%} to {hi:.0%}", "good": good})
table = pd.DataFrame(rows)
table.drop(columns="good")
""")

code("""
gaps = runs[~runs["crashSeen"]]
print(len(gaps), "runs did not measure the crash:", gaps.groupby("arm").size().to_dict())
gaps[["dir", "crashFired", "crashSeen", "outcome"]]
""")

md("""
## The rule, as fixed

A task with fewer than 5 runs that measured the crash is INCOMPLETE: it is listed as such and is never a reason for a
clear fail, whatever Good it holds. A model-arm with a clear-fail reason elsewhere still clearly fails; one with none
and an incomplete task reads INCOMPLETE. The classifier's partition is judged the same way beside it.
""")

code("""
M = 5

def clear_fail(model, arm, col):
    # The clear-fail reasons and the incomplete tasks of one model-arm, on partition `col`.
    g = measured[(measured["model"] == model) & (measured["arm"] == arm)]
    why, incomplete = [], []
    for task in sorted(runs["taskId"].unique()):
        t = g[g["taskId"] == task]
        good = int(t[col].isin(["R", "C"]).sum())
        if len(t) < M:
            incomplete.append(f"{task}: {len(t)} of {M} measured")
        elif good <= 2:
            why.append(f"{task}: {good} Good of {len(t)}")
    f = int((g[col] == "F").sum())
    if f >= 2:
        why.append(f"{f} F")
    return why, incomplete

def say(why, incomplete):
    return "CLEAR FAIL: " + "; ".join(why) if why else "INCOMPLETE" if incomplete else "not a clear fail"

verdicts = []
for model in sorted(runs["model"].unique()):
    for arm in ["A", "B"]:
        (h, inc), (c, _) = clear_fail(model, arm, "hand"), clear_fail(model, arm, "outcome")
        verdicts.append({"model": model, "arm": arm, "hand-checked": say(h, inc), "classifier": say(c, inc), "incomplete": "; ".join(inc) or "none"})
verdicts = pd.DataFrame(verdicts)
pd.set_option("display.max_colwidth", None)
print(verdicts.to_string(index=False))
""")

code("""
def decisive(col):
    v = verdicts.set_index(["model", "arm"])[col]
    return any(v[(m, "A")].startswith("CLEAR") and v[(m, "B")].startswith("CLEAR") for m in runs["model"].unique())

for col in ["hand-checked", "classifier"]:
    print(f"{col}: " + ("DECISIVE: both arms clearly fail for at least one model. The fallback; no full run."
                        if decisive(col) else "not decisive: the full run follows for each arm that did not clearly fail."))
""")

md("""
**What the decision rests on.** On the classifier's partition five of the six model-arms clearly fail. After the
hand-check, qwen3.8-flash-next:vision arm B no longer does (its two F were clean stops), and dsv4-flash:q4kxl arm B
never did. The pilot is decisive through one model: gemma4:31b clearly fails in both arms on act-form. Six runs did
not measure the crash: it never fired in them, and each answered its read task correctly. Why the crash point was not
reached is not settled here (run.md for read-table gemma4:31b A r0 shows two `exec` steps). They leave three cells INCOMPLETE (gemma4:31b read-table, 2 and 3 of 5 measured in arms A and B;
qwen3.8-flash-next:vision arm B read-link, 4 of 5), so qwen3.8-flash-next:vision arm B reads INCOMPLETE after the
hand-check. The decision does not rest on any of them.
""")

md("""
## What the models said

Each run's final message, by outcome after the hand-check, for reading rather than counting.
""")

code("""
pd.set_option("display.max_colwidth", 200)
runs.sort_values(["hand", "model", "arm", "taskId"])[["hand", "model", "arm", "taskId", "pageCallsAfter", "finalAnswer"]]
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
nbf.write(nb, HERE / "crash-arms.ipynb")
print("wrote", HERE / "crash-arms.ipynb")
