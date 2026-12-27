// python-dialect-zone.ts — which texts may name a time zone inside the read-only Python dialect, and the check of every pandas argument that can carry one.

/** The areas an `Area/Name` text starts with: the tz database's own continents, oceans and countries. */
export const ZONE_AREAS = ["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Brazil", "Canada", "Chile",
    "Etc", "Europe", "Indian", "Mexico", "Pacific", "US"] as const;
/** The folders inside an area: only under these does a name have a third part (`America/Argentina/Salta`). */
export const ZONE_FOLDERS = ["America/Argentina", "America/Indiana", "America/Kentucky", "America/North_Dakota"] as const;
/** The longest zone text read inside. The longest name in the tz database has 32 characters. */
export const ZONE_TEXT_MAX = 64;

/**
 * The dialect's zone rule, in Python: `_ml_zone_judge(restricted)` gives `(zone, zone_args, zone_params)`.
 *
 * `zone(text)` is the one decision, for a dtype text and for a `tz=` alike. `zone_args(name, functions, method)` is the
 * check of one listed callable: which of its parameters can carry a zone is read from the library's own signatures when
 * the dialect is set up, and a keyword is judged by its name even where only `**kwargs` takes it. Default deny: a value
 * that is not plain text, a dtype, a class, None or a plain container of those asks.
 */
