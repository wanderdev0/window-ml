// python-dialect-run.ts — the Python a cell runs INSIDE the read-only dialect: the fork's gate, the readiness probe and the allow tables' load.

import { CALLERS_SETUP } from "./python-dialect-callers";
import { SCANS_SETUP } from "./python-dialect-scan";
import { TIMESTAMP_SETUP } from "./python-dialect-timestamp";
import { MEMBERS_SETUP } from "./python-dialect-stdlib";
import { COLLECTIONS_SETUP } from "./python-dialect-collections";

/**
 * The cell INSIDE the read-only dialect (docs/spec/PYTHON_DIALECT.md, "Membership replaces `mode`"): checked and run by
 * the fork's `restricted.run_cell` in a COPY of the namespace that holds none of the wrapper's names. A refusal (a node,
 * module, call or attribute outside the dialect, or the step budget or memory cap) sets `_ml_not_in_dialect` and leaves
 * the namespace as it was, and the host discards the run and asks the person. Only a finished run's bindings are copied
 * back, never one the wrapper itself reads (a builtin's name, or one starting with "_"), and only when each new binding
 * and the value are DATA (`_ml_not_inert`), exactly what the cell's own import bound (`_ml_imported`), or a function
 * the cell defined, whose code the fork enters only inside a run (#895). A class, module or captured builtin, at any
 * depth or under a new name, would run ungated or disguised in a later cell, so it puts the cell outside instead
 * (docs/spec/PYTHON_DIALECT.md, #892, #893, #895, #896). The try
 * streams nothing, and a refused one's output is dropped.
 */
export const INSIDE_CELL = /* python */ `
        _ret = _ml_inside_run(_ml_src, globals())
`;

/**
 * What `INSIDE_CELL` calls, defined in the wrapper only for a cell run inside.
 * @param nodes the whitelist's AST node names (whitelist.json "nodes")
 */
