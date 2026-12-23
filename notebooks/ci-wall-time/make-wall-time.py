"""make-wall-time.py — builds wall-time.ipynb: where a `tests` run's wall time goes (queue wait, job durations,
the dependency critical path), the sharding tables behind the 2026-12-20 changes, and the main runs before and after
#2620.

    .venv/bin/python notebooks/ci-wall-time/make-wall-time.py && node scripts/nb.mjs run notebooks/ci-wall-time/wall-time.ipynb
    (or: node scripts/nb.mjs make notebooks/ci-wall-time/wall-time.ipynb)

The cells are written here; edit this file, not the notebook. Their numbers come from data/wall-time/*.json, pinned
by `wmlnb.extract` from GitHub's Actions API (`gh api`) and the job logs/artifacts of the named runs (NB_REFRESH=1 reads
them again).
"""
from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md(r"""
# CI wall time: queue wait, the critical path, and the 2026-12-20 rebalance

A `tests` run on main took 23.9 to 31.0 minutes in the six successful full-code first-attempt runs before this change
(mean 27.3), while the longest dependency chain inside it (run created → changes → a job → its gate) was 15.4 to 19.5
minutes (mean 18.1). The gap is GitHub's
hosted-runner scheduling: GitHub Free allows about 20 concurrent jobs account-wide, so a job waits from the moment its
inputs are ready until a runner frees up. That wait is the largest single lever after the jobs themselves.

Three changes landed in #2620, all in `.github/workflows/tests.yml`:

- **The `hub` job runs only the files that need a hub.** It ran `npm test` over the whole unit suite: 1,338 s of the
  1,355 s job on run 50530499231 (17,748 tests). It now greps `tests` for files that reference `hub-harness` or
  `HAVE_HUB` (19 files, 284 tests) and runs only those, with the list derived on every run.
- **e2e runs as four shards instead of three.** Playwright splits by test count, not duration, so the three shards did
  36.2, 29.1 and 29.5 worker-minutes for 1,039 tests and 94.8 worker-minutes in total; four shards on #2620's PR run
  did 30.3, 13.6, 32.4 and 20.3 worker-minutes for 1,041 tests (96.5 total).
- **Android debug and release run in parallel.** One `mobile-android` job did setup (~110 s), `assembleDebug` (367 s),
  `assembleRelease` (488 s) and the rolling publish (6 s): 978 s serial. `mobile-android` now builds only the debug APK
  (every PR), and `mobile-android-release` builds the arm64 release APK and publishes `android-latest` on main and
  `workflow_dispatch`.

The notebook records how those figures were measured, the per-job timing and queue-wait tables before and after the
merge, and the sharding tables the split is based on.
""")

code(r"""
import collections
import datetime as dt
import io
import json
import re
import subprocess
import zipfile

import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "ci-wall-time"
DATA = HERE / "data" / "wall-time"
REPO = "wanderdev0/window-ml"

# Main `tests` runs measured. BEFORE: the ten newest runs before #2620 merged (two were cancelled, one red until its
# first e2e shard was rerun); the analysis keeps the successful full-code ones. AFTER: the runs on and after the #2620
# merge commit.
BEFORE_IDS = [50647065663, 50647727395, 50648088168, 50648135369, 50648602357, 50650282687, 50653626516, 50657567661,
              50658133878, 50658942700]
AFTER_IDS = [50749988730]
PR_RUN_ID = 50667615357  # #2620's PR run, the first run of the changed workflow (mobile release skipped)

def strip_ansi(raw):
    return re.sub(r"\x1b\[[0-9;]*m", "", raw)

def gh(*args, binary=False):
    out = subprocess.run(["gh", "api", *args], capture_output=True, check=True).stdout
    return out if binary else strip_ansi(out.decode("utf-8"))

def strip_ts(raw):
    return re.sub(r"(?m)^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z ", "", raw)

def collect_runs():
    runs = []
    for rid in BEFORE_IDS + [PR_RUN_ID] + AFTER_IDS:
        r = json.loads(gh(f"repos/{REPO}/actions/runs/{rid}"))
        jobs = json.loads(gh(f"repos/{REPO}/actions/runs/{rid}/jobs?per_page=100&filter=latest"))["jobs"]
        runs.append({
            "id": r["id"], "attempt": r.get("run_attempt", 1), "head_sha": r["head_sha"], "created_at": r["created_at"],
            "updated_at": r["updated_at"], "conclusion": r["conclusion"], "event": r["event"],
            "jobs": [{
                "id": j["id"], "name": j["name"], "status": j["status"], "conclusion": j["conclusion"],
                "created_at": j["created_at"], "started_at": j["started_at"], "completed_at": j["completed_at"],
                "steps": [{"name": s["name"], "conclusion": s["conclusion"], "started_at": s["started_at"],
                           "completed_at": s["completed_at"]} for s in (j.get("steps") or [])],
            } for j in jobs],
        })
    return runs

RUNS = wmlnb.extract(DATA / "runs.json", collect_runs,
                     source={"api": f"gh api repos/{REPO}/actions/runs/<id> and /jobs", "run_ids": BEFORE_IDS + [PR_RUN_ID] + AFTER_IDS})
""")

