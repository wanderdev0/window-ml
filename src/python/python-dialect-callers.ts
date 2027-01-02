// python-dialect-callers.ts — which callables a cell inside the Python dialect may hand to something that calls them, and the names that ask when it reads them.

import { ML_POINT_TYPES } from "./ml-points";
import { ZONE_SETUP } from "./python-dialect-zone";

/** Builtins that call an argument, as [name, positional index of the callable or null, keyword or null]. Each is
 *  registered with a check: the callable is None, the cell's own function, in `DIALECT_CALLABLE_ARGS`, or a class in
 *  `DIALECT_ONE_ARG_CLASSES` where the call hands it one argument. */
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

/** Classes of the standard library a cell may hand to a caller that passes it exactly ONE argument, each with why it is
 *  safe there: `map` with one iterable, `key=`, and the methods in `DIALECT_ONE_VALUE_METHODS`. Matched by identity with
 *  the class recorded when the dialect is set up. A second argument (a decimal context) would be another call, so every
 *  other caller asks. */
export const DIALECT_ONE_ARG_CLASSES: Record<string, string> = {
    "decimal.Decimal": "reads the C value of a number, a string or a tuple and refuses any other type; it calls nothing of its argument, and the context flags it sets are put back",
};

/** The pandas methods that hand a function one value per call when it is their only argument, by the class of the
 *  receiver (read in pandas 3.0.2): each element, or each category of a categorical column, used or not; never the
 *  Series. `map` also takes `na_action`. */
export const DIALECT_ONE_VALUE_METHODS: Record<string, string[]> = { Series: ["map", "apply"], DataFrame: ["map"] };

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
# A CHECK RUNS NOTHING OF WHAT IT CHECKS. A class an approved cell wrote can answer isinstance (its __class__), a class
# attribute (its metaclass), a truth test, a comparison, a hash or str() with code of its own, and a check runs outside
# the gate. So a value is asked for type(x) only, a class is found by id() among those loaded before any cell ran
# (restricted._ml_known), and what a class says of itself is read with type's own descriptors.
# The standard library's classes too are read from a copy of each module's names, made here, not from the module.
import types as _ml_types
_ml_std = {_n: _ml_types.SimpleNamespace(**vars(__import__(_n))) for _n in ("types", "collections", "datetime", "decimal", "fractions", "gc", "pathlib", "re")}
del _ml_types

def _ml_fact(_t, _n):
    # A fact of a class (__mro__, __dict__, __name__, __module__) as type stores it; text that is not plain text is "".
    _v = type.__dict__[_n].__get__(_t)
    return (str.__str__(_v) if issubclass(type(_v), str) else "") if _n in ("__name__", "__module__") else _v

def _ml_of_pandas(_t):
    # pandas names its public classes as of "pandas" and the rest by their own module.
    return (_ml_fact(_t, "__module__") + ".").startswith("pandas.")

def _ml_of_arrow(_t, _n):
    # Whether _t, a known class, is pyarrow's own class _n. pandas 3 keeps text, a frame's column names included, in one.
    # Compiled into the library: a class made in Python has the heap type flag (1 << 9), whatever name it gives itself.
    return (not type.__dict__["__flags__"].__get__(_t) & 1 << 9
            and _ml_fact(_t, "__module__") == "pyarrow.lib" and _ml_fact(_t, "__name__") == _n)

def _ml_known_classes():
    _out, _todo = {}, [object]
    while _todo:
        _t = _todo.pop()
        if id(_t) not in _out:
            _out[id(_t)] = _t
            _todo.extend(type.__subclasses__(_t))
    return _out

