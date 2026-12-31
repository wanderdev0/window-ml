// python-dialect-timestamp.ts — admits pd.Timestamp and pd.Timedelta inside the Python dialect: the names, the argument bounds and the dunder wrappers.

/** The read-only attributes of each class a cell inside may read. */
export const DIALECT_TIME_ATTRIBUTES: Record<"Timestamp" | "Timedelta", string[]> = {
    Timestamp: ["year", "month", "day", "hour", "minute", "second", "microsecond", "nanosecond", "fold", "value", "unit",
        "quarter", "week", "weekofyear", "dayofweek", "day_of_week", "dayofyear", "day_of_year", "days_in_month",
        "daysinmonth", "is_leap_year", "is_month_start", "is_month_end", "is_quarter_start", "is_quarter_end",
        "is_year_start", "is_year_end"],
    Timedelta: ["days", "seconds", "microseconds", "nanoseconds", "value", "unit", "resolution_string"],
};

/** The methods of each class a cell inside may call, each with the parameters it may pass, as `name:rule`, and how many
 *  of them may be given by position. The rules are the checks in `TIMESTAMP_SETUP`. */
export const DIALECT_TIME_METHODS: Record<"Timestamp" | "Timedelta", Record<string, [number, string[]]>> = {
    Timestamp: {
        weekday: [0, []], isoweekday: [0, []], toordinal: [0, []], timestamp: [0, []], to_julian_date: [0, []],
        date: [0, []], time: [0, []], day_name: [0, []], month_name: [0, []], normalize: [0, []],
        tzname: [0, []], utcoffset: [0, []], dst: [0, []],
        isoformat: [2, ["sep:sep", "timespec:timespec"]],
        strftime: [1, ["format:format"]],
        round: [3, ["freq:freq", "ambiguous:ambiguous", "nonexistent:nonexistent"]],
        floor: [3, ["freq:freq", "ambiguous:ambiguous", "nonexistent:nonexistent"]],
        ceil: [3, ["freq:freq", "ambiguous:ambiguous", "nonexistent:nonexistent"]],
        replace: [0, ["year:int", "month:int", "day:int", "hour:int", "minute:int", "second:int", "microsecond:int", "nanosecond:int", "fold:int"]],
        tz_convert: [1, ["tz:zone"]],
        tz_localize: [1, ["tz:zone", "ambiguous:ambiguous", "nonexistent:nonexistent"]],
        as_unit: [2, ["unit:resolution", "round_ok:bool"]],
    },
    Timedelta: {
        total_seconds: [0, []], isoformat: [0, []],
        round: [1, ["freq:freq"]], floor: [1, ["freq:freq"]], ceil: [1, ["freq:freq"]],
        as_unit: [2, ["unit:resolution", "round_ok:bool"]],
    },
};

const COMPARES = ["__eq__", "__ne__", "__lt__", "__le__", "__gt__", "__ge__"];
const SUMS = ["__add__", "__radd__", "__sub__", "__rsub__"];
/** The operators replaced on each class, so that the other operand is judged while a cell runs inside. */
export const DIALECT_TIME_OPERATORS: Record<"Timestamp" | "Timedelta", string[]> = {
    Timestamp: [...COMPARES, ...SUMS],
    Timedelta: [...COMPARES, ...SUMS, "__mul__", "__rmul__", "__truediv__", "__rtruediv__", "__floordiv__", "__rfloordiv__",
        "__mod__", "__rmod__", "__divmod__", "__rdivmod__"],
};

/** Longest `strftime` format or format spec inside. CPython bounds the output near 256 times the format's length. */
export const DIALECT_TIME_FORMAT_MAX = 256;
/** Longest frequency text of `round`, `floor` and `ceil`: its parse is linear, about 9 µs a character. */
export const DIALECT_TIME_FREQ_MAX = 32;
/** Longest text a constructor or `tz=` takes. A long date text parses in quadratic time. */
export const DIALECT_TIME_TEXT_MAX = 64;

/**
 * Python that defines `_ml_timestamps(_restricted, restricted, admitted)`, called in `dialectSetup` after `read_csv`,
 * since both re-admit pandas' names.
 *
 * The gate runs `str()`, hashing and arithmetic of these classes through C code that reads names it refuses, and it has no
 * check on an operator. So the setup puts a plain Python function over each such dunder, which calls the original; an
 * operator's function also judges the other operand while a cell runs inside, and only then. The wrapper of a cell
 * outside the dialect puts the classes' own functions back before the cell starts (`_ml_time_switch`). The
 * gate runs a class's Python dunders lifted only for a class whose kind lists "__^", looked up by the receiver's exact
 * type, so a subclass runs the same function under the gate. `__format__` is no type slot, so its function hands an exact
 * instance to a helper registered as a lifted call. The originals reach pandas' and datetime's own formatting, hashing and
 * arithmetic code, and the zone object's offset methods.
 */
