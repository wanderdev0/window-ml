// Single source of truth for the python_exec sandbox's third-party packages. Adding one
// entry here updates ALL of: the offscreen loadPackage() call, the prelude's imports, the
// tool description's "in scope" list, AND the offline wheel fetch (scripts/fetch-pyodide-
// wheels.mjs greps the `load:` values) — so a new package is one edit, not several that
// drift. (Pure constants, no imports, so it bundles into both offscreen.js and injected.js
// without pulling anything else in.) `load` is the Pyodide package name; `prelude` is the
// import line executed before user code (empty = load-only, imported lazily elsewhere);
// `label` is what the model sees in the tool description (empty = hidden, e.g. a parser dep).
// `lazy` = the wheel is FETCHED (so it works offline) but not loaded at sandbox start and never offered to
// the model: tooling the bench loads on first use, so a `python_exec` pays nothing for it.
// `prepare` = Python run ONCE when the sandbox starts, after the packages load and UNHARDENED, before any script
// (or the prelude) imports anything — for a package that cannot be imported cold inside a hardened run.
export interface PyPackage { load: string; prelude: string; label: string; lazy?: boolean; prepare?: string; }

/** pyarrow's one-time preparation (see its entry). `import pyarrow` imports `unix_timezones`, which does `import js`
 *  to read the browser's timezone — and a `readonly` run has no `js`, while the prelude's `import pandas` imports
 *  pyarrow. So it is imported here first, where `js` exists; every later import hits the module cache. The `js` it
 *  bound is then DELETED from that module, or `unix_timezones.js` would hand a hardened script the JavaScript
 *  global scope hardening removed (`tests/python.test.mjs` has the escape test). */
const PYARROW_PREPARE = `import pyarrow
import unix_timezones as _ml_utz
_ml_utz.__dict__.pop('js', None)
del _ml_utz`;

/** matplotlib's one-time preparation: the headless Agg backend, chosen before anything imports pyplot (a sandbox has
 *  no window to show a figure in), and `plt.show()` made quiet, since a script written for a notebook calls it and Agg
 *  would answer with a warning that it cannot show. The figure is drawn from what is left open (python-runtime.ts). */
const MATPLOTLIB_PREPARE = `import os as _ml_os, warnings as _ml_w
_ml_os.environ['MPLBACKEND'] = 'Agg'
_ml_w.filterwarnings('ignore', message='.*non-interactive.*cannot be shown')
del _ml_os, _ml_w`;

export const PY_PACKAGES: PyPackage[] = [
    { load: "numpy", prelude: "import numpy as np", label: "numpy (np)" },
    { load: "pillow", prelude: "from PIL import Image", label: "PIL (Image)" },
    { load: "pandas", prelude: "import pandas as pd", label: "pandas (pd)" },
    // scipy: loaded + advertised, but NOT pre-imported (heavy — the model does
    // `from scipy import ndimage` etc. only when it needs it, e.g. connected-components /
    // blob detection over a screenshot, so a quick coord/table run pays nothing).
    { load: "scipy", prelude: "", label: "scipy (import scipy)" },
    // sympy: loaded + advertised, NOT pre-imported (heavy import). The natural source for a `| latex`
    // citation — `import sympy; sympy.latex(expr)` turns a symbolic result (a solved equation, an exact
    // root, a simplified expression) into a LaTeX string you embed with `![…](@tool:…:out | latex)`.
    { load: "sympy", prelude: "", label: "sympy (symbolic math; `import sympy; sympy.latex(expr)` → a `| latex` string)" },
    // Load-only + hidden: pandas.read_html needs a parser for the `table` DOM→df HTML
    // fallback. bs4 + html5lib are pure-Python (light) vs lxml's heavy WASM C-extension.
    { load: "beautifulsoup4", prelude: "", label: "" },
    { load: "html5lib", prelude: "", label: "" },
    // Load-only + hidden: the zone data `zoneinfo` (and so pandas' `tz="US/Pacific"`) reads. The sandbox has no system
    // zone files, pandas does not name it as a dependency, and nothing can fetch it later.
    { load: "tzdata", prelude: "", label: "" },
    // The bench EDITOR's completion (static analysis of the script being typed, plus a live namespace once
    // one persists). Lazy: loaded the first time someone asks for a completion, never at start-up, and
    // hidden from the model — it is not something a script is meant to import. Pulls in parso via the lock.
    { load: "jedi", prelude: "", label: "", lazy: true },
    // pyarrow: Parquet, Feather and Arrow IPC for pandas, and the columnar format pointer values are stored in
    // (docs/spec/POINTER_VALUES.md). Loaded at START, not on first use, although it is 10 MB and ~1.5 s of cold
    // start: pandas decides whether pyarrow exists when pandas is IMPORTED, and caches it in a dozen modules and
    // in which of its own modules it imported, so pyarrow arriving after the prelude's `import pandas` left pandas
    // half-switched (`to_parquet` failing in `unregister_extension_type`, then `NameError: pa`). The pre-warm
    // absorbs most cold starts. Not pre-imported by the prelude beyond what pandas does itself.
    { load: "pyarrow", prelude: "", label: "pyarrow (pd.read_parquet / to_parquet / read_feather; Arrow IPC via pyarrow.ipc)", prepare: PYARROW_PREPARE },
    // matplotlib: loaded at START, NOT pre-imported. Loading the wheels is ~0.3 s; `import matplotlib.pyplot` is ~2.4 s
    // (it builds its font list), paid only by a script that plots. Loaded at start rather than on import because a
    // readonly worker has no `fetch` after its lockdown, and Pyodide's loader needs it. A figure left open, or a
    // returned Figure, comes back as an image (python-runtime.ts, the epilogue).
    { load: "matplotlib", prelude: "", label: "matplotlib (`import matplotlib.pyplot as plt`)", prepare: MATPLOTLIB_PREPARE },
];

