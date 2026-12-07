"""make-duplication.py — builds duplication.ipynb: how much duplicated code window.ml's src/ carries, of which kinds, and
which duplicates are worth merging.

    .venv/bin/python notebooks/clones/make-duplication.py && node scripts/nb.mjs run notebooks/clones/duplication.ipynb
    (or: node scripts/nb.mjs make notebooks/clones/duplication.ipynb)

The cells are written here; edit this file, not the notebook. The numbers come from pinned extracts in
data/duplication/, read from the outputs of scripts/find-clones.mjs and scripts/semantic-clones/ (see the
find-clones skill). NB_REFRESH=1 re-reads them from tmp/semantic-clones/, which needs the pipeline run first.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# Duplicated code in `src/`

Three kinds of duplication, found three ways:

1. **Copies**, renamed or not: `scripts/find-clones.mjs`, token sequences of syntactic units with identifiers and
   literals abstracted, ranked by tokens saved net of the extracted helper's parameters.
2. **Copies that were edited after pasting**: the same tool's MinHash pass over whole functions, and the embedding
   pass's tier 2 (syntactic Jaccard 0.3–0.85).
3. **The same idea written differently**: `scripts/semantic-clones/`, `qwen3-embedding:8b` vectors of every function
   of at least 40 tokens, mutual-5-nearest-neighbour pairs with cosine ≥ 0.8, tier 3 (Jaccard < 0.3), judged by
   `qwen3.6:35b` with excerpts of each function's direct tests.

The judge's verdicts rank pairs for a reader; they are not findings. The last section lists what was confirmed
against the code and its tests.
""")

code("""
import json
from collections import Counter
import pandas as pd
import wmlnb

pd.set_option("display.max_colwidth", 90)
SRC = wmlnb.ROOT / "tmp" / "semantic-clones"
DATA = wmlnb.ROOT / "notebooks" / "clones" / "data" / "duplication"

def rows_token():
    t = json.load(open(SRC / "token-clones.json"))
    return [{"row": "group", **g} for g in t["groups"]] + [{"row": "near", **p} for p in t["near"]] + [{"row": "meta", "files": t["files"], "tokens": t["tokens"], "redundant": t["redundant"]}]
def rows_pairs():
    keep = ["cos", "jac", "tier", "drop", "token", "at_a", "at_b", "name_a", "name_b", "tokens_a", "tokens_b", "tests_a", "tests_b"]
    return [{k: p[k] for k in keep} for p in json.load(open(SRC / "pairs.json"))]
def rows_judged():
    drop = {"a", "b"}
    return [{k: v for k, v in json.loads(l).items() if k not in drop} for l in open(SRC / "judged.jsonl")]
def rows_jscpd():
    j = json.load(open(SRC / "jscpd-report.json"))
    return [{"tokens": d["tokens"], "lines": d["lines"], "fragment_head": d["fragment"][:80],
             "a": {"file": d["firstFile"]["name"], "from": d["firstFile"]["startLoc"]["line"], "to": d["firstFile"]["endLoc"]["line"]},
             "b": {"file": d["secondFile"]["name"], "from": d["secondFile"]["startLoc"]["line"], "to": d["secondFile"]["endLoc"]["line"]}}
            for d in j["duplicates"]]

tok = wmlnb.extract(DATA / "token-clones.json", rows_token, source={"cmd": "node scripts/find-clones.mjs --json --top 1000000 --top-near 1000000"})
pairs = pd.DataFrame(wmlnb.extract(DATA / "pairs.json", rows_pairs, source={"cmd": "python3 -I scripts/semantic-clones/pairs.py", "embedding_model": "qwen3-embedding:8b", "k": 5, "min_cos": 0.8}))
judged = pd.DataFrame(wmlnb.extract(DATA / "judged.json", rows_judged, source={"cmd": "python3 -I scripts/semantic-clones/judge.py --n2 80 --n3 120", "judge_model": "qwen3.6:35b"}))
jscpd = wmlnb.extract(DATA / "jscpd.json", rows_jscpd, source={"cmd": "npx jscpd@4 src --min-tokens 50 --min-lines 1 --format typescript,tsx,javascript,jsx --reporters json"})
pd.DataFrame(wmlnb.provenance(DATA / "token-clones.json", DATA / "pairs.json", DATA / "judged.json", DATA / "jscpd.json"))
""")

md("""
## 1. Copies (the token detector)

How much of `src/` is redundant copy: the token positions covered by every group's instances but its first, counted
once (a union). A sum of (instances − 1) · tokens over the groups would count a position twice where kept groups
overlap, a run group beside the statement groups inside it; on `src/` that sum reads 0.4 points higher.
""")

