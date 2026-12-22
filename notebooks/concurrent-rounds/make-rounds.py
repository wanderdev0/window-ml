"""make-rounds.py — builds rounds.ipynb: how much wall time would running the calls of one model round concurrently
save, from the bench and dev runs on this machine? (the measurement behind the concurrent-rounds section of
docs/spec/ASYNC_CALLS.md)

    .venv/bin/python notebooks/concurrent-rounds/make-rounds.py && node scripts/nb.mjs run notebooks/concurrent-rounds/rounds.ipynb
    (or: node scripts/nb.mjs make notebooks/concurrent-rounds/rounds.ipynb)

The cells are written here; edit this file, not the notebook. Their numbers come from data/rounds/calls.json, read from
every run.json under the sibling window-ml* clones' tests/e2e/artifacts/ (gitignored, local to the machine that
extracted); NB_REFRESH=1 reads them again.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# Concurrent rounds: what would running a round's calls together save?

A model's reply can ask for several tool calls at once (one agent step, one `step` number, several `seq`). Today they
run one after another. The question: how much of the time spent in tools would overlap if the calls of one round ran
concurrently? Three counts, from loosest to tightest:

1. **Upper bound.** Per multi-call round, the sum of the calls' durations minus the longest one: everything overlaps.
2. **Resource rule.** Calls on the same tab serialise, calls on the Python kernel serialise, calls that need neither
   (`fetch_url`, `agent_api_docs`, `task`, `chat_metadata`, `answer`) overlap with anything. A round that includes an
   approval `wait` is counted as zero saving.
3. **Judged at turn.** As 2, and a gated call is judged (its arrival hold reads the tab) only after every earlier tab
   call has ended, so it starts late.

A call's duration is its tool event's phases minus `model` and `wait` (the approval wait is the person's time, not the
tool's).
""")

code("""
import collections, itertools, json, os
from pathlib import Path
import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "concurrent-rounds"
EXTRACT = HERE / "data" / "rounds" / "calls.json"
pd.set_option("display.width", 200)
pd.set_option("display.max_rows", 100)
""")

md("""
## The calls, pinned

One row per run: its session hash, model, creation time and its calls `[step, seq, tool, ms, wait_ms]`, where `ms` is the
tool event's phases minus `model` and `wait` (the event's `durationMs` when it has no phases). Runs are read from every
`tests/e2e/artifacts/**/run.json` in the `window-ml*` clones next to this one, deduplicated by session hash. Excluded:
fake-model runs, runs with no tool steps, runs with no tool events. A call whose step has no event is dropped and
counted. Each row is one JSON string (one line per run keeps the file small); the first row is the exclusion counts.
""")

