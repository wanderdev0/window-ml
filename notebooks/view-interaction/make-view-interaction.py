"""make-view-interaction.py — builds view-interaction.ipynb: how four local models write a view that pages, sorts or
switches, and what they put inside an Li, when the view language offers none of it yet.

    node scripts/nb.mjs make notebooks/view-interaction/view-interaction.ipynb

The cells are written here; edit this file, not the notebook. The replies are pinned in data/replies.json, read from
the folder generate.mjs wrote (VIEW_PROBE_DIR names it, needed only to extract again).
"""

from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s.strip()))
code = lambda s: cells.append(nbf.v4.new_code_cell(s.strip()))

md("""
# How models write an interactive view, unprompted

The view language (`docs/spec/PROVENANCE_TEMPLATES.md`) draws a static view. Before it gets paging, sorting and tabs,
this asks what models would write if it already had them, so the spelling admitted is one they reach for.

Four local models, three requests (page through a long list, sort a table, switch between two groups), five seeds each:
60 single-turn replies. The prompt is the `compile_view` tool's details as they stood on main on 2026-12-22, which name
no paging, sorting or tab component, and asks for the template "the way you would expect it to work" where the
components cannot do it. `classify.mjs` was committed before the first generation. It gives a reply one form:

- `state`: a hook such as `useState`;
- `html`: a native control or an event handler;
- `prop`: an attribute or a component that asks the renderer for the behaviour (`sortable`, `<Tabs>`);
- `none`: a plain static view.
""")

code("""
import json, os, re, subprocess
from pathlib import Path
import pandas as pd
import wmlnb

HERE = wmlnb.ROOT / "notebooks" / "view-interaction"
DATA = HERE / "data" / "replies.json"
pd.set_option("display.width", 200); pd.set_option("display.max_colwidth", 120)

def read():
    folder = Path(os.environ["VIEW_PROBE_DIR"])
    out = subprocess.run(["node", str(HERE / "classify.mjs"), str(folder)], capture_output=True, text=True, check=True).stdout
    forms = {tuple(l.split("\\t")[:3]): l.split("\\t")[3:] for l in out.split("\\n\\n")[0].splitlines()}
    rows = []
    for f in sorted(folder.glob("*.json")):
        r = json.loads(f.read_text())
        form, used = forms[(r["model"], r["task"], str(r["n"]))]
        rows.append({k: r[k] for k in ("model", "task", "n", "options", "done", "tokens", "content")} | {"form": form, "used": used.split()})
    return rows

rows = pd.DataFrame(wmlnb.extract(DATA, read, source={"generator": "generate.mjs", "classifier": "classify.mjs"}))
print(pd.DataFrame(wmlnb.provenance(DATA)).T.to_string(header=False))
print(subprocess.run(["node", str(HERE / "classify.mjs"), "--check"], capture_output=True, text=True).stdout)
print(rows.groupby(["model", "done"]).size().to_string())
""")

md("## Which form each request gets")
code("""
print(rows.groupby(["task", "form"]).size().unstack(fill_value=0).to_string())
print()
print(rows.groupby(["task", "model", "form"]).size().unstack(fill_value=0).to_string())
""")

md("## Which spellings, by request and model (replies that use each)")
code("""
u = rows.explode("used").dropna(subset=["used"])
for task, g in u.groupby("task"):
    t = g.groupby(["used", "model"]).size().unstack(fill_value=0)
    print(task); print(t.assign(all=t.sum(axis=1)).sort_values("all", ascending=False).head(12).to_string()); print()
""")

md("""
## What an Li opens with

A reply counts once per component that directly follows an `<Li>` tag. A component further along in the same Li is not
seen, so these are lower bounds.
""")
code("""
first = rows.assign(li=rows.content.map(lambda c: sorted(set(re.findall(r"<Li\\b[^>]*>\\s*<([A-Z]\\w*)", c))))).explode("li").dropna(subset=["li"])
t = first.groupby(["li", "model"]).size().unstack(fill_value=0)
print(t.assign(all=t.sum(axis=1)).sort_values("all", ascending=False).to_string())
""")

md("""
## Reading

- **Switching** has one main spelling: `<Tabs>` holding `<Tab>`, in every model. One reply used `useState`.
- **Sorting** is asked for by an attribute, `sortable`, in all four models. The rest wrote a plain table or rows.
- **Paging** splits by model. qwen3.8 always writes `pageSize` on the `List`; qwen4 always asks for pages, in mixed
  spellings; gemma4, and dsv4 in all but one reply, write the whole list.
- **An Li holds blocks.** Models open one with `<Text>` or `<Row>`, as an HTML `li` allows.

Decided from this: an Li admits `Text`, `Row` and `Stack` beside its text and links (slice 3), and the first
interactive step takes these spellings rather than inventing its own. Declared attributes are enough for it: nearly no
reply wrote state or a handler.

What it does not show: five seeds per cell say which spelling is common, not its rate; the prompt invited the models to
imagine components; and no reply was compiled or drawn.
""")

nb = nbf.v4.new_notebook()
nb["cells"] = cells
nb["metadata"]["kernelspec"] = {"name": "python3", "display_name": "Python 3", "language": "python"}
nbf.write(nb, HERE / "view-interaction.ipynb")
print("wrote", HERE / "view-interaction.ipynb")
