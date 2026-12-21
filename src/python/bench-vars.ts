// bench-vars.ts — the Python that lists a bench namespace's variables, with a bounded one-line value for each.

import { PY_VAR_REPR_FAILED, PY_VAR_REPR_GRACE_MS, PY_VAR_REPR_MAX, PY_VAR_REPR_MS, PY_VAR_REPR_TOTAL_MS } from "./python-env";

/**
 * The script the worker runs, in a PRIVATE globals dict holding only `_ns` (the bench namespace), to list its variables as
 * JSON text `[{ name, type, repr? }]`. Nothing is bound in the namespace and `_` is untouched: the helpers live in that
 * private dict.
 *
 * With `values`, each variable is drawn the way a debugger's variables pane draws it; this follows the behaviour of pydevd's
 * `SafeRepr` (what Jupyter's debugger shows), written afresh here. A builtin container (tuple, list, set, frozenset, deque,
 * dict, OrderedDict) with its own repr is walked element by element, lazily, with a cap per level (60, then 20) and two levels
 * deep, and the walk stops once the drawn text passes `PY_VAR_REPR_MAX`, so a list of ten million items is never repr'd whole.
 * A str or bytes is cut in the middle past a length. A list, tuple, set, frozenset, dict or bytearray that the walk does not
 * own (a Counter, a defaultdict, a subclass with its own `__repr__`) and that is over the cap, or holds one that is, is shown
 * as `<Type, len() = N>`. Anything else gets plain `repr()`, so a person's own `__repr__` runs, once per drawn element, as in
 * Jupyter; numpy and pandas summarise themselves. A `__repr__` that raises is shown as `PY_VAR_REPR_FAILED`.
 *
 * Time is bounded by `sys.monitoring`: past the deadline a callback on a call or loop jump raises ONCE, then nothing raises for
 * `PY_VAR_REPR_GRACE_MS` so the person's `finally` and context-manager exits put back what they changed, then every call and
 * jump raises, so a `__repr__` that swallows the exception in a loop still ends. A value whose deadline fired is the placeholder
 * even if its repr returned in the grace. The cleanup runs in the cut loop's own frame too (the core carries the fix for CPython
 * gh-152375). State can stay changed after a value whose deadline fired when its cleanup outlasts the grace, when it changed state
 * with no cleanup, or when it holds a lock: nothing is saved and put back. A single call into C is not interruptible. The tool id
 * (3, else 4) is taken and freed in a `finally`; when neither is free there is no bound, so every value is `PY_VAR_REPR_FAILED`.
 * @param values whether to compute values at all (the bench's own tab; a run's manifest is names and types only)
 * @param hide names that are not the person's (the prelude's)
 * @returns the Python source, ending in the JSON text as its last expression
 */
