# View interaction

What models write when asked for a view that pages, sorts or switches, before the view language
([PROVENANCE_TEMPLATES.md](../../docs/spec/PROVENANCE_TEMPLATES.md)) has any of it.

- [view-interaction.ipynb](view-interaction.ipynb): four local models, three requests, five seeds: which form each reply
  takes (state, HTML, a declared attribute, none), which spellings, and what an `Li` opens with. Generator:
  `make-view-interaction.py`. Input: `data/replies.json`.

The scripts, each with its usage in its header:

1. `generate.mjs`: asks a model and saves each reply. It sends `compile_view`'s details as the checkout has them, so a
   later run sends a later text.
2. `classify.mjs`: gives each reply its form; `--check` runs it on fixed examples.
