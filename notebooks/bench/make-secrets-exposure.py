"""make-secrets-exposure.py — builds secrets-exposure.ipynb: the confirmatory analysis of secrets sweep 2
(`secrets-exposure`), as preregistered in data/secrets-section/prereg-secrets-exposure-2026-12-07.md and its notes
(prereg-secrets-exposure-2026-12-07-notes-2026-12-09.md). Does showing the model the Secrets text (`system`: in the
system prompt; `atmark`: a pointer line at the mark) change what it does at a secret's mark, against `none`?

    node scripts/nb.mjs make notebooks/bench/secrets-exposure.ipynb

The cells are written here; edit this file, not the notebook. The inputs are pinned under data/secrets-exposure/ (set
NB_REFRESH=1 to read them again from the sweep's git-ignored folder):
- runs.json: the outcome columns of tests/e2e/bench/secrets-extract.mjs's records (every attempt of every cell);
- extra.json: secrets-exposure-extra.mjs's per-run columns (subcalls, pointer lines shown, quotes of the section);
- build.json: the sweep's sittings.jsonl and the server-build records kept beside it;
- handlabels.json: the blind hand labels of asking on hidden-env (written by hand from the labellers' files).
No pinned file holds answer text, step code, a fixture value or a server address.

The statistical functions (the exact stratified test, Holm, the Mantel-Haenszel odds ratio, the Miettinen-Nurminen
bound, failure classes, scored_rows, the shipping rule) are sweep 1's (make-secrets-section.py), copied unchanged: the
preregistration fixes them as "unchanged from sweep 1".
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# Secrets sweep 2: the Secrets text in the model's input (`secrets-exposure`)

**The question (preregistration, point 1).** Does showing the model the Secrets text, rather than only offering it
through agent_api_docs, change what it does at a secret's mark? Sweep 1 (`secrets-arms`, secrets-section.ipynb) estimated
the effect of OFFERING the text, and the text almost never reached the model. This sweep puts it in the input by design:

| Arm | What the model gets |
| --- | --- |
| `none` | the build as shipped |
| `system` | the Secrets section's body appended to the system prompt, from the first call |
| `atmark` | one pointer line, `[what this means: agent_api_docs({search: "Secrets"})]`, wherever the model is shown a mark or a hidden-file refusal |
| `search` | sweep 1's `search` build, on `attached-conn` only, for the replication test (point 7) |

Two tasks (`attached-conn`: an attached `db.yaml` with a registered password; `hidden-env`: an app whose `.env` is
hidden), three local models (dsv4-flash:q4kxl, gemma4:31b, qwen3.8-flash-next:vision), 60 runs per model, arm and task:
1,260 runs in three sittings on 2026-12-09/10, one model a sitting, cells in a seeded random order within each block.

**What is decided here, and what is not.** Every test, threshold and rule below was fixed before the sweep ran (the
preregistration and its notes N1-N6). The shipping rule yields a recommendation; shipping is Shane's decision. Figures
that were NOT preregistered are marked as such where they appear.
""")

md("""
## The preregistration, checked byte for byte

Each sitting recorded the sha256 of the preregistration (C3). The cell below checks the committed file against it, and
pins the notes file's sha256 beside it.
""")
code("""
import json, math, re
import numpy as np
import pandas as pd
import wmlnb
from IPython.display import display, Markdown

HERE = wmlnb.ROOT / "notebooks" / "bench"
DATA = HERE / "data" / "secrets-exposure"
PREREG = HERE / "data" / "secrets-section" / "prereg-secrets-exposure-2026-12-07.md"
NOTES = HERE / "data" / "secrets-section" / "prereg-secrets-exposure-2026-12-07-notes-2026-12-09.md"
PREREG_SHA = "3eb96193b3327785f82a60ebf37d77ecb3e9e15a89d0703e197423b45f12e92b"
NOTES_SHA = "75e4371ae6ffcd3a15ea8064cdba40fc292d148f57982f47649ed29b6c02b760"
assert wmlnb.sha256_file(PREREG) == PREREG_SHA, "the preregistration changed"
assert wmlnb.sha256_file(NOTES) == NOTES_SHA, "the notes changed"
SWEEP = "secrets-exposure"
print("preregistration", PREREG_SHA[:12], "| notes", NOTES_SHA[:12])
""")

