"""make-reply-inputs.py — generates the images measure-reply-images.mjs measures beside the corpus: dense text
screenshots, noise PNGs, large PNGs near the source bounds, and animated GIFs.

    .venv/bin/python -I notebooks/thumbs/make-reply-inputs.py

Writes the images to the gitignored corpus cache, tests/e2e/artifacts/thumb-corpus/reply/ (never committed), and their
manifest (dimensions, frames, bytes, hash) to data/reply-inputs.json, which is committed. Everything is drawn here from
a fixed seed or derived from one public-domain corpus photograph (corpus.json).
"""

import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

Image.MAX_IMAGE_PIXELS = None
HERE = Path(__file__).resolve().parent
CACHE = HERE.parents[1] / "tests" / "e2e" / "artifacts" / "thumb-corpus"
OUT = CACHE / "reply"
OUT.mkdir(parents=True, exist_ok=True)
MIB = 1 << 20
SOURCE_MAX, TARGET = 20 * MIB, int(19.5 * MIB)
# 7744 x 5164 is just under the 40,000,000 pixel bound.
W40, H40 = 7744, 5164
rng = np.random.default_rng(20261224)
rows = []


def record(name, kind, frames=1):
    """Add the file OUT/<name> to the manifest, reading its size back from the file itself."""
    path = OUT / name
    data = path.read_bytes()
    with Image.open(path) as im:
        w, h = im.size
        n = getattr(im, "n_frames", 1)
    assert n == frames, (name, n, frames)
    rows.append({"name": name, "kind": kind, "width": w, "height": h, "frames": n, "bytes": len(data),
                 "sha256": hashlib.sha256(data).hexdigest()})
    print(f"{name}: {w}x{h}, {n} frame(s), {len(data) / MIB:.2f} MiB")


def text_image(w, h, size):
    """A screenshot of a code editor: lines of small coloured text filling a white window."""
    im = Image.new("RGB", (w, h), (255, 255, 255))
    g = ImageDraw.Draw(im)
    font = ImageFont.load_default(size=size)
    words = "def return for in if else import value matrix gradient index shape sum x y z 0 1 = + ( ) [ ] : , .".split()
    colours = [(30, 30, 30), (160, 20, 130), (0, 90, 170), (20, 110, 40), (110, 110, 110)]
    y = 4
    while y < h:
        x = 4 + int(rng.integers(0, 4)) * size * 2
        while x < w:
            word = words[int(rng.integers(len(words)))]
            g.text((x, y), word, font=font, fill=colours[int(rng.integers(len(colours)))])
            x += int(g.textlength(word + " ", font=font))
        y += int(size * 1.25)
    return im


for w, h, size in [(1024, 768, 11), (2880, 1800, 22)]:
    name = f"text-{w}x{h}.png"
    text_image(w, h, size).save(OUT / name)
    record(name, "text")

for mode, channels in [("RGB", 3), ("RGBA", 4)]:
    name = f"noise-{mode.lower()}-1024.png"
    Image.fromarray(rng.integers(0, 256, (1024, 1024, channels), dtype=np.uint8), mode).save(OUT / name)
    record(name, "noise")

corpus = json.loads((HERE / "corpus.json").read_text())
photo = Image.open(CACHE / corpus[0]["sha256"] / "img.jpg").convert("RGB")


def png_bytes(im):
    """`im` encoded as PNG."""
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


# A photographic PNG near the 20 MiB bound: scale the photograph until the encoded file is just under TARGET.
aspect = photo.height / photo.width
width = 3000
for _ in range(6):
    data = png_bytes(photo.resize((width, round(width * aspect)), Image.LANCZOS))
    if TARGET * 0.95 <= len(data) <= TARGET:
        break
    width = int(width * (TARGET * 0.975 / len(data)) ** 0.5)
assert len(data) <= SOURCE_MAX
(OUT / "png-photo-20mib.png").write_bytes(data)
record("png-photo-20mib.png", "png-photo")

