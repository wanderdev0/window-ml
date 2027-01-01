// python-import-path.ts — which folders a Python import looks in: the library folders for an inside cell, the working directory too for an outside one.

/** What an inside cell is refused with when the import path is not the library folders the worker started with. */
export const ODD_PATH = "not in dialect: an earlier cell changed where imports are read from";

/**
 * Python that takes the working-directory entry (`""`) off `sys.path` and answers `(library, working)`. Run it before
 * anything else is imported.
 *
 * `library(record)` leaves only the library folders on the path: with `record` it notes them, without it answers whether
 * they are the noted ones, in the same list object. `working()` puts the working-directory entry first, once, so an
 * outside cell that takes it off keeps it off. Each cell sets the path at its own start, so a cell cut short leaves
 * nothing to put back. Both live in a dict of their own that JavaScript holds; no name leads there.
 */
export const IMPORT_PATH = /* python */ `
def _make():
    import builtins, sys
    _own = {"__builtins__": dict(vars(builtins)), "_sys": vars(sys), "_path": sys.path}
    exec(${JSON.stringify(`
_state = {"added": False, "kept": None}
def library(_record):
    if _state["added"]:
        # By type and place, never by ==: an outside cell can put any object on the path.
        if list.__len__(_path) and type(_path[0]) is str and not _path[0]:
            del _path[0]
        _state["added"] = False
    if _record:
        _path[:] = [_p for _p in _path if _p]
        _state["kept"] = tuple(_path)
    _kept = _state["kept"]
    if _sys.get("path") is not _path or len(_path) != len(_kept):
        return False
    for _i in range(len(_kept)):
        if type(_path[_i]) is not str or _path[_i] != _kept[_i]:
            return False
    return True
def working():
    if not _state["added"]:
        _path.insert(0, "")
        _state["added"] = True
`)}, _own)
    _own["_path"][:] = [_p for _p in _own["_path"] if _p]
    # The wrapper reads the cell's names with it once the working directory is on the path (python-runtime.ts).
    import symtable
    return _own["library"], _own["working"]
_make()
`;

/** `IMPORT_PATH`'s functions, held by JavaScript for the life of the interpreter. */
export interface ImportPath { library: (record: boolean) => boolean; working: () => void }

/**
 * Build the functions; the working-directory entry is off the path when this returns. Call it right after the
 * interpreter is made.
 * @param py the interpreter
 * @returns them
 */
export function importPath(py: any): ImportPath {
    const own = py.toPy({});
    try {
        const pair = py.runPython(IMPORT_PATH, { globals: own });
        const held = { library: pair.get(0), working: pair.get(1) };
        pair.destroy();
        return held;
    } finally { own.destroy(); }
}
