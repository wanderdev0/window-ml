// python-dialect-callers.ts — which callables a cell inside the Python dialect may hand to something that calls them, and the names that ask when it reads them.

/** Builtins that call an argument, as [name, positional index of the callable or null, keyword or null]. Each is
 *  registered with a check: the callable is None, the cell's own function, or in `DIALECT_CALLABLE_ARGS`. */
export const DIALECT_CALLERS: [string, number | null, string | null][] = [
    ["map", 0, null],
    ["filter", 0, null],
    ["sorted", null, "key"],
    ["min", null, "key"],
    ["max", null, "key"],
];

/** The builtins a cell may hand to a caller, each with why it is safe there: matched by identity, and none calls an
 *  argument or a method a cell could supply (a cell makes no class). A builtin that itself calls an argument (map, sorted)
 *  is never here, nor one whose own call carries a check (range). */
export const DIALECT_CALLABLE_ARGS: Record<string, string> = {
    abs: "a new number", bool: "a truth value", chr: "a new one-character string", float: "a new number",
    frozenset: "a new set of the items", int: "a new number", len: "a count", list: "a new list of the items",
    ord: "a code point", repr: "a new string", round: "a new number", set: "a new set of the items",
    str: "a new string", sum: "adds the items into a new value", tuple: "a new tuple of the items",
};

/** pandas methods that call an argument or build with a class they are given: every callable reached in their arguments,
 *  a class included, is the cell's own function or in `DIALECT_CALLABLE_ARGS` (or dict, for to_dict's `into`). Every
 *  other listed pandas method refuses a callable argument that is not a class or the cell's own function. */
export const DIALECT_PANDAS_CALLERS = ["agg", "aggregate", "apply", "applymap", "assign", "get", "groupby", "map", "pipe",
    "rename", "sort_values", "to_dict", "to_string", "transform"];

/**
 * The Python `dialectSetup` runs around `load_manifests`. `_ml_callers_before` makes the fork's `entry_check` (the check
 * of every listed pandas method) also judge callable arguments; `_ml_callers_after` registers the builtins that call an
 * argument and `list.sort`, and leaves `restricted._ml_names`, which `_ml_inside_run` asks before a cell starts.
 */
