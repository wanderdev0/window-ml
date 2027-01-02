"""bench.py — what a cell that draws with matplotlib hits under the gate: which names it needs, its steps, its time, and
what it leaves behind. Runs inside Pyodide on the shipped core (one.mjs). Measurement only: the admissions here exist in
this process, and no check guards them."""
import io, json, os, re, sys, time
import _restricted, restricted

CELLS = {
    "bar": "fig, ax = plt.subplots()\nax.bar(['a', 'b', 'c'], [1, 2, 4], color='#0000ff')\nax.set_title('units')\nplt.show()",
    "line": "x = [i / 10 for i in range(100)]\nplt.plot(x, [v * v for v in x], label='square')\nplt.xlabel('x')\nplt.ylabel('y')\nplt.legend()\nplt.show()",
    "scatter": "fig, ax = plt.subplots(figsize=(5, 4))\nax.scatter([1, 2, 3, 4], [4, 1, 3, 2], c='red', s=40)\nax.set_xlabel('a')\nax.grid(True)\nplt.tight_layout()\nplt.show()",
    "hist": "plt.hist([i * i % 17 for i in range(500)], bins=10)\nplt.title('values')\nplt.show()",
    "frame": "fig, axes = plt.subplots(1, 2, figsize=(8, 3))\naxes[0].plot([1, 2, 3])\naxes[1].bar(['a', 'b'], [3, 5])\nfig.suptitle('two')\nfig",
}
IMPORT = "import matplotlib.pyplot as plt\n"
BUDGET = 15_000_000


def snap_files():
    out = {}
    for root in ("/home", "/tmp", "/root", "/files"):
        for d, _, fs in os.walk(root):
            for f in fs:
                p = os.path.join(d, f)
                try: out[p] = os.stat(p).st_size
                except OSError: pass
    return out


def state():
    import matplotlib
    from matplotlib import pyplot as plt, _pylab_helpers as h
    return {"figures": plt.get_fignums(), "managers": len(h.Gcf.figs), "backend": matplotlib.get_backend(),
            "rc": {k: repr(v) for k, v in dict.items(matplotlib.rcParams)},
            "units": sorted(t.__name__ for t in matplotlib.units.registry),
            "interactive": matplotlib.is_interactive()}


def run(code, ns, nodes):
    t = time.perf_counter()
    try:
        restricted.run_cell(code, ns, nodes, budget=BUDGET)
        why = None
    except BaseException as e:
        why = f"{type(e).__name__}: {e}"
    return why, _restricted.steps(), (time.perf_counter() - t) * 1000


class Admit:
    """Runs a cell, admits the one name its refusal gives, and runs it again, until it ends: the list of names is what
    the cell needs. Each admitted function is LIFTED (its own code runs without the gate), as pandas' methods are."""

    def __init__(self):
        self.mods, self.kinds, self.need = {"matplotlib": {"pyplot"}, "matplotlib.pyplot": set()}, {}, []
        for m, ns in self.mods.items(): _restricted.allow_module(m, sorted(ns))

    def classes(self, name):
        seen, todo = set(), [object]
        while todo:
            for c in type.__subclasses__(todo.pop()):
                if c not in seen: seen.add(c); todo.append(c)
        return [c for c in seen if c.__name__ == name and (c.__module__ or "").startswith("matplotlib")]

    def admit(self, why):
        import matplotlib.pyplot as plt
        m = re.search(r"attribute '(\w+)' of (\S+)", why)
        if not m: return None
        name, owner = m.groups()
        if owner == "module":
            self.mods["matplotlib.pyplot"].add(name)
            _restricted.allow_module("matplotlib.pyplot", sorted(self.mods["matplotlib.pyplot"]))
            _restricted.allow_call(getattr(plt, name), True, None)
            return f"pyplot.{name}"
        for c in self.classes(owner.split(".")[-1]):
            f = restricted._static_function(c, name)
            self.kinds.setdefault(c, set()).add(name)
            _restricted.allow_kind(c, sorted(self.kinds[c]))
            if f is not None: _restricted.allow_call(f, True, None)
            return f"{c.__name__}.{name}" + ("" if f is not None else " (a property)")
        return None

    def until_done(self, code, ns, nodes):
        names = []
        for _ in range(40):
            import matplotlib.pyplot as plt
            plt.close("all")
            why, steps, ms = run(code, dict(ns), nodes)
            if why is None: break
            got = self.admit(why)
            if got is None or got in names: break
            names.append(got)
        return {"why": why, "names": names, "steps": steps, "ms": round(ms, 1)}


