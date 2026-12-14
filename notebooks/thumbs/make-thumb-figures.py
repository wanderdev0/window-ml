"""make-thumb-figures.py — builds thumb-figures.ipynb: the three figures docs/spec/FILE_THUMBNAILS.md marked
"(unchecked)", measured in the built extension's offscreen document.

    .venv/bin/python notebooks/thumbs/make-thumb-figures.py && node scripts/nb.mjs run notebooks/thumbs/thumb-figures.ipynb
    (or: node scripts/nb.mjs make notebooks/thumbs/thumb-figures.ipynb)

The cells are written here; edit this file, not the notebook. The inputs are the committed files in data/, written by
measure-thumbs.mjs; the first cell prints each one's hash.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# File thumbnails: the three unchecked figures

`docs/spec/FILE_THUMBNAILS.md` proposes a thumbnail step for an image file a session holds. It runs in a dedicated
worker the offscreen document starts: `createImageBitmap(blob, { resizeWidth, resizeHeight, resizeQuality: "medium" })`
at 160 px on the longest side, drawn to an `OffscreenCanvas`, then `convertToBlob` as WebP at quality 0.8, stepped down
to 0.6 and 0.4 while it is over 48 KiB. The spec marks three of its figures "(unchecked)":

- **(a)** how many bytes a 160 px WebP of a real photo or plot comes to (the "typically far less" than the 48 KiB cap);
- **(b)** whether a 20 MiB JPEG decodes "in well under a second" against the 5 s `THUMB_TIMEOUT_MS`, and how long a
  40 MP one, the `THUMB_PIXELS_MAX` bound, takes;
- **(c)** whether Chromium's `createImageBitmap` with `resizeWidth` decodes a JPEG at reduced scale, which would let
  `THUMB_PIXELS_MAX` rise above 40 MP.

**How it was measured** (`measure-thumbs.mjs`). The built extension runs in Playwright's Chromium (the full browser,
headless). Its real offscreen document (`offscreen.html`) starts a dedicated worker from its own image-worker script,
and the measured calls are evaluated in that worker over the DevTools protocol, so they run in the context and process
the spec names. No product code computes a thumbnail yet. Images are fetched from a local server.

**The images.** (a) uses 14 public-domain JPEGs from Wikimedia Commons' featured pictures (`corpus.json`, pinned by
hash: colour and black-and-white photographs, satellite and space imagery, a map scan and a painting) and 6 plots
drawn by matplotlib (`make-plots.py`). (b) and (c) use JPEGs generated in the browser from the first photograph,
upscaled to 12, 24, 40, 48 and 108 MP with noise added. The noise makes them hard to compress; the "20 MiB" file is a
24 MP image with heavy noise.

**Memory (c)** is read from outside the browser: `ps` reads the resident memory of every browser process every 10 ms
while one `createImageBitmap` call runs on a fresh worker. A row reports the largest rise of any one process above its
level just before the call, and that process's type. It is resident memory, so it is an upper bound on what the decode
allocated and can miss an allocation shorter than 10 ms.

**Limits.** One machine (see `env.json`) and one Chromium build, with other test runs sharing the machine (the run
went through `test-slot`, as a batch job beside up to two others). Featured pictures are better exposed and larger than
a typical phone photo.
""")

code("""
import json
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "thumbs"
DATA = HERE / "data"
FILES = ["env.json", "sizes.jsonl", "timing.jsonl", "memory.jsonl"]
THUMB_MAX_BYTES, THUMB_TIMEOUT_MS = 48 * 1024, 5000
pd.set_option("display.width", 160)
pd.set_option("display.max_columns", 30)

def jsonl(name):
    return pd.DataFrame([json.loads(l) for l in (DATA / name).read_text().splitlines() if l.strip()])

display(pd.DataFrame([{"file": f"data/{f}", "sha256": wmlnb.sha256_file(DATA / f)[:16],
                       "rows": len(jsonl(f)) if f.endswith(".jsonl") else None} for f in FILES]))
json.loads((DATA / "env.json").read_text())
""")

md("""
## (a) How many bytes a 160 px WebP comes to

One row per image: the source's size, and the WebP's bytes at each quality the spec steps through. `chosen` is the
first quality under 48 KiB, the one the spec's step would send.
""")

code("""
sizes = jsonl("sizes.jsonl")
for q in ["0.8", "0.6", "0.4"]:
    sizes[f"webp@{q}"] = sizes["bytes"].map(lambda b: b[q])
sizes["MP"] = (sizes.width * sizes.height / 1e6).round(1)
sizes["source MB"] = (sizes.fileBytes / 1e6).round(2)
sizes["decode ms"] = sizes.decodeMs.round(0)
sizes[["id", "kind", "MP", "source MB", "webp@0.8", "webp@0.6", "webp@0.4", "chosen", "decode ms"]]
""")