export const CALLERS_SETUP = /* python */ `
def _ml_stored(_x):
    # What an array, or an object of pandas, holds as DATA: a list, or None for a value of another kind. Read from the
    # object's own fields and numpy's C methods, never through a pandas method or property: those are Python an approved
    # cell can replace, and a check must not run what it checks. A field that is not where it should be raises LookupError.
    import sys, types
    _np, _pd = sys.modules.get("numpy"), sys.modules.get("pandas")
    _t = type(_x)
    if _np is None:
        return None
    if issubclass(_t, _np.ndarray):
        return [_np.ndarray.tolist(_x)] if _np.ndarray.dtype.__get__(_x).hasobject else []
    if issubclass(_t, _np.void):
        return [_np.void.item(_x)] if _np.void.dtype.__get__(_x).hasobject else []
    if _pd is None or not any(str(type.__getattribute__(_k, "__module__")).startswith("pandas.core.") or _k.__name__ in ("NDFrame", "Index", "NDFrameIndexerBase") for _k in _t.__mro__):
        return None
    def _fields(_o):
        try:
            return object.__getattribute__(_o, "__dict__")
        except AttributeError:
            return {}
    def _field(_o, _n):
        if _n in _fields(_o):
            return _fields(_o)[_n]
        for _k in type(_o).__mro__:
            _d = type.__getattribute__(_k, "__dict__").get(_n)
            if type(_d) in (types.GetSetDescriptorType, types.MemberDescriptorType):
                return _d.__get__(_o)
        raise LookupError(_n)
    if issubclass(_t, _pd.core.generic.NDFrame):
        _m = _field(_x, "_mgr")
        return [*_field(_m, "axes"), *(_field(_b, "values") for _b in _field(_m, "blocks"))]
    if issubclass(_t, _pd.arrays.StringArray):
        return []       # only strings and NA, checked when it is made
    _out = [_v for _n, _v in _fields(_x).items() if _n != "_cache" and not (
        type(_v) in (types.FunctionType, types.MethodType) and str(_v.__module__).startswith("pandas."))]
    for _n in ("obj", "_ndarray", "_dtype"):
        try:
            _out.append(_field(_x, _n))
        except LookupError:
            pass
    return _out

def _ml_callers_before(_restricted, restricted):
    import builtins, types
    if hasattr(restricted, "_ml_judge"):
        return
    _fixed = [getattr(builtins, _n) for _n in ${JSON.stringify(Object.keys(DIALECT_CALLABLE_ARGS))}]
    _pandas = frozenset(${JSON.stringify(DIALECT_PANDAS_CALLERS)})
    def _judge(_name, _f):
        # By identity, never by ==: a full cell's object can compare equal to anything.
        if _f is None or restricted.own_function(_f) or any(_f is _x for _x in _fixed):
            return
        raise restricted.NotInDialect(f"not in dialect: {_name}() is handed a callable that is not the program's own "
                                      f"function ({getattr(_f, '__name__', None) or type(_f).__name__})")
    def _reach(_x, _seen):
        # _x and what it holds: containers, their keys, and the object values of an array, series or index.
        if id(_x) in _seen:
            return
        _seen[id(_x)] = _x
        yield _x
        _held = ()
        if isinstance(_x, dict):
            _held = list(_x.keys()) + list(_x.values())
        elif isinstance(_x, (list, tuple, set, frozenset)) or type(_x).__name__ in ("deque", "dict_values", "dict_keys", "dict_items"):
            _held = list(_x)
        else:
            _held = _stored(_x) or ()
        for _y in (_held if isinstance(_held, (list, tuple)) else (_held,)):
            yield from _reach(_y, _seen)
    _stored = _ml_stored
    _own_check = restricted.entry_check
    def entry_check(name, method, arguments=True):
        _inner = _own_check(name, method, arguments)
        def check(func, self, args, kwargs):
            _inner(func, self, args, kwargs)
            _a = list(args if self is not None or not method else args[1:]) + list((kwargs or {}).values())
            if method and name in _pandas:
                for _v in _a:
                    for _x in _reach(_v, {}):
                        if callable(_x) and not (name == "to_dict" and _x is dict):
                            _judge(name, _x)
            else:
                for _x in _a:
                    if callable(_x) and not isinstance(_x, type):
                        _judge(name, _x)
        return check
    restricted.entry_check = entry_check
    restricted._ml_judge = _judge

def _ml_callers_after(_restricted, restricted, _admitted, _refused):
    import builtins, os
    _judge = restricted._ml_judge
    def _caller(_name, _at, _kw):
        def _check(func, self, args, kwargs):
            if _at is not None and len(args) > _at:
                if args[_at] is None and _name == "map":
                    return      # map itself raises what the cell sees
                _judge(_name, args[_at])
            if _kw is not None:
                _judge(_name, (kwargs or {}).get(_kw))
        return _check
    for _name, _at, _kw in ${JSON.stringify(DIALECT_CALLERS).replaceAll("null", "None")}:
        _restricted.allow_call(getattr(builtins, _name), False, _caller(_name, _at, _kw))
    # xs.sort(key=f) hands the call the method itself, which carries this check. A read of it as a value, or a call with
    # * or **, hands over a bound method that does not: _ml_sort_value refuses both before the cell starts.
    _restricted.allow_call(list.sort, False, _caller("sort", None, "key"))
    # type(x) names a type; its three-argument form makes a class.
    def _type_check(func, self, args, kwargs):
        if len(args) != 1 or kwargs:
            raise restricted.NotInDialect("not in dialect: type() with more than one argument")
    _restricted.allow_call(type, False, _type_check)
    # os.walk calls its onerror.
    def _walk_check(func, self, args, kwargs):
        _judge("walk", args[2] if len(args) > 2 else (kwargs or {}).get("onerror"))
    _restricted.allow_call(os.walk, True, _walk_check)
    restricted._ml_names = _ml_names_check(restricted, _admitted, frozenset(_refused))
    return ""

def _ml_names_check(restricted, _admitted, _refused):
    import ast, builtins, collections, decimal, itertools, operator, functools, sys, types
    _context, _thread_context = decimal.Context, decimal.getcontext
    _scalar = {type(None), bool, int, float, complex, str, bytes, range}
    _iters = (map, filter, zip, enumerate, reversed, type(iter(int, 1))) + tuple(
        _t for _t in vars(itertools).values() if isinstance(_t, type))
    _c_method = (types.MethodDescriptorType, types.ClassMethodDescriptorType, types.WrapperDescriptorType,
                 types.MethodWrapperType, functools.partial, operator.methodcaller)
    def _codes(_co):
        yield _co
        for _k in _co.co_consts:
            if type(_k) is types.CodeType:
                yield from _codes(_k)
    def _sort_value(_co):
        # The line where .sort is read other than to call it directly, else 0.
        import dis
        for _c in _codes(_co):
            if "sort" in _c.co_names:
                for _i in dis.get_instructions(_c):
                    if _i.opname == "LOAD_ATTR" and _i.argval == "sort" and not _i.arg & 1:
                        return _i.positions.lineno or 1
        return 0
    def _loads(_co):
        import dis
        for _c in _codes(_co):
            for _i in dis.get_instructions(_c):
                if _i.opname in ("LOAD_GLOBAL", "LOAD_NAME"):
                    yield _i.argval, (_i.positions.lineno or 0, _i.positions.col_offset or 0)
    def _cell_class(_k):
        # A class no loaded module holds under its own name: one a full cell wrote (its __module__ says builtins there).
        return getattr(sys.modules.get(_k.__module__), _k.__qualname__.split(".")[0], None) is None
    def _held(_root):
        # What a value holds that a call the gate allows would run unjudged or set flags on, or None: a decimal context
        # that is not this cell's, a C method already bound to its
        # receiver or read off its class, a builtin the dialect does not admit, an iterator that calls a function when
        # it is read. Containers, object arrays, a defaultdict's factory and what a function closes over or names are
        # followed.
        _np = sys.modules.get("numpy")
        _np_iters = () if _np is None else (_np.flatiter, _np.nditer, _np.broadcast, _np.ndenumerate)
        _stack, _seen = [_root], {}
        while _stack:
            _x = _stack.pop()
            _t = type(_x)
            if _t in _scalar or id(_x) in _seen:
                continue
            _seen[id(_x)] = _x
            # A decimal context other than the one this cell runs under, whose flags the run puts back.
            if issubclass(_t, _context) and _x is not _thread_context():
                return "a decimal context"
            if issubclass(_t, types.BuiltinFunctionType):
                _n = _x.__name__
                if isinstance(_x.__self__, types.ModuleType):
                    if _x.__self__ is builtins and _n not in _refused and hasattr(builtins, _n):
                        continue
                    if any(_n in _names and getattr(sys.modules.get(_m), _n, None) is _x for _m, _names in _admitted.items()):
                        continue
                return "the builtin " + _n
            if issubclass(_t, _c_method):
                return "the builtin " + str(getattr(_x, "__name__", _t.__name__))
            if issubclass(_t, _iters + _np_iters):
                return "a " + _t.__name__ + " iterator"
            if _np is not None and (_t is _np.vectorize or _t is _np.ufunc and getattr(_np, _x.__name__, None) is not _x):
                return "a function made into a " + _t.__name__
            if issubclass(_t, dict):
                if issubclass(_t, collections.defaultdict) and not isinstance(_x.default_factory, type):
                    _stack.append(_x.default_factory)
                _stack.extend(dict.keys(_x)); _stack.extend(dict.values(_x))
            elif issubclass(_t, (list, tuple, set, frozenset, collections.deque)):
                # Read with the base class's own iterator: a subclass's __iter__ is code of its own.
                _base = next(_b for _b in (list, tuple, set, frozenset, collections.deque) if issubclass(_t, _b))
                if not set(map(type, _base.__iter__(_x))) <= _scalar:
                    _stack.extend(_base.__iter__(_x))
            elif _t is types.FunctionType:
                if _sort_value(_x.__code__):
                    return "a function that reads .sort as a value"
                _stack.extend(_x.__defaults__ or ()); _stack.extend((_x.__kwdefaults__ or {}).values())
                for _c in _x.__closure__ or ():
                    try:
                        _stack.append(_c.cell_contents)
                    except ValueError:
                        pass
                _g = _x.__globals__
                for _c in _codes(_x.__code__):
                    _stack.extend(_g[_n] for _n in _c.co_names if _n in _g)
            elif _t is types.MethodType:
                _stack.extend((_x.__func__, _x.__self__))
            elif not issubclass(_t, (type, types.ModuleType)) and _cell_class(_t):
                # An instance of a class a full cell wrote: its class's own special methods may be builtins.
                for _k in _t.__mro__:
                    if _cell_class(_k):
                        _stack.extend(_v for _n, _v in vars(_k).items() if _n.startswith("__") and callable(_v) and not isinstance(_v, type))
            else:
                try:
                    _stack.extend(_ml_stored(_x) or ())
                except LookupError:
                    return "a " + _t.__name__ + " whose contents cannot be read"
        return None
    def _targets(_t):
        # The names an assignment target binds. A subscript or attribute target binds none, and a comprehension inside
        # one binds only its own.
        if isinstance(_t, ast.Name):
            return [_t.id]
        if isinstance(_t, (ast.Tuple, ast.List)):
            return [_n for _e in _t.elts for _n in _targets(_e)]
        return _targets(_t.value) if isinstance(_t, ast.Starred) else []
    def _bound_at(_src):
        # Where each name a cell binds for certain is bound: a plain top-level assignment, def or import.
        _at, _gone = {}, set()
        _tree = ast.parse(_src)
        for _s in _tree.body:
            _names = []
            if isinstance(_s, ast.Assign):
                _names = [_n for _t in _s.targets for _n in _targets(_t)]
            elif isinstance(_s, ast.AnnAssign) and _s.value is not None and isinstance(_s.target, ast.Name):
                _names = [_s.target.id]
            elif isinstance(_s, ast.FunctionDef):
                _names = [_s.name]
            elif isinstance(_s, (ast.Import, ast.ImportFrom)):
                _names = [_a.asname or _a.name.split(".")[0] for _a in _s.names]
            # Everything a statement evaluates comes before it binds. Only a plain def's body runs later, so its name
            # counts from its first body statement: its defaults and annotations are reads like any other. A decorator
            # may call the body before the name is bound, so a decorated def counts from its end.
            _plain = isinstance(_s, ast.FunctionDef) and not _s.decorator_list
            _pos = (_s.body[0].lineno, _s.body[0].col_offset) if _plain else (_s.end_lineno, _s.end_col_offset)
            for _n in _names:
                _at.setdefault(_n, _pos)
        for _n in ast.walk(_tree):
            if isinstance(_n, ast.Name) and isinstance(_n.ctx, ast.Del):
                _gone.add(_n.id)
        return _at, _gone
    def _reads(_src, _co):
        # Every read of a name in the cell's namespace: (name, position, whether the cell has bound it by then, whether
        # the cell deletes it anywhere). Which reads those are is the compiler's answer, not this code's. Only what
        # _bound_at can place counts as bound, so a name bound any other way asks.
        _at, _gone = _bound_at(_src)
        for _n, _pos in _loads(_co):
            yield _n, _pos, _n in _at and _at[_n] <= _pos and _n not in _gone, _n in _gone
    def _check(_src, _ns, _nodes):
        # Why the cell must ask before it starts, or None: the first name it reads that is a refused builtin (and not a
        # value of its own), or that holds a C callable (_held); and .sort read as a value. A cell that does not compile
        # is left to run_cell, which says why.
        try:
            _co = restricted.compile_cell(_src, nodes=_nodes)
        except (SyntaxError, ValueError, RecursionError, restricted.NotInDialect):
            return None
        _ln = _sort_value(_co)
        if _ln:
            return "not in dialect: .sort read other than to call it, or called with * or ** (line " + str(_ln) + ")"
        _known = {}
        for _n, _pos, _mine, _deleted in _reads(_src, _co):
            if _n in _refused and not _n.startswith("__") and not _mine and (_n not in _ns or _deleted):
                return "not in dialect: the name " + _n + " (line " + str(_pos[0]) + ")"
            if _n in _ns and not _mine:
                if _n not in _known:
                    _known[_n] = _held(_ns[_n])
                if _known[_n]:
                    return "not in dialect: the name " + _n + ", which holds " + _known[_n] + " (line " + str(_pos[0]) + ")"
        return None
    return _check
`;