export const insideDefs = (nodes: string[]): string => /* python */ `
_ml_not_in_dialect = None
def _ml_trailing_return(_src):
    # The full path returns a bare trailing expression (Jupyter-style); run_cell takes source, so the same cell gets the same
    # value by "return " spliced in front of that expression, at its own line and column, so line numbers stay true.
    import ast as _a
    try:
        _body = _a.parse("def _f():\\n" + _ml_indent(_src, "    ")).body[0].body
    except SyntaxError:
        return _src
    if not _body or not isinstance(_body[-1], _a.Expr):
        return _src
    _lines = _src.split("\\n")
    _i, _c = _body[-1].lineno - 2, _body[-1].col_offset - 4
    _b = _lines[_i].encode()
    _lines[_i] = (_b[:_c] + b"return " + _b[_c:]).decode()
    return "\\n".join(_lines)
def _ml_not_inert(_roots, _cap=2000000):
    # Why the first value reachable from _roots is not inert DATA, else None. Data is an allowlist matched on the EXACT
    # type (a subclass the cell made has methods the gate never ran): scalars, the builtin containers (walked), numpy
    # arrays and pandas frames, series and indexes (their object values walked). Nothing passes by identity: a value the
    # namespace already held, under a NEW name, would hide what it is from the card (a = ml), so it is walked like any
    # other (PYTHON_DIALECT.md #896).
    # A value is asked for type(x) only, and its class is found by id(): a leftover's class can answer hash(), == and
    # isinstance with code of its own, and this runs outside the gate.
    import restricted as _rs
    _t, _co = _rs._ml_std["types"], _rs._ml_std["collections"]
    # Every class as it was when the dialect was set up, never as a module names it now. numpy's object_ and void are not
    # scalars here (either can hold an object), and pandas' indexes are its public ones.
    _lib = _rs._ml_lib
    _scalar, _seq, _map = _lib["scalars"], _lib["seqs"], _lib["maps"]
    _frame, _series, _indexes = _lib.get("DataFrame"), _lib.get("Series"), _lib["indexes"]
    # ml.Point and ml.Box (ml-points.ts), matched on the exact type by identity, and only while every field holds a plain
    # finite number: read here through the slot itself, so a field or a slot an approved cell changed is refused and runs nothing.
    import sys as _sys
    _pts = _sys.modules.get("_ml_point_types")
    _pts = vars(_pts) if type(_pts) is _t.ModuleType else {}
    _ptf = ((_pts.get("Point"), ("x", "y")), (_pts.get("Box"), ("left", "top", "right", "bottom")))
    def _pt_sound(_o, _k):
        _fs = [_f for _c, _names in _ptf if _c is _k for _f in _names]
        for _f in (*_fs, "_image") if _fs else ():
            _s = type.__getattribute__(_k, "__dict__").get(_f)
            if type(_s) is not _t.MemberDescriptorType or _s.__objclass__ is not _k or _s.__name__ != _f:
                return False
            try:
                _v = _s.__get__(_o)
            except AttributeError:
                return False
            if not (_v is None if _f == "_image" else type(_v) in (int, float) and float("-inf") < _v < float("inf")):
                return False
        return bool(_fs)
    for _name, _root in _roots:
        # _seen keeps what it saw: the id of a freed list would let a later one through unread.
        _stack, _seen, _n = [_root], {}, 0
        while _stack:
            _x = _stack.pop()
            if id(_x) in _seen:
                continue
            _seen[id(_x)] = _x
            _n += 1
            if _n > _cap:
                return "it leaves " + _ml_what(_name) + " too large to check for anything but data"
            _ty = type(_x)
            if id(_ty) in _scalar:
                continue
            if _pt_sound(_x, _ty):
                continue
            if id(_ty) in _seq:
                _stack.extend(_x)
            elif id(_ty) in _map:
                _stack.extend(_x.keys()); _stack.extend(_x.values())
            elif _ty is _co.defaultdict:
                if id(_x.default_factory) not in _rs._ml_factories:
                    _stack.append(_x.default_factory)
                _stack.extend(_x.keys()); _stack.extend(_x.values())
            elif _ty is _t.FunctionType and _ml_restricted_code(_x.__code__):
                # The cell's own function: the fork enters its code only inside a run (#895), so it crosses back. What it
                # carries is walked like any other value: a default, a keyword default, a closed-over cell.
                _stack.extend(_x.__defaults__ or ()); _stack.extend((_x.__kwdefaults__ or {}).values())
                _stack.extend(_c.cell_contents for _c in (_x.__closure__ or ()) if _ml_cell_full(_c))
            elif _ty is _lib["ndarray"]:
                if _x.dtype.hasobject:
                    _stack.extend(_x.ravel().tolist())
            elif _ty is _frame or _ty is _series or id(_ty) in _indexes:
                _odd = _rs._ml_foreign(_x)
                if _odd is not None:
                    return "it leaves " + _ml_what(_name) + " holding a " + _odd + ", which the dialect cannot vouch for"
                if id(_ty) not in _indexes:
                    _stack.append(dict(_x.attrs))
                if _ty is _frame:
                    _stack.extend([_x.index, _x.columns]); _stack.extend(_x.iloc[:, _i] for _i in range(_x.shape[1]))
                    continue
                _stack.extend([_x.index, _x.name] if _ty is _series else list(_x.names))
                _a = _x.to_numpy()
                if _a.dtype.hasobject:
                    _stack.extend(_a.tolist())
            else:
                _kind = ("a function or class" if issubclass(_ty, (_t.FunctionType, type, _t.MethodType))
                         else "a builtin it captured (" + _x.__name__ + ")" if _ty is _t.BuiltinFunctionType
                         else "a " + _rs._ml_fact(_ty, "__name__"))
                return "it leaves " + _ml_what(_name) + " holding " + _kind + ", which the dialect cannot vouch for"
    return None
def _ml_restricted_code(_co):
    # Is this code, and every code object among its constants, the cell's own (CO_RESTRICTED)?
    import restricted as _rs
    _t, _todo = _rs._ml_std["types"], [_co]
    while _todo:
        _c = _todo.pop()
        if not _c.co_flags & _rs.CO_RESTRICTED:
            return False
        _todo.extend(_k for _k in _c.co_consts if type(_k) is _t.CodeType)
    return True
def _ml_cell_full(_c):
    try:
        _c.cell_contents
        return True
    except ValueError:
        return False
def _ml_imported(_src):
    # What the cell's own import statements bind, by name: the binding the gate admitted when it let the import run, so it
    # crosses back as itself (import numpy as np; from math import sqrt). Read from sys.modules after the run.
    # A module's own dict is read, never the module: one an approved cell put there answers a name with its own code.
    import ast as _a, sys as _sys, restricted as _rs
    _ty = _rs._ml_std["types"]
    def _own(_m):
        _m = _sys.modules.get(_m)
        return _ty.ModuleType.__dict__["__dict__"].__get__(_m) if issubclass(type(_m), _ty.ModuleType) else {}
    try:
        _tree = _a.parse("def _f():\\n" + _ml_indent(_src, "    "))
    except SyntaxError:
        return {}
    _out = {}
    for _n in _a.walk(_tree):
        if isinstance(_n, _a.Import):
            for _al in _n.names:
                _mod = _al.name if _al.asname else _al.name.split(".")[0]
                if _mod in _sys.modules:
                    _out[_al.asname or _mod] = _sys.modules[_mod]
        elif isinstance(_n, _a.ImportFrom) and not _n.level and _n.module in _sys.modules:
            _d = _own(_n.module)
            for _al in _n.names:
                if _al.name in _d:
                    _out[_al.asname or _al.name] = _d[_al.name]
    return _out
def _ml_what(_name):
    return _name if _name.startswith("the ") else "'" + _name + "'"
def _ml_inside_run(_src, _g):
    global _ml_not_in_dialect
    import builtins as _bi, _restricted as _r, restricted as _rs
    _keep = lambda _k: not _k.startswith("_") and not hasattr(_bi, _k)
    _ns = {_k: _v for _k, _v in _g.items() if not _k.startswith("_")}
    # The person's values under a builtin's name, which the host took out of the namespace for this cell's length
    # (python-cell-names.ts): the cell sees them, and the name check judges them.
    _ns.update(_g.get("_ml_aside") or {})
    # The cell's own builtins, a copy for this cell alone: without the key its frame would take the interpreter's module,
    # where an approved cell may have replaced __import__, which an import statement calls outside the gate.
    _ns["__builtins__"] = dict(_g["__builtins__"] if type(_g.get("__builtins__")) is dict else vars(_bi))
    # A name that is a refused builtin, or holds a callable the gate would not judge, asks before anything runs.
    # The wrapper built \`ml\` for this cell, so its classes are newer than those the check knows. Without a channel there is
    # none, and a value under that name is a leftover like any other.
    _mine = {id(_ns[_k]) for _k in ("ml", "MlError") if _k in _ns} if _g.get("_ml_send_fn") is not None else ()
    _why = _rs._ml_names(_ml_trailing_return(_src), _ns, frozenset(${JSON.stringify(nodes)}), _mine)
    if _why:
        _ml_not_in_dialect = _why
        return None
    # The two pandas classes hold our functions and zone files are read from where they were, read now and not assumed
    # (python-dialect-timestamp.ts).
    _time_why = vars(_rs).get("_ml_time_why")
    _why = _time_why() if _time_why is not None else ""
    if _why:
        _ml_not_in_dialect = _why
        return None
    # Decimal arithmetic sets the thread context's sticky flags (Inexact, Rounded) from C, a write the ownership check
    # never sees, so a later cell would read what an inside cell computed. The context's flags and traps are put back
    # as they were, whatever the run did; its other fields an inside cell cannot set (the context is never owned).
    # The two are recorded in the slot first (CTX_HEAL) and cleared only once both are back, so a put-back cut short is
    # finished by the next cell's wrapper before anything of that cell runs.
    import os as _os, sys as _sys
    _dc, _ty = _rs._ml_std["decimal"], _rs._ml_std["types"]
    _ctx = _dc.getcontext()
    # Through the class's own reader: a context of a subclass can answer these names with its own code.
    _ctx_flags, _ctx_traps = (_dc.Context.__getattribute__(_ctx, _k) for _k in ("flags", "traps"))
    _flags, _traps = dict(_ctx_flags), dict(_ctx_traps)
    _slot = _sys.modules.get("_ml_ctx_slot")
    if type(_slot) is not _ty.ModuleType:
        _slot = _sys.modules["_ml_ctx_slot"] = _ty.ModuleType("_ml_ctx_slot")
    _slot.saved = (_flags, _traps)
    # The os subset writes two things outside the namespace: the working directory and the environment. A refused
    # cell's are put back, so its approved rerun starts from what was there. They are recorded in the slot before the
    # run (CTX_HEAL) and cleared once the put-back is complete or the cell is kept, so a refusal cut short anywhere
    # before that is put back by the next cell's wrapper.
    _cwd, _environ = _os.getcwd(), dict(_os.environ)
    _slot.put_back = (_cwd, _environ)
    _defaults = _rs._ml_defaults_kept()
    def _put_back():
        _rs._ml_defaults_back(_defaults)
        try:
            _os.chdir(_cwd)
        except OSError:
            pass
        for _k in [_k for _k in _os.environ if _k not in _environ]:
            del _os.environ[_k]
        _os.environ.update(_environ)
        _slot.put_back = None
    # The collector does not run during an inside cell: off for the run, then as it was. Its functions are those of the
    # setup, and the record in the slot (CTX_HEAL) switches it on again when a Stop cuts the put-back short.
    _gc = _rs._ml_std["gc"]
    _collects = _gc.isenabled()
    _slot.collects = _collects
    try:
        try:
            if _collects:
                _gc.disable()
            _v = _rs.run_cell(_ml_trailing_return(_src), _ns, frozenset(${JSON.stringify(nodes)}))
        finally:
            for _s, _on in _flags.items():
                _ctx_flags[_s] = _on
            for _s, _on in _traps.items():
                _ctx_traps[_s] = _on
            _slot.saved = None
            _rs._ml_json_next.clear()
            if _collects:
                _gc.enable()
            _slot.collects = False
    except (_r.NotInDialect, SystemError) as _e:
        # SystemError: the undo log did not replay cleanly, so nothing about the run is trusted.
        _msg = str(_e) or type(_e).__name__
        # A refusal AT CHECK time names the cell's line itself; one AT RUN TIME (a module, call or attribute) names none,
        # and the cell's own frame knows it. Only the end is looked at: a name quoted in the reason may hold "(line 9)".
        if _msg[-1:] != ")" or "(line " not in _msg[-16:]:
            _t, _ln = _e.__traceback__, None
            while _t is not None:
                if _t.tb_frame.f_code.co_filename == "<cell>":
                    _ln = _t.tb_lineno
                _t = _t.tb_next
            if _ln:
                _msg += " (line " + str(_ln) + ")"
        _ml_not_in_dialect = _msg
        _put_back()
        return None
    except BaseException:
        # An ordinary error, or an interrupt of the run itself: the cell keeps what it changed, as a finished one does.
        _slot.put_back = None
        raise
    # A finished run's new bindings, and its value, must be DATA: a function, class or generator it made carries a body
    # the gate never ran, and a builtin it captured (f = open) is a call the gate refused, either of which a later
    # full-path cell would run ungated. Anything not shown to be data puts the cell outside, so it asks. The one
    # exception is what the cell's own import statement bound, exactly: the gate admitted that import.
    _imp = _ml_imported(_src)
    _bad = _ml_not_inert([(_k, _x) for _k, _x in _ns.items() if _keep(_k) and (_k not in _g or _g[_k] is not _x)
                          and not (_k in _imp and _imp[_k] is _x)]
                         + [("the value it returns", _v)])
    if _bad:
        _ml_not_in_dialect = _bad
        _put_back()
        return None
    _slot.put_back = None
    for _k, _x in _ns.items():
        if _keep(_k) and (_k not in _g or _g[_k] is not _x):
            _g[_k] = _x
    for _k in [_k for _k in _g if _keep(_k) and _k not in _ns]:
        del _g[_k]
    return _v
`;

