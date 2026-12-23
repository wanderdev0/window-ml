"""embed.py — embed every function in <out>/functions.jsonl with an Ollama embedding model, through OpenWebUI's Ollama
proxy (OPENWEBUI_URL, OPENWEBUI_KEY from the environment; load .env first). Writes <out>/embeddings.npz (ids, unit
vectors). Vectors are cached by (model, instruction, text) in <out>/embed-cache.npz, so a rerun after an edit embeds
only the functions that changed.

Usage: python3 -I scripts/semantic-clones/embed.py [--out tmp/semantic-clones] [--model qwen3-embedding:8b]
"""
import argparse, hashlib, json, os, sys, time, urllib.request
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument("--out", default="tmp/semantic-clones")
ap.add_argument("--model", default="qwen3-embedding:8b")
ap.add_argument("--batch", type=int, default=32)
ap.add_argument("--max-chars", type=int, default=6000)
a = ap.parse_args()

# Qwen3-Embedding takes an instruction on the query side; every function is both query and document here, so all get it.
INSTR = "Instruct: Given a code snippet, retrieve code that implements the same functionality\nQuery: "
url = os.environ["OPENWEBUI_URL"].rstrip("/") + "/ollama/api/embed"
key = os.environ["OPENWEBUI_KEY"]

fns = [json.loads(l) for l in open(os.path.join(a.out, "functions.jsonl"))]
inputs = [INSTR + f["text"][: a.max_chars] for f in fns]
digest = [hashlib.sha1((a.model + "\0" + s).encode()).hexdigest() for s in inputs]

cache_path = os.path.join(a.out, "embed-cache.npz")
cache = {}
if os.path.exists(cache_path):
    z = np.load(cache_path)
    cache = dict(zip(z["keys"].tolist(), z["V"]))
todo = [i for i, d in enumerate(digest) if d not in cache]
print(f"{len(fns)} functions, {len(fns) - len(todo)} cached, {len(todo)} to embed with {a.model}", flush=True)

t0, toks = time.time(), 0
for b in range(0, len(todo), a.batch):
    idx = todo[b : b + a.batch]
    body = json.dumps({"model": a.model, "input": [inputs[i] for i in idx], "truncate": True, "options": {"num_ctx": 8192}}).encode()
    req = urllib.request.Request(url, body, {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    j = json.load(urllib.request.urlopen(req, timeout=900))
    for i, v in zip(idx, j["embeddings"]):
        v = np.asarray(v, dtype=np.float32); cache[digest[i]] = v / np.linalg.norm(v)
    toks += j.get("prompt_eval_count", 0)
    if (b // a.batch) % 20 == 0:
        print(f"  {b + len(idx)}/{len(todo)}  {time.time() - t0:.0f}s  {toks} tokens", flush=True)
        np.savez(cache_path, keys=np.array(list(cache.keys())), V=np.stack(list(cache.values())))
if todo:
    np.savez(cache_path, keys=np.array(list(cache.keys())), V=np.stack(list(cache.values())))
    print(f"embedded {len(todo)} in {time.time() - t0:.0f}s ({toks / max(1e-9, time.time() - t0):.0f} tok/s)")
np.savez(os.path.join(a.out, "embeddings.npz"), ids=np.array([f["id"] for f in fns]), V=np.stack([cache[d] for d in digest]))