md(r"""
## Method

All times are UTC from GitHub's Actions jobs API. For each job:

- **duration** = `completed_at - started_at`;
- **ready** = the latest of the run's `created_at`, the job's own `created_at`, and the `completed_at` of every job it
  `needs` (one key per matrix job: `unit-shard` is all `unit (k/3)`, `e2e-shard` all `e2e (k/N)`);
- **queue wait** = `started_at - ready`: how long a job that could run sat waiting for a runner;
- **wall** = the latest job `completed_at` minus the run's `created_at`;
- **critical path** = the longest chain of dependency edges, each capped by the longest job at that node.

The critical path ignores the queue: it is the floor a run could reach with unlimited runners. The difference between
wall and critical path is queueing plus scheduling jitter.
""")

code(r"""
def ts(s):
    if not s or s.startswith("0001"):
        return None
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()

NEEDS = {
    "changes": [], "tools": [], "hub": ["changes"], "host": ["changes"], "unit-shard": ["changes"],
    "unit-isolated-bundle": ["changes"], "test": ["changes", "unit-shard", "unit-isolated-bundle"], "build": ["changes"],
    "pages": ["build"], "gallery": ["changes"], "e2e-shard": ["changes"], "e2e": ["changes", "e2e-shard"],
    "bench": ["changes"], "mobile-bundle": ["changes"], "mobile-android": ["changes", "mobile-bundle"],
    "mobile-android-release": ["changes", "mobile-bundle"], "mobile-ios": [], "e2e-real-model": ["changes", "build"],
}

def key(name):
    if name.startswith("unit (isolated"):
        return "unit-isolated-bundle"
    if name.startswith("unit ("):
        return "unit-shard"
    if name.startswith("e2e ("):
        return "e2e-shard"
    if name.startswith("test (node"):
        return "test"
    return name

def run_metrics(run):
    jobs = [j for j in run["jobs"] if j["conclusion"] != "skipped" and ts(j["started_at"]) and ts(j["completed_at"])]
    created = ts(run["created_at"])
    bykey = collections.defaultdict(list)
    for j in jobs:
        bykey[key(j["name"])].append(j)
    done = {k: max(ts(j["completed_at"]) for j in js) for k, js in bykey.items()}
    wall = max(ts(j["completed_at"]) for j in jobs) - created
    memo = {}

    def crit(k):
        if k in memo:
            return memo[k]
        js = bykey.get(k, [])
        if not js:
            memo[k] = 0.0
            return 0.0
        dur = max(ts(j["completed_at"]) - ts(j["started_at"]) for j in js)
        memo[k] = max([crit(p) for p in NEEDS.get(k, [])] + [0.0]) + dur
        return memo[k]

    critpath = max((crit(k) for k in bykey), default=0.0)
    per_job = []
    for j in jobs:
        k = key(j["name"])
        ready = max([created, ts(j["created_at"])] + [done.get(p, created) for p in NEEDS.get(k, [])])
        started = ts(j["started_at"])
        per_job.append({
            "name": j["name"], "key": k, "duration_min": (ts(j["completed_at"]) - started) / 60,
            "queue_min": max(0.0, started - ready) / 60, "start_delay_min": (started - created) / 60,
        })
    return {"wall_min": wall / 60, "crit_min": critpath / 60,
            "sum_queue_min": sum(j["queue_min"] for j in per_job),
            "max_queue_min": max((j["queue_min"] for j in per_job), default=0.0), "jobs": per_job}

rows = []
for run in RUNS:
    m = run_metrics(run)
    keys = {j["key"] for j in m["jobs"]}
    full = {"changes", "unit-shard", "e2e-shard", "build"} <= keys
    mq = max(m["jobs"], key=lambda j: j["queue_min"]) if m["jobs"] else {"name": "", "queue_min": 0}
    rows.append({
        "run": run["id"], "attempt": run.get("attempt", 1),
        "group": "pr" if run["id"] == PR_RUN_ID else ("after" if run["id"] in AFTER_IDS else "before"),
        "created": run["created_at"], "sha": run["head_sha"][:8], "conclusion": run["conclusion"], "full_code": full,
        "wall_min": round(m["wall_min"], 1), "crit_min": round(m["crit_min"], 1),
        "queue_min": round(m["sum_queue_min"], 1), "max_queue_min": round(m["max_queue_min"], 1),
        "max_queue_job": mq["name"],
    })
runs_df = pd.DataFrame(rows)
runs_df
""")