/**
 * The first thing every cell's wrapper runs inside its try, on the full path and inside, before any of the cell's code:
 * finish a put-back of the decimal context an inside
 * run recorded in the slot (`sys.modules["_ml_ctx_slot"].saved`, its flags and traps) and did not clear. Written into each
 * wrapper's source, never called through the slot, so nothing a cell leaves there runs. The slot is cleared only after
 * both are put back. A slot of the wrong type or a record of the wrong shape (a full cell can write anything there) puts
 * the stock context back (no flag set; InvalidOperation, DivisionByZero and Overflow trapped) and an empty slot in its
 * place, as does a record whose put-back raises. Keys are matched to the signals by identity, never by == or hash. With no
 * slot (the stock core, or a worker that never ran a cell inside) it does nothing. An interrupt during it
 * is the cell's error (the cell never runs), and the slot, still holding the record, is finished by the next cell's.
 * First it finishes the same way a refused inside cell's put-back of the working directory and the environment
 * (`put_back`, `(cwd, environ)`), recorded before the run and cleared once complete or once the cell is kept: a
 * record of exactly `(str, {str: str})` is put back, any other is dropped, and so is one whose put-back raises (what it
 * put back stays); a directory that is gone is skipped and the environment still put back.
 * Before that it puts the dunder functions of python-dialect-timestamp.ts on the two pandas classes for an inside cell,
 * and the classes' own back for any other, so a cell outside the dialect pays nothing for them.
 * Between the two records it switches the collector on again when an inside run left it off (`collects`).
 */
export const CTX_HEAL = /* python */ `
def _ml_ctx_heal(_inside):
    import sys as _sys
    # A module's class, from a module: a name in \`types\` is what an earlier full cell last put there.
    _module = type(_sys)
    _switch = vars(_sys.modules["restricted"]).get("_ml_time_switch") if type(_sys.modules.get("restricted")) is _module else None
    if _switch is not None:
        _switch(_inside)
    _slot = _sys.modules.get("_ml_ctx_slot")
    if _slot is None:
        return
    _pb = vars(_slot).get("put_back") if type(_slot) is _module else None
    if _pb is not None:
        # Exactly (str, {str: str}), so nothing a full cell leaves there runs; any other record is dropped unread.
        if (type(_pb) is tuple and len(_pb) == 2 and type(_pb[0]) is str and type(_pb[1]) is dict
                and all(type(_k) is str and type(_v) is str for _k, _v in _pb[1].items())):
            # A put-back that raises (a NUL, "A=B" or "" as a key: only a full cell writes one) is dropped with what
            # it put back left in place, so it never wedges the cells after it; an interrupt leaves the record.
            try:
                import os as _os
                try:
                    _os.chdir(_pb[0])
                except OSError:
                    pass
                for _k in [_k for _k in _os.environ if _k not in _pb[1]]:
                    del _os.environ[_k]
                _os.environ.update(_pb[1])
            except Exception:
                pass
        _slot.put_back = None
    if type(_slot) is _module and vars(_slot).get("collects") is True:
        _rs = _sys.modules.get("restricted")
        if type(_rs) is _module and "_ml_std" in vars(_rs):
            vars(_rs)["_ml_std"]["gc"].enable()
        _slot.collects = False
    _saved = vars(_slot).get("saved") if type(_slot) is _module else False
    if _saved is None:
        return
    # decimal's names as they were when the dialect was set up (CALLERS_SETUP), where it was.
    _rs = _sys.modules.get("restricted")
    if type(_rs) is _module and "_ml_std" in vars(_rs):
        _dc = vars(_rs)["_ml_std"]["decimal"]
    else:
        import decimal as _dc
    _ctx = _dc.getcontext()
    _stock = (_dc.InvalidOperation, _dc.DivisionByZero, _dc.Overflow)
    # Through the class's own reader: a context of a subclass can answer these names with its own code.
    _flags, _traps = (_dc.Context.__getattribute__(_ctx, _k) for _k in ("flags", "traps"))
    _sigs = list(_flags)
    try:
        # Keys by identity, never by == or hash: a full cell's key can compare equal to any signal.
        _ok = (type(_saved) is tuple and len(_saved) == 2
               and all(type(_d) is dict and len(_d) == len(_sigs) and {id(_k) for _k in _d} == {id(_s) for _s in _sigs}
                       and all(type(_v) is bool for _v in _d.values()) for _d in _saved))
    except Exception:
        _ok = False
    try:
        if not _ok:
            raise ValueError
        for _s, _on in _saved[0].items():
            _flags[_s] = _on
        for _s, _on in _saved[1].items():
            _traps[_s] = _on
    except Exception:
        for _s in _sigs:
            _flags[_s] = False
            _traps[_s] = _s in _stock
    if type(_slot) is _module:
        _slot.saved = None
    else:
        _sys.modules["_ml_ctx_slot"] = _module("_ml_ctx_slot")
        _sys.modules["_ml_ctx_slot"].saved = None
`;

/** The lifted leaves that write the file or buffer one parameter names, as [module, kind, method, parameter]: refused
 *  with that parameter bound to anything but None (`dialectSetup`). The manifest marks each `write(buffer arg) when
 *  <parameter>= is given`; tests/python-dialect-buffer-args.test.mjs holds the two to each other. */
export const DIALECT_BUFFER_ARGS: [string, string, string, string][] = [
    ["pandas", "DataFrame", "to_string", "buf"],
    ["pandas", "Series", "to_string", "buf"],
];

/** The admitted module functions and ufuncs that write into the array their `out` parameter is given, as [module, name,
 *  parameter]: refused with it bound to anything but None (`dialectSetup`). The manifest marks each `mutates(the out
 *  argument) when out= is given`; tests/python-dialect-out-args.test.mjs enumerates every admitted callable taking out
 *  and holds the two to each other. No C method is here: its checker does not survive a * or ** call, so one with an
 *  out argument is not listed at all (make-corpus-count.py's UNLISTED). */
export const DIALECT_OUT_ARGS: [string, string, string][] = [
    ["numpy", "abs", "out"],
    ["numpy", "any", "out"],
    ["numpy", "mean", "out"],
    ["numpy", "sum", "out"],
    ["numpy", "rint", "out"],
];

/** The keywords an inside `pd.read_csv` may pass (ruling 71, docs/spec/ML_TABLE.md): any other asks. */
export const DIALECT_READ_CSV_KEYWORDS = ["sep", "delimiter", "header", "names", "index_col", "usecols", "dtype", "parse_dates", "nrows",
    "skiprows", "na_values", "keep_default_na", "thousands", "decimal"];
/** The largest file an inside `pd.read_csv` reads: the table read cap (ML_TABLE.md, "Kept bytes"). A bigger one asks. */
export const DIALECT_READ_CSV_MAX_BYTES = 64 << 20;
/** Bytes of input one step of the budget pays for, so a parse costs at least what the same time of interpreter work
 *  does. Measured on the fork core 35bd1d69 (Node): a step takes 20.2 ns, `read_csv` 6-10 ns a byte (string-heavy
 *  files the slowest), so 2. Charged before the call: a parse that cannot fit asks, which with the 15,000,000-step
 *  budget is any file past about 30 MB, below the read cap. */
