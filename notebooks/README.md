# Notebooks

Analyses worth keeping that span several files and are not a feature of a tool: one folder per topic, each with a
README naming every notebook. How they are made, run and checked: [docs/dev/notebooks.md](../docs/dev/notebooks.md).

- [bench/](bench/README.md): bench sweeps (prompt variants, models, regressions).
- [ui/](ui/README.md): the panel's drawing decisions (what typing out a live call costs, and its pacing).
- [readonly/](readonly/README.md): the read-only dialect's halting constants (what a regex search costs against its bound).
- [pdf/](pdf/README.md): the PDF page classifier's cut-offs, read against vision models' labels of real pages.
- [python-dialect/](python-dialect/README.md): what the read-only Python dialect must admit, counted on real `python_exec` cells.
- [js-packages/](js-packages/README.md): which of the top npm packages load in a browser Worker with no Node built-ins, installed, bundled and run, and whether a static scan of the dependency closure predicts it.
- [python-packages/](python-packages/README.md): which PyPI packages `python_exec` could install on demand, judged by wheel tags and checked by installing them, and whether a source scan finds the platform limits tags cannot.
- [pyodide-mount/](pyodide-mount/README.md): what route A of #1780 (a synchronous host-backed filesystem in the Pyodide worker) costs: Stop latency, per-operation and per-hop cost, `os.walk`, `import`, large files.
- [python-snapshot/](python-snapshot/README.md): whether a Pyodide kernel's state can be saved as a memory image between cells and restored in a fresh process: the built-in snapshot API against a direct route prototyped in the driver, sizes, deltas, times, what breaks and what an image is bound to.
- [session-store/](session-store/README.md): the bounds a Chrome extension actually has for a session's history: how much an MV3 service worker holds before it dies, the quota with and without `unlimitedStorage`, the largest IndexedDB put, the runtime message limit.
- [secrets/](secrets/README.md): ruling 32's hash-only matcher, measured before its widths are fixed: the forms a secret gives, the false candidates on four kinds of text, the filter pass against the plaintext scrub, the slow confirm's cost, and one filter hit against the pass's spread.
- [tables/](tables/README.md): the stored-table decode cache: what decoding a 64 MB stored CSV costs the service worker, and how much of it to keep.
- [cell-labels/](cell-labels/README.md): the offline cell classifier (what each `exec`/`python_exec` cell is for, from its syntax), its fixtures, and its first use on the corpus baseline.
- [clones/](clones/README.md): duplicated code in `src/`: copies, edited copies and the same idea written twice, found by tokens and by embeddings, and which were confirmed.
- [shell/](shell/README.md): which shell programs past sessions ran, ranked for `ml.sh` program manifests (program names and counts only).
- [move-run/](move-run/README.md): moving a run off its tab: whether a page crash ends the turn, by the text of the crash error (D5, designed, not yet run).
- [thumbs/](thumbs/README.md): the file thumbnail spec's unchecked figures: WebP bytes at 160 px, decode time of a 20 MiB JPEG, and whether `createImageBitmap` with `resizeWidth` decodes at reduced scale.
- [cell-edits/](cell-edits/README.md): what a python_exec step's stored `edits` costs (bytes, time) and whether its bounds cut an ordinary cell.
- [view-interaction/](view-interaction/README.md): how models write a view that pages, sorts or switches before the view language has any of it, and what they put inside a list item.
- [view-compile/](view-compile/README.md): whether local models compile a view and show it in their answer, before and after a round of compile fixes, and what the failed attempts said.
- `pyproject.toml`, `uv.lock`: the one environment (`node scripts/nb.mjs setup`).
- `src/wmlnb/`: what every notebook shares (`extract`, `open_ro`, `provenance`, `find_sweep`, `store`).
