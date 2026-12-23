"""judge.py — ask a local model whether each candidate pair duplicates logic, with the tests that reach each function.

Takes the top --n2 tier-2 pairs (pasted, then edited) and --n3 tier-3 pairs (same idea, different code) from
<out>/pairs.json, skipping dropped ones, and appends one verdict per pair to <out>/judged.jsonl. Resumable: a pair
already judged (by location) is skipped. Each function is shown with excerpts of up to two test files that test it
directly, so the model can tell a deliberate difference (a test pins it) from drift.

The verdict is a RANKING AID, not a finding: the test run of 60 pairs had about a third of "overlap" verdicts wrong
(wrappers, inverses). A finding is what a person or an agent confirms against the code and its tests.

Usage: python3 -I scripts/semantic-clones/judge.py [--out tmp/semantic-clones] [--n2 80] [--n3 120] [--model qwen3.6:35b]
"""
import argparse, json, os, re, sys, time, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument("--out", default="tmp/semantic-clones")
ap.add_argument("--n2", type=int, default=80)
ap.add_argument("--n3", type=int, default=120)
ap.add_argument("--model", default="qwen3.6:35b")
a = ap.parse_args()
MAXC, TEST_LINES = 5000, 60
url = os.environ["OPENWEBUI_URL"].rstrip("/") + "/ollama/api/chat"
key = os.environ["OPENWEBUI_KEY"]

fns = [json.loads(l) for l in open(os.path.join(a.out, "functions.jsonl"))]
pairs = [p for p in json.load(open(os.path.join(a.out, "pairs.json"))) if not p["drop"]]
todo = [p for p in pairs if p["tier"] == 2][: a.n2] + [p for p in pairs if p["tier"] == 3][: a.n3]
out = os.path.join(a.out, "judged.jsonl")
done = set()
if os.path.exists(out):
    for l in open(out):
        r = json.loads(l); done.add((r["at_a"], r["at_b"]))

SYSTEM = """You review a TypeScript codebase for DUPLICATED LOGIC: two functions that do the same job, possibly written differently (forEach vs for...of, reduce vs a loop, other names).

These are NOT duplication, answer "different":
- one function calls the other, or is a thin wrapper around it;
- the two are inverses (time->fraction and fraction->time) or opposite operations;
- two implementations of one interface method for different backends;
- shared vocabulary or subject without shared logic.

Tests that exercise each function are shown when they exist. Use them to judge INTENT: when the functions behave differently, say whether a shown test asserts that difference.

Answer with JSON only:
{"verdict": "same" | "overlap" | "different",
 "a": "<what A does, one short sentence>",
 "b": "<what B does, one short sentence>",
 "shared": "<if same/overlap: the duplicated logic, and the signature of one helper both could call>",
 "differences": "<behavioural differences that matter, or empty>",
 "pinned": "yes" | "no" | "untested",
 "risk": "<if same/overlap: what goes wrong while they stay separate (a fix landing in one copy only, two answers to one question), or empty>"}
"same" = interchangeable or trivially parameterisable. "overlap" = several lines of the same logic in both bodies. "pinned": "yes" if a shown test asserts a behaviour where they differ, "no" if tests are shown but none does, "untested" if neither has tests shown."""

def test_excerpt(test_file, name):
    try:
        lines = open(test_file).read().split("\n")
    except OSError:
        return ""
    pat = re.compile(r"\b" + re.escape(name) + r"\b")
    hits = [i for i, l in enumerate(lines) if pat.search(l)]
    keep = set()
    for h in hits:
        keep.update(range(max(0, h - 6), min(len(lines), h + 10)))
        if len(keep) >= TEST_LINES: break
    rows, last = [], -2
    for i in sorted(keep)[:TEST_LINES]:
        if i != last + 1: rows.append("// …")
        rows.append(lines[i]); last = i
    return "\n".join(rows)

def show(label, f):
    s = f'Function {label}: {f["file"]}:{f["from"]}-{f["to"]} ({f["name"] or "anonymous"})\n```ts\n{f["text"][:MAXC]}\n```'
    if f["tests"] and f["name"]:
        for t in f["tests"][:2]:
            s += f'\nTest excerpt for {label} ({t}):\n```js\n{test_excerpt(t, f["name"])}\n```'
    else:
        s += f"\n(No direct test of {label}.)"
    return s

t0 = time.time()
with open(out, "a") as w:
    for k, p in enumerate(todo):
        if (p["at_a"], p["at_b"]) in done: continue
        A, B = fns[p["a"]], fns[p["b"]]
        body = {"model": a.model, "stream": False, "think": False, "format": "json", "options": {"temperature": 0, "num_ctx": 24576},
                "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": show("A", A) + "\n\n" + show("B", B)}]}
        req = urllib.request.Request(url, json.dumps(body).encode(), {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            j = json.load(urllib.request.urlopen(req, timeout=900))
            v = json.loads(j["message"]["content"])
            v = {"verdict": v.get("verdict"), "what_a": v.get("a"), "what_b": v.get("b"), "shared": v.get("shared"),
                 "differences": v.get("differences"), "pinned": v.get("pinned"), "risk": v.get("risk")}
        except Exception as e:
            v = {"verdict": "error", "error": str(e)[:200]}
        w.write(json.dumps({**p, **v, "model": a.model}) + "\n"); w.flush()
        if k % 10 == 0 or k == len(todo) - 1:
            print(f'{k + 1}/{len(todo)} {time.time() - t0:.0f}s  tier {p["tier"]} {v["verdict"]}  {p["at_a"]} ~ {p["at_b"]}', flush=True)