code("""
meta = next(r for r in tok if r["row"] == "meta")
groups = pd.DataFrame([r for r in tok if r["row"] == "group"])
near = pd.DataFrame([r for r in tok if r["row"] == "near"])
redundant = meta["redundant"]
print(f'{meta["files"]} files, {meta["tokens"]:,} tokens; {len(groups)} groups (≥50 tokens), {len(near)} near-miss function pairs')
print(f'redundant tokens: {redundant:,} = {100 * redundant / meta["tokens"]:.1f}% of src/')
print("groups by kind:", dict(Counter(groups.kind)))
""")

code("""
def where(at): return "  ".join(f'{a["file"].removeprefix("src/")}:{a["from"]}' for a in at[:4]) + (f"  (+{len(at) - 4})" if len(at) > 4 else "")
top = groups.head(20).assign(at=groups.head(20)["at"].map(where))[["score", "instances", "tokens", "params", "kind", "label", "at"]]
top
""")

md("""
## 2. The token detector against jscpd

jscpd (`--min-lines 1`, else its default of 5 lines hides most clones) matches identical token windows; it does not
abstract names, and its windows need not be syntactic units. A pair counts as shared when one of our groups or
near-miss pairs has instances overlapping both of its sides.
""")

code("""
def ov(a, b): return a["file"] == b["file"] and a["from"] <= b["to"] and b["from"] <= a["to"]
def ours_has(x, y):
    for g in groups.itertuples():
        i = next((k for k, a in enumerate(g.at) if ov(a, x)), None)
        if i is not None and any(ov(a, y) for k, a in enumerate(g.at) if k != i): return True
    return any((ov(p.a, x) and ov(p.b, y)) or (ov(p.a, y) and ov(p.b, x)) for p in near.itertuples())
shared = [ours_has(d["a"], d["b"]) for d in jscpd]
def jscpd_has(g): return any(
    (lambda i: i is not None and any(ov(a, d["b"]) for k, a in enumerate(g["at"]) if k != i))(next((k for k, a in enumerate(g["at"]) if ov(a, d["a"])), None))
    for d in jscpd)
ours_in_j = groups.apply(jscpd_has, axis=1)
starts_mid = sum(1 for d, s in zip(jscpd, shared) if not s and not d["fragment_head"].lstrip()[:1].isalpha() and d["fragment_head"].lstrip()[:1] not in "<@/")
pd.DataFrame([
    {"": "jscpd pairs", "n": len(jscpd)},
    {"": "  also found by find-clones", "n": sum(shared)},
    {"": "  jscpd only", "n": len(jscpd) - sum(shared)},
    {"": "    of which start mid-expression (punctuation)", "n": starts_mid},
    {"": "find-clones groups", "n": len(groups)},
    {"": "  also in jscpd", "n": int(ours_in_j.sum())},
    {"": "  find-clones only, exact", "n": int(((~ours_in_j) & (groups.kind == "exact")).sum())},
    {"": "  find-clones only, renamed", "n": int(((~ours_in_j) & (groups.kind == "renamed")).sum())},
]).set_index("")
""")

md("""
jscpd's extra pairs are mostly windows that begin or end inside an expression, and runs of JSX siblings; the latter
led find-clones to treat JSX children, object properties and array elements as runs too. Its own extra groups are
renamed copies, which jscpd does not look for by design. (This comparison ran before that extension, so the
numbers above read the extended tool against the same jscpd report.)
""")

md("""
## 3. The embedding pass: tiers, filters, and which pairs have tests
""")

code("""
print(f"{len(pairs)} mutual-5NN pairs with cosine ≥ 0.8")
t = pairs.assign(dropped=pairs["drop"].fillna("kept")).pivot_table(index="tier", columns="dropped", values="cos", aggfunc="count", fill_value=0)
t["also found by find-clones"] = pairs.groupby("tier")["token"].sum()
t
""")

code("""
live = pairs[pairs["drop"].isna()]
tested = (live.tests_a.map(bool).astype(int) + live.tests_b.map(bool).astype(int))
pd.crosstab(live.tier, tested.map({0: "neither has a direct test", 1: "one has", 2: "both have"}))
""")

md("""
Most candidate pairs have no direct unit test on either side: a test that reaches a function through another module
is not counted, so this is "no test names it", not "never runs under test". It is the population where drift
between two copies goes unnoticed.
""")

md("""
## 4. The judge's verdicts

The top 80 tier-2 and top 120 tier-3 pairs (by cosine, dropped pairs excluded), each with the test excerpts that
exist. `pinned` is the judge's reading of whether a shown test asserts a behaviour where the two differ.
""")

code("""
pd.crosstab(judged.tier, judged.verdict, margins=True)
""")

code("""
pd.crosstab(judged.verdict, judged.pinned)
""")

code("""
cand = judged[judged.verdict.isin(["same", "overlap"])].sort_values(["tier", "cos"], ascending=[True, False])
cand[["tier", "cos", "jac", "verdict", "pinned", "name_a", "at_a", "name_b", "at_b", "shared"]]
""")