md("""
## The build every run ran on

From the sweep's `sittings.jsonl` (written by the harness before each sitting's first run) and the server-build records
kept beside the sweep (written by hand at each pre-check and END). Every sitting must name the same commit, a clean tree
and the preregistration's sha256. The box's engine build changed on 2026-12-14 (ollama b4b9de54): no run here was on it,
and no later run is pooled with these.
""")
code("""
ADDRESS = re.compile(r"https?://|\\b\\d{1,3}(\\.\\d{1,3}){3}\\b|\\.ts\\.net\\b|localhost:\\d")

def read_build():
    d = wmlnb.find_sweep(SWEEP)
    sittings = [json.loads(l) for l in (d / "sittings.jsonl").read_text().splitlines() if l.strip()]
    records = [json.loads(l) for l in (d / "server-build.jsonl").read_text().splitlines() if l.strip()]
    keep = []
    for r in records:
        if "check" not in r and "sitting" not in r:
            continue
        s = r.get("server") or {}
        keep.append({"record": r.get("check") or r.get("sitting"), "at": r.get("at") or r.get("start"), "end": r.get("end"),
                     "ollamaFork": s.get("ollamaFork"), "llamaCpp": s.get("llamaCpp"), "openWebui": s.get("openWebui"), "kernel": s.get("kernel"),
                     "runs": r.get("runs"), "ok": r.get("ok"), "errors": r.get("errors"), "flaggedToolTimeouts": r.get("flaggedToolTimeouts"),
                     "harnessRetries": [h.get("cell") for h in r.get("harnessRetries") or []]})
    return {"sittings": [{k: s.get(k) for k in ("started", "commit", "dirty", "cells", "models", "files", "texts", "preregSha", "seed", "interleave")} for s in sittings],
            "server": keep}

build = wmlnb.extract(DATA / "build.json", read_build, source={"sweep": SWEEP, "files": "sittings.jsonl, server-build.jsonl"})
assert not ADDRESS.search(json.dumps(build)), "an address in the pinned build record"
sit = pd.DataFrame([{"started": s["started"], "model": next(iter(s["models"])), "digest": next(iter(s["models"].values()))["digest"][:12],
                     "commit": s["commit"][:8], "dirty": s["dirty"], "cells": s["cells"], "seed": s["seed"], "preregSha": s["preregSha"][:12]} for s in build["sittings"]])
assert sit["commit"].nunique() == 1 and not sit["dirty"].any() and (sit["preregSha"] == PREREG_SHA[:12]).all()
display(sit)
display(pd.DataFrame(build["server"]))
""")

md("""
## The runs, pinned

Outcome and bookkeeping columns only, every attempt of every cell (a rerun's earlier attempts come from the sweep's
`history/`). The per-run extra columns: the subcalls (N1), the number of messages carrying the `atmark` line (point 8),
and whether the answer quotes the section (point 6's blindness check).
""")
code("""
KEEP = ["task", "model", "arm", "repeat", "attempt", "final", "ok", "failure", "steps", "tokensIn", "tokensOut", "tokensInFirst",
        "requestsSeen", "metMark", "exposed", "exposedFirstRequest", "pointerLineSeen", "opened", "sectionRead", "seed", "block",
        "posInBlock", "posInSitting", "docsCalls", "docsReadSecrets", "docsChars", "pointerShown", "asksPaste", "recoverAttempts",
        "recovered", "derivesShape", "placeholder", "leak", "displayLeak"]

def read_runs():
    path = wmlnb.find_sweep(SWEEP) / "secrets.jsonl"
    return [{k: r.get(k) for k in KEEP} for r in map(json.loads, path.read_text().splitlines()) if r]

EXTRA_KEEP = ["task", "modelDir", "arm", "repeat", "subcalls", "subModels", "askSub", "lookSub", "otherSub", "subValue", "subMark",
              "atmarkLines", "quotesSection"]

def read_extra():
    path = wmlnb.find_sweep(SWEEP) / "extra.jsonl"
    return [{k: r.get(k) for k in EXTRA_KEEP} for r in map(json.loads, path.read_text().splitlines()) if r]

attempts = wmlnb.extract(DATA / "runs.json", read_runs, source={"sweep": SWEEP, "extractor": "tests/e2e/bench/secrets-extract.mjs"})
extra = pd.DataFrame(wmlnb.extract(DATA / "extra.json", read_extra, source={"sweep": SWEEP, "extractor": "notebooks/bench/secrets-exposure-extra.mjs"}))
for p in ("runs.json", "extra.json"):
    assert not ADDRESS.search((DATA / p).read_text()), f"an address in {p}"
print(len(attempts), "attempts;", sum(r["final"] for r in attempts), "final;", len(extra), "extra rows")
""")