md(r"""
## Before the change: wall time against the critical path

Every successful full-code main run before #2620, on its first attempt. `queue` is the sum of every job's wait for a
runner; the last two columns are the longest single wait and its job. Run 50648135369 was rerun after a failed e2e
shard; its latest attempt (ranks 2 in the raw table above) starts after a wait for a person, so it is excluded.
""")

code(r"""
before_df = runs_df[(runs_df.group == "before") & (runs_df.attempt == 1) & (runs_df.conclusion == "success") & runs_df.full_code].copy()
cols = ["run", "created", "sha", "wall_min", "crit_min", "queue_min", "max_queue_min", "max_queue_job"]
before_df[cols].sort_values("created").reset_index(drop=True)
""")

md(r"""
## After the change

The main runs on and after the #2620 merge commit, and the PR's own run while it was open (the PR run does not have
`mobile-android-release`, which is main/dispatch only). The `after` rows are the same columns as the table above.
""")

code(r"""
after_df = runs_df[runs_df.group.isin(["after", "pr"])].copy()
after_df[cols].sort_values("created").reset_index(drop=True)
""")

code(r"""
summary = (runs_df[(runs_df.attempt == 1) & (runs_df.conclusion == "success") & runs_df.full_code & runs_df.group.isin(["before", "after"])]
           .groupby("group")
           .agg(runs=("run", "count"), wall_mean=("wall_min", "mean"), wall_median=("wall_min", "median"),
                wall_min=("wall_min", "min"), wall_max=("wall_min", "max"),
                crit_mean=("crit_min", "mean"), queue_mean=("queue_min", "mean"),
                max_queue_mean=("max_queue_min", "mean"))
           .round(1))
summary
""")

md(r"""
## Per-job durations and queue waits

Mean duration and mean queue wait per job key, before and after. A matrix job appears as its key (`e2e-shard`,
`unit-shard`) so the three-shard and four-shard runs are comparable.
""")

code(r"""
def job_rows(run, group):
    out = []
    for j in run_metrics(run)["jobs"]:
        out.append({"group": group, "run": run["id"], "key": j["key"], "name": j["name"],
                    "duration_min": j["duration_min"], "queue_min": j["queue_min"]})
    return out

grp = dict(zip(runs_df.run, runs_df.group))
jl = []
for run in RUNS:
    if run["conclusion"] != "success" or grp.get(run["id"]) == "pr" or run.get("attempt", 1) != 1:
        continue
    keys = {key(j["name"]) for j in run["jobs"] if j["conclusion"] != "skipped"}
    if not {"changes", "unit-shard", "e2e-shard", "build"} <= keys:
        continue
    jl += job_rows(run, grp.get(run["id"], "before"))
jdf = pd.DataFrame(jl)
per_job = (jdf.groupby(["key", "group"]).agg(n=("run", "nunique"), duration_mean=("duration_min", "mean"),
                                              queue_mean=("queue_min", "mean")).round(1).reset_index()
           .pivot(index="key", columns="group"))
per_job.columns = [f"{a}_{b}" for a, b in per_job.columns]
for c in ("n_before", "n_after"):
    if c in per_job:
        per_job[c] = per_job[c].fillna(0).astype(int)
per_job.sort_index()
""")

