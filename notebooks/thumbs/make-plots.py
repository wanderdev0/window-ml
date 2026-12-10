# make-plots.py — six generated plots (PNG, 1600 x 1000) for the thumbnail measurement: a line chart, a dense scatter,
# a heatmap, bars, a histogram and a contour map, drawn by matplotlib from a fixed seed.
#
# Run with `.venv/bin/python notebooks/thumbs/make-plots.py`. Writes to the gitignored corpus cache,
# tests/e2e/artifacts/thumb-corpus/plots/<name>.png; nothing here is committed but this file.
import pathlib
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

OUT = pathlib.Path(__file__).resolve().parents[2] / "tests" / "e2e" / "artifacts" / "thumb-corpus" / "plots"
OUT.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(20261210)


def save(name, draw):
    """Draw one figure with `draw(ax)` and write it as OUT/<name>.png at 1600 x 1000."""
    fig, ax = plt.subplots(figsize=(8, 5), dpi=200)
    draw(ax)
    fig.tight_layout()
    fig.savefig(OUT / f"{name}.png")
    plt.close(fig)


x = np.linspace(0, 20, 2000)
save("plot-line", lambda ax: [ax.plot(x, np.sin(x * k / 3) * np.exp(-x / (5 + k)), label=f"k={k}") for k in range(1, 6)] and ax.legend())
save("plot-scatter", lambda ax: ax.scatter(rng.normal(size=20000), rng.normal(size=20000), s=2, c=rng.random(20000), cmap="viridis"))
save("plot-heatmap", lambda ax: ax.imshow(rng.random((80, 120)).cumsum(axis=1), aspect="auto", cmap="magma"))
save("plot-bars", lambda ax: ax.bar([f"c{i}" for i in range(24)], rng.integers(5, 100, 24), color="steelblue"))
save("plot-histogram", lambda ax: ax.hist(rng.gamma(2.0, 2.0, 50000), bins=120, color="darkorange"))
gx, gy = np.meshgrid(np.linspace(-3, 3, 400), np.linspace(-3, 3, 400))
save("plot-contour", lambda ax: ax.contourf(gx, gy, np.sin(gx * 2) * np.cos(gy * 3) + gx * gy / 4, levels=30, cmap="coolwarm"))
print(sorted(p.name for p in OUT.iterdir()))