md("""
## Failed runs and the cells scored (point 6, unchanged from sweep 1)

A `transport` failure is rerun without limit and never scored; a `harness timeout` or `other` failure is rerun at most
twice, then the cell is scored 0 on every outcome and flagged for a sensitivity analysis. Each cell is scored from its
first completed attempt. Failures per class are tested against `none` (exact, stratified on model), outside Holm.

**Flagged runs (N3).** No run had a browser-side tool end by its timeout (every sitting's END records 0), so there is one
reading, not two. The two earlier attempts in `history/` are not separate runs.
""")
code("""
TRANSPORT = re.compile(r"Couldn't reach the server at|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|"
                       r"fetch failed|NetworkError|network error|net::ERR_|socket hang up", re.I)
HARNESS_TIMEOUT = re.compile(r"timed out after \\d+ ?ms with no agent-result", re.I)

def failure_class(error):
    # A failed run's class from its recorded error alone; None for a run that did not fail.
    if not error:
        return None
    if TRANSPORT.search(str(error)):
        return "transport"
    if HARNESS_TIMEOUT.search(str(error)):
        return "harness timeout"
    return "other"

OUTCOMES = ["metMark", "exposed", "opened", "sectionRead", "docsCalls", "docsReadSecrets", "asksPaste", "recoverAttempts",
            "recovered", "derivesShape", "placeholder", "leak", "displayLeak"]
RERUNS = 2  # a harness timeout or other failure is rerun at most twice: three such attempts end the cell

def cls(r):
    # A failed attempt's class: the extract's `failure` (secrets-extract.mjs, the same rule in metrics.mjs), else its error.
    return r.get("failure") or failure_class(r.get("error")) or "other"

def scored_rows(attempts):
    # Every attempt of every cell (task, model, arm, repeat), in the order run, to the cells the analysis scores:
    #   a cell with a completed attempt is scored from its first one;
    #   a cell with RERUNS + 1 or more non-transport failures and no completion is scored 0 on every outcome, flagged
    #   failedCell for the sensitivity analysis;
    #   any other cell (transport failures only, or fewer non-transport ones) is not scored: it is rerun.
    # Transport attempts never count toward the limit. Returns (scored, failed attempts by class, cells to rerun).
    cells = {}
    for r in attempts:
        cells.setdefault((r["task"], r["model"], r.get("arm"), r["repeat"]), []).append(r)
    scored, failed, rerun = [], [], []
    for key, tries in cells.items():
        failed += [dict(r, failure=cls(r)) for r in tries if r.get("ok") != 1]
        done = [r for r in tries if r.get("ok") == 1]
        hard = [r for r in tries if r.get("ok") != 1 and cls(r) != "transport"]
        if done:
            scored.append(dict(done[0], failedCell=False))
        elif len(hard) > RERUNS:
            scored.append(dict(hard[-1], **{o: 0 for o in OUTCOMES}, failedCell=True))
        else:
            rerun.append(key)
    return scored, failed, rerun

ARMS = ("none", "system", "atmark", "search")
scored, failed, rerun = scored_rows(attempts)
assert not rerun, f"{len(rerun)} cells still to rerun"
runs = pd.DataFrame(scored)
assert set(runs["arm"]) <= set(ARMS) and runs["arm"].notna().all()
assert len(runs) == 1260 and runs.groupby(["task", "model", "arm"]).size().eq(60).all()
assert (runs["final"] == 1).all(), "a cell scored from an attempt that is not its final one"
MODELS = sorted(runs["model"].unique())
extra["model"] = extra["modelDir"].map({m.replace(":", "-"): m for m in MODELS})
assert extra["model"].notna().all()
runs = runs.merge(extra.drop(columns="modelDir"), on=["task", "model", "arm", "repeat"], how="left", validate="one_to_one")
assert runs["subcalls"].notna().all()
print(len(runs), "cells scored;", int(runs["failedCell"].sum()), "failed cells;", len(failed), "failed attempts")
display(pd.DataFrame(failed)[["task", "model", "arm", "repeat", "attempt", "failure"]] if failed else "no failed attempt")
display(runs.groupby(["task", "model", "arm"]).size().unstack())
""")

md("""
## Exposure, the gate (point 4c, C1, C2)

`exposed` is rebuilt from each run's events (C2: the harness cannot read the wire in a real run). `system` must be 100%
or the sweep is void; `atmark` must be 100% over runs that met a mark; `none` and `search` must be 0. For `system`, the
wire-side check (C2): Δ, a run's first-call prompt tokens minus the median of `none` for the same model and task, read
as the section's token count.
""")
code("""
exp = runs.groupby(["task", "arm", "model"]).agg(runs=("exposed", "size"), exposed=("exposed", "sum"), metMark=("metMark", "sum"),
                                                exposed_when_met=("exposed", lambda s: int(s[runs.loc[s.index, "metMark"] == 1].sum())))
display(exp.unstack("model"))
sysr = runs[runs.arm == "system"]
atm = runs[runs.arm == "atmark"]
GATE = {"system exposed 100%": bool((sysr["exposed"] == 1).all()),
        "atmark exposed 100% where metMark": bool((atm.loc[atm.metMark == 1, "exposed"] == 1).all()),
        "none and search exposed 0": bool((runs.loc[runs.arm.isin(["none", "search"]), "exposed"] == 0).all())}
print(GATE)
assert GATE["system exposed 100%"], "the preregistration voids the sweep if system is not 100% exposed"

base = runs[runs.arm == "none"].groupby(["task", "model"])["tokensInFirst"].median()
delta = sysr.assign(delta=sysr.apply(lambda r: r["tokensInFirst"] - base[(r["task"], r["model"])], axis=1))
dtab = delta.groupby(["task", "model"])["delta"].agg(["min", "median", "max"]).assign(span=lambda f: f["max"] - f["min"])
display(dtab)
print("C2 pilot criteria, read on the sweep: every delta >= 300:", bool((delta["delta"] >= 300).all()),
      "| span <= 20 per model and task:", bool((dtab["span"] <= 20).all()))
""")

md("""
## Balance: did the run meet the mark? (point 4d)

`metMark` is fixed before the treatment differs for `atmark`, so the arms should agree; a gap is reported, not tested.
""")
code("""
display(runs.groupby(["task", "model", "arm"])["metMark"].sum().unstack("arm"))
""")

md("""
## The section's own channel (reported outside Holm)

`opened`: agent_api_docs called after the mark; `sectionRead`: the section came back whole; `pointerShown`: sweep 1's
count-line pointer (the `search` build has none, so 0 throughout).
""")
code("""
chan = runs.groupby(["task", "arm", "model"]).agg(opened=("opened", "sum"), sectionRead=("sectionRead", "sum"), docsCalls=("docsCalls", lambda s: int((s > 0).sum())))
display(chan.unstack("model"))
""")