md(r"""
## e2e: what four shards buy

Per-file test worker time from the three `e2e (k/3)` logs of run 50658942700 (1,039 tests in 105 files, 94.8
worker-min; shards 36.2 / 29.1 / 29.5 worker-min) and the four `e2e (k/4)` logs of #2620's PR run 50667615357 (1,041
tests in 105 files, 96.5 worker-min; shards 30.3 / 13.6 / 32.4 / 20.3 worker-min). Playwright's `--shard=k/N` assigns
tests by count in file order, not by duration. The lower bound for any k-way split is `max(sum/k, heaviest file)`
(`ideal_min`); longest-processing-time (LPT) is a heuristic that packs the files largest first, and its bins here
match that bound. A file's tests can also be split by Playwright's `fullyParallel`, so these bins are an upper bound
on a test-level LPT.
""")

code(r"""
E2E_RUN = 50658942700
E2E_JOBS = {1: 156317653142, 2: 156317653084, 3: 156317653069}
E2E_JOBS_AFTER = {1: 156344261786, 2: 156344261776, 3: 156344261773, 4: 156344261790}
LINE_RE = re.compile(r"([✓✘])\s+\d+\s+(\S+?):\d+:\d+\s+›.*?\(([^)]+)\)\s*$")
TOK_RE = re.compile(r"^(?:(\d+)m\s*)?(?:([\d.]+)s|(\d+)ms)$")

def collect_e2e(jobs):
    rows_e2e = []
    for k, jid in jobs.items():
        raw = strip_ansi(gh(f"repos/{REPO}/actions/jobs/{jid}/logs", "--allow-escape-sequences"))
        per = collections.defaultdict(lambda: {"tests": 0, "secs": 0.0})
        for line in raw.splitlines():
            m = LINE_RE.search(line)
            if not m:
                continue
            tm = TOK_RE.match(m.group(3).strip())
            if not tm:
                continue
            ms = int(tm.group(1) or 0) * 60000 + (float(tm.group(2)) * 1000 if tm.group(2) else int(tm.group(3)))
            per[m.group(2)]["tests"] += 1
            per[m.group(2)]["secs"] += ms / 1000
        rows_e2e += [{"shard": k, "file": f, **v} for f, v in sorted(per.items())]
    return rows_e2e

e2e_times = wmlnb.extract(DATA / "e2e-times.json", lambda: collect_e2e(E2E_JOBS),
                          source={"run": E2E_RUN, "jobs": E2E_JOBS, "parser": "Playwright list reporter durations"})
e2e_times_after = wmlnb.extract(DATA / "e2e-times-after.json", lambda: collect_e2e(E2E_JOBS_AFTER),
                                source={"run": PR_RUN_ID, "jobs": E2E_JOBS_AFTER,
                                        "parser": "Playwright list reporter durations"})
e2e_times = pd.DataFrame(e2e_times)
e2e_times_after = pd.DataFrame(e2e_times_after)
e2e_times.head()

""")

code(r"""
def lpt(items, k):
    bins = [0.0] * k
    for w in sorted(items, reverse=True):
        bins[bins.index(min(bins))] += w
    return bins

e2e_by_file = e2e_times.groupby("file", as_index=False).agg(tests=("tests", "sum"), secs=("secs", "sum"))
e2e_w_min = (e2e_by_file.secs / 60).tolist()
e2e_lpt = []
for k in (3, 4, 5):
    bins = lpt(e2e_w_min, k)
    e2e_lpt.append({"shards": k, "ideal_min": round(sum(e2e_w_min) / k, 1),
                    "heaviest_file_lpt_min": round(max(bins), 1), "lightest_min": round(min(bins), 1)})
pd.DataFrame(e2e_lpt)
""")