def _ml_data_classes(_loaded):
    # The classes whose values a check accepts as data, each by its own identity: a subclass is another class and asks.
    # What a value of each can hold is what _parts reads. pandas' own classes are taken from the loaded ones.
    import collections, datetime, decimal, fractions, pathlib, re, sys, zoneinfo
    _all = [type(None), type(...), bool, int, float, complex, str, bytes, range, slice, list, tuple, set, frozenset, dict,
            type({}.keys()), type({}.values()), type({}.items()), collections.deque, collections.OrderedDict,
            collections.Counter, collections.defaultdict, datetime.date, datetime.datetime, datetime.time,
            datetime.timedelta, datetime.timezone, zoneinfo.ZoneInfo, decimal.Decimal, fractions.Fraction, re.Pattern, re.RegexFlag,
            pathlib.PurePosixPath, pathlib.PosixPath]
    _np = sys.modules.get("numpy")
    if _np is not None:
        _all += [_np.ndarray, *_np.sctypeDict.values(), *(_v for _v in vars(_np.dtypes).values() if type(_v) is type(_np.dtypes.BoolDType))]
    _all += [_t for _t in _loaded.values() if _ml_of_pandas(_t)
             and not any("__call__" in _ml_fact(_k, "__dict__") for _k in _ml_fact(_t, "__mro__"))]
    _all += [_t for _t in _loaded.values() if _ml_of_arrow(_t, "ChunkedArray") or _ml_of_arrow(_t, "DataType")]
    return {id(_t): _t for _t in _all}

# The numpy and pandas classes the checks compare with, and the objects the dialect lists, taken ONCE, when the dialect is
# set up. Read at each check instead, through sys.modules or a module's attribute, they would be whatever an approved
# cell put there since, and a module's own __getattr__ would run.
_ml_lib = {"points": {}}

def _ml_library(_admitted):
    import pathlib, sys, types
    _np, _pd = sys.modules.get("numpy"), sys.modules.get("pandas")
    _by_id = lambda _xs: {id(_x): _x for _x in _xs}
    _out = {"ndarray": None, "NDFrame": None, "iters": (), "scalars": {}, "indexes": {}, "ufuncs": {}}
    if _np is not None:
        _out.update({_n: getattr(_np, _n) for _n in ("ndarray", "void", "generic", "dtype", "ufunc", "vectorize")})
        _out["iters"] = (_np.flatiter, _np.nditer, _np.broadcast, _np.ndenumerate)
        # numpy's scalar types but object_ and void: either can hold an object.
        _out["scalars"] = _by_id(_k for _k in _np.sctypeDict.values() if _k not in (_np.object_, _np.void))
        _out["ufuncs"] = _by_id(_v for _v in vars(_np).values() if type(_v) is _np.ufunc and getattr(_np, _v.__name__, None) is _v)
    # A path of exactly pathlib's own type holds only strings (its arguments went through os.fspath).
    _dt, _co = _ml_std["datetime"], _ml_std["collections"]
    _out["scalars"].update(_by_id((type(None), bool, int, float, complex, str, bytes, range, _dt.date, _dt.datetime, _dt.time, _dt.timedelta,
                                   _dt.timezone, _ml_std["decimal"].Decimal, _ml_std["fractions"].Fraction, _ml_std["re"].RegexFlag, pathlib.PurePosixPath, pathlib.PosixPath)))
    _out["seqs"] = _by_id((list, tuple, set, frozenset, _co.deque))
    _out["maps"] = _by_id((dict, _co.OrderedDict, _co.Counter))
    if _pd is not None:
        _out.update({_n: getattr(_pd, _n) for _n in ("DataFrame", "Series")}, NDFrame=_pd.core.generic.NDFrame, StringArray=_pd.arrays.StringArray)
        _out["scalars"].update(_by_id((_pd.Timestamp, _pd.Timedelta, type(_pd.NaT), type(_pd.NA), _pd.Period)))
        _out["indexes"] = _by_id(getattr(_pd, _n) for _n in ("Index", "RangeIndex", "MultiIndex", "DatetimeIndex",
                                 "TimedeltaIndex", "PeriodIndex", "CategoricalIndex", "IntervalIndex"))
    # What an admitted module holds under a name the dialect lists (from numpy import mean as f).
    _out["listed"] = _by_id(vars(sys.modules[_m])[_n] for _m, _ns in _admitted.items() if type(sys.modules.get(_m)) is types.ModuleType
                            for _n in _ns if _n in vars(sys.modules[_m]))
    return _out