code("""
def read_runs():
    root = wmlnb.ROOT.parent
    files = []
    for d in sorted(os.listdir(root)):
        art = root / d / "tests" / "e2e" / "artifacts"
        if d.startswith("window-ml") and art.is_dir():
            for dp, dn, fn in os.walk(art):
                if "run.json" in fn:
                    files.append(os.path.join(dp, "run.json"))
    seen, st, runs = set(), collections.Counter(), []

    def dur(e):
        ph = e.get("phases") or []
        if ph:
            return (sum(p["ms"] for p in ph if p["kind"] not in ("model", "wait")),
                    sum(p["ms"] for p in ph if p["kind"] == "wait"))
        return e.get("durationMs", 0), 0

    for f in files:
        st["files"] += 1
        try:
            s = json.load(open(f))["session"]
        except Exception:
            st["bad"] += 1
            continue
        h = s.get("hash")
        if h in seen:
            st["dup"] += 1
            continue
        seen.add(h)
        m = s.get("model") or "?"
        if "fake" in m:
            st["fake"] += 1
            continue
        ev = {e["seq"]: e for e in s.get("events", []) if e["kind"] == "tool" and e.get("seq") is not None}
        steps = [x for x in s.get("steps", []) if "tool" in x]
        if not steps:
            st["no_tool_steps"] += 1
            continue
        if not ev:
            st["no_events"] += 1
            continue
        st["used"] += 1
        calls = []
        for x in steps:
            e = ev.get(x["seq"])
            if e is None:
                st["call_no_event"] += 1
                continue
            ms, wait = dur(e)
            calls.append([x["step"], x["seq"], x["tool"], round(ms, 1), round(wait, 1)])
        runs.append(json.dumps({"h": h[:10], "m": m, "t": s["createdAt"], "c": calls}, separators=(",", ":")))
    return [json.dumps({"exclusions": dict(st)})] + runs

rows = wmlnb.extract(EXTRACT, read_runs, source={
    "what": "every tests/e2e/artifacts/**/run.json in the window-ml* clones beside this checkout, deduplicated by session hash",
    "fields": "h=session hash[:10], m=model, t=createdAt, c=[step, seq, tool, ms (phases minus model and wait), wait_ms]"})
excl = json.loads(rows[0])["exclusions"]
runs = [json.loads(r) for r in rows[1:]]
print("exclusions:", excl)
# Provenance after the extract, so a fresh checkout's first run builds the file before it is described.
print(json.dumps(wmlnb.provenance(EXTRACT), indent=2))
print("extract size:", EXTRACT.stat().st_size, "bytes")
""")

md("""
## Exclusions and totals
""")

code("""
RES_NONE = {"fetch_url", "agent_api_docs", "task", "chat_metadata", "answer"}
res = lambda n: "kernel" if n == "python_exec" else ("none" if n in RES_NONE else "tab")
GATED = {"exec", "click", "type", "navigate", "fetch_url", "python_exec", "propose_policy", "propose_manifest",
         "propose_files_rule", "python_install", "change_setting"}

# [(model, [(tool, ms, wait), ...])] one per round (same step within a run)
R = []
for r in runs:
    by = collections.defaultdict(list)
    for step, seq, tool, ms, wait in r["c"]:
        by[step].append((tool, ms, wait))
    for calls in by.values():
        R.append((r["m"], calls))

dates = sorted(r["t"] for r in runs)
print("files read:", excl["files"], " duplicates:", excl["dup"], " fake-model:", excl["fake"],
      " no tool steps:", excl["no_tool_steps"], " no events:", excl["no_events"], " unreadable:", excl.get("bad", 0))
print("calls dropped (step without an event):", excl["call_no_event"])
print("runs used:", len(runs), " rounds:", len(R), " calls:", sum(len(c) for _, c in R),
      " multi-call rounds:", sum(1 for _, c in R if len(c) > 1))
print("tool time, s:", round(sum(d for _, c in R for _, d, _ in c) / 1e3), " dates:", dates[0], "to", dates[-1])
""")

md("""
## Per model: rounds, multi-call share, and the three savings

`upper` is count 1, `rule` count 2, `turn` count 3 (seconds). `rule/tool` is the saving as a share of that model's tool time.
""")