code(r"""
def shard_summary(df, label):
    return (df.groupby("shard", as_index=False)
            .agg(tests=("tests", "sum"), worker_min=("secs", lambda x: round(sum(x) / 60, 1)))
            .assign(workflow=label))

e2e_shard_actual = pd.concat([shard_summary(e2e_times, "3 shards"), shard_summary(e2e_times_after, "4 shards")],
                             ignore_index=True)
e2e_shard_actual
""")

code(r"""
def shard_walls(rid):
    run = next(r for r in RUNS if r["id"] == rid)
    rows_sw = []
    for j in run["jobs"]:
        if j["name"].startswith("e2e (") and ts(j["started_at"]) and ts(j["completed_at"]):
            rows_sw.append({"run": rid, "job": j["name"],
                            "min": round((ts(j["completed_at"]) - ts(j["started_at"])) / 60, 1)})
    return rows_sw

pd.DataFrame([r for rid in [E2E_RUN, PR_RUN_ID] + AFTER_IDS for r in shard_walls(rid)])
""")

md(r"""
The three shards on run 50658942700 did 36.2 / 29.1 / 29.5 worker-min (walls 13.4 / 11.2 / 11.1 min). Four shards on
#2620's PR run did 30.3 / 13.6 / 32.4 / 20.3 worker-min (walls 11.5 / 5.7 / 11.9 / 7.8 min): Playwright's test-count
sharding landed the heavy files (resource-panel.spec.mjs 12.8 worker-min, bench-dock.spec.mjs 8.5) together on
shards 3 and 1, so the heaviest shard wall fell from 13.4 to 11.9 min, not to the ~8 min the `sum/k` lower bound (23.7
worker-min for four shards, matched by LPT's bins) suggests. A duration-aware file partition would be needed to reach
that; five shards' LPT partition is 19.0 worker-min (~6.5 min wall at three workers), at the cost of one more job in
the queue.
""")

md(r"""
## Unit shards: the current weights

The latest `unit-times-k.jsonl` artifacts of run 50658942700: 995 files, 18,751 tests, 78.4 worker-min across the
three shards. The partition is the pinned output of `node scripts/test-shards.mjs list k/3` (`unit-shards.json`, taken
at extraction from the checkout's weights and test list); the sums show how even it is against an unweighted LPT split
of the same measured times. The current weights date from 2026-12-19 and leave shard 1 about 15% heavy (29.9 vs 23.0
min); rebuilding them from these times would bring all three to ~26.1 min, but the weights refresh is not part of
#2620.
""")

code(r"""
UNIT_RUN = 50658942700
UNIT_ARTIFACTS = {1: 17379647515, 2: 17380550560, 3: 17378884483}

def collect_unit_times():
    per = collections.defaultdict(lambda: {"tests": 0, "ms": 0.0})
    for k, aid in UNIT_ARTIFACTS.items():
        z = zipfile.ZipFile(io.BytesIO(gh(f"repos/{REPO}/actions/artifacts/{aid}/zip", binary=True)))
        for nm in z.namelist():
            if not nm.endswith(".jsonl"):
                continue
            for line in z.read(nm).decode("utf-8", "replace").splitlines():
                if not line.strip():
                    continue
                r = json.loads(line)
                f = r["file"]
                per[f]["tests"] += 1
                per[f]["ms"] += float(r["ms"])
    return [{"file": f, **v} for f, v in sorted(per.items())]

unit_times = wmlnb.extract(DATA / "unit-times.json", collect_unit_times,
                           source={"run": UNIT_RUN, "artifacts": UNIT_ARTIFACTS})
unit_df = pd.DataFrame(unit_times)
print(len(unit_df), "files,", int(unit_df.tests.sum()), "tests,", round(unit_df.ms.sum() / 60000, 1), "worker-min")
""")

