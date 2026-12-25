"""make-reply-figures.py — builds reply-figures.ipynb: the size and time figures of a picture shown inside a reply
(`files.image`: longest side 1024 px, at most 512 KiB of WebP), measured in the built extension's offscreen document.

    node scripts/nb.mjs make notebooks/thumbs/reply-figures.ipynb

The cells are written here; edit this file, not the notebook. The inputs are the committed files in data/, written by
measure-reply-images.mjs and make-reply-inputs.py; the first cell prints each one's hash.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# A picture inside a reply: bytes and time at 1024 px

The proposed `files.image` answers one picture of a session file: longest side 1024 px, never enlarged, at most 512 KiB
of WebP, decoded and encoded in the offscreen document's image worker under the thumbnail's source bounds (20 MiB of
file, 40 megapixels, 5 s; `docs/spec/FILE_THUMBNAILS.md`, "The bounds").

**How it was measured** (`measure-reply-images.mjs`, the harness of `measure-thumbs.mjs`, in `harness.mjs`). The step
is the thumbnail's (`src/session/thumb-draw.ts`) with the side changed: `createImageBitmap` with
`resizeWidth`/`resizeHeight` and `resizeQuality: "medium"`, `drawImage` on an `OffscreenCanvas`, then WebP at quality
0.8, stepped to 0.6 and 0.4 while it is over the cap. Every call encodes all three qualities, so their sizes are all
known; `totalMs` is decode + draw + the encodes the step would have run, up to the first that fits (all three when none
does). The fetch of the file from the local server, the base64 of the answer and the message carrying it are **not** in
the time. `cold` is the first call on a fresh worker, `warm` the second on the same one (the renderer process itself is
not restarted). Five repeats. Memory is the largest rise of any browser process's resident memory, read by `ps` every
10 ms around one decode on a fresh worker.

**The images.** The 14 public-domain photographs and 6 plots of the thumbnail measurement, and the generated files of
`make-reply-inputs.py` (text screenshots, uniform noise in RGB and RGBA, large PNGs, animated GIFs) and the thumbnail
measurement's 20 MiB and 40 MP JPEGs. The "20 MiB" JPEG is 21.3 MiB and the "40 MP" one 40,000,344 pixels, both just
past the bounds, so their times are on the high side of what the bounds admit.

**Limits.** One machine and one Chromium build, shared with other test runs (each job went through `test-slot` as a
batch job); every row carries the one-minute load average. Times are reported as median and maximum.
""")

code("""
import json
import pandas as pd
import matplotlib.pyplot as plt
import wmlnb

DATA = wmlnb.ROOT / "notebooks" / "thumbs" / "data"
FILES = ["reply-env.json", "reply-inputs.json", "reply-sizes.jsonl", "reply-timing.jsonl", "reply-memory.jsonl"]
MAX_BYTES, TIMEOUT_MS = 512 * 1024, 5000
pd.set_option("display.width", 200)
pd.set_option("display.max_columns", 30)
pd.set_option("display.max_rows", 100)

def jsonl(name):
    return pd.DataFrame([json.loads(l) for l in (DATA / name).read_text().splitlines() if l.strip()])

display(pd.DataFrame([{"file": f"data/{f}", "sha256": wmlnb.sha256_file(DATA / f)[:16]} for f in FILES]))
print(json.loads((DATA / "reply-env.json").read_text()))
""")

code("""
sizes = jsonl("reply-sizes.jsonl")
timing = jsonl("reply-timing.jsonl")
memory = jsonl("reply-memory.jsonl")
for q in ["0.8", "0.6", "0.4"]:
    sizes[f"KiB@{q}"] = (sizes["bytes"].map(lambda b: b[q]) / 1024).round(1)
    sizes[f"fits@{q}"] = sizes["bytes"].map(lambda b: b[q] <= MAX_BYTES)
sizes["source"] = sizes.width.astype(str) + "x" + sizes.height.astype(str)
sizes["out"] = sizes.tw.astype(str) + "x" + sizes.th.astype(str)
sizes["file MiB"] = (sizes.fileBytes / 2**20).round(2)
load = pd.concat([sizes.load, timing.load, memory.load])
print(f"load average over all rows: median {load.median():.1f}, max {load.max():.1f}")
""")