/** Loaded when the sandbox STARTS. Lazy tooling is excluded: see `PY_LAZY_LOADS`. */
export const PY_PACKAGE_LOADS: string[] = PY_PACKAGES.filter(p => !p.lazy).map(p => p.load);
/**
 * The options the sandbox passes to `loadPyodide`: wheels come from `indexURL` and nowhere else.
 *
 * Under Node (the tests), Pyodide retries a wheel it cannot read locally from `packageBaseUrl`, which defaults to
 * the jsdelivr CDN; once that fetch hung a suite for 40 minutes. Pinned to `indexURL`, the retry reads the same
 * missing file and the package fails at once. In the extension the value is Pyodide's own default.
 *
 * The hash seed is passed here because CPython reads it once, as it starts; {@link pinEnvironment} then takes it out of
 * what a cell can print.
 *
 * @param indexURL The directory holding `pyodide.mjs`, its lock file and the wheels.
 * @param seed The hash seed: a new one for a fresh start ({@link drawHashSeed}).
 */
export function pyodideLoadOptions(indexURL: string, seed: number = drawHashSeed()): { indexURL: string; packageBaseUrl: string; env: Record<string, string> } {
    return { indexURL, packageBaseUrl: indexURL, env: { PYTHONHASHSEED: String(seed) } };
}

/**
 * A hash seed for one fresh start, 1 to 2^32-1 (0 would turn CPython's hash randomisation off). Drawn for each start and
 * never a constant: with a seed known in advance, a page whose text a cell puts in a dict can prepare keys that all
 * collide. A known seed is what makes a start's memory layout repeatable (docs/spec/PYTHON_SNAPSHOT.md, Conditions 9, 10).
 */
export function drawHashSeed(): number {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    return n || drawHashSeed();
}

/** The environment every interpreter starts with, and all of it ({@link pinEnvironment}): a cell inside the dialect
 *  reads `os.environ` unasked. Emscripten's defaults, less the two the runtime adds itself (`_`, the executable's
 *  name, and Pyodide's `PYTHONINSPECT`, read only at start-up). */
export const PYTHON_ENV: Readonly<Record<string, string>> = {
    HOME: "/home/pyodide",
    LANG: "en_US.UTF-8",
    LD_LIBRARY_PATH: "/usr/lib:/lib/python3.14/site-packages",
    LOGNAME: "web_user",
    PATH: "/",
    PWD: "/",
    USER: "web_user",
};

/**
 * Make a fresh interpreter's environment exactly {@link PYTHON_ENV}, before any cell runs. The load options cannot: the
 * runtime adds its own variables after reading them.
 * @param py the interpreter
 */
export function pinEnvironment(py: { runPython(code: string): unknown }): void {
    py.runPython(`import os as _os
_pin = ${JSON.stringify(PYTHON_ENV)}
for _k in [_k for _k in _os.environ if _k not in _pin]:
    del _os.environ[_k]
_os.environ.update(_pin)
del _os, _pin, _k`);
}
/** Fetched with the rest but loaded on first use — the bench editor's completion engine. */
export const PY_LAZY_LOADS: string[] = PY_PACKAGES.filter(p => p.lazy).map(p => p.load);
/** The start-up packages' `prepare` code, joined: run once, unhardened, right after they load. */
export const PY_STARTUP_PREPARE: string = PY_PACKAGES.filter(p => !p.lazy && p.prepare).map(p => p.prepare).join("\n");

/**
 * The order to load packages in one at a time: each after everything it depends on, none twice.
 * @param packages the lock file's packages, by normalised name
 * @param names the packages wanted, in order
 * @returns the names with their dependencies, lower-cased as the lock file keys them; one it does not list is kept as it
 *   is, so that loading it reports the failure
 */
export function loadOrder(packages: Readonly<Record<string, { depends?: readonly string[] }>>, names: readonly string[]): string[] {
    const order = new Set<string>(), seen = new Set<string>();
    const visit = (name: string): void => {
        const key = name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        if (Object.hasOwn(packages, key)) for (const d of packages[key].depends ?? []) visit(d);
        order.add(key);
    };
    names.forEach(visit);
    return [...order];
}

/**
 * Load packages one call each, dependencies first. One call for several installs them at the same time, and where each
 * library lands in memory then differs from start to start (docs/spec/PYTHON_SNAPSHOT.md, Conditions 9). A package that
 * fails to load is reported by Pyodide and the rest still load, as with one call.
 * @param py the interpreter
 * @param names the packages wanted
 * @param each does each load, for a caller that keeps a list of them
 */