code("""
T = collections.defaultdict(collections.Counter)
for m, calls in R:
    t = sum(d for _, d, _ in calls)
    c = T[m]
    c["rounds"] += 1; c["tool"] += t; c["calls"] += len(calls)
    if len(calls) < 2:
        continue
    c["multi"] += 1
    c["upper"] += t - max(d for _, d, _ in calls)
    if any(w > 0 for _, _, w in calls):
        c["waitrounds"] += 1
        continue
    # count 2: the resource rule
    groups = collections.defaultdict(float); i = 0
    for n, d, _ in calls:
        r = res(n)
        if r == "none":
            groups[("none", i)] += d; i += 1
        else:
            groups[r] += d
    c["rule"] += t - max(groups.values())
    if len(groups) > 1:
        c["rule_rounds"] += 1
    # count 3: a gated call starts only after every earlier tab call has ended
    end, tab_end, fin, i = {}, 0, 0, 0
    for n, d, _ in calls:
        r = res(n)
        key = r if r != "none" else ("none", i); i += 1
        start = end.get(key, 0)
        if n in GATED:
            start = max(start, tab_end)
        e = start + d
        end[key] = e
        if r == "tab":
            tab_end = max(tab_end, e)
        fin = max(fin, e)
    c["turn"] += t - fin
    if t - fin > 0:
        c["turn_rounds"] += 1

# note: count 1 includes rounds with a wait (upper bound); counts 2 and 3 count those as zero.
# rounds-with-overlap for count 2 in the original counted rounds with >1 resource group, wait rounds excluded.
pct = lambda a, b: f"{a / b:.1%}" if b else "-"
tab = []
for m, c in sorted(T.items(), key=lambda x: -x[1]["rounds"]):
    tab.append({"model": m, "rounds": c["rounds"], "multi": c["multi"], "multi %": pct(c["multi"], c["rounds"]),
                "tool s": round(c["tool"] / 1e3), "upper s": round(c["upper"] / 1e3), "upper/tool": pct(c["upper"], c["tool"]),
                "rule rounds": c["rule_rounds"], "rule s": round(c["rule"] / 1e3), "rule/tool": pct(c["rule"], c["tool"]),
                "turn rounds": c["turn_rounds"], "turn s": round(c["turn"] / 1e3), "turn/tool": pct(c["turn"], c["tool"])})
df = pd.DataFrame(tab)
print(df[df.multi > 0].to_string(index=False))
tot = collections.Counter()
for c in T.values():
    tot.update(c)
print()
print("models with no multi-call round:", ", ".join(df[df.multi == 0].model))
print()
print("TOTAL upper:", round(tot["upper"] / 1e3), "s of", round(tot["tool"] / 1e3), "s tool time over", tot["multi"], "multi-call rounds,", pct(tot["upper"], tot["tool"]))
print("TOTAL resource rule:", tot["rule_rounds"], "rounds,", round(tot["rule"] / 1e3), "s,", pct(tot["rule"], tot["tool"]), "(rounds with a wait counted as zero:", tot["waitrounds"], ")")
print("TOTAL judged at turn:", tot["turn_rounds"], "rounds,", round(tot["turn"] / 1e3), "s,", pct(tot["turn"], tot["tool"]))
""")

md("""
## The commonest tool pairs in a multi-call round
""")

code("""
pairs = collections.Counter()
for m, calls in R:
    if len(calls) < 2:
        continue
    names = [n for n, _, _ in calls]
    for a, b in itertools.combinations(sorted(set(names)), 2):
        pairs[(a, b)] += 1
    if len(set(names)) == 1:
        pairs[(names[0], f"(same tool x{len(names)})")] += 1
pd.DataFrame([{"a": a, "b": b, "rounds": n} for (a, b), n in pairs.most_common(15)])
""")

md("""
## What each number assumes

- **The upper bound assumes the calls are independent**: it lets every call overlap every other, including two clicks on
  one tab, which cannot. It is a ceiling, not an estimate.
- **Durations exclude approval waits.** A round with a `wait` is counted as zero under counts 2 and 3 (a person decides at
  their own pace; overlapping would change what they are asked, not how long a tool runs). The upper bound includes
  those rounds' tool time.
- **Dispatch includes the Python cold start**: a `python_exec` duration holds the interpreter's start the first time, so
  the kernel group is longer than the computation.
- **The sample is bench and dev runs on one machine**, from September to December 2026, mostly a handful of local and
  API models on scripted tasks; the multi-call share is a property of those models and tasks, not of use in general.

Under the resource rule the saving is about 0.2% of tool time (count 2, and count 3 is about the same): the first
slice of concurrency, overlapping the calls that need neither a tab nor the kernel with the ones that do, buys roughly
that. The upper bound (1.7%) is the most any scheme could buy from these runs.
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "rounds.ipynb")