code(r"""
def collect_unit_shard_lists():
    out = {}
    for k in (1, 2, 3):
        r = subprocess.run(["node", "scripts/test-shards.mjs", "list", f"{k}/3"], cwd=wmlnb.ROOT,
                           capture_output=True, text=True, check=True)
        out[str(k)] = [l.strip() for l in r.stdout.splitlines() if l.strip()]
    return out

unit_shard_lists = wmlnb.extract(DATA / "unit-shards.json", collect_unit_shard_lists,
                                 source={"run": "node scripts/test-shards.mjs list k/3 (current checkout weights)"})

ms_by_file = dict(zip(unit_df.file, unit_df.ms))
unit_rows = []
for k in (1, 2, 3):
    files = ["tests/" + f if not f.startswith("tests/") else f for f in unit_shard_lists[str(k)]]
    unit_rows.append({"shard": f"{k}/3", "files": len(files),
                      "worker_min": round(sum(ms_by_file.get(f, 0.0) for f in files) / 60000, 1),
                      "unweighted_lpt_min": None})
ideal = lpt(unit_df.ms.tolist(), 3)
for i, r in enumerate(unit_rows):
    r["unweighted_lpt_min"] = round(ideal[i] / 60000, 1)
unit_shards = pd.DataFrame(unit_rows).rename(columns={"worker_min": "current_weights_min"})
unit_shards
""")

md(r"""
## Hub: the whole suite against the files that need a hub

The hub job before #2620 ran `npm test` (the whole unit suite); after, it greps `tests` for `hub-harness` or `HAVE_HUB`
and runs only those files. The logs are pinned: the before is run 50530499231's hub job, `after_pr` is #2620's PR run
(50667615357), and `after_main` is the first main run on the merge commit (50749988730).
""")

code(r"""
HUB_JOBS = {"before": (50530499231, 155915891353), "after_pr": (50667615357, 156344261720), "after_main": (50749988730, 156604598076)}

def collect_hub():
    out = []
    for label, (rid, jid) in HUB_JOBS.items():
        job = json.loads(gh(f"repos/{REPO}/actions/jobs/{jid}"))
        raw = strip_ts(strip_ansi(gh(f"repos/{REPO}/actions/jobs/{jid}/logs", "--allow-escape-sequences")))
        summary = {}
        for m in re.finditer(r"ℹ (tests|pass|fail|skipped) (\d+)", raw):
            summary[m.group(1)] = int(m.group(2))
        files = []
        lines = raw.splitlines()
        for i, line in enumerate(lines):
            if line.strip() == "hub test files:":
                for nxt in lines[i + 1:]:
                    mm = re.fullmatch(r"(tests/\S+\.test\.mjs)", nxt.strip())
                    if not mm:
                        break
                    files.append(mm.group(1))
                break
        out.append({
            "label": label, "run": rid, "job": jid, "conclusion": job["conclusion"],
            "started_at": job["started_at"], "completed_at": job["completed_at"],
            "steps": [{"name": s["name"], "conclusion": s["conclusion"], "started_at": s["started_at"],
                       "completed_at": s["completed_at"]} for s in (job.get("steps") or [])],
            "summary": summary, "files": files,
        })
    return out

hub = wmlnb.extract(DATA / "hub.json", collect_hub,
                    source={"jobs": {k: list(v) for k, v in HUB_JOBS.items()}, "parser": "job log"})

def steps_min(job, match):
    xs = [s for s in job["steps"] if match(s["name"]) and ts(s["started_at"]) and ts(s["completed_at"])]
    return round(sum(ts(s["completed_at"]) - ts(s["started_at"]) for s in xs) / 60, 1)

hub_rows = []
for h in hub:
    hub_rows.append({
        "label": h["label"], "run": h["run"], "job": h["job"], "conclusion": h["conclusion"],
        "job_min": round((ts(h["completed_at"]) - ts(h["started_at"])) / 60, 1),
        "test_step_min": steps_min(h, lambda n: n == "Run npm test" or n.startswith("Run npm test --")),
        "tests": h["summary"].get("tests"), "skipped": h["summary"].get("skipped"),
        "files": len(h["files"]) if h["files"] else None,
    })
pd.DataFrame(hub_rows)
""")

md(r"""
## Android: the serial chain and its split

Step durations from the before run (50658942700) and the after run(s): the old job ran the debug build, then the
release build, then the publish in one runner; the split runs them in two runners from the same `mobile-bundle`.
""")

