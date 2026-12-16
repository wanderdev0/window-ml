// bench-vars.ts — the Python that lists a bench namespace's variables, with a bounded one-line repr of each.

import { PY_VAR_REPR_FAILED, PY_VAR_REPR_MAX, PY_VAR_REPR_MS, PY_VAR_REPR_TOTAL_MS } from "./python-env";

/**
 * The script the worker runs, in a PRIVATE globals dict holding only `_ns` (the bench namespace), to list its variables as
 * JSON text `[{ name, type, repr? }]`. Nothing is bound in the namespace and `_` is untouched: the helpers live in that
 * private dict, and the interpreter's trace function, which bounds a repr's time, is put back as it was found.
 *
 * With `values` the repr is `reprlib`'s, with small limits, so a long list, dict or string is cut while it is built. It is
 * never the person's own: a class in the type's MRO defined in the cell (no `__module__`, or `__main__`, or whose
 * `__repr__` is a function of the namespace itself) is shown by type alone, with no `repr` key, also when it sits inside a
 * list. A `__repr__` that raises, or that runs past the time bound (a Python-level trace check, so a loop in Python ends,
 * a single C call does not), shows `PY_VAR_REPR_FAILED`.
 * @param values whether to compute reprs at all (the bench's own tab; a run's manifest is names and types only)
 * @param hide names that are not the person's (the prelude's)
 * @returns the Python source, ending in the JSON text as its last expression
 */
export function benchVarsScript(values: boolean, hide: string[]): string {
    return `import json as _jv, reprlib as _rl, builtins as _bi, sys as _sys, time as _tm
_hide = set(${JSON.stringify(hide)})
_values = ${values ? "True" : "False"}
_MAX, _FAILED, _EACH, _ALL = ${PY_VAR_REPR_MAX}, ${JSON.stringify(PY_VAR_REPR_FAILED)}, ${PY_VAR_REPR_MS} / 1000, ${PY_VAR_REPR_TOTAL_MS} / 1000

class _Late(BaseException): pass

def _mine(tp):
    for k in tp.__mro__:
        if not (k.__flags__ & 512): continue   # a built-in or extension type: ours to ask
        d = k.__dict__
        for nm in ("__repr__", "__str__"):
            f = d.get(nm)
            if f is None: continue
            m = d.get("__module__", "__main__")
            if m == "__main__" or (m != "wml_ml" and getattr(f, "__globals__", None) is _ns): return True   # wml_ml: the ml facade's handles
    return False

class _R(_rl.Repr):
    def __init__(self):
        super().__init__()
        self.maxlevel, self.maxlist, self.maxtuple, self.maxset, self.maxfrozenset = 2, 6, 6, 6, 6
        self.maxdict, self.maxdeque, self.maxarray, self.maxstring, self.maxlong, self.maxother = 4, 6, 6, _MAX, 20, _MAX
    def repr1(self, x, level):
        if _mine(type(x)): return "<" + type(x).__name__ + ">"
        return super().repr1(x, level)
    def repr_instance(self, x, level): return _bi.repr(x)   # no try: a raise is the caller's to see

_rep = _R()
_spent = [0.0]

def _one(x):
    start = _tm.perf_counter()
    if _spent[0] >= _ALL: return _FAILED
    deadline = start + _EACH
    def tr(frame, event, arg):
        if _tm.perf_counter() > deadline: raise _Late()
        return tr
    old = _sys.gettrace()
    _sys.settrace(tr)
    try:
        s = _rep.repr(x)
    except (Exception, _Late):
        return _FAILED
    finally:
        _sys.settrace(old)
        _spent[0] += _tm.perf_counter() - start
    s = " ".join(s.split())
    return s if len(s) <= _MAX else s[:_MAX - 1] + "\\u2026"

_out = []
for _k, _v in sorted(_ns.items()):
    if _k.startswith("_") or _k in _hide: continue
    _e = {"name": _k, "type": type(_v).__name__}
    if _values and not _mine(type(_v)): _e["repr"] = _one(_v)
    _out.append(_e)
_jv.dumps(_out)`;
}