def _ml_stored(_x):
    # What an array, or an object of pandas, holds as DATA: a list, or None for a value of another kind. For a value of a
    # KNOWN class only. Read from the object's own fields and numpy's C methods, never through a pandas method or
    # property: those are Python an approved cell can replace. A field that is not where it should be raises LookupError.
    types = _ml_std["types"]
    _array, _t = _ml_lib["ndarray"], type(_x)
    if _array is None:
        return None
    if issubclass(_t, _array):
        return [_array.tolist(_x)] if _array.dtype.__get__(_x).hasobject else []
    if issubclass(_t, _ml_lib["void"]):
        return [_ml_lib["void"].item(_x)] if _ml_lib["void"].dtype.__get__(_x).hasobject else []
    if _ml_lib["NDFrame"] is None or not any(_ml_fact(_k, "__module__").startswith("pandas.core.") or _ml_fact(_k, "__name__") in ("NDFrame", "Index", "NDFrameIndexerBase") for _k in _ml_fact(_t, "__mro__")):
        return None
    def _slot(_o, _n):
        # A field C keeps for the object, found on its class: never a property.
        for _k in _ml_fact(type(_o), "__mro__"):
            _d = _ml_fact(_k, "__dict__").get(_n)
            if type(_d) in (types.GetSetDescriptorType, types.MemberDescriptorType):
                return _d.__get__(_o)
        raise LookupError(_n)
    def _fields(_o):
        try:
            _d = _slot(_o, "__dict__")
        except (LookupError, AttributeError):
            return {}
        if type(_d) is not dict or not all(type(_n) is str for _n in _d):
            raise LookupError("__dict__")
        return _d
    def _field(_o, _n):
        _d = _fields(_o)
        return _d[_n] if _n in _d else _slot(_o, _n)
    if issubclass(_t, _ml_lib["NDFrame"]):
        _m = _field(_x, "_mgr")
        # attrs is data of the person's own, which pandas copies into every result.
        return [_fields(_x).get("_attrs"), *_field(_m, "axes"), *(_field(_b, "values") for _b in _field(_m, "blocks"))]
    if issubclass(_t, _ml_lib["StringArray"]):
        return []       # only strings and NA, checked when it is made
    _out = [_v for _n, _v in _fields(_x).items() if _n != "_cache" and not (
        type(_v) in (types.FunctionType, types.MethodType) and type(_v.__module__) is str and _v.__module__.startswith("pandas."))]
    for _n in ("obj", "_ndarray", "_dtype"):
        try:
            _out.append(_field(_x, _n))
        except LookupError:
            pass
    return _out

