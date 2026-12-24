// python-cell-names.ts — keeps what an approved cell left under one of our names out of the way of the next inside cell.

import { cellParts } from "./python-runtime";

/** What an inside cell is refused with when the interpreter's builtins or import hooks are not the ones it started with. */
export const ODD_BUILTIN = "not in dialect: an earlier cell changed the interpreter's builtins or import hooks";

/**
 * The per-cell setup and the wrapper script run as top-level code in the run's own namespace, so every global they read
 * (`getattr`, `_ml_dumps`, `__builtins__`) is a name an approved cell can have assigned. For the length of an inside
 * cell those names are taken out: every one that starts with "_" and every one that is a builtin's. The rest of what they
 * read they bind themselves first (tests/python-cell-names.test.mjs enumerates it from the compiled code).
 *
 * That covers what our own code and the cell's own frame read. Library Python reads the interpreter's builtins module, and
 * an import statement calls whatever `__import__` it holds with the gate lifted, so `changed` compares that module with
 * what it held at worker start, before anything else of an inside cell runs, and again after the setup: rebinding a name
 * drops what an approved cell left there, whose `__del__` runs then.
 *
 * The script's value is `(aside, back, changed)`. All run in a dict of their own whose `__builtins__` is a copy, made
 * when this runs: at worker start, before any cell. JavaScript holds them, so no name leads there.
 */
export const CELL_NAMES = /* python */ `
def _make():
    import builtins, sys, importlib._bootstrap as _boot
    _own = {"__builtins__": dict(vars(builtins)), "_real": vars(builtins), "_sys": vars(sys), "_boot": vars(_boot),
            "_finders": sys.meta_path, "_hooks": sys.path_hooks}
    exec(${JSON.stringify(`
_names = frozenset(__builtins__)
_kept = dict(__builtins__)
_kept_hooks = tuple(_hooks)
_steps = ((_sys, "meta_path", _finders), (_sys, "path_hooks", _hooks), (_boot, "_find_and_load", _boot["_find_and_load"]), (_boot, "_handle_fromlist", _boot["_handle_fromlist"]))
def changed():
    # Whether the interpreter's builtins differ from those at worker start: a name more or less, or another object under
    # one. By identity, and a key is looked up only once it is known to be plain text, so nothing foreign is run. Then
    # what an import runs that no cell or library changes. Not sys.meta_path's members: six, which pandas loads, adds one.
    for _d in (_sys, _boot):
        for _k in _d:
            if type(_k) is not str:
                return True
    for _d, _k, _v in _steps:
        if _k not in _d or _d[_k] is not _v:
            return True
    if len(_hooks) != len(_kept_hooks):
        return True
    for _i in range(len(_kept_hooks)):
        if _hooks[_i] is not _kept_hooks[_i]:
            return True
    if len(_real) != len(_kept):
        return True
    for _k, _v in _real.items():
        if type(_k) is not str or _k not in _kept or _kept[_k] is not _v:
            return True
    return False
def _ours(_ns):
    return [_k for _k in _ns if _k.startswith("_") or _k in _names]
def aside(_ns):
    # Takes our names out of _ns and answers what was there, or None when a key is not plain text: looking such a key
    # up would run its own __hash__ and __eq__.
    for _k in _ns:
        if type(_k) is not str:
            return None
    _was = {_k: _ns.pop(_k) for _k in _ours(_ns)}
    _ns["__builtins__"] = dict(_kept)
    # The cell itself still sees the person's value under a builtin's name (_ml_inside_run).
    _ns["_ml_aside"] = {_k: _v for _k, _v in _was.items() if not _k.startswith("_")}
    return _was
def back(_ns, _was):
    # Takes out what the setup and the script left under our names, puts the person's values back, and answers what it
    # took: the run's results are read from there.
    _left = {_k: _ns.pop(_k) for _k in _ours(_ns)}
    _ns.update(_was)
    return _left
`)}, _own)
    return _own["aside"], _own["back"], _own["changed"]
_make()
`;

/** `CELL_NAMES`' functions, held by JavaScript for the life of the interpreter. */
export interface CellNames { aside: any; back: any; changed: () => boolean }

/** What an inside cell is refused with when its namespace has a key that is not plain text. */
export const ODD_KEY = "not in dialect: a name in the namespace that is not plain text";

/**
 * Build the functions. Call it before any cell can run.
 * @param py the interpreter
 * @returns them
 */
export function cellNames(py: any): CellNames {
    const own = py.toPy({});
    try {
        const pair = py.runPython(CELL_NAMES, { globals: own });
        const held = { aside: pair.get(0), back: pair.get(1), changed: pair.get(2) };
        pair.destroy();
        return held;
    } finally { own.destroy(); }
}

/**
 * A run's own namespace, as the worker makes it on the run's first cell. It is named `__main__` as a script's is: with no
 * `__name__` a class made there takes the builtins module's, and `dataclasses` then runs its generated source in that
 * module's dict, which leaves a key there that `changed` reports.
 * @param py the interpreter
 * @returns the dict, which the caller destroys
 */
export function runNames(py: any): any {
    return py.toPy({ __name__: "__main__" });
}

/**
 * Run one cell inside the dialect as the worker does, in a run's kept namespace: our names aside, the per-cell setup, the
 * script, our names back. For the tests that need the whole step; the worker does the same around its own wire, gate and
 * cancel (python-worker.ts `run`).
 * @param py the interpreter
 * @param names what `cellNames` built before any cell ran
 * @param ns the run's namespace
 * @param code the cell
 * @param nodes the whitelist's AST node names
 * @param before what the host binds before the setup, such as `_ml_send`
 * @param hardened the locked-down sandbox's setup, which refuses the network in Python too; it needs no lockdown
 * @returns `get(name)`, which reads one of the script's results as text ("" when unset or None), and `refused`
 */
export async function runInsideCell(py: any, names: CellNames, ns: any, code: string, nodes: string[], before: Record<string, unknown> = {}, hardened = true): Promise<{ refused: string; get(name: string): string }> {
    if (names.changed()) return { refused: ODD_BUILTIN, get: () => "" };
    const was = names.aside(ns);
    if (!was) return { refused: ODD_KEY, get: () => "" };
    let left: any = null;
    try {
        for (const [k, v] of Object.entries(before)) ns.set(k, v);
        const { setup, script } = cellParts(code, { hardened, keep: "run", nodes });
        await py.runPythonAsync(setup, { globals: ns });
        if (names.changed()) return { refused: ODD_BUILTIN, get: () => "" };
        await py.runPythonAsync(script, { globals: ns });
    } finally { left = names.back(ns, was); was.destroy(); }
    const get = (name: string) => { const v = left.get(name); return v === undefined || v === null ? "" : String(v); };
    return { refused: get("_ml_not_in_dialect"), get };
}
