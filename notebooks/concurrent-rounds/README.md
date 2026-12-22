# concurrent-rounds

Measurements behind running the calls of one model round concurrently (`docs/spec/ASYNC_CALLS.md`).

- [rounds.ipynb](rounds.ipynb): from the local bench and dev runs, how much of the time spent in tools would overlap
  if the calls of one round ran together? The upper bound, the saving under a tab / kernel / none resource rule, and
  the same with gated calls judged at their turn, per model, and the commonest pairs. Inputs are pinned in
  `data/rounds/calls.json`.