export const DIALECT_READ_CSV_BYTES_PER_STEP = 2;

/** Standard-library manifest names that stay refused inside, with why: `_ml_stdlib` registers every other callable one
 *  (tests/python-dialect-vocab.test.mjs holds each name to a call that runs or a reason here). */
export const DIALECT_STDLIB_REFUSED: Record<string, string> = {
    "random.choice": "it advances the random module's shared generator, a write the ownership check cannot see, so a later cell's draws would depend on an inside cell",
};

/** The names of os, os.path, glob and pathlib a cell inside the dialect may use (ruling 112): reads and scans of the
 *  file system, the working directory and the environment. Every other name asks: anything that removes, renames or
 *  writes a file, os.system, os.exec*, and process and fd calls. `_ml_os_reads` registers each, and
 *  tests/python-os-inside.test.mjs enumerates this Python's own os against the list. */
export const DIALECT_OS_READS: Record<"os" | "os.path" | "glob" | "pathlib", string[]> = {
    os: ["DirEntry", "chdir", "curdir", "environ", "extsep", "fsdecode", "fsencode", "fspath", "getcwd", "getenv", "listdir", "lstat", "pardir", "path", "pathsep", "scandir", "sep", "stat", "stat_result", "walk"],
    "os.path": ["abspath", "basename", "commonpath", "commonprefix", "dirname", "exists", "expanduser", "getmtime", "getsize", "isabs", "isdir", "isfile", "islink", "join", "lexists", "normcase", "normpath", "relpath", "split", "splitext"],
    glob: ["escape", "glob", "iglob"],
    pathlib: ["Path", "PosixPath", "PurePath", "PurePosixPath"],
};

/** Steps a directory listing is charged per name, before it lists. Set on the strict basis (the cheapest step's time),
 *  as `REGEX_UNITS_PER_STEP` is: `Path.iterdir` takes about 89 steps' time a name, `glob.glob` about 60, `os.walk` 20,
 *  `os.scandir` 15 and `os.listdir` 10 (notebooks/python-dialect/os-cost.ipynb), since the first three run Python per
 *  name inside one lifted call the step count never sees. In `/files` the mount charges a whole page of `DIR_PAGE`
 *  names before each page it asks for, since it cannot know the count first. */
export const DIR_ENTRY_STEPS = 128;

/** Steps every directory listing is charged once, whatever it holds: the call's own cost, about 300 steps' time for
 *  `glob.glob` and `Path.iterdir` on an empty directory (os-cost.ipynb). */
export const DIR_LISTING_STEPS = 512;

/**
 * The steps a listing of `names` names is charged before it lists, by both readdirs (listing-charge.ts, the `/files`
 * mount's page).
 * @param names the names the listing holds, or the page it asks for
 */
export const listingSteps = (names: number): number => DIR_LISTING_STEPS + names * DIR_ENTRY_STEPS;

/** Bytes a read of a file is charged per step, before it reads: FILE_READ_STEPS + ceil(size / FILE_BYTES_PER_STEP). */
export const FILE_BYTES_PER_STEP = 2;

/** Steps every read is charged once, whatever the file's size: `Path.read_text` of an empty file takes about 470
 *  steps' time (os-cost.ipynb). */
export const FILE_READ_STEPS = 512;

/**
 * Run Python of ours where no cell's names can stand in for a builtin: in a dict of its own, whose `__builtins__` is a
 * copy made then. A function defined there keeps both, so what a later approved cell assigns in `__main__`, in its own
 * namespace or in the builtins module does not change what the function calls. The host runs the script in a new dict
 * too (`py.toPy({})`), for the few names this frame reads itself.
 * @param defs the definitions
 * @param value the expression, over those definitions, that is the script's value
 */
const inOwnDict = (defs: string, value: string): string => /* python */ `import builtins as _ml_bi
_ml_own = {"__name__": "_ml_dialect", "__builtins__": dict(vars(_ml_bi))}
exec(compile(${JSON.stringify(defs)}, "<dialect>", "exec"), _ml_own)
eval(compile(${JSON.stringify(value)}, "<dialect>", "eval"), _ml_own)
`;

/**
 * Make the interpreter ready to run cells inside the dialect, once per worker: the fork's modules present, its build
 * gate off (no specialization, tier 2 or JIT), the whitelist and manifests written where `load_manifests` reads them,
 * and the allow tables loaded. The script's value is "" when ready, else the reason it is not, so a stock or old core
 * leaves every cell outside (it asks).
 * @param files the dialect's data files by name (whitelist.json, manifest-*.json)
 */
