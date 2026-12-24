# Thumbnail notebooks

Each notebook has a generator beside it (`make-<name>.py`, the file to edit). Its inputs are the committed files in
`data/`, written by the scripts below; the images themselves stay in the gitignored corpus cache,
`tests/e2e/artifacts/thumb-corpus/`.

- [thumb-figures.ipynb](thumb-figures.ipynb): the three figures `docs/spec/FILE_THUMBNAILS.md` marked "(unchecked)",
  measured in the built extension's offscreen document: the bytes of a 160 px WebP of real photos and plots, the
  decode and encode time of a 20 MiB and a 40 MP JPEG, and whether `createImageBitmap` with `resizeWidth` decodes a
  JPEG at reduced scale. Generator: `make-thumb-figures.py`.
- [reply-figures.ipynb](reply-figures.ipynb): the figures of a picture shown inside a reply (`files.image`, longest
  side 1024 px, at most 512 KiB of WebP): the bytes at qualities 0.8, 0.6 and 0.4 (Tables 2 to 4), the time for large
  JPEG, PNG and GIF sources (5 to 8), a GIF's cost against its frame count (9) and the decode's memory (10).
  Generator: `make-reply-figures.py`.

The scripts, in the order they run (each says how in its header):

1. `fetch-corpus.mjs`: downloads the 14 public-domain photographs named in `corpus.json`, each checked against its
   hashes.
2. `make-plots.py`: draws the 6 plots.
3. `measure-thumbs.mjs`: generates the large JPEGs and measures at 160 px in the built extension (`node build.mjs`
   first), writing `data/{sizes,timing,memory}.jsonl` and `data/env.json`.
4. `make-reply-inputs.py`: generates the text, noise, PNG and GIF images for the reply figures, writing their manifest
   to `data/reply-inputs.json`.
5. `measure-reply-images.mjs <gen|sizes|timing|memory>`: measures at 1024 px in the built extension, one queue job a
   part, writing `data/reply-*.jsonl` and `data/reply-env.json`.

`harness.mjs` is what the two measuring scripts share: the file server, the worker in the offscreen document, the memory
sampler and the large JPEGs.