export const ZONE_SETUP = /* python */ `
def _ml_zone_judge(restricted):
    # guards: A dtype text may name a zone as a fixed offset or an \`Area/Name\` text, with a further \`/Name\` only where the zone data has one; any other asks.
    import inspect, re, sys
    _full = re.compile
    _offset = r"(?:UTC|utc|GMT|(?:UTC)?[+-][0-9]{2}:?[0-9]{2})"
    _named = r"(?:${[...ZONE_FOLDERS, ...ZONE_AREAS].join("|")})/[A-Za-z][A-Za-z0-9_+-]*"
    _zone_re = _full(_offset + "|" + _named, re.ASCII)
    _unit = r"(?:s|ms|us|ns)"
    _stamp_re = _full(r"(?:datetime64|M8)\\[" + _unit + r", ([^,\\[\\]]+)\\]", re.ASCII)
    _interval_re = _full(r"[Ii]nterval\\[(?:[A-Za-z0-9_]+|(?:datetime64|timedelta64|M8|m8)\\[" + _unit + r"\\]), (?:right|left|both|neither)\\]", re.ASCII)
    _longest = ${ZONE_TEXT_MAX}
    def zone(_t):
        # Whether a text names a zone the dialect reads: a fixed offset, or an Area/Name text.
        return type(_t) is str and len(_t) <= _longest and _zone_re.fullmatch(_t) is not None
    # The two reasons a value asks: it names a zone of another form, or it is no dtype the dialect reads.
    _ZONE, _OTHER = " takes a zone only as a fixed offset or an Area/Name text, like '+09:00' or 'Asia/Tokyo'", " the dialect does not read"
    def _dtype_text(_t):
        # Why a dtype text asks, or None. One with no comma inside brackets names no zone in any form the library parses.
        if "[" not in _t or "," not in _t:
            return None
        if len(_t) <= _longest + 32:
            _m = _stamp_re.fullmatch(_t)
            if zone(_m.group(1)) if _m is not None else _interval_re.fullmatch(_t) is not None:
                return None
        _low = _t[:4 * _longest].lower()
        return _ZONE if "datetime64[" in _low or "m8[" in _low or "tz=" in _low else " with a dtype text" + _OTHER
    def _carries(_n):
        # What a parameter of this name carries: "tz" a zone, "dtype" a dtype that can name one, or None.
        if _n == "tz" or _n.startswith("tz_") or _n.endswith("_tz") or _n in ("tzinfo", "timezone"):
            return "tz"
        if _n in ("include", "exclude"):
            return "dtypes"     # a collection of dtypes: a dict's keys are read as well as its values
        return "dtype" if "dtype" in _n else None
    # pandas' own dtypes that hold no other dtype and no zone.
    _plain = ("StringDtype", "BooleanDtype", "PeriodDtype", "Float32Dtype", "Float64Dtype",
              *(_s + "nt" + _b + "Dtype" for _s in ("I", "UI") for _b in ("8", "16", "32", "64")))
    _stock = (_ml_std["datetime"].timezone, __import__("zoneinfo").ZoneInfo)
    def _dtype_object(_x):
        # Why a dtype object, or a class, asks, or None. Known ones only, by identity, so nothing here runs its code. One
        # that carries a zone passes when the zone object itself is exactly a stock one; its text form is not read.
        _known, _t, _no = restricted._ml_known, type(_x), " with a dtype value" + _OTHER
        if issubclass(_t, type):
            return None if id(_x) in _known else _no
        _np, _pd = sys.modules.get("numpy"), sys.modules.get("pandas")
        if id(_t) not in _known:
            return _no
        if _np is not None and issubclass(_t, _np.dtype):
            return None
        if _pd is None or not issubclass(_t, _pd.api.extensions.ExtensionDtype):
            return _no
        if _t is _pd.DatetimeTZDtype:
            return None if type(_x.tz) in _stock else _ZONE
        if _t is _pd.IntervalDtype:
            return None if _x.subtype is None else _dtype_object(_x.subtype)
        if _t is _pd.CategoricalDtype:
            return None if _x.categories is None else _dtype_object(_x.categories.dtype)
        if _t is _pd.ArrowDtype:
            _of = _x.pyarrow_dtype
            if _of.num_fields or hasattr(_of, "value_type"):     # a type that holds another
                return _no
            _tz = getattr(_of, "tz", None)
            return None if _tz is None or zone(_tz) else _ZONE
        if _t is _pd.SparseDtype:
            return _dtype_object(_x.subtype)
        return None if any(_t is getattr(_pd, _n) for _n in _plain) else _no
    def _why(_x, _what):
        # Why a value given to a parameter that carries _what asks, or None.
        _todo, _seen = [_x], set()
        while _todo:
            _v = _todo.pop()
            _t, _bad = type(_v), None
            if _v is None:
                continue
            if _what == "tz":
                _bad = None if zone(_v) or _t in _stock else _ZONE
            elif _t is str:
                _bad = _dtype_text(_v)
            elif _t is bool:
                pass            # a flag (to_string(dtype=False), convert_dtype=True), not a dtype
            elif _t in (dict, list, tuple, set, frozenset):
                if id(_v) not in _seen:
                    _seen.add(id(_v))
                    _todo.extend(dict.values(_v) if _t is dict else _t.__iter__(_v))
                    if _t is dict and _what == "dtypes":
                        _todo.extend(dict.keys(_v))
            else:
                _bad = _dtype_object(_v)
            if _bad:
                return _bad
        return None
    def zone_params(_f):
        # The parameters of _f that can carry a zone: {name: (position or None, what)}. None when it has no signature.
        try:
            _ps = list(inspect.signature(_f).parameters.values())
        except (TypeError, ValueError):
            return None
        return {_p.name: (_i if _p.kind in (_p.POSITIONAL_ONLY, _p.POSITIONAL_OR_KEYWORD) else None, _carries(_p.name))
                for _i, _p in enumerate(_ps) if _carries(_p.name)}
    def zone_args(_name, _functions, _method):
        # The check of one listed callable: (args without the receiver, kwargs) -> None, or it raises. The same name on
        # several classes is judged at every position any of them has.
        _at = {}
        for _f in _functions:
            for _p, (_i, _what) in (zone_params(_f) or {}).items():
                if _i is not None:
                    _at[_i - (1 if _method else 0)] = (_p, _what)
        def _judge(_p, _v, _what):
            _bad = _why(_v, _what)
            if _bad:
                raise restricted.NotInDialect("not in dialect: " + _name + "(" + _p + "=…)" + _bad)
        def _check(_args, _kwargs):
            for _i, (_p, _what) in _at.items():
                if len(_args) > _i:
                    _judge(_p, _args[_i], _what)
            for _k, _v in dict.items(_kwargs or {}):
                _k = str.__str__(_k)
                _what = _carries(_k)
                if _what:
                    _judge(_k, _v, _what)
        return _check
    return zone, zone_args, zone_params

def _ml_zone_functions(_restricted, restricted, _names):
    # pandas' own functions the dialect lists that take a zone or a dtype (pd.DataFrame), registered again with the check.
    # read_csv has a check of its own, which asks this one (_ml_read_csv_inside).
    import sys
    _pd = sys.modules.get("pandas")
    for _n in _names if _pd is not None else ():
        _f = getattr(_pd, _n, None)
        if _n == "read_csv" or not callable(_f) or not restricted._ml_zone_params(_f):
            continue
        _zones = restricted._ml_zone_args(_n, [_f], False)
        _own = restricted.entry_check(_n, False) if _n in restricted._ENTRY_CHECKED else None
        def _check(func, self, args, kwargs, _zones=_zones, _own=_own):
            _zones(args, kwargs)
            if _own is not None:
                _own(func, self, args, kwargs)
        _restricted.allow_call(_f, True, _check)
        if _n in restricted._FRESH["pandas"]:
            _restricted.allow_fresh(_f)
    return ""
`;