md("""
## 5. Confirmed against the code

Four clusters from the lists above were handed to separate agents to CONFIRM, not fix: read both sides and their
callers, then feed both implementations the same adversarial inputs (a differential test) or, where reading could
not settle it, a characterization test of each. Their reports and probes are in [confirm/](confirm/); the probes
(`*.probe.mjs`, 42 tests, outside the suite) run with
`node scripts/test-slot.mjs run -- node --import tsx --test notebooks/clones/confirm/*.probe.mjs`. Module-private
functions are copied into the probes verbatim with a file:line citation, so a probe goes stale when its source moves.

Ranked by consequence. "Drift" means two copies of one job now behave differently with nothing (comment, doc, test)
saying the difference is meant.

| # | Finding | Kind | Evidence |
|---|---|---|---|
| 1 | The page-side `resume` in `ml/ml-agent-handle.ts` (~164-176) copies the run finalisation of `ml/ml-agent-run.ts` without its `catch`: a rejected `RESUME_RUN_REQUEST` emits no error or cancel `agent-result`, so a failed resume of a re-adopted run can leave its card showing "running" | drift, bug | read ([runhost.md](confirm/runhost.md)); the card effect was not reproduced in a browser |
| 2 | `chatMeta` exists in both run hosts (`ml/ml-agent-run.ts` ~581, `sw/sw-run-host.ts` ~2402) and has drifted: the `backend` string, the resident-model match (exact vs `.name` with `:latest` stripped), `vramBytes`, and the keys when there is no model. The model reads this as `chat_metadata`, so it is told different things depending on where the run is hosted | drift | read ([runhost.md](confirm/runhost.md)); no test pins the page side |
| 3 | 16 implementations of bytes→base64 (the same 0x8000-chunk `fromCharCode` + `btoa`, and variants). All agree on every Uint8Array tested up to 1 MiB, except `hub/keyring.ts:97`, a single spread that throws `RangeError` at 1 MiB (latent: it encodes keys and seeds). Most silently encode an `ArrayBuffer` as `""`. `pdf/pdf-wire.ts` `bytesToB64` is already the de facto shared helper; `ml/ml-fs.ts:196` stays separate on purpose (isolated-world globals, per its comment) | copies, one latent bug | [helpers-b64.probe.mjs](confirm/helpers-b64.probe.mjs) |
| 4 | Clipboard copy three times (`sidebar/shell.ts`, `sidebar/copy-hash.tsx`, inline in `sidebar/transcript/agent-detail.tsx`): void vs Promise, swallowed vs rejected errors; `agent-detail.tsx` shows "copied" even when `execCommand` returns false | drift, small bug | read ([helpers.md](confirm/helpers.md)); `copy-hash.tsx` imports preact, so a shared copy needs a preact-free leaf module |
| 5 | `needsPerson` (`step-streak.tsx:176`) and `asks` (`step-settle.ts:27`) are byte-identical; three more predicates answer "does this step need a person?" differently (`isPendingGate`, `agent-detail.tsx` `askWaiting`, `ask-card.tsx` `isWaiting`). The card and the transcript disagree in five constructed states; the main one (a decision taken here: card gone, step unfolded until the worker's event) is intended per `step-streak.tsx:170-174` | copy + undocumented divergence | [sidebar-needs-person.probe.mjs](confirm/sidebar-needs-person.probe.mjs); nothing tests `isPendingGate` |
| 6 | `normal` (`shell/manifest-proposal.ts:73`) and `normalPath` (`shell/sh-call.ts:68`) are the same path normaliser: 0 differences over 31 adversarial inputs and 200,000 fuzzed paths, so no security consequence. Neither has a direct test; root clamping, trailing slashes and NUL are pinned nowhere | copy | [paths.probe.mjs](confirm/paths.probe.mjs) |

Not duplicates, or different on purpose: the two scroll-parent finders (`scrollerY` falls back to the document
because the find reveal needs somewhere to scroll; `scrollerOf` returns null because an IntersectionObserver root and
`holdPosition` need null); the run-state `read` pairs (realm-specific lookups whose ids match by design, per the file
header); `subcallUsage`/`snapSub` (the same shape from different state; no consumer can tell). The `requiresApproval`
coercion difference between the hosts is real but harmless: its one consumer tests truthiness. Withdrawn after
confirmation: an unguarded `t.capabilities.includes` at `sw/sw-run-host.ts:1234` looked like a latent throw, but
`START_RUN` already refuses a tool without `capabilities` (`sw/run-payload-check.ts`), so no page message reaches
it without one.

**How the judge did on the pairs that were settled.** Twenty judged pairs fall in these clusters, and the judge
called all twenty "same" or "overlap". Fifteen are duplicates; five should not be merged (the scroll finders, two
run-state `read` pairs, the sub-call usage, and `ml-fs.ts`'s deliberately separate base64). It never said
"different" to a confirmed duplicate, so on this small sample it errs toward recall, the right side for a ranking
step, and it cannot replace confirmation.
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
nbf.write(nb, HERE / "duplication.ipynb")
print("wrote", HERE / "duplication.ipynb")
