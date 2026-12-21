# CI wall-time notebooks

Each notebook has a generator beside it (`make-<name>.py`, the file to edit) and its pinned inputs under
`data/<name>/`.

- [wall-time.ipynb](wall-time.ipynb): where a `tests` run's wall time goes on GitHub's hosted runners (queue wait, job
  durations, the dependency critical path), the e2e sharding, unit-shard and hub-file tables behind #2620, and the
  main runs before and after that merge. Generator: `make-wall-time.py`.