md("""
## Table 1: the generated test images

The files of `make-reply-inputs.py`.
""")
code("""
inputs = pd.DataFrame(json.loads((DATA / "reply-inputs.json").read_text()))
inputs["MiB"] = (inputs.bytes / 2**20).round(2)
inputs["MP"] = (inputs.width * inputs.height / 1e6).round(2)
inputs[["name", "kind", "width", "height", "frames", "MP", "MiB"]]
""")

md("""
## Table 2: WebP bytes at 1024 px, every image
""")
code("""
sizes[["id", "kind", "source", "out", "file MiB", "KiB@0.8", "KiB@0.6", "KiB@0.4", "chosen"]]
""")

md("""
## Table 3: WebP KiB by group
""")
code("""
corpus_ids = {e["id"] for e in json.loads((DATA.parent / "corpus.json").read_text())}
sizes["group"] = [("corpus photographs and scans" if r.id in corpus_ids else "plots" if r.kind == "plot" else "generated: " + r.id) for r in sizes.itertuples()]
sizes.groupby("group")[["KiB@0.8", "KiB@0.6", "KiB@0.4"]].agg(["count", "median", "max"])
""")

md("""
## Table 4: what does not fit 512 KiB
""")
code("""
over = sizes[~sizes["fits@0.8"]]
print(f"{len(sizes)} images; {len(sizes) - len(over)} fit at 0.8")
print("do not fit at 0.8:", over.id.tolist())
print("do not fit at any quality:", sizes[~(sizes["fits@0.8"] | sizes["fits@0.6"] | sizes["fits@0.4"])].id.tolist())
over[["id", "KiB@0.8", "KiB@0.6", "KiB@0.4", "chosen"]]
""")

md("""
## Tables 5 to 7: time, by file type

Milliseconds. `encodeStepMs` is the encodes the step runs; `enc08` the 0.8 encode alone.
""")
code("""
timing["enc08"] = timing.encodeMs.map(lambda e: e["0.8"])
timing["KiB@0.8"] = (timing["bytes"].map(lambda b: b["0.8"]) / 1024).round(1)
def table(kinds):
    t = timing[timing.kind.map(kinds)]
    head = t.groupby("id", sort=False)[["width", "height", "frames", "fileBytes", "KiB@0.8"]].first()
    head["fileMiB"] = (head.pop("fileBytes") / 2**20).round(2)
    times = t.groupby(["id", "phase"], sort=False)[["decodeMs", "drawMs", "enc08", "encodeStepMs", "totalMs"]].agg(["median", "max"]).round(0)
    display(head)
    display(times)
""")
md("### Table 5: JPEG")
code("table(lambda k: k == 'jpeg')")
md("### Table 6: PNG (large photographic, large flat, text, noise)")
code("table(lambda k: k.startswith('png') or k in ('text', 'noise'))")
md("### Table 7: GIF")
code("table(lambda k: k.startswith('gif'))")

md("""
## Table 8: the largest total time as a share of the 5 s cap
""")
code("""
top = timing.loc[timing.totalMs.idxmax()]
print(f"all {len(timing)} calls: slowest {top.totalMs:.0f} ms ({top.id}, {top.phase}), {top.totalMs / TIMEOUT_MS:.0%} of 5 s")
bounded = timing[timing.kind != "noise"]
b = bounded.loc[bounded.totalMs.idxmax()]
print(f"without the noise images: {b.totalMs:.0f} ms ({b.id}, {b.phase}), {b.totalMs / TIMEOUT_MS:.0%} of 5 s")
timing.groupby("id").totalMs.agg(["median", "max"]).assign(share_of_5s=lambda t: (t["max"] / TIMEOUT_MS * 100).round(1)).sort_values("max", ascending=False).round(0)
""")