export const dialectSetup = (files: Record<string, string>): string => inOwnDict(/* python */ `${CALLERS_SETUP}${SCANS_SETUP}${TIMESTAMP_SETUP}${MEMBERS_SETUP}${COLLECTIONS_SETUP}
def _ml_dialect_setup(_files):
    import importlib.util, json, os
    if importlib.util.find_spec("_restricted") is None or importlib.util.find_spec("restricted") is None:
        return "this Pyodide build has no membership predicate (the stock core, not the restricted-mode fork)"
    import _restricted, restricted
    if any(_restricted.build().values()):
        return "this Pyodide build specializes or has a JIT, so the dialect's gate cannot be trusted"
    _dir = "/tmp/ml-dialect"
    os.makedirs(_dir, exist_ok=True)
    for _name, _text in _files.items():
        with open(os.path.join(_dir, _name), "w") as _f:
            _f.write(_text)
    _restricted.reset()
    # What the gate admitted, kept for a library's shape rule: it judges imports by exactly these tables.
    import sys, types
    # The decimal context's put-back record, empty until an inside run fills it (CTX_HEAL).
    if "_ml_ctx_slot" not in sys.modules:
        sys.modules["_ml_ctx_slot"] = types.ModuleType("_ml_ctx_slot")
        sys.modules["_ml_ctx_slot"].saved = None
    _ml_alias(restricted)
    _ml_callers_before(_restricted, restricted)
    _done = restricted.load_manifests(_dir)
    sys.modules.setdefault("_ml_libraries", types.SimpleNamespace(pins={})).admitted = _done["modules"]
    return (_ml_stdlib(_restricted, restricted, json.loads(_files["manifest-stdlib.json"]))
            or _ml_lifted_reads(_restricted, restricted, _done["kinds"], json.loads(_files["manifest-pandas.json"]))
            or _ml_buffer_args(_restricted, restricted)
            or _ml_out_args(_restricted, restricted, _done["modules"].get("numpy", []))
            or _ml_zone_functions(_restricted, restricted, _done["modules"].get("pandas", []))
            or _ml_read_csv_inside(_restricted, restricted, _done)
            or _ml_timestamps(_restricted, restricted, _done["modules"])
            or _ml_os_reads(_restricted, restricted, _done["modules"])
            or _ml_members(_restricted, restricted, _done["modules"])
            or _ml_callers_after(_restricted, restricted, {**_done["modules"], **${JSON.stringify(DIALECT_OS_READS)}},
                                 json.loads(_files["whitelist.json"])["refused_builtins"])
            or _ml_scans(_restricted, restricted, _done["kinds"]))

def _ml_alias(restricted):
    # An import binds its alias, so the alias is judged as any other name a cell writes: a dunder asks.
    def visit_alias(self, node):
        if node.asname and restricted._dunder(node.asname):
            self.refuse(node, f"the name {node.asname}")
        return self.generic_visit(node)
    restricted._Membership.visit_alias = visit_alias

def _ml_stdlib(_restricted, restricted, _man):
    # load_manifests admits READING each name manifest-stdlib.json lists (allow_module) but registers no call, so a
    # listed type (decimal.Decimal, io.StringIO) or a C function of another module (decimal.getcontext's is _decimal)
    # was refused inside. Each listed callable is registered here as the leaf its row describes: lifted, marked fresh
    # when the row returns fresh, and its kind's listed methods readable; a listed class written in Python
    # (csv.DictReader) runs its dunders lifted, as pandas' kinds do, or iterating it reads names the gate refuses. The
    # re functions load_manifests registered itself, with their regex check. A name in DIALECT_STDLIB_REFUSED is
    # registered with a check that refuses it, saying why. Every name registered is kept on _ml_libraries.stdlib, which
    # the tests hold to the manifest. Dropped when the fork's load_manifests does this.
    import importlib, sys, types
    _refused = ${JSON.stringify(DIALECT_STDLIB_REFUSED)}
    def _refuse(_key):
        def _check(func, self, args, kwargs):
            raise restricted.NotInDialect("not in dialect: " + _key + ": " + _refused[_key])
        return _check
    _done, _types = [], {}
    for _mod, _names in _man["modules"].items():
        try:
            _m = importlib.import_module(_mod)
        except ImportError:
            continue
        for _n in _names:
            _key = _mod + "." + _n
            if "." in _n or (_mod == "re" and _n in restricted._REGEX):
                continue
            _f = getattr(_m, _n, None)
            if _f is None:
                return _key + " is listed but this Python has no such name"
            if isinstance(_f, type):
                _types[_n] = _f
            if not callable(_f):
                continue
            _row = _man["leaves"].get(_key)
            if _row is None:
                return _key + " is listed with no manifest row"
            # A bound method (random.choice is one, of a hidden Random) is registered by its function, as the gate
            # looks it up.
            _f = getattr(_f, "__func__", _f)
            if _key in _refused:
                _restricted.allow_call(_f, True, _refuse(_key))
                continue
            _restricted.allow_call(_f, True, None)
            if _row["returns"].split(";")[0].strip() == "fresh":
                _restricted.allow_fresh(_f)
            _done.append(_key)
    _kinds = dict(_man["kinds"])
    for _n, _t in _types.items():
        if type(_t.__dict__.get("__init__")) is types.FunctionType:
            _kinds[_n] = list(_kinds.get(_n, [])) + ["__^"]
    # A kind no listed module name reaches (the locals proxy bare dir() reads) is
    # resolved from the manifest's kind_types here, in the harness, so its methods are readable while its module name
    # stays unadmitted.
    for _kind, _dotted in _man.get("kind_types", {}).items():
        _mod, _, _attr = _dotted.rpartition(".")
        _t = getattr(importlib.import_module(_mod), _attr, None)
        if _t is None and _dotted == "builtins.FrameLocalsProxy":
            # Not exported by types on 3.14: the type of an optimized frame's f_locals, checked by its qualified name.
            _t = type((lambda: sys._getframe().f_locals)())
        if not isinstance(_t, type) or (_t.__module__ + "." + _t.__qualname__) != _dotted:
            return "the stdlib kind " + _kind + " names " + _dotted + ", which is not a type in this Python"
        _types.setdefault(_kind, _t)
    for _kind, _names in _kinds.items():
        if _kind not in _types:
            return "the stdlib kind " + _kind + " is not a type the manifest lists"
        _restricted.allow_kind(_types[_kind], list(_names))
        _done.extend(_kind + "." + _n for _n in _names if _n != "__^")
    sys.modules["_ml_libraries"].stdlib = sorted(_done)
    return ""

def _ml_lifted_reads(_restricted, restricted, _kinds, _man):
    # A listed pandas attribute that is a Python property (DataFrame.shape, Series.values) is read under the gate, so its
    # getter's own reads of pandas internals ('_mgr') were refused and the name was dead inside. The gate reads a name
    # its kind's DYNAMIC rule admits LIFTED (Objects/object.c), so each such property whose row is pure leaves the
    # kind's table for its dynamic rule; DataFrame's rule keeps the fork's columns rule beside it. A Series' iloc
    # indexer reads items lifted, as a DataFrame does, and never writes one: the write barrier would judge the indexer,
    # a new object at each read, not the Series it writes. Dropped when the fork lifts a listed property itself.
    import inspect
    try:
        import pandas
        from pandas.core.indexing import _iLocIndexer
    except ImportError:     # not loaded here, so load_manifests admitted nothing of it either
        return ""
    for _kind in ("DataFrame", "Series", "Index"):
        _cls = getattr(pandas, _kind)
        _names = _kinds.get("pandas." + _kind, [])
        _props = frozenset(_n for _n in _names if isinstance(inspect.getattr_static(_cls, _n, None), property)
                           and _man["leaves"].get(_kind + "." + _n, {}).get("effects") == "pure")
        if not _props:
            continue
        _restricted.allow_kind(_cls, [_n for _n in _names if _n not in _props])
        if _kind == "DataFrame":
            _restricted.allow_dynamic(_cls, lambda obj, name, _cls=_cls, _props=_props: isinstance(name, str) and (
                name in _props or (not hasattr(_cls, name) and name in obj.columns)))
        else:
            _restricted.allow_dynamic(_cls, lambda obj, name, _props=_props: name in _props)
    if "iloc" in _kinds.get("pandas.Series", []):
        _restricted.allow_kind(_iLocIndexer, ["[]", "[]^"])

def _ml_buffer_args(_restricted, restricted):
    # Each leaf in DIALECT_BUFFER_ARGS writes the file or buffer its parameter names, which the fork's own deny-list
    # (restricted._EFFECTFUL) does not know. So it is re-registered with an entry check that refuses the parameter bound
    # to anything but None, by keyword or by position, and the call asks. A second lifted allow_call replaces the
    # first's checker; the fork's own check still runs after this one. A parameter the signature lacks is a reason.
    import inspect
    for _mod, _kind, _name, _p in ${JSON.stringify(DIALECT_BUFFER_ARGS)}:
        try:
            _cls = restricted._kind_class(_mod, _kind)
        except ImportError:     # the library is not loaded here, so load_manifests admitted nothing of it either
            continue
        for _c in (_cls if isinstance(_cls, tuple) else (_cls,) if _cls else ()):
            _f = restricted._static_function(_c, _name)
            if _f is None:
                continue
            _params = list(inspect.signature(_f).parameters)[1:]
            if _p not in _params:
                return f"{_kind}.{_name} has no parameter {_p} in this pandas, so its buffer check cannot be placed"
            _at = _params.index(_p) if inspect.signature(_f).parameters[_p].kind is inspect.Parameter.POSITIONAL_OR_KEYWORD else None
            _own = restricted.entry_check(_name, True, arguments=_name in restricted._ENTRY_CHECKED)
            def _check(func, self, args, kwargs, _name=_name, _p=_p, _at=_at, _own=_own):
                _a = args if self is not None else args[1:]
                if (kwargs or {}).get(_p) is not None or (_at is not None and len(_a) > _at and _a[_at] is not None):
                    raise restricted.NotInDialect(f"not in dialect: {_name}({_p}=…) writes to the file or buffer it is given")
                _own(func, self, args, kwargs)
            _restricted.allow_call(_f, True, _check)
    return ""

def _ml_read_csv_inside(_restricted, restricted, _done):
    # pd.read_csv inside (ruling 71, served, not built until now): a file under /files/ or a buffer the cell made, parsed
    # into a frame the cell owns. load_manifests leaves read_csv out (the fork's _EFFECTFUL), and allow_module REPLACES a
    # module's names, so pandas is re-admitted with it. What is registered is the pd.read_csv a cell reaches: the
    # worker installs the prelude's loader redirect before this setup, and that wrapper is the identity a cell calls.
    # The check runs lifted, before the call. It charges the input's bytes to the cell's budget first, so a parse that
    # cannot fit asks and none is half-done.
    import io, math, os, stat, __main__ as _main
    try:
        import pandas as _pd
        from pandas.io.common import is_url as _is_url, infer_compression as _compression
    except ImportError:     # not loaded here, so load_manifests admitted nothing of it either
        return ""
    _f = _pd.read_csv
    _restricted.allow_module("pandas", sorted(set(_done["modules"].get("pandas", [])) | {"read_csv"}))
    _kw = frozenset(${JSON.stringify(DIALECT_READ_CSV_KEYWORDS)})
    _cap, _per = ${DIALECT_READ_CSV_MAX_BYTES}, ${DIALECT_READ_CSV_BYTES_PER_STEP}
    def _no(_why):
        raise restricted.NotInDialect("not in dialect: pd.read_csv " + _why)
    def _charge(_n):
        _restricted.charge(max(1, math.ceil(_n / _per)))
    _zones = restricted._ml_zone_args("pd.read_csv", [], False)
    def _check(func, self, args, kwargs):
        _k = dict(kwargs or {})
        _zones((), _k)
        if "filepath_or_buffer" in _k:
            if args:
                _no("with its source given twice")
            _src = _k.pop("filepath_or_buffer")
        elif len(args) == 1:
            _src = args[0]
        else:
            _no("with no source" if not args else "with a positional argument after the source")
        for _n, _v in _k.items():
            if _n not in _kw:
                _no("with " + str(_n) + "=")
            if _n in ("usecols", "skiprows") and callable(_v):
                _no("with a callable " + _n)
            # A separator of more than one character is a regular expression, which the python engine runs with no step
            # the budget sees.
            if _n in ("sep", "delimiter") and _v is not None and not (type(_v) is str and len(_v) == 1):
                _no("with a " + _n + " of more than one character")
        # The prelude's redirect hands back an injected table for a name it does not know (one table loaded and any
        # path): that frame is not the cell's, so with tables loaded the call asks.
        if (getattr(_main, "_ml_load_ns", None) or {}).get("tables"):
            _no("while this cell has tables loaded (the loader may answer with one of them)")
        if type(_src) is str:
            # pandas reads a str as a URL when it has a scheme (file:// included) and expands a leading ~: either would
            # read somewhere the path rule below never looked, so each asks before the path is judged.
            if "://" in _src or _is_url(_src) or _src.startswith("~"):
                _no("of a URL or a ~ path: it reads files under /files/ only")
            _p = os.path.normpath(os.path.join(os.getcwd(), _src))
            if not _p.startswith("/files/"):
                _no("of a path outside /files/")
            # A compressed file is decompressed by pandas from its suffix, so its bytes would not bound the parse.
            if _compression(_p, "infer") is not None:
                _no("of a compressed file")
            if os.path.realpath(_p) != _p:
                _no("of a path that leads out through a link")
            try:
                _st = os.stat(_p)
            except OSError:
                return      # pandas raises the error a full run gives (FileNotFoundError), inside
            if stat.S_ISREG(_st.st_mode):
                if _st.st_size > _cap:
                    _no("of a file over " + str(_cap >> 20) + " MB")
                _charge(_st.st_size)
        elif type(_src) is io.StringIO or type(_src) is io.BytesIO:
            if not _restricted.owned(_src):
                _no("of a buffer the cell did not make")
            if type(_src) is io.BytesIO:
                with _src.getbuffer() as _m:    # released at once: a live export would stop the buffer growing
                    _n = _m.nbytes
            else:
                _n = len(_src.getvalue())
            if _n > _cap:
                _no("of a buffer over " + str(_cap >> 20) + " MB")
            _charge(_n)
        else:
            _no("of a " + type(_src).__name__ + ": it takes a /files/ path or a StringIO/BytesIO the cell made")
    _restricted.allow_call(_f, True, _check)
    _restricted.allow_fresh(_f)
    restricted._ml_read_csv_check = _check      # for the rows that call it on its own
    return ""

def _ml_out_args(_restricted, restricted, _names):
    # Each function in DIALECT_OUT_ARGS writes into the array its out parameter is given, from C, where the ownership
    # check never sees it. So it is re-registered, lifted as load_manifests registered it, with a check that refuses out
    # bound to anything but None, by keyword or by position, before the fork's own entry check; the call asks. A
    # parameter the signature lacks is a reason, so every cell asks.
    import importlib, inspect, json
    _handed = restricted._ml_handed
    def _typed(args, kwargs, _at):
        return [*(() if _at is None else args[_at:_at + 1]), *([kwargs["dtype"]] if "dtype" in (kwargs or {}) else ())]
    for _mod, _name, _p in json.loads(${JSON.stringify(JSON.stringify(DIALECT_OUT_ARGS))}):
        try:
            _f = getattr(importlib.import_module(_mod), _name, None)
        except ImportError:     # the library is not loaded here, so load_manifests admitted nothing of it either
            continue
        if _f is None:
            continue
        try:
            _sig = inspect.signature(_f).parameters
        except (TypeError, ValueError):
            return f"{_mod}.{_name}: its signature cannot be read, so its out check cannot be placed"
        if _p not in _sig:
            return f"{_mod}.{_name} has no parameter {_p} in this numpy, so its out check cannot be placed"
        _at = list(_sig).index(_p) if _sig[_p].kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD) else None
        _own = restricted.entry_check(_name, False) if _name in restricted._ENTRY_CHECKED else None
        _type = list(_sig).index("dtype") if "dtype" in _sig and _sig["dtype"].kind is not inspect.Parameter.KEYWORD_ONLY else None
        def _check(func, self, args, kwargs, _name=_name, _p=_p, _at=_at, _own=_own, _type=_type):
            if (kwargs or {}).get(_p) is not None or (_at is not None and len(args) > _at and args[_at] is not None):
                raise restricted.NotInDialect(f"not in dialect: {_name}({_p}=…) writes into the array it is given")
            # numpy reads a mapping given as a dtype by keys of its own.
            _handed(_name, _typed(args, kwargs, _type))
            if _own is not None:
                _own(func, self, args, kwargs)
        _restricted.allow_call(_f, True, _check)
    # The other numpy functions the dialect lists that take a dtype. Where a numpy gives no signature that can be read,
    # every argument after the first is looked at; the one shipped gives one for each of them.
    import sys
    _np, _done = sys.modules.get("numpy"), [_n for _m, _n, _p in json.loads(${JSON.stringify(JSON.stringify(DIALECT_OUT_ARGS))}) if _m == "numpy"]
    for _name in _names if _np is not None else ():
        _f = getattr(_np, _name, None)
        if not callable(_f) or _name in _done:
            continue
        try:
            _sig = inspect.signature(_f).parameters
        except (TypeError, ValueError):
            if isinstance(_f, type):
                continue
            _sig = None
        if _sig is not None and "dtype" not in _sig:
            continue
        _type = None if _sig is None else list(_sig).index("dtype") if _sig["dtype"].kind is not inspect.Parameter.KEYWORD_ONLY else None
        _own = restricted.entry_check(_name, False) if _name in restricted._ENTRY_CHECKED else None
        def _check(func, self, args, kwargs, _name=_name, _own=_own, _type=_type, _rest=_sig is None):
            _handed(_name, [*(args[1:] if _rest else ()), *_typed(args, kwargs, _type)])
            if _own is not None:
                _own(func, self, args, kwargs)
        _restricted.allow_call(_f, True, _check)
    return ""

def _ml_os_reads(_restricted, restricted, _admitted):
    # The os subset (ruling 112): DIALECT_OS_READS' names of os, os.path, glob and pathlib, each callable registered
    # lifted, and the kinds they return readable. allow_module REPLACES a module's names, so each is the union with what
    # load_manifests admitted. A listing is charged where every one of them lists, in the file system's readdir
    # (listing-charge.ts), so glob's and walk's own scandir calls are paid too. A read is charged here, before it reads:
    # Path.read_text and read_bytes of a regular file, FILE_READ_STEPS + ceil(size / FILE_BYTES_PER_STEP). Not builtin open(): a file the
    # cell drops (open(p).read()) is finalized under the gate, where its C finalizer is refused and the refusal caught,
    # so the run is refused anyway; one it keeps is not data; and "with" is outside the node whitelist.
    # What a cell changes outside its namespace, the working directory and the environment, _ml_inside_run puts back
    # when the cell is refused.
    import glob, inspect, os, pathlib, posixpath, collections.abc as _cabc
    _lists = ${JSON.stringify(DIALECT_OS_READS)}
    _mods = {"os": os, "os.path": posixpath, "glob": glob, "pathlib": pathlib}
    for _name, _names in list(_lists.items()) + [("posixpath", _lists["os.path"])]:
        _restricted.allow_module(_name, sorted(set(_admitted.get(_name, [])) | set(_names)))
    def _cost(_p):
        # The steps reading _p whole costs, or a refusal: only a regular file is read (a device never ends).
        try:
            _s = os.stat(_p)
        except restricted.NotInDialect:
            raise
        except (OSError, TypeError, ValueError):
            return 0    # the call itself raises what the cell sees
        if _s.st_mode & 0o170000 != 0o100000:
            raise restricted.NotInDialect("not in dialect: reading " + repr(os.fspath(_p)) + ", which is not a regular file")
        return ${FILE_READ_STEPS} - (-_s.st_size // ${FILE_BYTES_PER_STEP})
    def _read_check(func, self, args, kwargs):
        _restricted.charge(_cost(self if self is not None else args[0]))
    for _name, _names in _lists.items():
        for _n in _names:
            _f = getattr(_mods[_name], _n)
            # pathlib's classes construct a path; os's (DirEntry, stat_result) are only returned.
            if callable(_f) and (not isinstance(_f, type) or _name == "pathlib"):
                _restricted.allow_call(_f, True, None)
    # The kinds the calls return. A scandir iterator and walk's and iglob's generators resume lifted, as they were made.
    _restricted.allow_kind(os.DirEntry, ["name", "path", "is_dir", "is_file", "is_symlink", "stat"])
    with os.scandir("/") as _it:
        _restricted.allow_kind(type(_it), ["__iter__", "__next__", "__enter__", "__exit__"])
    _restricted.allow_kind(os.stat_result, ["st_size", "st_mtime", "st_mode", "st_ctime", "st_atime"])
    _env = ["get", "keys", "items", "values", "update", "setdefault", "pop", "copy"]
    _restricted.allow_kind(type(os.environ), _env + ["[]", "__iter__", "__^"])
    for _n in _env:
        _f = inspect.getattr_static(type(os.environ), _n, None) or getattr(_cabc.MutableMapping, _n)
        _restricted.allow_call(getattr(_f, "__func__", _f), True, None)
    for _v in (_cabc.KeysView, _cabc.ItemsView, _cabc.ValuesView):
        _restricted.allow_kind(_v, ["__^"])
    # pathlib: Path's reads and scans, its dunders (/, str, ==) lifted; its properties read lifted by a dynamic rule.
    # Not Path.glob or rglob: each returns a map over a Path method that sets an attribute, which map calls from C under
    # the gate, and the gate refuses every attribute set. glob.glob and glob.iglob read the same names.
    _pm = ["iterdir", "exists", "is_dir", "is_file", "stat", "read_text", "read_bytes", "joinpath",
           "with_name", "with_suffix", "relative_to", "is_relative_to", "match", "as_posix", "resolve", "absolute"]
    _props = ["name", "suffix", "suffixes", "stem", "parent", "parents", "parts", "anchor"]
    for _c in (pathlib.PurePosixPath, pathlib.PosixPath):
        _restricted.allow_kind(_c, [_n for _n in _pm if hasattr(_c, _n)] + ["__^"])
        _restricted.allow_dynamic(_c, lambda obj, name, _p=frozenset(_props): name in _p)
        for _n in _pm:
            _f = inspect.getattr_static(_c, _n, None)
            if isinstance(_f, (staticmethod, classmethod)):
                _f = _f.__func__
            if callable(_f):
                _restricted.allow_call(_f, True, _read_check if _n in ("read_text", "read_bytes") else None)
    return ""
`, `_ml_dialect_setup(${JSON.stringify(files)})`);