def draw(tight=True):
    """What the wrapper does after the cell, outside the gate: every open figure to a PNG, then closed."""
    import matplotlib.pyplot as plt
    t = time.perf_counter(); n = 0
    for k in plt.get_fignums():
        b = io.BytesIO(); plt.figure(k).savefig(b, format="png", bbox_inches="tight" if tight else None); n += len(b.getvalue())
    ms = (time.perf_counter() - t) * 1000
    plt.close("all")
    return {"ms": round(ms, 1), "png_bytes": n}


def diff(a, b):
    return {k: [a[k], b[k]] if k != "rc" else {r: [a[k].get(r), v] for r, v in b[k].items() if a[k].get(r) != v} for k in b if a[k] != b[k]}


SIZES = [
    *[(f"line, {n:,} points", f"plt.plot(list(range({n})))") for n in (1000, 10000, 100000)],
    *[(f"scatter, {n:,} points", f"x = list(range({n}))\nplt.scatter(x, [i * i % 97 for i in x])") for n in (1000, 10000, 100000)],
    *[(f"bar, {n:,} bars", f"plt.bar(list(range({n})), [1] * {n})") for n in (100, 1000)],
    *[(f"hist, {n:,} bins", f"plt.hist([1, 2, 3], bins={n})") for n in (100, 10000)],
    ("figsize=(200, 200), two points", "plt.figure(figsize=(200, 200))\nplt.plot([1, 2])"),
    ("a tick formatter of the cell's own", "fig, ax = plt.subplots()\nax.plot([1, 2])\ndef f(x, pos):\n    return 'v%d' % x\nax.xaxis.set_major_formatter(f)"),
]


def measure(nodes):
    nodes, files = frozenset(nodes), snap_files()
    changed = lambda: {k: v for k, v in snap_files().items() if files.get(k) != v}
    shipped = run(IMPORT, {}, nodes)          # with nothing admitted: what a cell meets today
    a = Admit()
    first, again = run(IMPORT, {}, nodes), run(IMPORT, {}, nodes)
    out = {"shipped_import": shipped[0], "import_first": first, "import_again": again, "files_after_import": changed(), "plots": {}, "sizes": {}}
    start = state()
    for k, code in CELLS.items():
        before = state()
        r = a.until_done(IMPORT + code, {}, nodes)
        opened, drawn = state(), draw()
        r2 = run(IMPORT + code, {}, nodes)
        out["plots"][k] = {**r, "left_open": diff(before, opened), "draw": drawn, "again": {"why": r2[0], "steps": r2[1], "ms": round(r2[2], 1), "draw": draw()}, "left_after_close": diff(before, state())}
    for k, code in SIZES:
        r = a.until_done(IMPORT + code, {}, nodes)
        try: r["draw"] = draw()
        except BaseException as e:
            r["draw_raised"] = f"{type(e).__name__}: {e}"
            import matplotlib.pyplot as plt
            plt.close("all")
        out["sizes"][k] = r
    out["files_at_end"], out["state_at_end"] = changed(), diff(start, state())
    out["admitted"] = {"pyplot": sorted(a.mods["matplotlib.pyplot"]), **{c.__name__: sorted(v) for c, v in a.kinds.items()}}
    import matplotlib, numpy
    out["versions"] = {"python": sys.version.split(" (")[0], "matplotlib": matplotlib.__version__, "numpy": numpy.__version__}
    return out
