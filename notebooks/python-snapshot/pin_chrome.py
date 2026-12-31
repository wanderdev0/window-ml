# pin_chrome.py — pin one chrome-harness.mjs item's raw JSON into data/chrome-<item>.json, as make-snapshot.py reads it.
#
# `python pin_chrome.py <item>…` with SNAP_SCRATCH set pins each item now, so a cleared scratch directory cannot lose a
# run; make-snapshot.py calls `pinned(item)`, which reads the committed file. Paths are placeholdered and every layout's
# library list is collapsed into its count and two hashes, as make-snapshot.py's `raw` does for the Node items.

import hashlib
import json
import os
import re
import sys
from pathlib import Path

import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "python-snapshot"
DATA = HERE / "data"
ITEMS = ["reach", "layout", "feasibility", "lockdown", "breaks", "compress", "timing", "restricted", "seeds", "restart"]


def _h(v):
    return hashlib.sha256(json.dumps(v).encode()).hexdigest()[:16]


def _collapse(x):
    """Every `{"libs": [...]}` layout, wherever it sits, becomes its count and two hashes (load order; order with bases)."""
    if isinstance(x, dict):
        libs = x.get("libs")
        if isinstance(libs, list) and libs and isinstance(libs[0], dict) and "memoryBase" in libs[0]:
            x["libs"] = len(libs)
            x["orderHash"] = _h([l["name"] for l in libs])
            x["layoutHash"] = _h([[l["name"], l["memoryBase"], l["tableBase"]] for l in libs])
        for v in x.values():
            _collapse(v)
    elif isinstance(x, list):
        for v in x:
            _collapse(v)
    return x


def raw(item):
    """The raw output of one chrome-harness.mjs item from $SNAP_SCRATCH/raw, with this machine's paths placeholdered."""
    scratch = os.environ["SNAP_SCRATCH"]
    text = (Path(scratch) / "raw" / f"chrome-{item}.json").read_text()
    text = text.replace(str(wmlnb.ROOT.resolve()), "<repo>").replace(scratch, "<scratch>")
    text = re.sub(r"/(Users|private/tmp)/[^\"\s]*?/(snap|ext)/", r"<scratch>/\2/", text)
    text = re.sub(r"/Users/[^/]+/", "~/", text)
    return _collapse(json.loads(text))


def pinned(item):
    """The pinned rows of one item (read from data/ unless NB_REFRESH=1)."""
    return wmlnb.extract(DATA / f"chrome-{item}.json", lambda: raw(item), source={
        "script": "notebooks/python-snapshot/chrome-harness.mjs", "item": item, "raw": f"$SNAP_SCRATCH/raw/chrome-{item}.json"})


if __name__ == "__main__":
    os.environ["NB_REFRESH"] = "1"
    for it in sys.argv[1:]:
        body = pinned(it)
        print(f"pinned data/chrome-{it}.json: {len(body.get('runs', []))} runs")