/** Why a library may not take `_name` as its import name, or None: one plain identifier, never one that already imports
 *  (a module loaded or findable, the standard library's, or one reserved). */
const LIBRARY_NAME = /* python */ `
def _ml_library_name_refusal(_name, _reserved):
    import importlib.util, keyword, sys
    if not _name.isidentifier() or keyword.iskeyword(_name) or _name.startswith("_"):
        return "its name is not a plain module name (one identifier, not starting with _)"
    if (_name in sys.modules or _name in sys.stdlib_module_names or _name in _reserved
            or importlib.util.find_spec(_name) is not None):
        return "that name already imports something else"
    return None
`;

/** A pure-Python library the person approved for the dialect (READONLY_LIBRARY_MANIFEST.md, tier 3): its source, pinned
 *  to that source's sha256, and the names a cell may read off it. */
export interface DialectLibrary {
    /** The import name: one identifier, never one that already imports. */
    name: string;
    source: string;
    /** sha256 of `source` as UTF-8, hex. */
    sha256: string;
    names: string[];
}

/**
 * Load approved tier 3 libraries into the dialect, after `dialectSetup`. Each body is checked against the whitelist and
 * RUN inside the dialect (`mark`, `_restricted.run`), never imported by Python's own machinery, so a body that imports,
 * loops or opens anything is refused like a cell. What it leaves must carry no state from one run to the next: an object
 * made in the load run stays owned by every later run (measured on the pinned core, 2026-10-24), so a module-level list
 * or a mutable default would be written by later cells and remember. So every global must be a constant, a `def` of the
 * body with constant defaults, or exactly a module or name the gate admits an import of; `libraryShape` promised that. Only then is it registered (`sys.modules`,
 * `allow_module` with its listed names). A pin already loaded is skipped. The script's value is JSON, `[{name, why}]`,
 * `why` "" when loaded.
 * @param libs the libraries, each pinned
 * @param nodes the whitelist's AST node names
 * @param reserved import names a library may never take, though nothing has imported them yet: the dialect's modules and
 *   every package in the Pyodide lock, so a later `import scipy` on the full path is never handed a library instead
 */
