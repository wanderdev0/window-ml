# View compile

Whether local models compile a view (`ml.view.compile`) and show it in their answer, build against build. The language:
[PROVENANCE_TEMPLATES.md](../../docs/spec/PROVENANCE_TEMPLATES.md).

- [compile-fixes.ipynb](compile-fixes.ipynb): two tasks, four local models, three repeats, on two local builds: the answers
  that showed their views, the failed attempts before the first one, and what those said. Result: the second round of
  fixes is not shown to help; most new misses are in how the view is embedded. Generator: `make-compile-fixes.py`.
  Input: `data/compile-fixes/runs.json`.
- `score.mjs`: scores one build's saved runs with that build's own drawing code; usage in its header.