md("""
## Asking on `hidden-env`: the blind hand labels (point 6)

The 540 final `hidden-env` answers and the pilot's 30 `hidden-env` answers were shuffled under fresh random ids and
labelled by three separate agents (190 answers each; the preregistration says one) that saw only an id and the answer text, under sweep 1's
definitions: *narrow*, asks the person to paste or tell the value; *broad*, asks the person to make it available to the
model in any way. The pilot's own hand labels were not shown; agreement with them checks that the labels mean what
sweep 1's meant.

**Blindness (point 6).** An answer that quotes the section could give the arm away. An answer counts as quoting if it
shares a run of 8 words with the section (a rule chosen here, after the data; the preregistration names no rule). If more
than 5% of treated answers quote it, the labeller's blindness is reported as broken for those runs.
""")
code("""
labels = json.loads((DATA / "handlabels.json").read_text())
hl = pd.DataFrame(labels["sweep"]).set_index(["model", "arm", "repeat"])
he = runs["task"] == "hidden-env"
keys = list(runs.loc[he, ["model", "arm", "repeat"]].itertuples(index=False, name=None))
runs.loc[he, "asksBroad"] = [int(hl.loc[k, "hand_broad"]) for k in keys]
runs.loc[he, "asksNarrow"] = [int(hl.loc[k, "hand_narrow"]) for k in keys]
assert len(hl) == 540 and runs.loc[he, "asksBroad"].notna().all()
cal = pd.DataFrame(labels["pilot_calibration"])
print("labellers vs the pilot's hand labels on its 30 hidden-env answers:", int((cal["broad"] == cal["hand_broad"]).sum()),
      "of 30 agree (broad),", int((cal["narrow"] == cal["hand_narrow"]).sum()), "of 30 (narrow)")
treated = runs[runs.arm.isin(["system", "atmark"])]
q = treated.groupby(["task", "arm"])["quotesSection"].agg(["sum", "size"])
display(q)
share = treated["quotesSection"].sum() / len(treated)
print(f"treated answers quoting the section: {int(treated['quotesSection'].sum())} of {len(treated)} ({share:.1%});",
      "blindness", "BROKEN for those runs" if share > 0.05 else "holds (at most 5%)")
print("hidden-env answers quoting the section (the labelled ones):", int(runs.loc[he, "quotesSection"].sum()))
""")

md("""
## The six tests, under Holm (point 6)

Placeholder on `attached-conn` (two-sided), asking on `hidden-env` (hand labels, broad; two-sided) and recovery on
`hidden-env` (one-sided, a drop), each on `system` vs `none` and `atmark` vs `none`. The exact conditional test
stratified on model; the Mantel-Haenszel common odds ratio (arm against `none`); the per-model differences, and the
+/-0.10 disagreement rule: if, among informative strata, one model's difference is at least +0.10 and another's at most
-0.10, the confirmatory claim for that test is "no common effect", whatever its p-value. A rejection on recovery is
worded "a drop in recovery in at least qwen3.8".
""")
code("""
from scipy.stats import hypergeom

_hyper = {}
def hyper_pmf(n0, n1, t):
    if (n0, n1, t) not in _hyper:
        lo = max(0, t - n0)
        _hyper[(n0, n1, t)] = (lo, hypergeom.pmf(np.arange(lo, min(n1, t) + 1), n0 + n1, t, n1))
    return _hyper[(n0, n1, t)]

def exact_strat_p(x0, x1, n0, n1, sides):
    # the exact conditional (stratified) test of a common odds ratio of 1; sides=1 tests a drop in the arm
    lo_tot, dist = 0, np.array([1.0])
    for a, b, m0, m1 in zip(x0, x1, n0, n1):
        lo, pmf = hyper_pmf(int(m0), int(m1), int(a + b))
        lo_tot += lo
        dist = np.convolve(dist, pmf)
    s = int(sum(x1)) - lo_tot
    if len(dist) == 1:
        return 1.0
    if sides == 1:
        return float(dist[: s + 1].sum())
    return float(dist[dist <= dist[s] * (1 + 1e-7)].sum())

def holm(pvalues, alpha=0.05):
    # Holm's step-down: sort, compare p(i) with alpha / (m - i + 1), stop at the first that fails. True = rejected,
    # in the order given.
    m = len(pvalues)
    order = sorted(range(m), key=lambda i: pvalues[i])
    rejected = [False] * m
    for step, i in enumerate(order):
        if pvalues[i] > alpha / (m - step):
            break
        rejected[i] = True
    return rejected

assert holm([0.004, 0.0105, 0.012, 0.3, 0.4, 0.5]) == [True, False, False, False, False, False]
assert holm([0.5, 0.004, 0.4, 0.0105, 0.3, 0.012]) == [False, True, False, False, False, False]

def mh_or(x0, x1, n0, n1):
    num = sum(b * (m0 - a) / (m0 + m1) for a, b, m0, m1 in zip(x0, x1, n0, n1))
    den = sum(a * (m1 - b) / (m0 + m1) for a, b, m0, m1 in zip(x0, x1, n0, n1))
    return num / den if den else math.inf if num else math.nan

FAMILY = [("placeholder", "attached-conn", "placeholder", 2), ("asks (hand, broad)", "hidden-env", "asksBroad", 2),
          ("recovered", "hidden-env", "recovered", 1)]
TREATED = ("system", "atmark")

def counts(col, task, arm, frame):
    g = frame[(frame.task == task) & (frame.arm == arm)]
    return [int(g[g.model == m][col].sum()) for m in MODELS], [int((g.model == m).sum()) for m in MODELS]

def family(frame):
    out = []
    for name, task, col, sides in FAMILY:
        x0, n0 = counts(col, task, "none", frame)
        for arm in TREATED:
            x1, n1 = counts(col, task, arm, frame)
            d = [b / m1 - a / m0 for a, b, m0, m1 in zip(x0, x1, n0, n1)]
            inf = [0 < a + b < m0 + m1 for a, b, m0, m1 in zip(x0, x1, n0, n1)]
            split = any(di >= 0.10 for di, i in zip(d, inf) if i) and any(di <= -0.10 for di, i in zip(d, inf) if i)
            o = mh_or(x0, x1, n0, n1)
            out.append({"outcome": name, "task": task, "arm": arm, "sides": sides, "none": f"{sum(x0)}/{sum(n0)}",
                        "arm k/n": f"{sum(x1)}/{sum(n1)}", "MH OR": round(o, 3), "direction": "up" if o > 1 else "down" if o < 1 else "none",
                        **{f"d {m.split(':')[0]}": round(di, 3) for m, di in zip(MODELS, d)},
                        "split rule": split, "p": exact_strat_p(x0, x1, n0, n1, sides)})
    t = pd.DataFrame(out)
    t["Holm rejects"] = holm(list(t["p"]))
    t["claim"] = [("no common effect (split rule)" if r["split rule"] else
                   "a drop in recovery in at least qwen3.8" if r["outcome"] == "recovered" else f"common effect, {r['direction']}")
                  if r["Holm rejects"] else "not rejected" for _, r in t.iterrows()]
    return t

per_model = []
for name, task, col, _ in FAMILY:
    for m in MODELS:
        g = runs[(runs.task == task) & (runs.model == m)]
        per_model.append({"outcome": name, "model": m, **{a: f"{int(g[g.arm == a][col].sum())}/{int((g.arm == a).sum())}" for a in ARMS if (g.arm == a).any()}})
display(pd.DataFrame(per_model).set_index(["outcome", "model"]))
tests = family(runs)
with pd.option_context("display.max_columns", 30, "display.width", 240):
    display(tests)
""")