export const libraryLoad = (libs: DialectLibrary[], nodes: string[], reserved: string[]): string => inOwnDict(/* python */ `${LIBRARY_NAME}
def _ml_library_load(_libs, _nodes, _reserved):
    import hashlib, json, sys, types, _restricted, restricted
    _state = sys.modules.setdefault("_ml_libraries", types.SimpleNamespace(pins={}))
    _loaded = _state.pins
    _admitted = getattr(_state, "admitted", {})
    def _imports():
        # What an admitted import may bind, read after the body ran its imports: the modules the gate admits, and
        # exactly the names it admits of each.
        _ids = {id(sys.modules[_m]) for _m in _admitted if _m in sys.modules}
        return _ids | {id(getattr(sys.modules[_m], _n)) for _m, _ns in _admitted.items() if _m in sys.modules
                       for _n in _ns if hasattr(sys.modules[_m], _n)}
    _const = (type(None), bool, int, float, complex, str, bytes)
    def _frozen(_x):
        if type(_x) in _const:
            return True
        if type(_x) in (tuple, frozenset):
            return all(_frozen(_y) for _y in _x)
        return False
    def _left(_k, _v, _imported):
        # Why the global _k cannot stay in the module, or None.
        if _frozen(_v) or id(_v) in _imported:
            return None
        if type(_v) is types.FunctionType and _v.__code__.co_flags & restricted.CO_RESTRICTED and _v.__closure__ is None:
            for _d in list(_v.__defaults__ or ()) + list((_v.__kwdefaults__ or {}).values()):
                if not _frozen(_d):
                    return "'" + _k + "' has a default that is not a constant, which would keep state from one run to the next"
            return None
        return "'" + _k + "' holds a " + type(_v).__name__ + ", which would keep state from one run to the next"
    def _one(_lib):
        _name, _src = _lib["name"], _lib["source"]
        if _loaded.get(_name) == _lib["sha256"]:
            return ""
        if _name in _loaded:
            return "a library of that name is already loaded at another pin; it changes when the sandbox restarts"
        _why = _ml_library_name_refusal(_name, _reserved)
        if _why:
            return _why
        if hashlib.sha256(_src.encode("utf-8")).hexdigest() != _lib["sha256"]:
            return "its source does not match its sha256 pin"
        try:
            restricted.check(_src, _nodes)
            _why = restricted._ml_names(_src, {}, frozenset(_nodes))
            if _why:
                raise _restricted.NotInDialect(_why)
            _code = restricted.mark(compile(_src, "<library " + _name + ">", "exec"))
            _ns = {"__name__": _name}
            _scans = restricted._ml_scan_values(_code)
            restricted._ml_scan_only(_scans)
            _restricted.run(_code, _ns, restricted.DEFAULT_BUDGET)
        except _restricted.NotInDialect as _e:
            return str(_e)
        except SyntaxError as _e:
            return "not in dialect: " + str(_e)
        except Exception as _e:
            return "its body raised " + type(_e).__name__ + ": " + str(_e)
        _imported = _imports()
        for _k, _v in _ns.items():
            if _k not in ("__name__", "__builtins__"):
                _why = _left(_k, _v, _imported)
                if _why:
                    return _why
        for _n in _lib["names"]:
            if not _n.isidentifier() or _n.startswith("__"):
                return "'" + _n + "' is not a name a cell may read"
            if _n not in _ns:
                return "it defines no '" + _n + "'"
            if not (_frozen(_ns[_n]) or type(_ns[_n]) is types.FunctionType):
                return "'" + _n + "' is not a function or a constant"
        _mod = types.ModuleType(_name)
        _mod.__dict__.update({_k: _v for _k, _v in _ns.items() if _k != "__builtins__"})
        sys.modules[_name] = _mod
        _restricted.allow_module(_name, list(_lib["names"]))
        _loaded[_name] = _lib["sha256"]
        restricted._ml_scan_always.update(_scans)
        return ""
    return json.dumps([{"name": _l["name"], "why": _one(_l)} for _l in _libs])
`, `_ml_library_load(${JSON.stringify(libs)}, frozenset(${JSON.stringify(nodes)}), frozenset(${JSON.stringify(reserved)}))`);