export async function loadInOrder(py: any, names: readonly string[], each: EachLoad = (_, load) => load()): Promise<void> {
    const listed = py._api.lockfile.packages;
    for (const name of loadOrder(listed, names)) await each({ name, sha256: listed[name]?.sha256 ?? "" }, async () => {
        await py.loadPackage(name);
        // Pyodide logs a wheel it could not load and resolves all the same, so its own list of what is loaded is asked.
        return Object.hasOwn(py.loadedPackages ?? {}, listed[name]?.name ?? name);
    });
}

/** Called for each load of {@link loadInOrder}: the package as the lock file names it, and the load itself, which
 *  answers whether the package is in place. It must do the load once. */
export type EachLoad = (pkg: { name: string; sha256: string }, load: () => Promise<boolean>) => Promise<unknown>;

/**
 * Load and prepare the start-up packages, as the worker does at boot. A test interpreter calls this too: what a package
 * is stored as depends on which others are loaded (with pyarrow there, pandas keeps text in its arrays).
 * @param py the interpreter
 * @param placed what the worker does between the two: the packages are on disk, nothing has been imported from them
 * @param each does each load ({@link loadInOrder})
 */
export async function startPackages(py: any, placed: () => void | Promise<void> = () => {}, each?: EachLoad): Promise<void> {
    await loadInOrder(py, PY_PACKAGE_LOADS, each);
    await placed();
    if (PY_STARTUP_PREPARE) py.runPython(PY_STARTUP_PREPARE);
}

export const PY_PRELUDE_IMPORTS: string = PY_PACKAGES.filter(p => p.prelude).map(p => p.prelude).join("\n");
export const PY_PACKAGE_LABELS: string = PY_PACKAGES.filter(p => p.label).map(p => p.label).join(", ");

// The variable a prelude import line binds ("import numpy as np" → np; "from PIL import Image"
// → Image; "import pandas as pd" → pd), or null for a load-only ("") package.
const preludeBinding = (line: string): string | null => {
    const m = /\bimport\s+\w+\s+as\s+(\w+)/.exec(line) || /\bfrom\s+\S+\s+import\s+(\w+)/.exec(line) || /\bimport\s+(\w+)/.exec(line);
    return m ? m[1] : null;
};

// Globals the offscreen PRELUDE binds, which tell the prelude's names from the user's. Lives HERE,
// beside the package + prelude source, so it can't drift: the library names (np/Image/pd) are
// DERIVED from PY_PACKAGES; the rest are the prelude's fixed bindings — the stdlib imports
// (`io, base64, sys, contextlib`), the injected-image vars (`img`/`img_np`/`H`/`W`), the
// `to_base64` helper, the `result` return-capture global and the raw image the host hands in. Every one is bound again
// before each cell of a run (the image's only when the cell has one), which the jump to a definition reads this list for.
// tests/python-name-record.test.mjs compares it with what a real cell finds.
export const PY_RESERVED_NAMES: string[] = [
    "io", "base64", "sys", "contextlib", "to_base64", "img", "img_np", "H", "W", "result", "INJECTED_IMAGE_B64",
    "ml", "MlError",
    ...PY_PACKAGES.map(p => preludeBinding(p.prelude)).filter((n): n is string => !!n),
];

/** What the persistent bench's OWN prelude binds (`PRELUDE_BASE`): the stdlib imports, the library aliases and
 *  `to_base64`, plus `result`. Everything else in a bench namespace is the user's, which is how the bench
 *  lists "your variables". Narrower than PY_RESERVED_NAMES on purpose: the bench injects no image,
 *  so `img`/`H`/`W` are ordinary names a user may bind there. */
export const PY_BENCH_BASE_NAMES: string[] = [
    "io", "base64", "sys", "contextlib", "to_base64", "result",
    "ml", "MlError",   // the `ml` facade, bound in every cell the worker gave a wire
    ...PY_PACKAGES.map(p => preludeBinding(p.prelude)).filter((n): n is string => !!n),
];


/** The most characters of a kept variable's value the bench's variables tab shows; a longer repr is cut and ends in an ellipsis. */
export const PY_VAR_REPR_MAX = 80;
/** What the variables tab shows, beside the type's name, for a variable whose repr raised or did not return in time. */
export const PY_VAR_REPR_FAILED = "<unprintable>";
/** The time one variable's repr gets in the sandbox before the placeholder stands in for it. */
export const PY_VAR_REPR_MS = 100;
/** The time all of one listing's reprs get together in the sandbox; past it every later variable shows the placeholder. */
export const PY_VAR_REPR_TOTAL_MS = 1000;
/**
 * How long a variable's repr runs on, after its deadline first fires, before every further call and loop jump raises: the time
 * the person's own cleanup (a `finally`, a context manager's exit) gets to put back what it changed. Counted against
 * `PY_VAR_REPR_TOTAL_MS`. Sized from the measured time of such cleanups in the worker, with headroom.
 */
export const PY_VAR_REPR_GRACE_MS = 10;