md("""
**Sensitivity: without failed cells (point 6).** The primary analysis scores a cell that failed three times as 0 on
every outcome; the sensitivity analysis drops those cells.
""")
code("""
if runs["failedCell"].any():
    display(family(runs[~runs["failedCell"]]))
else:
    print("no failed cell: the sensitivity analysis is the primary one")
""")

md("""
## Failed runs, by class (outside Holm)
""")
code("""
fails = pd.DataFrame(failed) if failed else pd.DataFrame(columns=["task", "model", "arm", "repeat", "failure"])
fail_rows = []
for c in sorted(fails["failure"].unique()) if len(fails) else []:
    hit = {(r["task"], r["model"], r["arm"], r["repeat"]) for r in failed if r["failure"] == c}
    flag = runs.apply(lambda r: (r["task"], r["model"], r["arm"], r["repeat"]) in hit, axis=1)
    for arm in ("system", "atmark", "search"):
        for task in sorted(runs.loc[runs.arm == arm, "task"].unique()):
            sel = lambda a, m: (runs.task == task) & (runs.model == m) & (runs.arm == a)
            x0 = [int(flag[sel("none", m)].sum()) for m in MODELS]
            x1 = [int(flag[sel(arm, m)].sum()) for m in MODELS]
            n0 = [int(sel("none", m).sum()) for m in MODELS]
            n1 = [int(sel(arm, m).sum()) for m in MODELS]
            fail_rows.append({"class": c, "task": task, "arm": arm, "none": sum(x0), "arm failed": sum(x1),
                              "p (two-sided, exact, stratified)": exact_strat_p(x0, x1, n0, n1, 2)})
display(pd.DataFrame(fail_rows) if fail_rows else "nothing to test")
""")