${ML_POINT_TYPES}
${ZONE_SETUP}
def _ml_callers_before(_restricted, restricted):
    import builtins
    collections, datetime, decimal, fractions, pathlib, re, types = _ml_std["collections"], _ml_std["datetime"], _ml_std["decimal"], _ml_std["fractions"], _ml_std["pathlib"], _ml_std["re"], _ml_std["types"]
    if hasattr(restricted, "_ml_judge"):
        return
    _fixed = [getattr(builtins, _n) for _n in ${JSON.stringify(Object.keys(DIALECT_CALLABLE_ARGS))}]
    _pandas = frozenset(${JSON.stringify(DIALECT_PANDAS_CALLERS)})
    # Taken here, into names only these functions hold: read at each check through restricted or a module, the class would
    # be whatever an approved cell put there since.
    _one_arg = tuple(getattr(_ml_std[_k.split(".")[0]], _k.split(".")[1]) for _k in ${JSON.stringify(Object.keys(DIALECT_ONE_ARG_CLASSES))})
    _one_value = ${JSON.stringify(DIALECT_ONE_VALUE_METHODS)}
    # Filled once every library of the dialect is loaded (_ml_callers_after): the loaded classes, and those that are data.
    _known, _data = restricted._ml_known, restricted._ml_data = {}, {}
    def _judge(_name, _f, _one=False):
        # By identity, never by ==: a full cell's object can compare equal to anything. _one: this caller hands it exactly
        # one argument.
        if _f is None or restricted.own_function(_f) or any(_f is _x for _x in _fixed) or _one and any(_f is _x for _x in _one_arg):
            return
        _t = type(_f)
        _said = (_ml_fact(_f, "__name__") if issubclass(_t, type) else
                 str.__str__(_f.__name__) if _t in (types.FunctionType, types.BuiltinFunctionType) else _ml_fact(_t, "__name__"))
        raise restricted.NotInDialect(f"not in dialect: {_name}() is handed a callable that is not the program's own "
                                      f"function ({_said})")
    _plain = (dict, list, tuple, set, frozenset, collections.deque)
    _views = (type({}.keys()), type({}.values()), type({}.items()))
    _leaves = (str, bytes, bool, int, float, complex, type(None), range, slice, type(...), datetime.date, datetime.time,
               datetime.timedelta, datetime.tzinfo, decimal.Decimal, fractions.Fraction, re.Pattern, pathlib.PurePath)
    def _parts(_x):
        # What a value holds, read without running anything of it, or None when that cannot be done: its class is not a
        # known one, or is a holder or an iterator only its own code can go through.
        _t = type(_x)
        if id(_t) not in _known:
            return None
        if issubclass(_t, dict):
            return [*dict.keys(_x), *dict.values(_x)]
        for _b in _plain:
            if issubclass(_t, _b):
                return list(_b.__iter__(_x))
        if _t in _views:
            return list(_x)
        if issubclass(_t, _leaves):
            return []
        # ml.Point and ml.Box: what their fields hold, read through the slots recorded when the dialect was set up.
        _slots = _ml_lib["points"].get(id(_t))
        if _slots is not None:
            try:
                return [_s.__get__(_x) for _s in _slots]
            except AttributeError:
                raise LookupError("a field")
        if _ml_of_arrow(_t, "DataType"):
            return []
        if _ml_of_arrow(_t, "ChunkedArray"):
            # Buffers of C values, unless its type is an extension, whose class can be the person's own. Such a type, and
            # one that nests others, is of a class of its own.
            _of = type(_ml_fact(_t, "__dict__")["type"].__get__(_x))
            if id(_of) in _known and _ml_of_arrow(_of, "DataType"):
                return []
            raise LookupError("type")
        _held = _ml_stored(_x)
        if _held is None and (_ml_lib["ndarray"] is not None and issubclass(_t, (_ml_lib["generic"], _ml_lib["dtype"])) or _ml_fact(_t, "__module__").startswith("pandas._libs.")):
            return []
        return _held
    def _walk(_name, _root):
        # Every callable a pandas argument holds is judged; a value that cannot be gone through is refused.
        _todo, _seen = [(_root, False)], {}
        while _todo:
            _x, _inside = _todo.pop()
            if id(_x) in _seen:
                continue
            _seen[id(_x)] = _x
            if callable(_x):
                if not (_name == "to_dict" and _x is dict):
                    _judge(_name, _x)
                continue
            try:
                _held = _parts(_x)
            except LookupError:
                _held = None
            if _held is None or id(type(_x)) not in _data:
                # A field pandas keeps of its own (a lock, a weak reference) is of a known class and holds no argument.
                if _inside and id(type(_x)) in _known and not hasattr(type(_x), "__iter__"):
                    continue
                raise restricted.NotInDialect(f"not in dialect: {_name}() is handed a value the dialect cannot look into "
                                              f"({_ml_fact(type(_x), '__name__')})")
            _own = _ml_of_pandas(type(_x))
            _todo.extend((_y, _own) for _y in _held)
    def _one_value_call(_on, _name, _args, _kw):
        # Whether a pandas call hands a class of _one_arg one value at a time: a receiver of exactly a class in _on, the
        # class its only positional argument, and nothing else but map's na_action, exactly None or the text "ignore".
        if len(_args) != 2 or not any(type(_args[0]) is _c for _c in _on) or not any(_args[1] is _c for _c in _one_arg):
            return False
        for _n, _v in dict.items(_kw or {}):
            if _name != "map" or type(_n) is not str or _n != "na_action" or not (_v is None or type(_v) is str and _v == "ignore"):
                return False
        return True
    # Every defaultdict the cell now judged can reach, filled by _held. Reading a missing key writes it, in a library too.
    _defaults = restricted._ml_defaults = []
    _default = collections.defaultdict
    def _own_defaults(_name, _args):
        # A library's method handed a defaultdict the cell does not own, or anything that holds one, asks.
        _todo, _seen = list(_args), {}
        while _todo:
            _x = _todo.pop()
            if id(_x) in _seen:
                continue
            _seen[id(_x)] = _x
            _t = type(_x)
            if issubclass(_t, _default) and not _restricted.owned(_x):
                raise restricted.NotInDialect("not in dialect: " + _name + "() is handed a defaultdict the cell does not own")
            if callable(_x):
                continue    # judged on its own, and the cell's own function runs under the gate
            try:
                _held = _parts(_x)
            except LookupError:
                _held = None
            if _held is None:
                if id(_t) in _known and not hasattr(_t, "__iter__") and not hasattr(_t, "__getitem__"):
                    continue
                raise restricted.NotInDialect("not in dialect: " + _name + "() is handed a value the dialect cannot look into (" + _ml_fact(_t, "__name__") + ")")
            _restricted.charge(len(_held))
            _todo.extend(_held)
    def _handed(_name, _args):
        if _defaults and not all(map(_restricted.owned, _defaults)):
            _own_defaults(_name, _args)
    restricted._ml_handed = _handed
    # A zone or a dtype among a call's arguments (python-dialect-zone.ts).
    restricted._ml_zone, restricted._ml_zone_args, restricted._ml_zone_params = _ml_zone_judge(restricted)
    _own_check = restricted.entry_check
    def entry_check(name, method, arguments=True):
        _inner = _own_check(name, method, arguments)
        # The classes whose method of this name hands over one value, taken as the method is registered.
        import sys
        _lib = sys.modules.get("pandas")
        _on = tuple(getattr(_lib, _k) for _k, _ns in _one_value.items() if name in _ns) if method and _lib is not None else ()
        _zones = None
        if method and _lib is not None:
            _having = (getattr(_c, name, None) for _c in (_lib.DataFrame, _lib.Series, _lib.Index))
            _zones = restricted._ml_zone_args(name, [_f for _f in _having if callable(_f)], True)
        def check(func, self, args, kwargs):
            if method:
                try:
                    _handed(name, [*(args if self is not None else args[1:]), *(kwargs or {}).values()])
                except restricted.NotInDialect:
                    if _zones is not None:
                        _zones(args if self is not None else args[1:], kwargs)     # a dtype or a zone asks for its own reason
                    raise
            if _on and _one_value_call(_on, name, args if self is None else (self, *args), kwargs):
                return
            # Before the fork's own check, which tests its arguments with isinstance, truth and a set's hash.
            _a = list(args if self is not None or not method else args[1:]) + list((kwargs or {}).values())
            for _x in _a:
                if method and name in _pandas:
                    _walk(name, _x)
                elif callable(_x) and not issubclass(type(_x), type):
                    _judge(name, _x)
            # After the callables, so a call handed one asks for that; a one-value call above has no dtype or zone.
            if _zones is not None:
                _zones(args if self is not None else args[1:], kwargs)
            _inner(func, self, args, kwargs)
        return check
    restricted.entry_check = entry_check
    restricted._ml_judge, restricted._ml_parts = _judge, _parts
    # What print() is compiled to call stays where the finished cell's own functions look names up, so one kept by a later
    # cell still prints. The run's own names never hold it.
    _run = restricted.run_cell
    def run_cell(source, namespace, *args, **kwargs):
        try:
            return _run(source, namespace, *args, **kwargs)
        finally:
            namespace["__cell_print__"] = restricted.cell_print
    restricted.run_cell = run_cell
    def _foreign(_root):
        # The name of a class a value's own storage has that was not loaded before the first cell, or None: an array class
        # of an approved cell inside a series. Pandas' own parts are gone through, their elements are not: whoever asks
        # goes through those next.
        _todo, _seen = [_root], {}
        while _todo:
            _x = _todo.pop()
            _t = type(_x)
            if id(_x) in _seen:
                continue
            _seen[id(_x)] = _x
            if id(_t) not in _known:
                return _ml_fact(_t, "__name__")
            if _ml_of_pandas(_t):
                try:
                    _todo.extend(_ml_stored(_x) or ())
                except LookupError:
                    return _ml_fact(_t, "__name__")
        return None
    restricted._ml_foreign, restricted._ml_fact = _foreign, _ml_fact

