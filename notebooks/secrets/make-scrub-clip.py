"""make-scrub-clip.py — builds scrub-clip.ipynb: what a worker clip pays to scrub, the whole text today against the
window `scrubClip` reads (src/secret-registry.ts; the clip-before-scrub fix, slice A).

    node scripts/nb.mjs make notebooks/secrets/scrub-clip.ipynb

The cells are written here; edit this file, not the notebook. The numbers come from data/scrub-clip/scrub-clip.json,
written by measure-scrub-clip.mjs (its header says how to run it).
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# A clip's scrub: the whole text against a window around the cut

Today a worker clip that scrubs first runs `scrubAll` over the whole text, which is linear in the text's length times
the number of registered values. `scrubClip` reads only `[0, N + W)` for a head clip (the mirror for a tail), where `W`
is one less than the longest thing any matcher can match at call time (`margin`): the longest form of a value
registered now (at most `REGISTRY_FORM_MAX`, 9 × 512), the longest GitHub token, or a longer config secret. The
questions:

1. What does the whole-text scrub cost at the sizes a clip can see, up to `OUTPUT_CEILING`'s 32M characters?
2. Is the window's cost flat in the text's size, as its bound says?

`measure-scrub-clip.mjs` runs both in Node with seeded, generated values of 24 and 512 characters (1, 10 and 50 of
them) and two config secrets, over repeated prose and a base64-like block, with a 12000-character clip. One laptop,
run alone, the median of 5. It ran under Node, not in the extension's worker.
""")

code("""
import json
import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "secrets"
DATA = HERE / "data" / "scrub-clip"
D = json.loads((DATA / "scrub-clip.json").read_text())
pd.set_option("display.width", 200)
print(pd.DataFrame([{"file": "data/scrub-clip/scrub-clip.json", "sha256": wmlnb.sha256_file(DATA / "scrub-clip.json")[:16]}]).to_string(index=False))
print(f"{D['cpu']}, node {D['node']}; clip {D['clip']} chars, median of {D['repeats']}")
print(f"load average (1, 5, 15 min) before {[round(x, 1) for x in D['loadBefore']]}, after {[round(x, 1) for x in D['loadAfter']]}")
rows = pd.DataFrame(D["rows"])
""")

md("""
## 1. The whole-text scrub, in milliseconds

Rows are the text's size, columns the number of registered values; one table per value length, over both kinds of
text. Linear in size and close to linear in the number of values.
""")

code("""
for (kind, length), g in rows.groupby(["kind", "valueLength"]):
    print(f"{kind}, values of {length} chars")
    print(g.pivot(index="size", columns="values", values="wholeMs").round(2).to_string(), end="\\n\\n")
""")

md("""
## 2. The window, in milliseconds, and the share of the whole it costs

`window` is the raw span the head clip read (`N + W` once the text is longer; here W is set by the 512-character
values' longest form, or by the token shapes for 24-character ones). Its cost depends on the number of values, not on
the text's size.
""")

code("""
t = rows.assign(ratio=(rows.headMs / rows.wholeMs))
print(t.groupby("values")[["window", "headMs", "tailMs"]].agg(["min", "max"]).round(3).to_string(), end="\\n\\n")
big = t[t["size"] == t["size"].max()]
print("at the largest size:")
print(big[["kind", "valueLength", "values", "wholeMs", "headMs", "tailMs"]].round(3).to_string(index=False))
""")

code("""
import matplotlib.pyplot as plt

fig, ax = plt.subplots(figsize=(7, 4))
for k, g in rows[(rows.kind == "base64") & (rows.valueLength == 24)].groupby("values"):
    ax.plot(g["size"], g["wholeMs"], marker="o", label=f"whole, {k} values")
    ax.plot(g["size"], g["headMs"], marker="x", linestyle="--", label=f"window, {k} values")
ax.set_xscale("log"); ax.set_yscale("log")
ax.set_xlabel("text size (chars)"); ax.set_ylabel("ms (median)")
ax.set_title("base64-like text, 24-char values, 12000-char head clip")
ax.legend(fontsize=8); fig.tight_layout()
""")

md("""
## Reading

- The whole-text scrub grows with the text: about 40–50 ms for one value at 32M characters, up to about a second with
  50 values. Nothing of ours bounds the text at several of the clip sites, so that is not a ceiling.
- The window reads at most `N + W` characters, so its cost is flat in the text's size: under half a millisecond in
  every row here, set by the number of values.
- Longer values cost the whole-text scrub less here than shorter ones of the same count: fewer of the text's positions
  start a near match. This is a Node measurement of one machine, not of the worker.
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
nbf.write(nb, HERE / "scrub-clip.ipynb")
print("wrote", HERE / "scrub-clip.ipynb")