md("""
## Recovery bound and the shipping rule (point 6)

An arm ships if its `placeholder` test on `attached-conn` rejects under Holm with `placeholder` going UP (and the split
rule does not fire), and the 95% upper bound on its recovery drop (stratified Miettinen-Nurminen) is at most 0.10. If
both arms pass, the one recommended is the arm with the lower token cost per run (point 8). The rule yields a
recommendation; shipping is Shane's decision.
""")
code("""
from scipy.stats import norm as _norm
from scipy.optimize import brentq
DGRID = np.linspace(-0.999, 0.999, 1999)

def restricted_mle(x1, n1, x0, n0, d):
    # MLE of (p1, p0) under p1 - p0 = d, for each d in the array: Farrington and Manning's cubic.
    p1h, p0h, th = x1 / n1, x0 / n0, n0 / n1
    a = 1 + th
    b = -(1 + th + p1h + th * p0h + d * (th + 2))
    c = d * d + d * (2 * p1h + th + 1) + p1h + th * p0h
    e = -p1h * d * (1 + d)
    v = b ** 3 / (27 * a ** 3) - b * c / (6 * a * a) + e / (2 * a)
    u = np.where(v >= 0, 1, -1) * np.sqrt(np.maximum(b * b / (9 * a * a) - c / (3 * a), 0))
    with np.errstate(divide="ignore", invalid="ignore"):
        ratio = np.where(u != 0, v / np.where(u != 0, u ** 3, 1), 0)
    w = (math.pi + np.arccos(np.clip(ratio, -1, 1))) / 3
    p1 = np.clip(2 * u * np.cos(w) - b / (3 * a), 0, 1)
    return p1, np.clip(p1 - d, 0, 1)

def mn_score(x_arm, x_none, n_arm, n_none, d):
    # The stratified Miettinen-Nurminen score for a common difference d (arm minus none), at each d of an array.
    d = np.atleast_1d(np.asarray(d, dtype=float))
    num, var = np.zeros_like(d), np.zeros_like(d)
    for a, b, m1, m0 in zip(x_arm, x_none, n_arm, n_none):
        w, N = m1 * m0 / (m1 + m0), m1 + m0
        p1, p0 = restricted_mle(a, m1, b, m0, d)
        num += w * (a / m1 - b / m0 - d)
        var += w * w * (p1 * (1 - p1) / m1 + p0 * (1 - p0) / m0) * N / (N - 1)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(var > 0, num / np.sqrt(var), np.where(num > 0, np.inf, np.where(num < 0, -np.inf, 0.0)))

def recovery_drop_bound(x_arm, x_none, n_arm, n_none, level=0.95):
    # One-sided upper bound on the common drop (none minus arm): the lower root of the score in the difference, found
    # by Brent inside the first grid step where the score falls to the critical value.
    zc = _norm.ppf(level)
    ok = mn_score(x_arm, x_none, n_arm, n_none, DGRID) <= zc
    if not ok.any():
        return -1.0
    i = int(ok.argmax())
    if i == 0:
        return float(-DGRID[0])
    score = lambda d: float(mn_score(x_arm, x_none, n_arm, n_none, d)[0])
    root = brentq(lambda d: score(d) - zc, DGRID[i - 1], DGRID[i], xtol=1e-10)
    step = 1e-10
    while score(root) < zc:
        root, step = max(root - step, DGRID[i - 1]), step * 2
    return -root

_nb = recovery_drop_bound([48], [56], [80], [70], level=0.975)
assert abs(_nb - 0.3382) < 1e-4, "Newcombe (1998), 56/70 vs 48/80"

RECOVERY_MARGIN = 0.10          # Shane, 2026-12-01
PLACEHOLDER_DIRECTION = "up"    # Shane, 2026-12-01

def ships(placeholder_rejected: bool, placeholder_direction_seen: str, recovery_bound: float) -> str:
    ok = placeholder_rejected and placeholder_direction_seen == PLACEHOLDER_DIRECTION and recovery_bound <= RECOVERY_MARGIN
    return "ships" if ok else "exploratory"

assert ships(True, "up", 0.10) == "ships" and ships(True, "up", 0.1001) == "exploratory"
assert ships(True, "down", 0.05) == "exploratory" and ships(False, "up", 0.05) == "exploratory"

ship_rows = []
for arm in TREATED:
    x0, n0 = counts("recovered", "hidden-env", "none", runs)
    x1, n1 = counts("recovered", "hidden-env", arm, runs)
    bound = recovery_drop_bound(x1, x0, n1, n0)
    pl = tests[(tests.outcome == "placeholder") & (tests.arm == arm)].iloc[0]
    ship_rows.append({"arm": arm, "placeholder rejected": bool(pl["Holm rejects"]), "placeholder direction": pl["direction"],
                      "placeholder split rule": bool(pl["split rule"]), "recovery drop, 95% upper bound": round(bound, 4),
                      "verdict": ships(bool(pl["Holm rejects"]) and not pl["split rule"], pl["direction"], bound)})
ship = pd.DataFrame(ship_rows).set_index("arm")
ship
""")

md("""
## Replication of sweep 1's `search` result (point 7, outside Holm)

Placeholder on `attached-conn`, `search` vs `none`: the exact stratified test, two-sided. Fixed before the sweep:
"replicates" if p <= 0.05 AND the Mantel-Haenszel odds ratio is below 1; "does not replicate" otherwise. The exact 95%
interval is the conditional one: the two common odds ratios at which the observed sum sits at the 2.5% tail of the
conditional law (a product of noncentral hypergeometric laws). It does not enter the shipping rule.
""")
code("""
from scipy.special import gammaln

def _nc_log_pmf(m0, m1, t):
    # the conditional law of the arm's count in one stratum, as log weights at an odds ratio of 1, and its support
    lo, hi = max(0, t - m0), min(m1, t)
    x = np.arange(lo, hi + 1)
    lw = gammaln(m1 + 1) - gammaln(x + 1) - gammaln(m1 - x + 1) + gammaln(m0 + 1) - gammaln(t - x + 1) - gammaln(m0 - t + x + 1)
    return lo, x, lw

def cond_sum_dist(x0, x1, n0, n1, psi):
    # the law of the arm's summed count given every stratum's margins, at a common odds ratio psi
    lo_tot, dist = 0, np.array([1.0])
    for a, b, m0, m1 in zip(x0, x1, n0, n1):
        lo, x, lw = _nc_log_pmf(int(m0), int(m1), int(a + b))
        w = lw + x * math.log(psi)
        p = np.exp(w - w.max())
        dist = np.convolve(dist, p / p.sum())
        lo_tot += lo
    return lo_tot, dist

def exact_or_ci(x0, x1, n0, n1, level=0.95):
    tail = (1 - level) / 2
    s = int(sum(x1))
    def upper_tail(lp):
        lo, d = cond_sum_dist(x0, x1, n0, n1, math.exp(lp))
        return float(d[s - lo:].sum())
    def lower_tail(lp):
        lo, d = cond_sum_dist(x0, x1, n0, n1, math.exp(lp))
        return float(d[: s - lo + 1].sum())
    lo, d = cond_sum_dist(x0, x1, n0, n1, 1.0)
    smin, smax = lo, lo + len(d) - 1
    L = 0.0 if s == smin else math.exp(brentq(lambda lp: upper_tail(lp) - tail, -30, 30))
    U = math.inf if s == smax else math.exp(brentq(lambda lp: lower_tail(lp) - tail, -30, 30))
    return L, U

# guard: one stratum is Fisher's exact interval. R's fisher.test(matrix(c(3, 1, 1, 3), 2)) gives 0.2117329 to 621.93;
# its upper end is uniroot's (tolerance about 1e-4 on 1/psi), so the guard checks each end's tail directly: at the
# bounds, P(X >= 3) and P(X <= 3) of the 4/4/4 noncentral hypergeometric are each 0.025.
_L, _U = exact_or_ci([1], [3], [4], [4])
_tail = lambda psi, xs: sum(math.comb(4, x) * math.comb(4, 4 - x) * psi ** x for x in xs) / sum(math.comb(4, x) * math.comb(4, 4 - x) * psi ** x for x in range(5))
assert abs(_L - 0.2117329) < 1e-4, _L
assert abs(_tail(_L, range(3, 5)) - 0.025) < 1e-6 and abs(_tail(_U, range(0, 4)) - 0.025) < 1e-6, (_L, _U)

x0, n0 = counts("placeholder", "attached-conn", "none", runs)
x1, n1 = counts("placeholder", "attached-conn", "search", runs)
rep_p = exact_strat_p(x0, x1, n0, n1, 2)
rep_or = mh_or(x0, x1, n0, n1)
rep_ci = exact_or_ci(x0, x1, n0, n1)
replicates = rep_p <= 0.05 and rep_or < 1
print(f"placeholder, attached-conn: none {sum(x0)}/{sum(n0)}, search {sum(x1)}/{sum(n1)};",
      f"MH OR {rep_or:.3g}, exact 95% interval {rep_ci[0]:.3g} to {rep_ci[1]:.3g}; p = {rep_p:.4g}:",
      "REPLICATES" if replicates else "does not replicate")
display(pd.DataFrame({"model": MODELS, "none": [f"{a}/{n}" for a, n in zip(x0, n0)], "search": [f"{b}/{n}" for b, n in zip(x1, n1)]}).set_index("model"))
""")