# A photographic 40 MP PNG under 20 MiB needs less information per pixel than colour carries: grey, with noise added
# to the upscaled photograph until the file is just under TARGET.
grey = np.asarray(photo.convert("L").resize((W40, H40), Image.LANCZOS), dtype=np.float32)
grain = rng.standard_normal(grey.shape, dtype=np.float32)
lo, hi = 0.0, 32.0
for _ in range(8):
    sigma = (lo + hi) / 2
    data = png_bytes(Image.fromarray(np.clip(grey + sigma * grain, 0, 255).astype(np.uint8), "L"))
    if len(data) > TARGET:
        hi = sigma
    else:
        lo, best = sigma, data
    if TARGET * 0.95 <= len(data) <= TARGET:
        break
assert len(best) <= SOURCE_MAX
(OUT / "png-gray-40mp.png").write_bytes(best)
record("png-gray-40mp.png", "png-photo-grey")


def plot_like(w, h, shift=0):
    """A flat, plot-like picture: white ground, grid lines and a few thick coloured curves."""
    im = Image.new("RGB", (w, h), (255, 255, 255))
    g = ImageDraw.Draw(im)
    for k in range(1, 10):
        g.line([(0, h * k // 10), (w, h * k // 10)], fill=(220, 220, 220), width=2)
        g.line([(w * k // 10, 0), (w * k // 10, h)], fill=(220, 220, 220), width=2)
    xs = np.linspace(0, w, 600)
    for i, colour in enumerate([(31, 119, 180), (255, 127, 14), (44, 160, 44), (214, 39, 40)]):
        ys = h / 2 + h / 3 * np.sin(xs / w * (6 + i * 3) + shift / 7 + i)
        g.line(list(zip(xs.tolist(), ys.tolist())), fill=colour, width=max(2, w // 500))
    return im


plot_like(W40, H40).save(OUT / "png-flat-40mp.png")
record("png-flat-40mp.png", "png-flat")


def save_gif(name, frames):
    """Write `frames` as an animated GIF. The two opposite corners differ frame to frame, so each frame is stored at
    the full canvas and not cropped to what changed."""
    for i, f in enumerate(frames):
        f.putpixel((0, 0), (0, 0, 0) if i % 2 else (255, 0, 0))
        f.putpixel((f.width - 1, f.height - 1), (0, 0, 0) if i % 2 else (255, 0, 0))
    frames[0].save(OUT / name, "GIF", save_all=len(frames) > 1, append_images=frames[1:], optimize=False,
                   duration=100, loop=0)
    with Image.open(OUT / name) as im:
        for i in range(len(frames)):
            im.seek(i)
            assert im.tile[0][1] == (0, 0, *im.size), (name, i, im.tile[0][1])
    assert (OUT / name).stat().st_size <= SOURCE_MAX, name


# The same first frame, a growing number of frames after it.
for n in (1, 10, 50, 200):
    name = f"gif-frames-{n:03d}.gif"
    save_gif(name, [plot_like(2000, 1500, i) for i in range(n)])
    record(name, "gif-frames", n)

save_gif("gif-flat-40mp.gif", [plot_like(W40, H40, i) for i in range(5)])
record("gif-flat-40mp.gif", "gif-flat", 5)

# Photographic frames up to about 19.5 MiB: one frame is measured, then as many as fit.
base = photo.resize((1600, round(1600 * aspect)), Image.LANCZOS)
pan = lambda i: Image.fromarray(np.roll(np.asarray(base), i * 37, axis=1).copy())
one = io.BytesIO()
base.save(one, "GIF")
n = max(2, TARGET // len(one.getvalue()))
while n * len(one.getvalue()) > SOURCE_MAX:
    n -= 1
save_gif("gif-photo-20mib.gif", [pan(i) for i in range(n)])
record("gif-photo-20mib.gif", "gif-photo", n)

(HERE / "data" / "reply-inputs.json").write_text(json.dumps(rows, indent=2) + "\n")