md("""
## Table 9: does a GIF's cost grow with its frame count?

The same 2000 x 1500 first frame, followed by 0, 9, 49 and 199 further full-canvas frames.
""")
code("""
g = timing[timing.kind == "gif-frames"].groupby("frames")[["decodeMs", "totalMs"]].agg(["median", "max"]).round(1)
m = memory[memory.kind == "gif-frames"].groupby("frames").agg(fileMiB=("fileBytes", lambda s: round(s.iloc[0] / 2**20, 2)),
        decode_ms=("ms", "median"), rise_MB=("riseBytes", lambda s: round(s.median() / 1e6)), rise_max_MB=("riseBytes", lambda s: round(s.max() / 1e6)))
display(g)
display(m.round(1))
""")
code("""
fig, axes = plt.subplots(1, 2, figsize=(9, 3.5))
d = timing[timing.kind == "gif-frames"].groupby("frames").decodeMs.median()
r = memory[memory.kind == "gif-frames"].groupby("frames").riseBytes.median() / 1e6
for ax, s, label in zip(axes, (d, r), ("median decode ms", "median peak rise, MB")):
    ax.plot(s.index, s.values, "o-"); ax.set_xscale("log"); ax.set_ylim(0); ax.set_xlabel("frames"); ax.set_title(label); ax.grid(alpha=0.3)
plt.tight_layout(); plt.show()
""")

md("""
## Table 10: peak resident memory of the decode, large files
""")
code("""
memory.groupby("id", sort=False).agg(width=("width", "first"), height=("height", "first"), frames=("frames", "first"),
    fileMiB=("fileBytes", lambda s: round(s.iloc[0] / 2**20, 2)), rise_MB=("riseBytes", lambda s: round(s.median() / 1e6)),
    rise_max_MB=("riseBytes", lambda s: round(s.max() / 1e6)), rgba_MB=("width", "first")).assign(
    rgba_MB=lambda t: (t.width * t.height * 4 / 1e6).round())
""")

md("""
## What the figures say

Figures are from the tables above; the run is one machine, shared, with a load average of median 6.7 and at most 11.

- **Bytes (Tables 2 to 4).** At quality 0.8 the 14 photographs and scans come to 14 to 320 KiB (median 78 KiB), the 6
  plots to 8 to 94 KiB, a text screenshot to 264 KiB (2880 x 1800, scaled down) and 309 KiB (1024 x 768, not scaled).
  All of them fit 512 KiB at 0.8. Only the two uniform-noise images do not: RGB noise (702 KiB at 0.8, 576 at 0.6)
  fits at 0.4 (501 KiB), and RGBA noise, whose alpha is noise too, fits at no quality (1537 KiB at 0.4). So the step
  needs its refusal for that case, and the step down to 0.6 and 0.4 ran for no real content.
- **Time (Tables 5 to 8).** The slowest real content is the 21.3 MiB JPEG at 226 ms (decode, draw and one encode), 5% of
  the 5 s cap. Large PNGs take at most 202 ms. The slowest of all 140 calls is RGBA noise at 376 ms (8%), three encodes
  of which all are over the cap. A cold worker is no slower than a warm one.
- **GIF frames (Table 9).** Only the first frame is drawn, and the cost does not grow with the frame count in step with
  it: from 1 to 200 full-canvas frames (0.06 to 11.6 MiB) the median decode goes from 11 to 16 ms, the total from 37 to
  41 ms, and the peak memory rise does not grow. The WebP of the four is byte for byte the same size.
- **Memory (Table 10).** As at 160 px, the decode's peak rise follows the whole image's RGBA size and not the output's:
  100 to 180 MB for the images of 21 to 40 MP (the largest single reading is 218 MB), and about 160 MB for a 40 MP PNG or
  GIF whatever its file size.
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "reply-figures.ipynb")
print("wrote", HERE / "reply-figures.ipynb")
