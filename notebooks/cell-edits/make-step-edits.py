"""make-step-edits.py — builds step-edits.ipynb: what a python_exec step's stored `edits` costs (bytes, time) and whether
the step's bounds (128 KiB of rows, 2000 rows, 10 files with rows) cut an ordinary cell (FILE_ATTACHMENTS.md, "A cell's
edits as diffs").

    .venv/bin/python notebooks/cell-edits/make-step-edits.py && node scripts/nb.mjs run notebooks/cell-edits/step-edits.ipynb
    (or: node scripts/nb.mjs make notebooks/cell-edits/step-edits.ipynb)

The cells are written here; edit this file, not the notebook. Every number is read from data/step-edits/step-edits.json,
written by `measure-step-edits.mts` (`node --import tsx
notebooks/cell-edits/measure-step-edits.mts`); the first cell prints its hash. Nothing is typed in.
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# What a step's stored `edits` costs, and whether its bounds cut an ordinary cell

`stepEdits(edits)` (`src/session/step-edits.ts`) is the cut a python_exec step's `edits` field takes once, when the step
is stored. Bounds: the rows of all files together may take 128 KiB (UTF-8 of `JSON.stringify(rows)`), 2000 rows, and at
most 10 files keep rows; a file that would cross one shows its sizes only (`stat: "long"`, or `"many"` past the tenth
file). Upstream, a file whose differing middle is over `DIFF_MAX_LINES` (400) lines on either side already arrives as
`stat: "lines"` with no rows. This notebook measures two things only: **bytes** of `JSON.stringify(stepEdits(...))` and
**time** of `stepEdits`, for ordinary and worst cases. No model, network or box.

`measure-step-edits.mts` builds each case's rows with the real `diffLines` and `collapse` from `src/diff.ts`, fed real
text, following the recipe of `cellEdits`' private `diffRows` (strip the common prefix and suffix lines, diff the middle,
put the stripped lines back as `same` rows, then collapse), so the rows are what the product makes. It times 50 calls
of `stepEdits` per case after 5 warm-ups and replays the store's own arithmetic to name the bound that cut each file.
Ordinary cases: a 200-line Python script with 1, 5 and 20 changed lines; three such files; a new 300-line CSV; a 50-line
edit in a 2000-line file. Worst cases: 10 files of 400 all-differing lines at 80, 400 and 1000 characters, ASCII and with
the 3-byte character `€`.
""")

code("""
import json
import pandas as pd
import wmlnb

DATA = wmlnb.ROOT / "notebooks" / "cell-edits" / "data" / "step-edits"
D = json.loads((DATA / "step-edits.json").read_text())
pd.set_option("display.width", 220); pd.set_option("display.max_colwidth", 80)
print(pd.DataFrame([{"file": "data/step-edits/step-edits.json", "sha256": wmlnb.sha256_file(DATA / "step-edits.json")[:16]}]).to_string(index=False))
print("machine:", D["cpu"], f"({D['cpus']} cores, {D['ramGiB']} GiB RAM),", D["platform"])
print("node:", D["node"], "; measured at", D["at"], "; load average at end", D["loadAvg"])
b = D["bounds"]
print(f"bounds: {b['bytes']} bytes ({b['bytes'] // 1024} KiB), {b['rows']} rows, {b['rowFiles']} files with rows, {b['entries']} entries; DIFF_MAX_LINES {b['diffMaxLines']}")
print("repeats per case:", D["repeats"], "(after 5 warm-ups); timings are of stepEdits alone, on a machine that may have been shared")
""")

md("""
## 1. Ordinary cases

`rows in` is what the close hands over (all files); `JSON bytes` is `JSON.stringify(stepEdits(...))`, the whole stored
field; `cut` lists the bound that cut a file, empty when none did.
""")

code("""
def table(group):
    rows = []
    for c in D["cases"]:
        if c["group"] != group: continue
        rows.append({"case": c["id"], "what": c["what"], "files": c["files"], "rows in": c["rowsIn"], "row bytes in": c["rowBytesIn"],
            "files w/ rows kept": c["filesWithRows"], "rows kept": c["rowsKept"], "JSON bytes": c["jsonBytes"],
            "median ms": c["medianMs"], "p90 ms": c["p90Ms"], "files cut": c["cutFiles"], "cut by": ",".join(c["cutBy"]) or "-"})
    return pd.DataFrame(rows)
ordinary = table("ordinary")
print(ordinary.drop(columns=["what"]).to_string(index=False))
print()
print(ordinary[["case", "what"]].to_string(index=False))
lim = D["bounds"]["bytes"]
print()
print("largest ordinary row payload in:", int(ordinary["row bytes in"].max()), "bytes =", round(100 * ordinary["row bytes in"].max() / lim, 1), "% of", lim)
print("ordinary cases cut by any bound:", ordinary.loc[ordinary["files cut"] > 0, "case"].tolist() or "none")
""")

