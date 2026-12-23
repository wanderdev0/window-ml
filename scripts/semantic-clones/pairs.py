"""pairs.py — candidate duplicate pairs from the embeddings, filtered, tiered and joined with the token detector.

A pair is two functions that are each among the other's K nearest neighbours by cosine (mutual kNN, so a function
close to everything does not flood the list), with cosine >= --min-cos, not nested in each other. Each pair gets:

- `jac`: Jaccard index of the two functions' normalised 5-token shingles (syntactic similarity).
- `tier`: 1 when jac >= 0.85 (a copy: the token detector's ground), 2 when 0.3 <= jac < 0.85 (pasted, then edited),
  3 when jac < 0.3 (the same idea written differently).
- `drop`: why the pair is not worth judging, or null. `calls`: one calls the other (a wrapper and what it wraps).
  `interface`: methods of the same name in classes implementing a common interface (backends of one contract).
- `token`: whether scripts/find-clones.mjs reports a clone inside both (an exact-shape group or a near-miss pair).
- `tests_a`/`tests_b`: test files with a direct test of each (see extract.mjs).

Writes <out>/pairs.json and prints the counts.
Usage: python3 -I scripts/semantic-clones/pairs.py [--out tmp/semantic-clones] [--k 5] [--min-cos 0.8]
"""
import argparse, json, os, subprocess, sys
from collections import defaultdict
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument("--out", default="tmp/semantic-clones")
ap.add_argument("--k", type=int, default=5)
ap.add_argument("--min-cos", type=float, default=0.80)
a = ap.parse_args()
SH = 5

fns = [json.loads(l) for l in open(os.path.join(a.out, "functions.jsonl"))]
z = np.load(os.path.join(a.out, "embeddings.npz"))
assert [f["id"] for f in fns] == z["ids"].tolist(), "embeddings.npz is stale: run embed.py"
V = z["V"]
n = len(fns)

def nested(i, j):
    A, B = fns[i], fns[j]
    return A["file"] == B["file"] and (A["start"] <= B["start"] and B["end"] <= A["end"] or B["start"] <= A["start"] and A["end"] <= B["end"])

# kNN in blocks: the full n x n matrix is fine at this size, but blocks keep memory flat as the codebase grows.
K = a.k
knn = np.zeros((n, K), dtype=np.int64); kcos = np.zeros((n, K), dtype=np.float32)
cos_sample = []
for s in range(0, n, 1024):
    S = V[s : s + 1024] @ V.T
    for r in range(S.shape[0]):
        S[r, s + r] = -1
    cos_sample.append(S[:, :: max(1, n // 400)].ravel())
    top = np.argpartition(-S, K + 8, axis=1)[:, : K + 8]
    for r in range(S.shape[0]):
        i = s + r
        cand = [int(j) for j in top[r][np.argsort(-S[r, top[r]])] if not nested(i, int(j))][:K]
        knn[i, : len(cand)] = cand; kcos[i, : len(cand)] = S[r, cand]
cs = np.concatenate(cos_sample)
print(f"{n} functions; cosine (sampled pairs): p50 {np.percentile(cs, 50):.3f}  p99 {np.percentile(cs, 99):.3f}  p99.9 {np.percentile(cs, 99.9):.3f}")
nbr = [set(r.tolist()) for r in knn]

shingles = []
for f in fns:
    t = f["forms"].split()
    shingles.append({" ".join(t[i : i + SH]) for i in range(len(t) - SH + 1)})

# --- the token detector, run once, its instances mapped onto functions ---
tok = json.loads(subprocess.run(["node", "scripts/find-clones.mjs", "--json", "--top", "1000000", "--top-near", "1000000"],
                                capture_output=True, text=True, check=True).stdout)
json.dump(tok, open(os.path.join(a.out, "token-clones.json"), "w"))
by_file = defaultdict(list)
for i, f in enumerate(fns): by_file[f["file"]].append(i)
def enclosing(file, lo, hi):
    """The innermost function containing lines lo..hi."""
    best = None
    for i in by_file.get(file, []):
        f = fns[i]
        if f["from"] <= lo and hi <= f["to"] and (best is None or fns[best]["to"] - fns[best]["from"] > f["to"] - f["from"]):
            best = i
    return best
token_pairs = set()
for g in tok["groups"]:
    # A group's instances lie inside functions; every function containing one is paired with the others' functions,
    # walking outward so an instance inside a callback still pairs the outer functions.
    outer = []
    for x in g["at"]:
        outer.append({i for i in by_file.get(x["file"], []) if fns[i]["from"] <= x["from"] and x["to"] <= fns[i]["to"]})
    for p in range(len(outer)):
        for q in range(p + 1, len(outer)):
            for i in outer[p]:
                for j in outer[q]:
                    if i != j: token_pairs.add((min(i, j), max(i, j)))
for m in tok["near"]:
    i = enclosing(m["a"]["file"], m["a"]["from"], m["a"]["to"]); j = enclosing(m["b"]["file"], m["b"]["from"], m["b"]["to"])
    if i is not None and j is not None and i != j: token_pairs.add((min(i, j), max(i, j)))

def drop_reason(i, j):
    A, B = fns[i], fns[j]
    if (A["name"] and A["name"] in B["calls"]) or (B["name"] and B["name"] in A["calls"]):
        return "calls"
    if A["cls"] and B["cls"] and A["name"] == B["name"] and A["cls"]["name"] != B["cls"]["name"]:
        if set(A["cls"]["implements"]) & set(B["cls"]["implements"]):
            return "interface"
    return None

pairs = []
for i in range(n):
    for k in range(K):
        j = int(knn[i, k])
        if j <= i or i not in nbr[j] or kcos[i, k] < a.min_cos: continue
        sa, sb = shingles[i], shingles[j]
        jac = len(sa & sb) / max(1, len(sa | sb))
        A, B = fns[i], fns[j]
        pairs.append({
            "a": i, "b": j, "cos": round(float(kcos[i, k]), 4), "jac": round(jac, 3),
            "tier": 1 if jac >= 0.85 else 2 if jac >= 0.3 else 3,
            "drop": drop_reason(i, j), "token": (i, j) in token_pairs,
            "at_a": f'{A["file"]}:{A["from"]}-{A["to"]}', "at_b": f'{B["file"]}:{B["from"]}-{B["to"]}',
            "name_a": A["name"] or "(anonymous)", "name_b": B["name"] or "(anonymous)",
            "tokens_a": A["tokens"], "tokens_b": B["tokens"],
            "tests_a": A["tests"], "tests_b": B["tests"],
            "file_tested_a": bool(A["fileTests"]), "file_tested_b": bool(B["fileTests"]),
        })
pairs.sort(key=lambda p: -p["cos"])
json.dump(pairs, open(os.path.join(a.out, "pairs.json"), "w"), indent=1)

from collections import Counter
print(f"{len(pairs)} mutual-{K}NN pairs with cos >= {a.min_cos}")
print("by tier:", dict(sorted(Counter(p["tier"] for p in pairs).items())))
print("dropped:", dict(Counter(p["drop"] for p in pairs if p["drop"])))
print("also found by the token detector:", sum(p["token"] for p in pairs), "| by tier:", dict(sorted(Counter(p["tier"] for p in pairs if p["token"]).items())))
live = [p for p in pairs if not p["drop"]]
print("judgeable (not dropped) by tier:", dict(sorted(Counter(p["tier"] for p in live).items())))
print("with a direct test of both / one / neither:", Counter((bool(p["tests_a"]) + bool(p["tests_b"])) for p in live))