export const TIMESTAMP_SETUP = /* python */ `
def _ml_timestamps(_restricted, restricted, _admitted):
    try:
        import numpy as np, pandas as pd
    except ImportError:     # not loaded here, so load_manifests admitted nothing of it either
        return ""
    import builtins, datetime, inspect, re, sys, zoneinfo
    _TS, _TD = pd.Timestamp, pd.Timedelta
    _zones = (datetime.timezone, zoneinfo.ZoneInfo)
    _plain = (str, int, float, bool, type(None), _TS, _TD, datetime.datetime, datetime.date, datetime.timedelta,
              np.datetime64, np.timedelta64, type(pd.NaT))
    _dt_zone = datetime.datetime.__dict__["tzinfo"].__get__
    _iso = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}(:[0-9]{2}(:[0-9]{2}(\\.[0-9]{1,9})?)?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?)?")
    _zone_text = re.compile(r"(?:UTC|utc|GMT|(?:UTC)?[+-][0-9]{2}:?[0-9]{2})|(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Brazil|Canada|Chile|Etc|Europe|Indian|Mexico|Pacific|US)(?:/[A-Za-z][A-Za-z0-9_+-]*){1,2}", re.ASCII)
    def _named_zone(_x):
        # The dialect's one zone rule (restricted._ml_zone); this stands in for it where the setup has not defined it.
        _rule = getattr(restricted, "_ml_zone", None)
        if _rule is not None:
            return _rule(_x)
        return type(_x) is str and len(_x) <= ${DIALECT_TIME_TEXT_MAX} and _zone_text.fullmatch(_x) is not None
    _units = frozenset(("W", "D", "d", "h", "m", "min", "s", "ms", "us", "ns"))
    def _no(_what):
        raise restricted.NotInDialect("not in dialect: " + _what)
    def _value(_what, _x):
        # An exact plain type, checked before the call: any other object's own methods would be run by library code.
        _t = type(_x)
        if not any(_t is _k for _k in _plain):
            _no(_what + " is handed a value of another kind")
        if (_t is _TS or _t is datetime.datetime) and _dt_zone(_x) is not None and not any(type(_dt_zone(_x)) is _z for _z in _zones):
            _no(_what + " is handed a datetime whose time zone is not a stock one")
    def _text(_x, _most):
        return type(_x) is str and len(_x) <= _most
    def _zone(_x):
        # A zone text the dialect's zone rule reads, None, or an exact stock zone object.
        return _x is None or any(type(_x) is _z for _z in _zones) or _named_zone(_x)
    _rules = {
        "int": lambda _x: type(_x) is int,
        "bool": lambda _x: type(_x) is bool,
        "sep": lambda _x: type(_x) is str and len(_x) == 1,
        "timespec": lambda _x: type(_x) is str and _x in ("auto", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds"),
        "format": lambda _x: _text(_x, ${DIALECT_TIME_FORMAT_MAX}),
        "freq": lambda _x: _text(_x, ${DIALECT_TIME_FREQ_MAX}),
        "ambiguous": lambda _x: type(_x) is bool or type(_x) is str and _x in ("raise", "NaT"),
        "nonexistent": lambda _x: (type(_x) is str and _x in ("raise", "NaT", "shift_forward", "shift_backward")
                                   or type(_x) is _TD or type(_x) is datetime.timedelta),
        "zone": _zone,
        "resolution": lambda _x: type(_x) is str and _x in ("s", "ms", "us", "ns"),
        "unit": lambda _x: _x is None or type(_x) is str and _x in _units,
    }
    def _method(_label, _positional, _params):
        _names = [_p.split(":")[0] for _p in _params]
        _by = dict(_p.split(":") for _p in _params)
        def _check(func, self, args, kwargs):
            if self is None:
                args = args[1:]
            if len(args) > _positional:
                _no(_label + " with that many positional arguments")
            _given = list(zip(_names, args)) + list((kwargs or {}).items())
            for _n, _x in _given:
                if type(_n) is not str or _n not in _by:
                    _no(_label + " with " + str(_n) + "=")
                if not _rules[_by[_n]](_x):
                    _no(_label + " with a " + _n + "= the dialect does not take")
        return _check
    _fields = ("year", "month", "day", "hour", "minute", "second", "microsecond")
    def _timestamp(func, self, args, kwargs):
        _k = dict(kwargs or {})
        if "ts_input" in _k:
            if args:
                _no("pd.Timestamp() with its input given twice")
            args = (_k.pop("ts_input"),)
        if len(args) == 1:
            _x = args[0]
            _value("pd.Timestamp()", _x)
            if type(_x) is str and not (len(_x) <= ${DIALECT_TIME_TEXT_MAX} and _iso.fullmatch(_x)):
                _no("pd.Timestamp() of a text that is not an ISO date")
            if type(_x) in (bool, type(None), _TD, datetime.timedelta, np.timedelta64):
                _no("pd.Timestamp() of a " + type(_x).__name__)
        elif args and not (3 <= len(args) <= 7 and all(type(_x) is int for _x in args)):
            _no("pd.Timestamp() with those positional arguments")
        for _n, _x in _k.items():
            if _n in _fields or _n in ("nanosecond", "fold"):
                _ok = type(_x) is int
            elif _n == "tz":
                _ok = _zone(_x)
            elif _n == "tzinfo":
                _ok = _x is None or any(type(_x) is _z for _z in _zones)
            elif _n == "unit":
                _ok = _rules["unit"](_x)
            else:
                _no("pd.Timestamp() with " + str(_n) + "=")
            if not _ok:
                _no("pd.Timestamp() with a " + _n + "= the dialect does not take")
    _parts = ("weeks", "days", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds")
    def _timedelta(func, self, args, kwargs):
        _k = dict(kwargs or {})
        for _n in ("value", "unit"):
            _at = 0 if _n == "value" else 1
            if _n in _k and len(args) > _at:
                _no("pd.Timedelta() with its " + _n + " given twice")
        if len(args) > 2:
            _no("pd.Timedelta() with that many positional arguments")
        _x = args[0] if args else _k.pop("value", None)
        _u = args[1] if len(args) > 1 else _k.pop("unit", None)
        _value("pd.Timedelta()", _x)
        if type(_x) is str and len(_x) > ${DIALECT_TIME_TEXT_MAX}:
            _no("pd.Timedelta() of a text over ${DIALECT_TIME_TEXT_MAX} characters")
        if type(_x) in (bool, _TS, datetime.datetime, datetime.date, np.datetime64):
            _no("pd.Timedelta() of a " + type(_x).__name__)
        if not _rules["unit"](_u):
            _no("pd.Timedelta() with a unit= the dialect does not take")
        for _n, _v in _k.items():
            if _n not in _parts or type(_v) not in (int, float):
                _no("pd.Timedelta() with a " + str(_n) + "= the dialect does not take")

    # --- the dunder wrappers ---
    _charge = _restricted.charge
    _array = np.ndarray
    _columns = tuple([pd.Series] + [getattr(pd, _n) for _n in ("Index", "RangeIndex", "MultiIndex", "DatetimeIndex",
                    "TimedeltaIndex", "PeriodIndex", "CategoricalIndex", "IntervalIndex")]
                    # A column's own values: pandas' arithmetic on a Series hands these to the operator.
                    + [pd.arrays.DatetimeArray, pd.arrays.TimedeltaArray])
    _size, _len = _array.size.__get__, len
    _getframe, _cell_code = sys._getframe, _restricted.CO_RESTRICTED
    def _inside():
        # Whether a judged run is active. Only a judged run can enter a cell's code (CO_RESTRICTED), and the gate itself
        # reads off the stack that way; _restricted.active() is False inside a lifted dunder.
        _f = _getframe(1)
        while _f is not None:
            if _f.f_code.co_flags & _cell_code:
                return True
            _f = _f.f_back
        return False
    def _operand(_x):
        # A second check of what an operator is handed, on top of what may enter a cell at all: it runs only when this
        # class's operator is the one tried. An array or a column is charged by its length before the operator runs.
        _t = type(_x)
        if _t is _array:
            _charge(_size(_x) or 1)
        elif any(_t is _c for _c in _columns):
            _charge(_len(_x) or 1)
        else:
            _value("an operator of pd.Timestamp or pd.Timedelta", _x)
            if _t is str and len(_x) > ${DIALECT_TIME_TEXT_MAX}:
                _no("an operator of pd.Timestamp or pd.Timedelta is handed a text over ${DIALECT_TIME_TEXT_MAX} characters")
    def _operator(_orig):
        def _op(self, other):
            if _inside():
                _operand(other)
            return _orig(self, other)
        return _op
    # Each dunder's own function and ours. Ours are on the classes from an inside cell's start until a cell outside the
    # dialect starts, whose wrapper puts the classes' own back (CTX_HEAL). No state is recorded: every switch reads what
    # is there, so one cut short is finished by the next. True when every name holds what was asked for. A function that
    # is neither (an earlier cell put it there) is left in place, and an inside cell then asks.
    _originals, _absent = {}, object()
    _dicts = {_cls: vars(_cls) for _cls in (_TS, _TD)}
    _bare = {_cls: frozenset(_dicts[_cls]) for _cls in _dicts}
    def _replace(_cls, _name, _make):
        _orig = inspect.getattr_static(_cls, _name)
        _new = _make(_orig)
        _new.__name__, _new.__qualname__ = _name, _cls.__name__ + "." + _name
        _originals[_cls, _name] = (_orig, _new)
    def _switch(_want):
        _all = True
        for (_cls, _name), (_orig, _new) in _originals.items():
            _now, _had = _dicts[_cls].get(_name, _absent), _name in _bare[_cls]
            _ours = _now is _new
            # Its own: the function itself, or no entry where the class has it from its base.
            if not _ours and _now is not _orig and (_had or _now is not _absent):
                _all = False
            elif _want and not _ours:
                setattr(_cls, _name, _new)
            elif _ours and not _want:
                setattr(_cls, _name, _orig) if _had else delattr(_cls, _name)
        return _all
    def _formatter(_cls):
        def _make(_orig):
            def _lifted(self, spec):
                return _orig(self, spec)
            def _check(func, self, args, kwargs):
                if len(args) != 2 or kwargs or type(args[0]) is not _cls:
                    _no("format() of another kind of value")
                if not _text(args[1], ${DIALECT_TIME_FORMAT_MAX}):
                    _no("a format spec over ${DIALECT_TIME_FORMAT_MAX} characters")
            _restricted.allow_call(_lifted, True, _check)
            def _format(self, spec):
                if type(self) is _cls:
                    return _lifted(self, spec)
                return _orig(self, spec)
            return _format
        return _make
    def _unary(_orig):
        def _op(self):
            return _orig(self)
        return _op
    _attributes = ${JSON.stringify(DIALECT_TIME_ATTRIBUTES)}
    _methods = ${JSON.stringify(DIALECT_TIME_METHODS)}
    _operators = ${JSON.stringify(DIALECT_TIME_OPERATORS)}
    for _cls, _label, _construct in ((_TS, "Timestamp", _timestamp), (_TD, "Timedelta", _timedelta)):
        for _n in ("__str__", "__repr__", "__hash__"):
            _replace(_cls, _n, _unary)
        _replace(_cls, "__format__", _formatter(_cls))
        for _n in _operators[_label]:
            _replace(_cls, _n, _operator)
        for _n, (_positional, _params) in _methods[_label].items():
            _f = inspect.getattr_static(_cls, _n, None)
            # Only a function of pandas' own: registering datetime's method would admit it on every datetime too.
            if type(_f).__name__ != "cython_function_or_method":
                return _label + "." + _n + " is not a method of pandas' own, so its argument check cannot be placed"
            _restricted.allow_call(_f, True, _method(_label + "." + _n + "()", _positional, _params))
        _restricted.allow_call(_cls, True, _construct)
        _restricted.allow_kind(_cls, list(_methods[_label]) + ["__^"])
        _restricted.allow_dynamic(_cls, lambda obj, name, _a=frozenset(_attributes[_label]): name in _a)
    # format(ts, spec), the other spelling of an f-string's spec, for these two classes alone.
    def _format_call(func, self, args, kwargs):
        if len(args) != 2 or kwargs or not (type(args[0]) is _TS or type(args[0]) is _TD):
            _no("call on builtin_function_or_method")
        if not _text(args[1], ${DIALECT_TIME_FORMAT_MAX}):
            _no("a format spec over ${DIALECT_TIME_FORMAT_MAX} characters")
    _restricted.allow_call(builtins.format, True, _format_call)
    _names = sorted(set(_admitted.get("pandas", [])) | {"NaT", "Timedelta", "Timestamp", "read_csv"})
    _restricted.allow_module("pandas", _names)
    _admitted["pandas"] = _names
    # Where zoneinfo looks for zone files, as it is now: reset_tzpath() binds a new tuple.
    import zoneinfo._tzpath as _tzpath
    _tz_names = vars(_tzpath)
    _tz_folders = _tz_names["TZPATH"]
    def _why():
        # Read at the start of every inside cell: why it asks, or "".
        if not _switch(True):
            return "an earlier cell replaced a function of pd.Timestamp or pd.Timedelta"
        if _tz_names.get("TZPATH") is not _tz_folders:
            return "an earlier cell changed where zone files are read from"
        return ""
    restricted._ml_time_originals, restricted._ml_time_switch, restricted._ml_time_why = _originals, _switch, _why
    _switch(True)
    return ""
`;