export function benchVarsScript(values: boolean, hide: string[]): string {
    return `import json as _jv, sys as _sys, time as _tm, collections as _co
_hide = set(${JSON.stringify(hide)})
_values = ${values ? "True" : "False"}
_MAX, _FAILED, _EACH, _ALL, _GRACE = ${PY_VAR_REPR_MAX}, ${JSON.stringify(PY_VAR_REPR_FAILED)}, ${PY_VAR_REPR_MS} / 1000, ${PY_VAR_REPR_TOTAL_MS} / 1000, ${PY_VAR_REPR_GRACE_MS} / 1000
_CAPS = (60, 20)
_STR_INNER, _STR_OUTER = 128, 2 ** 16
_WALK = ((tuple, "(", ")", True), (list, "[", "]", False), (frozenset, "frozenset({", "})", False), (set, "{", "}", False), (_co.deque, "deque([", "])", False))
_DICTS = ((dict, "{", "}", "", ": ", ""), (_co.OrderedDict, "OrderedDict([", "])", "(", ", ", ")"))
_LONG = (list, tuple, bytearray, range, dict, set, frozenset)

class _Late(BaseException): pass

def _long(o, lv):
    try:
        if not isinstance(o, _LONG) or isinstance(o, range): return False
        if lv >= len(_CAPS) or len(o) > _CAPS[lv]: return True
        return any(_long(i, lv + 1) for i in ((*o, *o.values()) if isinstance(o, dict) else o))
    except Exception:
        return True

def _mid(s, limit):
    if len(s) <= limit: return s
    return s[:max(1, 2 * limit // 3)] + "..." + s[-max(1, limit // 3):]

def _str(o, lv):
    limit = _STR_INNER if lv else _STR_OUTER
    if len(o) <= limit:
        yield repr(o)
        return
    head, tail = repr(o[:max(1, 2 * limit // 3)])[:-1], repr(o[-max(1, limit // 3):])
    yield head + "..." + tail[tail.index(tail[-1]) + 1:]

def _seq(o, lv, pre, suf, comma):
    yield pre
    if lv >= len(_CAPS):
        yield "..."
    else:
        n = 0
        for item in o:
            if n >= _CAPS[lv]:
                yield ", ..." if n else "..."
                break
            if n: yield ", "
            n += 1
            yield from _parts(item, 100 if item is o else lv + 1)
        else:
            if comma and n == 1: yield ","
    yield suf

def _map(o, lv, pre, suf, ipre, sep, isuf):
    if not o:
        yield pre + suf
        return
    if lv >= len(_CAPS):
        yield pre + "..." + suf
        return
    yield pre
    n = 0
    for key in list(o):
        if n >= _CAPS[lv]:
            yield ", ..."
            break
        if n: yield ", "
        n += 1
        yield ipre
        yield from _parts(key, lv + 1)
        yield sep
        try: item = o[key]
        except Exception: yield "<?>"
        else: yield from _parts(item, 100 if item is o else lv + 1)
        yield isuf
    yield suf

def _parts(o, lv):
    t = type(o)
    own = t.__repr__
    for ty, pre, suf, comma in _WALK:
        if isinstance(o, ty) and own is ty.__repr__:
            yield from _seq(o, lv, pre, suf, comma)
            return
    for ty, pre, suf, ipre, sep, isuf in _DICTS:
        if isinstance(o, ty) and own is ty.__repr__:
            yield from _map(o, lv, pre, suf, ipre, sep, isuf)
            return
    if (isinstance(o, str) and own is str.__repr__) or (isinstance(o, bytes) and own is bytes.__repr__):
        yield from _str(o, lv)
        return
    if _long(o, lv):
        try: yield "<" + t.__name__ + ", len() = " + str(len(o)) + ">"
        except Exception: yield "<" + t.__name__ + ">"
        return
    try: r = repr(o)
    except Exception: r = _FAILED
    yield _mid(r, _STR_INNER if lv else _STR_OUTER)

def _draw(x):
    out, n = [], 0
    for p in _parts(x, 0):
        out.append(p)
        n += len(p)
        if n > _MAX: break
    s = " ".join("".join(out).split())
    return s if len(s) <= _MAX else s[:_MAX - 1] + "\\u2026"

_mon = _sys.monitoring
_tool = None
for _t in (3, 4):
    try:
        _mon.use_tool_id(_t, "wml-vars")
        _tool = _t
        break
    except ValueError: pass
_dl, _tick, _spent = [0.0], [0], [0.0]

def _cb(code, *a):
    if code is _one_code: return
    _tick[0] += 1
    d = _dl[0]
    if d > 0:
        if _tick[0] & 31 == 0 and _tm.perf_counter() > d:
            _dl[0] = -(_tm.perf_counter() + _GRACE)   # fired: raise once, then the grace for the person's cleanup
            raise _Late()
    elif d < 0 and _tm.perf_counter() > -d:
        raise _Late()   # past the grace: every event raises

def _one(x):
    if _spent[0] >= _ALL or _tool is None: return _FAILED   # no free tool id: no bound, so no value
    start = _tm.perf_counter()
    _dl[0] = start + _EACH
    _mon.set_events(_tool, _EV)
    try:
        r = _draw(x)
        return _FAILED if _dl[0] < 0 else r   # its deadline fired: a repr that swallowed it and returned is not shown
    except (Exception, _Late):
        return _FAILED
    finally:
        _mon.set_events(_tool, 0)
        _dl[0] = 0.0
        _spent[0] += _tm.perf_counter() - start

_one_code = _one.__code__
_EV = _mon.events.PY_START | _mon.events.PY_RESUME | _mon.events.JUMP
out = []
try:
    if _tool is not None:
        for _e in (_mon.events.PY_START, _mon.events.PY_RESUME, _mon.events.JUMP): _mon.register_callback(_tool, _e, _cb)
    for _k, _v in sorted(_ns.items()):
        if _k.startswith("_") or _k in _hide: continue
        _e = {"name": _k, "type": type(_v).__name__}
        if _values: _e["repr"] = _one(_v)
        out.append(_e)
finally:
    if _tool is not None:
        _mon.set_events(_tool, 0)
        _mon.clear_tool_id(_tool)   # callbacks and any local events, then the id goes back
        _mon.free_tool_id(_tool)
_jv.dumps(out)`;
}