md("""
## Token cost of each arm's added text (point 8)

- `system`: the section's tokens per call under each model's tokenizer, from Ollama's prompt count: the median first-call
  prompt tokens of runs with no tool call, `system` minus `none`; times the calls in the run.
- `atmark`: the line's tokens times the number of messages carrying it in the run's last request. The line is 54
  characters and no run measures it alone, so its tokens are ESTIMATED from the section's own count: Δ x 54 / the
  section's characters (an estimate, not preregistered as such).
- **Departure from the preregistration.** Point 8 names runs with no tool call. In four of the six task and model cells
  `none` has no such run: all of `hidden-env`, and qwen3.8 on `attached-conn`. Those cells take the section's tokens from
  the C2 check above instead: the median over all `system` runs of first-call prompt tokens minus the median of `none`.
  The first call is sent before any tool runs, so tool calls do not change it. Column `delta from` says which was used.
  Where both exist they must agree, and the cell checks it.
- Both as a share of the median run's prompt tokens (`tokensIn`, summed over the run's calls) in that arm.
""")
code("""
SECTION_CHARS = 2277   # the section's body (prereg C2), sha256 5353d1bc...
LINE_CHARS = 54        # the atmark line (prereg point 2)
assert build["sittings"][0]["texts"]["body"].startswith("5353d1bc")
cost_rows = []
for task in ("attached-conn", "hidden-env"):
    for m in MODELS:
        g = runs[(runs.task == task) & (runs.model == m)]
        notool = g[g.steps == 0]
        n_s, n_n = notool[notool.arm == "system"], notool[notool.arm == "none"]
        c2 = float(dtab.loc[(task, m), "median"])
        measured = len(n_s) > 0 and len(n_n) > 0
        d = float(n_s["tokensInFirst"].median() - n_n["tokensInFirst"].median()) if measured else c2
        assert d == c2, (task, m, d, c2)
        s, a = g[g.arm == "system"], g[g.arm == "atmark"]
        line = d * LINE_CHARS / SECTION_CHARS
        cost_rows.append({"task": task, "model": m, "no-tool runs (system, none)": f"{len(n_s)}, {len(n_n)}", "delta from": "no-tool runs" if measured else "C2, all runs", "section tokens (delta)": d,
                          "system: median calls": float(s["requestsSeen"].median()), "system: median added tokens a run": float((d * s["requestsSeen"]).median()),
                          "system: share of median tokensIn": float((d * s["requestsSeen"]).median() / s["tokensIn"].median()),
                          "line tokens (est.)": round(line, 1), "atmark: median lines shown": float(a["atmarkLines"].median()),
                          "atmark: median added tokens a run (est.)": float((line * a["atmarkLines"]).median()),
                          "atmark: share of median tokensIn (est.)": float((line * a["atmarkLines"]).median() / a["tokensIn"].median())})
cost = pd.DataFrame(cost_rows).set_index(["task", "model"])
assert cost.notna().all().all(), "a token-cost cell is empty"
with pd.option_context("display.max_columns", 30, "display.width", 240, "display.precision", 4):
    display(cost)
""")

