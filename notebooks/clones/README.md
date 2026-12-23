# Duplication notebooks

How much duplicated code `src/` carries and which duplicates are worth merging. Each notebook has a generator beside
it (`make-<name>.py`, the file to edit) and its pinned inputs under `data/<name>/`. The tools and their method: the
`find-clones` skill.

- [duplication.ipynb](duplication.ipynb): copies (`scripts/find-clones.mjs`), against jscpd on the same tree; the
  embedding pass over every function (`scripts/semantic-clones/`, `qwen3-embedding:8b`), its tiers by syntactic
  similarity, what its filters drop and how many candidate pairs have a direct test; the judge's verdicts
  (`qwen3.6:35b`) with the tests attached; and the findings that were confirmed against the code with differential
  and characterization tests. Generator: `make-duplication.py`.
