# Thumbnail notebooks

Each notebook has a generator beside it (`make-<name>.py`, the file to edit). Its inputs are the committed files in
`data/`, written by the scripts below; the images themselves stay in the gitignored corpus cache,
`tests/e2e/artifacts/thumb-corpus/`.

- [thumb-figures.ipynb](thumb-figures.ipynb): the three figures `docs/spec/FILE_THUMBNAILS.md` marked "(unchecked)",
  measured in the built extension's offscreen document: the bytes of a 160 px WebP of real photos and plots, the
  decode and encode time of a 20 MiB and a 40 MP JPEG, and whether `createImageBitmap` with `resizeWidth` decodes a
  JPEG at reduced scale. Generator: `make-thumb-figures.py`.

The scripts, in the order they run (each says how in its header):

1. `fetch-corpus.mjs`: downloads the 14 public-domain photographs named in `corpus.json`, each checked against its
   hashes.
2. `make-plots.py`: draws the 6 plots.
3. `measure-thumbs.mjs`: generates the large JPEGs and measures in the built extension (`node build.mjs` first),
   writing `data/*.jsonl` and `data/env.json`.