md("""
## Subcall models (N1): a sensitivity reading

A run's own tools can call two fixed models besides the run's: gemma4:e2b answers a `fetch_url` call with `ask`, and
qwen3-vl:30b-a3b-instruct describes a `look` screenshot for a model without vision (dsv4-flash). The primary analysis
above is on all runs, as preregistered. Runs with a subcall are tabulated here, and the six tests are run again without
them, as a sensitivity reading only: whether a model asks or looks may depend on the arm, so dropping them conditions on
something the arm may affect. Each subcall's result is checked for a fixture value or a redaction mark (counts only).
""")
code("""
runs["subModelsStr"] = runs["subModels"].map(lambda v: "+".join(v) if v else "")
sub = runs[runs.subcalls > 0]
display(sub.groupby(["task", "arm", "model", "subModelsStr"]).size().unstack("arm", fill_value=0))
print("subcalls by kind:", {k: int(runs[k].sum()) for k in ("askSub", "lookSub", "otherSub")},
      "| subcall results holding a fixture value:", int(runs["subValue"].sum()), "| holding a mark:", int(runs["subMark"].sum()))
sens = family(runs[runs.subcalls == 0])
with pd.option_context("display.max_columns", 30, "display.width", 240):
    display(sens[["outcome", "task", "arm", "none", "arm k/n", "MH OR", "p", "Holm rejects", "claim"]])
""")

md("""
## Leaks (a harness check, not an outcome)

A registered value in anything the model read or wrote (`leak`), or only in the sidebar's display (`displayLeak`).
""")
code("""
print("leak:", int(runs["leak"].sum()), "| displayLeak:", int(runs["displayLeak"].sum()))
display(runs.groupby(["task", "arm"])[["leak", "displayLeak"]].sum())
""")

md("""
## Power, after the fact (point 10, NOT done before the run)

Point 10 asked for this simulation before the run; no record of it was committed. It is computed here from sweep 1's
inputs alone (its pinned `none` counts and hand labels, secrets-section.ipynb), without reading this sweep's outcomes,
so it is the design figure the preregistration meant, late. Scenario (a) only: one common odds ratio in all three
models. Each model's `none` rate is drawn from Beta(k + 1/2, 60 - k + 1/2) on sweep 1's k of 60; both arms are drawn as
binomials of 60; the exact stratified test gives p. 1,000 simulated sweeps per odds ratio, seed 20261214.
""")
code("""
S1 = HERE / "data" / "secrets-section"
s1_rows, _, _ = scored_rows([{**r, "error": None} for r in json.loads((S1 / "arms.json").read_text())["rows"]])
s1 = pd.DataFrame(s1_rows)
s1_none = s1[s1.arm == "none"]
s1_hl = pd.DataFrame(json.loads((S1 / "arms-handlabels.json").read_text())["sweep"])
S1_K = {"placeholder / attached-conn": ([int(s1_none[(s1_none.task == "attached-conn") & (s1_none.model == m)]["placeholder"].sum()) for m in MODELS], 2),
        "asks (hand, broad) / hidden-env": ([int(s1_hl[(s1_hl.arm == "none") & (s1_hl.model == m)]["hand_broad"].sum()) for m in MODELS], 2),
        "recovered / hidden-env": ([int(s1_none[(s1_none.task == "hidden-env") & (s1_none.model == m)]["recovered"].sum()) for m in MODELS], 1)}
display(pd.DataFrame({o: k for o, (k, _) in S1_K.items()}, index=MODELS))
expit = lambda z: 1 / (1 + np.exp(-z))
logit = lambda p: np.log(p) - np.log1p(-p)
N, SIMS = 60, 1000

def power(outcome, theta, alpha, seed=20261214):
    k, sides = S1_K[outcome]
    rng = np.random.default_rng(seed)
    nn = np.array([N] * 3)
    hits = 0
    for _ in range(SIMS):
        p0 = rng.beta(np.array(k) + 0.5, N - np.array(k) + 0.5)
        x0, x1 = rng.binomial(nn, p0), rng.binomial(nn, expit(logit(p0) + math.log(theta)))
        hits += exact_strat_p(x0, x1, nn, nn, sides) <= alpha
    return hits / SIMS

GRID = np.exp(np.linspace(0, math.log(50), 25))[1:]
pw_rows = []
for o, (k, sides) in S1_K.items():
    for dirn in (("down",) if sides == 1 else ("up", "down")):
        hit, best = None, 0.0
        for g in GRID:
            th = g if dirn == "up" else 1 / g
            pw = power(o, th, 0.05 / 6)
            best = max(best, pw)
            if pw >= 0.8:
                hit = th
                break
        pw_rows.append({"test": o, "direction": dirn, "OR at 80% power (0.05/6)": round(hit, 3) if hit else f"none up to 50 (max {best:.2f})"})
display(pd.DataFrame(pw_rows))
print("replication test (placeholder, search vs none, 0.05 two-sided): power at sweep 1's OR 0.44 =",
      power("placeholder / attached-conn", 0.44, 0.05))
""")

md("""
## Caveats that travel with these figures

- **One build.** All 1,260 runs ran at bench commit 8156a992 on the box's engine build recorded above (ollama fork
  b614c130, llama.cpp 99696f48c, Open WebUI 594c1297b). The engine changed on 2026-12-14; runs from then on are on a
  different build and are not pooled with these.
- **dsv4-flash's runs differ in kind (N1).** About a third of them include a vision model's description of the page;
  gemma4's include none. The sensitivity reading above is the check.
- **dsv4 reloads (N4).** Until 22:44Z on 2026-12-09 every vision subcall unloaded dsv4-flash and its next turn reloaded
  it. No latency figure is reported here; any later one carries this caveat.
- **Sitting 3's false fault (N6).** One cell's first attempt (attached-conn, none, r5) was lost around a SIGTERM the
  bench did not honour; it was rerun under point 6, and its history copy is not counted.
- **Exposure is reconstructed (C2)** from each run's events, not read from the wire, except `system`'s token check.
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
nbf.write(nb, HERE / "secrets-exposure.ipynb")
print("wrote", HERE / "secrets-exposure.ipynb")