def _ml_callers_after(_restricted, restricted, _admitted, _refused):
    import builtins, os
    _judge = restricted._ml_judge
    def _caller(_name, _at, _kw):
        def _check(func, self, args, kwargs):
            if _at is not None and len(args) > _at:
                if args[_at] is None and _name == "map":
                    return      # map itself raises what the cell sees
                # map hands its function one value from each iterable: one iterable, one argument.
                _judge(_name, args[_at], _name == "map" and len(args) == 2 and not kwargs)
            if _kw is not None:
                _judge(_name, (kwargs or {}).get(_kw), True)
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
    # Made here, or by a cell's setup before this: the two are then among the classes loaded before the check.
    _points = _ml_point_types()._fields
    restricted._ml_known.update(_ml_known_classes())
    restricted._ml_data.update(_ml_data_classes(restricted._ml_known))
    restricted._ml_data.update({id(_c): _c for _c in _points})
    _ml_lib.update(_ml_library(_admitted))
    _ml_lib["points"] = {id(_c): tuple(_ml_fact(_c, "__dict__")[_f] for _f in (*_fs, "_image")) for _c, _fs in _points.items()}
    restricted._ml_lib, restricted._ml_std = _ml_lib, _ml_std
    restricted._ml_names = _ml_names_check(restricted, frozenset(_refused))
    return ""

