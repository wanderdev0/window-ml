# Cell-edits notebooks

Measurements for `docs/spec/FILE_ATTACHMENTS.md`, "A cell's edits as diffs". Each notebook has a generator beside it
(`make-<name>.py`, the file to edit); its inputs are the committed files in `data/`, written by the script below.

- [step-edits.ipynb](step-edits.ipynb): what a python_exec step's stored `edits` field costs (JSON bytes, `stepEdits`
  time) for ordinary cells and constructed worst cases, with rows from the real `diffLines` and `collapse`, and whether
  the step's bounds (128 KiB, 2000 rows, 10 files with rows) cut an ordinary cell. Generator: `make-step-edits.py`.

The script:

- `measure-step-edits.mts`: run `node --import tsx notebooks/cell-edits/measure-step-edits.mts`; writes
  `data/step-edits/step-edits.json`.