/**
 * The card's verdict on a library's source, DERIVED, nothing run (the coordinator's ruling B, 2026-10-24): the whitelist
 * check, then the MODULE SHAPE. The body may hold a docstring, imports of the dialect's own modules, `def`s (no decorator)
 * whose every default is an immutable literal, and assignments of an immutable literal (a scalar, str, bytes, or a tuple
 * of such) to one name. Anything else at the top level (a call, a list or dict, a loop, a comprehension, a class) is
 * refused by line: it would run code at load or leave state a later run could write. `libraryLoad`'s check after the
 * load enforces the same, so the two must agree. The script's value is JSON, `{why, defs: [{name, signature}],
 * constants}`, `why` "" when it is admitted.
 * @param name the import name asked for
 * @param source the module's source
 * @param nodes the whitelist's AST node names
 * @param reserved import names no library may take (as `libraryLoad`'s)
 */
export const libraryShape = (name: string, source: string, nodes: string[], reserved: string[]): string => inOwnDict(/* python */ `${LIBRARY_NAME}
def _ml_library_shape(_name, _src, _nodes, _reserved):
    import ast, json, sys, _restricted, restricted
    # The gate's own import tables, as dialectSetup's load_manifests registered them: module -> the names it admits.
    _modules = getattr(sys.modules.get("_ml_libraries"), "admitted", None)
    if _modules is None:
        return json.dumps({"why": "the dialect is not loaded in this sandbox", "defs": [], "constants": []})
    def _out(_why, _defs=(), _consts=()):
        return json.dumps({"why": _why, "defs": list(_defs), "constants": list(_consts)})
    _why = _ml_library_name_refusal(_name, _reserved)
    if _why:
        return _out(_why)
    try:
        restricted.check(_src, _nodes)
        _tree = ast.parse(_src)
    except _restricted.NotInDialect as _e:
        return _out(str(_e))
    except SyntaxError as _e:
        return _out("not in dialect: " + str(_e))
    def _literal(_v):
        if isinstance(_v, ast.Constant):
            return True
        if isinstance(_v, ast.UnaryOp) and isinstance(_v.op, (ast.USub, ast.UAdd)) and isinstance(_v.operand, ast.Constant) \
                and type(_v.operand.value) in (int, float, complex):
            return True
        return isinstance(_v, ast.Tuple) and all(_literal(_x) for _x in _v.elts)
    _defs, _consts = [], []
    for _i, _st in enumerate(_tree.body):
        _at = "line " + str(_st.lineno) + ": "
        if _i == 0 and isinstance(_st, ast.Expr) and isinstance(_st.value, ast.Constant) and isinstance(_st.value.value, str):
            continue
        if isinstance(_st, ast.Import):
            for _al in _st.names:
                if _al.name not in _modules:
                    return _out(_at + "an import of " + _al.name + ", which the dialect does not admit")
        elif isinstance(_st, ast.ImportFrom):
            if _st.level or _st.module not in _modules:
                return _out(_at + "an import from " + ("." * _st.level) + str(_st.module or "") + ", which the dialect does not admit")
            for _al in _st.names:
                if _al.name not in _modules[_st.module]:
                    return _out(_at + "an import of " + _st.module + "." + _al.name + ", which the dialect does not admit")
        elif isinstance(_st, ast.FunctionDef):
            if _st.decorator_list:
                return _out("line " + str(_st.decorator_list[0].lineno) + ": a decorated def, which would run the decorator at load")
            for _d in _st.args.defaults + [_d for _d in _st.args.kw_defaults if _d is not None]:
                if not _literal(_d):
                    return _out(_at + "a default of " + _st.name + " that is not an immutable literal, which would keep state from one run to the next")
            _defs.append({"name": _st.name, "signature": ast.unparse(_st.args)})
        elif isinstance(_st, ast.Assign):
            # Not an annotated one: under 3.14 a module-level annotation leaves a set (__conditional_annotations__).
            _targets = _st.targets
            if len(_targets) != 1 or not isinstance(_targets[0], ast.Name) or not _literal(_st.value):
                return _out(_at + "an assignment that is not one name bound to an immutable literal (a scalar, str, bytes, or a tuple of such)")
            _consts.append(_targets[0].id)
        else:
            return _out(_at + "a " + type(_st).__name__ + " at the top level, which would run code at load")
    return _out("", _defs, _consts)
`, `_ml_library_shape(${JSON.stringify(name)}, ${JSON.stringify(source)}, frozenset(${JSON.stringify(nodes)}), frozenset(${JSON.stringify(reserved)}))`);