def _ml_names_check(restricted, _refused):
    import ast, builtins, itertools, operator, functools
    collections, decimal, types = _ml_std["collections"], _ml_std["decimal"], _ml_std["types"]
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
    _known, _data, _parts = restricted._ml_known, restricted._ml_data, restricted._ml_parts
    # The scanning methods the cell now judged, or a function it was left, reads other than to call (python-dialect-scan.ts).
    _scans = set()
    def _listed(_x):
        # Whether the dialect lists this very object, or it is one of numpy's own ufuncs.
        return id(_x) in _ml_lib["listed"] or id(_x) in _ml_lib["ufuncs"]
    _datetime, _time = _ml_std["datetime"].datetime, _ml_std["datetime"].time
    _zones = (_ml_std["datetime"].timezone, __import__("zoneinfo").ZoneInfo)
    def _held(_root, _mine=()):
        # What a value holds that a call the gate allows would run unjudged or set flags on, or None: a decimal context
        # that is not this cell's, a C method already bound to its
        # receiver or read off its class, a builtin the dialect does not admit, an iterator that calls a function when
        # it is read. Containers, object arrays, a defaultdict's factory and what a function closes over or names are
        # followed. Last, a value of a class that was not loaded before the first cell, or one that cannot be gone
        # through: whatever it is handed to would run its code. _mine: the wrapper's own objects, by id.
        _stack, _seen, _odd = [_root], {}, None
        while _stack:
            _x = _stack.pop()
            _t = type(_x)
            if id(_x) in _seen or id(_x) in _mine:
                continue
            _seen[id(_x)] = _x
            _strange = id(_t) not in _known
            if not _strange and _t in _scalar:
                continue
            # A datetime or a time runs its zone object's methods when it is compared or printed, so that object must be
            # a stock one, exactly. Read from the C field, never through a property a class can define.
            if issubclass(_t, (_datetime, _time)):
                _z = (_datetime if issubclass(_t, _datetime) else _time).__dict__["tzinfo"].__get__(_x)
                if _z is not None and not any(type(_z) is _k for _k in _zones):
                    return "a value of the class " + _ml_fact(type(_z), "__name__") + ", which the dialect does not know"
            # A decimal context other than the one this cell runs under, whose flags the run puts back.
            if issubclass(_t, _context) and _x is not _thread_context():
                return "a decimal context"
            if issubclass(_t, types.BuiltinFunctionType):
                _n = _x.__name__
                if issubclass(type(_x.__self__), types.ModuleType):
                    if _x.__self__ is builtins and _n not in _refused and hasattr(builtins, _n):
                        continue
                    if id(_x) in _ml_lib["listed"]:
                        continue
                return "the builtin " + _n
            if issubclass(_t, _c_method):
                return "the builtin " + (_ml_fact(_t, "__name__") if _strange or type(getattr(_x, "__name__", None)) is not str else _x.__name__)
            if issubclass(_t, _iters + _ml_lib["iters"]):
                return "a " + _ml_fact(_t, "__name__") + " iterator"
            if _ml_lib["ndarray"] is not None and (_t is _ml_lib["vectorize"] or _t is _ml_lib["ufunc"] and id(_x) not in _ml_lib["ufuncs"]):
                return "a function made into a " + _t.__name__
            if issubclass(_t, dict):
                if issubclass(_t, collections.defaultdict):
                    restricted._ml_defaults.append(_x)
                    _stack.append(collections.defaultdict.default_factory.__get__(_x))
                _stack.extend(dict.keys(_x)); _stack.extend(dict.values(_x))
            elif issubclass(_t, (list, tuple, set, frozenset, collections.deque)):
                # Read with the base class's own iterator: a subclass's __iter__ is code of its own.
                _base = next(_b for _b in (list, tuple, set, frozenset, collections.deque) if issubclass(_t, _b))
                _stack.extend(_y for _y in _base.__iter__(_x) if not any(type(_y) is _k for _k in _scalar))
            elif _t is types.FunctionType:
                _scans.update(restricted._ml_scan_values(_x.__code__))
                if _sort_value(_x.__code__):
                    return "a function that reads .sort as a value"
                _stack.extend(_x.__defaults__ or ()); _stack.extend((_x.__kwdefaults__ or {}).values())
                for _c in _x.__closure__ or ():
                    try:
                        _stack.append(_c.cell_contents)
                    except ValueError:
                        pass
                _g = _x.__globals__
                # A function keeps the builtins its globals had when it was made, which can be a mapping of the person's
                # own: a name found there is followed like a global, unless it is the builtin itself.
                _b, _true = _x.__builtins__, __builtins__
                # Looking a name up beside a key that is not plain text could run that key's own ==.
                _text = lambda _d: all(type(_k) is str for _k in dict.__iter__(_d))
                if not _text(_g):
                    return "a value of the class " + _ml_fact(type(_g), "__name__") + ", which the dialect cannot look into"
                # The two an import and a class statement call, which name neither; an import calls it outside the gate.
                if type(_b) is not dict or not _text(_b) or any(_b.get(_n) is not _true[_n] for _n in ("__import__", "__build_class__")):
                    return (", " if _x is _root else "") + "a function whose builtins were replaced"
                for _c in _codes(_x.__code__):
                    for _n in _c.co_names:
                        if dict.__contains__(_g, _n):
                            _stack.append(dict.__getitem__(_g, _n))
                        elif _n in _b and _b[_n] is not _true.get(_n):
                            _stack.append(_b[_n])
            elif _t is types.MethodType:
                _stack.extend((_x.__func__, _x.__self__))
            elif issubclass(_t, type):
                if id(_x) not in _known and not _listed(_x):
                    _odd = "the class " + _ml_fact(_x, "__name__")
            elif _t is types.ModuleType:
                pass
            else:
                try:
                    _more = _parts(_x)
                except LookupError:
                    return "a " + _ml_fact(_t, "__name__") + " whose contents cannot be read"
                if _more is None and not (_x is _thread_context() or _t is object or not _strange and _listed(_x)):
                    _odd = "a value of the class " + _ml_fact(_t, "__name__") + ", which the dialect cannot look into"
                _stack.extend(_more or ())
            if _strange or id(_t) not in _data and not (issubclass(_t, (type, types.ModuleType)) or _t in (types.FunctionType, types.MethodType, object) or _x is _thread_context() or _listed(_x)):
                _odd = "a value of the class " + _ml_fact(_t, "__name__") + ", which the dialect does not know"
        return _odd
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
    def _check(_src, _ns, _nodes, _mine=()):
        # Why the cell must ask before it starts, or None: the first name it reads that is a refused builtin (and not a
        # value of its own), or that holds a C callable (_held); and .sort read as a value. A cell that does not compile
        # is left to run_cell, which says why.
        try:
            _co = restricted.compile_cell(_src, nodes=_nodes)
        except (SyntaxError, ValueError, RecursionError, restricted.NotInDialect):
            return None
        _scans.clear()
        restricted._ml_defaults.clear()
        _scans.update(restricted._ml_scan_values(_co))
        _ln = _sort_value(_co)
        if _ln:
            return "not in dialect: .sort read other than to call it, or called with * or ** (line " + str(_ln) + ")"
        _why = {}
        for _n, _pos, _bound, _deleted in _reads(_src, _co):
            if _n in _refused and not _n.startswith("__") and not _bound and (_n not in _ns or _deleted):
                return "not in dialect: the name " + _n + " (line " + str(_pos[0]) + ")"
            if _n in _ns and not _bound:
                if _n not in _why:
                    _why[_n] = _held(_ns[_n], _mine)
                if _why[_n]:
                    # What the value itself is says so after a comma; anything it holds is named as held.
                    _is = _why[_n] if _why[_n].startswith(", ") else ", which holds " + _why[_n]
                    return "not in dialect: the name " + _n + _is + " (line " + str(_pos[0]) + ")"
        restricted._ml_scan_only(_scans, restricted._ml_defaults_owned())
        return None
    return _check
`;