code("""
by = sizes.assign(group=sizes.kind.map(lambda k: "plot" if k == "plot" else "photo or scan"))
summary = by.groupby("group")["webp@0.8"].describe()[["count", "min", "50%", "max"]].astype(int)
summary["max / cap"] = (summary["max"] / THUMB_MAX_BYTES).round(3)
summary["max as base64"] = (np.ceil(summary["max"] / 3) * 4).astype(int)
summary
""")

md("""
## (b) Decode and encode time for a 20 MiB and a 40 MP JPEG

The spec's whole step on one file. `cold` is the first call on a fresh worker, `warm` a second call on the same one.
`decodeMs` is `createImageBitmap` with the resize; `encodeMs` is the 0.8 WebP of the 160 px canvas.
""")

code("""
timing = jsonl("timing.jsonl")
timing["MiB"] = (timing.fileBytes / 2**20).round(1)
timing["total ms"] = timing.decodeMs + timing.encodeMs
t = timing.groupby(["file", "MiB", "phase"])[["decodeMs", "encodeMs", "total ms"]].agg(["median", "max"]).round(0)
t
""")

code("""
worst = timing["total ms"].max()
print(f"slowest decode + encode over {len(timing)} calls: {worst:.0f} ms, {worst / THUMB_TIMEOUT_MS:.0%} of THUMB_TIMEOUT_MS")
""")

md("""
## (c) Does `resizeWidth` decode a JPEG at reduced scale?

For each size, the peak rise in resident memory while `createImageBitmap` decodes it, with the spec's resize (to
160 px) and without (the full bitmap). If the resize decoded at reduced scale, its rise would be far below the full
image's RGBA size (width x height x 4); if it decodes the whole image and then scales, the two rises are about equal.
""")

code("""
mem = jsonl("memory.jsonl")
mem["mode"] = mem.resize.map({True: "resizeWidth", False: "full"})
m = mem.groupby(["file", "megapixels", "mode"]).agg(rise_MB=("riseBytes", lambda s: round(s.median() / 1e6)),
                                                     rise_max_MB=("riseBytes", lambda s: round(s.max() / 1e6)),
                                                     rgba_MB=("rgbaBytes", lambda s: round(s.iloc[0] / 1e6)),
                                                     ms=("ms", "median"), process=("process", lambda s: ",".join(sorted(set(s)))))
m["rise / rgba"] = (m.rise_MB / m.rgba_MB).round(2)
m.round(0).sort_index(level="megapixels")
""")

code("""
fig, ax = plt.subplots(figsize=(7, 4))
for mode, g in mem.groupby("mode"):
    g = g.groupby("megapixels").riseBytes.median() / 1e6
    ax.plot(g.index, g.values, "o-", label=f"{mode} (median peak rise)")
mp = np.array(sorted(mem.megapixels.unique()))
ax.plot(mp, mp * 4, "k--", label="RGBA of the full image (MP x 4)")
ax.set_xlabel("megapixels"); ax.set_ylabel("MB"); ax.legend(); ax.grid(alpha=0.3)
ax.set_title("Peak resident memory during createImageBitmap")
plt.show()
""")

md("""
## What the spec should say

- **(a) Bytes.** At quality 0.8 every image fits on the first try: the 14 photographs and scans come to 1.8 to 9.5 KB
  (median 4.4 KB), the 6 plots to 1.6 to 3.6 KB. The largest, a satellite image, is 19% of the 48 KiB cap (12.7 KB as
  base64), so the step down to 0.6 and 0.4 never ran. The colour photographs alone, the closest to a phone photo, come
  to 1.8 to 4.6 KB. The cap holds with room; nothing here argues for a different cap, since a busier image than any
  measured is what the step down is for.
- **(b) Time.** A 21.3 MiB JPEG (24 MP, noise added so it does not compress) decodes with the resize in a median 134 ms
  (at most 142 ms), and a 40 MP one in 123 ms (at most 138 ms). The WebP encode of the 160 px canvas adds 2 to 5 ms.
  A fresh worker is no slower than a warm one. The slowest of the 20 calls took 146 ms, 3% of the 5 s timeout, with
  other test runs on the machine. "Well under a second" holds.
- **(c) Memory.** **No: `resizeWidth` does not make Chromium decode a JPEG at reduced scale.** With the resize, the peak
  rise of the renderer is the same as without it at every size, about 1.07 times the full image's RGBA (51 MB at 12 MP,
  103 MB at 24 MP, 205 MB at 48 MP, 461 MB at 108 MP), and in some runs higher (up to 565 MB at 108 MP). The decoder
  materialises the whole image and scales afterwards. So `THUMB_PIXELS_MAX` cannot rise on this account: the bound is
  what keeps a decode's memory down, and 40 MP costs about 170 MB. Time is not the limit (108 MP decodes in about
  0.4 s); memory is.
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "thumb-figures.ipynb")
print("wrote", HERE / "thumb-figures.ipynb")