code(r"""
def step_table(run_id):
    run = next(r for r in RUNS if r["id"] == run_id)
    out = []
    for j in run["jobs"]:
        if not j["name"].startswith("mobile-android") or j["conclusion"] == "skipped":
            continue
        for s in j["steps"]:
            if ts(s["started_at"]) and ts(s["completed_at"]):
                out.append({"run": run_id, "job": j["name"], "step": s["name"],
                            "min": round((ts(s["completed_at"]) - ts(s["started_at"])) / 60, 1)})
    return out

android_steps = []
for rid in [50658942700, PR_RUN_ID] + AFTER_IDS:
    try:
        android_steps += step_table(rid)
    except StopIteration:
        pass
ads = pd.DataFrame(android_steps)
ads[ads["min"] >= 0.5].sort_values(["run", "job", "min"], ascending=[True, True, False]).reset_index(drop=True)
""")

code(r"""
def mobile_jobs(rid):
    run = next(r for r in RUNS if r["id"] == rid)
    out_m = []
    for j in run["jobs"]:
        if not j["name"].startswith("mobile-android") or j["conclusion"] == "skipped":
            continue
        if ts(j["started_at"]) and ts(j["completed_at"]):
            out_m.append({"run": rid, "job": j["name"],
                          "duration_min": round((ts(j["completed_at"]) - ts(j["started_at"])) / 60, 1),
                          "started": j["started_at"], "completed": j["completed_at"]})
    return out_m

pd.DataFrame([r for rid in [50658942700, PR_RUN_ID] + AFTER_IDS for r in mobile_jobs(rid)])
""")

md(r"""
## Pinned inputs

Each extract records what it was read from, the commit and the time; the notebook's later runs read these files.
""")

code(r"""
pd.DataFrame(wmlnb.provenance(DATA / "runs.json", DATA / "e2e-times.json", DATA / "e2e-times-after.json",
                 DATA / "unit-times.json", DATA / "unit-shards.json", DATA / "hub.json"))
""")

md(r"""
## Decided

The three edits in #2620 were merged on 2026-12-21 (`1c1caf28`), and main run 50749988730 on the merge commit is the
first after-measurement:

- **Wall time 27.3 → 15.7 minutes** (before mean of 6 first-attempt runs, 23.9–31.0; single after run 15.7). The
  critical path fell 18.1 → 15.5 min.
- **What holds the critical path now is e2e (3/4) at 15.2 min** (its shard walls were 13.8 / 5.8 / 15.2 / 8.6 min on
  this run, 11.5 / 5.7 / 11.9 / 7.8 on #2620's PR run). Playwright's count-based sharding leaves the heavy files
  together, so the four-shard `sum/k` bound (23.7 worker-min per shard, matched by LPT's bins, vs the measured 30.3 /
  13.6 / 32.4 / 20.3 on the PR run) is not reached; a duration-aware file partition is the next lever, and would take
  e2e's heaviest shard toward ~8-9 min.
- **hub went 22.6 → 1.0 min** (job, 22.3 → 0.6 min test step; 17,748 → 284 tests, 19 files, 0 skipped) and stayed on
  main (run 50749988730: 1.0 min, 284 tests, 19 files).
- **The Android split runs debug and release in parallel**: on main, `mobile-android` 9.6 min and
  `mobile-android-release` 8.9 min started together at 07:19:24Z (job 17.0 min serial before); the release job
  published `android-latest` as designed. On PRs only the 7.0 min debug job runs.
- **Queue caveat**: the single after run started at 07:17Z on a Monday and had almost no wait (queue sum 1.4 min, max
  0.7), against a before mean of 52.8 min during a busy Sunday afternoon (2026-12-20); that difference is the hour, not
  a measured effect of the change. #2620 adds two concurrent jobs on main (a fourth e2e shard and the split release job), so the
  rollback criterion — queue wait growing by more than the job time saved — needs more `AFTER_IDS` sampled at busy
  hours; add them to `AFTER_IDS` in `make-wall-time.py` and refresh the pinned inputs (`NB_REFRESH=1`).
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "wall-time.ipynb")
print("wrote", HERE / "wall-time.ipynb")