md("""
## 2. Worst cases

Ten files, each 400 lines all differing (the most rows one file can give under `DIFF_MAX_LINES`: 400 `del` and 400
`add`, 800 rows), at line widths 80, 400 and 1000 characters, then the same with the 3-byte `€`. A file keeps its rows
only if the running totals stay inside both bounds; `cut by` names the bound each cut file crossed (`bytes`, `rows`, or
`bytes+rows` when both were crossed).
""")

code("""
worst = table("worst")
print(worst.drop(columns=["what"]).to_string(index=False))
print()
print(pd.DataFrame([{"case": c["id"], "row bytes in, one file": c["rowBytesInPerFile"], "rows in, one file": c["rowsInPerFile"],
    "one file alone fits 128 KiB": c["rowBytesInPerFile"] <= D["bounds"]["bytes"]} for c in D["cases"] if c["group"] == "worst"]).to_string(index=False))
""")

md("""
## 3. Time

`stepEdits` encodes `JSON.stringify(rows)` of each file with rows, once, to measure it, so its cost follows the bytes
of rows it is handed (including files it then cuts), not the bytes it keeps.
""")

code("""
t = pd.DataFrame([{"case": c["id"], "row bytes in": c["rowBytesIn"], "median ms": c["medianMs"], "p90 ms": c["p90Ms"], "max ms": c["maxMs"],
    "ns per row byte (median)": round(c["medianMs"] * 1e6 / c["rowBytesIn"], 2)} for c in D["cases"]])
print(t.to_string(index=False))
print()
print("slowest median:", t.loc[t["median ms"].idxmax(), "case"], t["median ms"].max(), "ms; slowest ordinary median:", ordinary["median ms"].max(), "ms")
""")

code("""
ord_cut = ordinary[ordinary["files cut"] > 0]
w_ok = [c["id"] for c in D["cases"] if c["group"] == "worst" and c["cutFiles"] == 0]
print("RESULT")
print("- 128 KiB cuts an ordinary case:", "YES: " + ", ".join(ord_cut["case"]) if len(ord_cut) else "no (none of the six ordinary cases is cut by any bound)")
print(f"- ordinary stored field: {int(ordinary['JSON bytes'].min())} to {int(ordinary['JSON bytes'].max())} bytes; stepEdits median at most {ordinary['median ms'].max()} ms")
print("- worst cases left uncut:", w_ok or "none; every worst case is cut, by", sorted({x for c in D["cases"] if c["group"] == "worst" for x in c["cutBy"]}))
print(f"- worst-case stepEdits: median {worst['median ms'].min()} to {worst['median ms'].max()} ms; stored field {int(worst['JSON bytes'].min())} to {int(worst['JSON bytes'].max())} bytes")
""")

md("""
## What this says

The last code cell prints the verdicts from the data. Read together with the tables: an ordinary cell's stored `edits`
is a few KB to about 19 KB (the whole-file CSV is the largest) and costs `stepEdits` tens of microseconds, so the 128 KiB
bound, the 2000-row bound and the 10-file bound do not touch any of the six ordinary cases; **no ordinary case is
cut**. A cell is cut only in the constructed worst case of many files of several hundred all-differing lines. There the
byte bound is the one that binds, in every case: at 80 ASCII chars one file (91 KB) fits and the second would cross 128
KiB; from 400 chars up a single file's rows already exceed 128 KiB, so every file shows sizes only and the stored field
is under 1 KB. The row bound (2000) and the file bound (10) are never the cutting one in these cases: 800 rows a file
reaches 2000 only at the third file, by which point the byte bound has already cut. `stepEdits` time grows with the bytes
of rows it is handed, because it serialises each file's rows to count them before deciding; the worst case costs a few
to about 12 ms, once per stored step.
""")

nb = nbf.v4.new_notebook(cells=cells)
nb.metadata["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
nbf.write(nb, HERE / "step-edits.ipynb")
