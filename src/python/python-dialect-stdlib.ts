// python-dialect-stdlib.ts — which names of Python's standard library a cell inside the Python dialect may use, by what each does, and the checks that price a call before it runs.

/** What a name does, and so what its registration checks: a `constant` is read and never called; a call that `reads`
 *  its arguments returns a new value and changes nothing; a class that `makes` one has its members listed beside it
 *  (python-dialect-collections.ts). */
export type StdlibKind = "constant" | "reads" | "makes";

/** What a call is charged before it runs: nothing beyond its own steps (`fixed`), by the length it reads (`length`), or by
 *  the size of what it makes (`made`). */
export type StdlibCharge = "fixed" | "length" | "made";

/** One admitted name: what it does and what it is charged by. */
export type StdlibMember = [StdlibKind, StdlibCharge];

const all = (names: string, kind: StdlibKind, charge: StdlibCharge): Record<string, StdlibMember> =>
    Object.fromEntries(names.split(" ").map((n) => [n, [kind, charge]]));

/** Every name this file admits, by module. A public name of these modules that is neither here, nor in the manifest, nor
 *  in {@link STDLIB_LEFT_OUT} fails a test. */
export const STDLIB_MEMBERS: Record<string, Record<string, StdlibMember>> = {
    math: {
        ...all("e inf nan pi tau", "constant", "fixed"),
        ...all("acos acosh asin asinh atan atan2 atanh cbrt ceil copysign cos cosh degrees erf erfc exp exp2 expm1 fabs floor fma fmod frexp "
            + "gamma isclose isfinite isinf isnan ldexp lgamma log log10 log1p log2 modf nextafter pow radians remainder sin sinh sqrt tan tanh "
            + "trunc ulp", "reads", "fixed"),
        ...all("dist fsum hypot", "reads", "length"),
        ...all("comb factorial gcd isqrt lcm perm prod sumprod", "reads", "made"),
    },
    collections: all("Counter OrderedDict defaultdict deque", "makes", "length"),
    json: { loads: ["reads", "length"], dumps: ["reads", "made"] },
    re: all("A ASCII DOTALL I IGNORECASE M MULTILINE NOFLAG S U UNICODE VERBOSE X", "constant", "fixed"),
};

/** The public names of the same modules that ask, each with why. */
export const STDLIB_LEFT_OUT: Record<string, Record<string, string>> = {
    math: {},
    collections: {
        ChainMap: "written in Python, no recorded cell uses it", UserDict: "written in Python, no recorded cell uses it",
        UserList: "written in Python, no recorded cell uses it", UserString: "written in Python, no recorded cell uses it",
        namedtuple: "it builds a class", abc: "another module", heapq: "another module",
    },
    json: {
        load: "it reads a file object", dump: "it writes a file object", JSONEncoder: "it takes hooks and keeps them for later",
        JSONDecoder: "it takes hooks and keeps them for later", JSONDecodeError: "no recorded cell uses it", detect_encoding: "no recorded cell uses it",
        codecs: "another module", decoder: "another module", encoder: "another module", scanner: "another module",
    },
    re: {
        DEBUG: "it prints", L: "it depends on the locale", LOCALE: "it depends on the locale", purge: "it empties a cache every cell shares",
        RegexFlag: "it makes a flag of any number", Scanner: "it calls functions it is given",
        Match: "a class, no recorded cell reads it", Pattern: "a class, no recorded cell reads it", PatternError: "a class, no recorded cell reads it",
        error: "a class, no recorded cell reads it", escape: "too few recorded cells use it", finditer: "too few recorded cells use it",
        fullmatch: "too few recorded cells use it", match: "too few recorded cells use it", split: "too few recorded cells use it",
        sub: "too few recorded cells use it", subn: "too few recorded cells use it",
        copyreg: "another module", enum: "another module", functools: "another module",
    },
};

/** Deepest nesting `json.loads` and `json.dumps` take inside. The interpreter ends at about three times this. */
export const JSON_MAX_DEPTH = 1000;
/** Widest `indent` of `json.dumps`: a number up to this, or a text up to this long. */
export const JSON_MAX_INDENT = 16;

/** What one step of the budget pays for, on the strict basis of `SCAN_ITEMS_PER_STEP`: a step takes 18.1 ns, and each
 *  figure covers the slowest input measured on the shipped core. A limb is 30 bits of a whole number. */
export const STDLIB_STEPS = {
    /** Steps a character of `json.loads` costs: 53 ns. */
    jsonRead: 3,
    /** Steps each string and bracket of a text costs where its nesting has to be counted. */
    jsonToken: 15,
    /** Steps a list, tuple or dict that `json.dumps` writes costs, the walk that prices it included. */
    jsonHolder: 400,
    /** Steps each value in one costs. */
    jsonValue: 30,
    /** Steps an item of a list handed to a `math` function costs, the check of its type included. */
    item: 12,
    /** Steps an argument costs in the functions that take any number of them. */
    argument: 100,
    /** Characters of `json.dumps`' output a step pays for: 1.4 ns each. */
    jsonChars: 12,
    /** Limb products a step pays for when one number multiplies or divides another. */
    limbProducts: 30,
    /** Steps a limb of the numbers inside `factorial`, `comb`, `perm`, `isqrt`, `gcd` and `lcm` costs, beside their product. */
    limb: 26,
    /** Squared limbs a step pays for in the first four. */
    limbsSquared: 80,
};

/**
 * Python that defines `_ml_members(_restricted, restricted, admitted)`, called in `dialectSetup` after the stdlib
 * manifest's names are registered: it admits each name of {@link STDLIB_MEMBERS} beside them and gives each function its
 * check. A check reads exact built-in types only, so nothing of an object's own class runs in it; an array, a
 * Series and the like are charged by their number of items.
 */
export const MEMBERS_SETUP = /* python */ `
def _ml_members(_restricted, restricted, _admitted):
    import collections, importlib, json, math, operator, re, sys
    _gcd_f, _comb_f, _encoding = math.gcd, math.comb, json.detect_encoding
    _maps = (dict, collections.OrderedDict, collections.Counter, collections.defaultdict)
    from json.encoder import encode_basestring, encode_basestring_ascii
    _charge, _data, _NotIn = _restricted.charge, restricted._ml_data, restricted.NotInDialect
    _whole, _plain = (int, bool), (int, float, bool)
    _holders = (list, tuple, set, frozenset, range, collections.deque, *_maps, *map(type, ({}.keys(), {}.values())))
    _text = (str, bytes, bytearray)
    _np = sys.modules.get("numpy")
    _np_numbers = () if _np is None else tuple({_t for _t in _np.sctypeDict.values() if issubclass(_t, (_np.number, _np.bool_))})
    _frame = None if "pandas" not in sys.modules else sys.modules["pandas"].DataFrame
    _strings = None if _frame is None else sys.modules["pandas"].StringDtype
    _np_float = None if _np is None else _np.float64
    def _in(_t, _types):
        return any(_t is _k for _k in _types)
    def _no(_what):
        raise _NotIn("not in dialect: " + _what)
    def _pay(_n):
        if _n > 0:
            _charge(min(int(_n), 1 << 60))
    def _known(_what, _x):
        # Nothing of an object of a class the dialect does not know as data is read, and the call would run it.
        if id(type(_x)) not in _data:
            _no(_what + " of anything but a built-in, standard-library, numpy or pandas value")
    def _no_keywords(_what, _kw, _names=()):
        for _n in _kw or ():
            if type(_n) is not str or _n not in _names:
                _no(_what + " with " + str(_n) + "=")
    def _limbs(_x):
        return int.bit_length(_x) // 30 + 1 if _in(type(_x), _whole) else 0
    def _times(_a, _b):
        _pay(_a * _b // ${STDLIB_STEPS.limbProducts})
    def _product(_bits):
        _n = _bits // 30 + 1
        _pay(_n * ${STDLIB_STEPS.limb} + _n * _n // ${STDLIB_STEPS.limbsSquared})

    # --- math ---
    def _number(_what, _x):
        _t = type(_x)
        if not _in(_t, _plain):
            _known(_what, _x)
            if _np is not None and _t is _np.ndarray and _x.dtype.hasobject:
                _no(_what + " is handed an array of objects")
    def _fixed(_name):
        _what = "math." + _name + "()"
        def _check(func, self, args, kwargs):
            for _x in args:
                _number(_what, _x)
            for _x in (kwargs or {}).values():
                _number(_what, _x)
        return _check
    def _kinds_in(_xs):
        # The ids of the items' classes, never a class itself as a key: hashing one can run its metaclass.
        return set(map(id, map(type, _xs)))
    _whole_ids, _number_ids = set(map(id, _whole)), set(map(id, (*_plain, *_np_numbers)))
    _iterators = set(map(id, (map, zip, filter, enumerate, reversed, type(_x for _x in ()), type(reversed([])),
                              *(type(iter(_x)) for _x in ([], (), {}, {}.values(), {}.items(), set(), "", b"", range(1), range(1 << 99))))))
    restricted._ml_iterators = _iterators
    _not_numbers = set(map(id, (*_text, *_holders)))
    def _numbers(_what, _x):
        # The items of an argument the call goes through, charged and checked, or None for numpy's and pandas' own.
        _t = type(_x)
        if _in(_t, _holders):
            _pay(len(_x) * ${STDLIB_STEPS.item})
            if _t is not range:
                for _k in _kinds_in(_x) - _number_ids:
                    if _k not in _data:
                        _no(_what + " of anything but a built-in, standard-library, numpy or pandas value")
                    if _k in _not_numbers:
                        _no(_what + " of anything but numbers")
            return _x
        if id(_t) in _iterators:
            _no(_what + " of an iterator: wrap it in list(...)")
        _known(_what, _x)
        if _in(_t, _text):
            _no(_what + " of a text")
        if _np is not None and _t is _np.ndarray:
            if _x.dtype.hasobject:
                _no(_what + " of an array of objects")
            _pay(_x.size * ${STDLIB_STEPS.item})
        elif hasattr(_t, "__len__"):
            # Going through a frame gives its column names; anything else of pandas gives its items.
            _own = _x.columns if _t is _frame else _x
            _kind = getattr(_own, "dtype", None)
            _pay((len(_x) + len(_own)) * ${STDLIB_STEPS.item})
            if _kind is not None and (id(type(_kind)) not in restricted._ml_known or _kind.kind == "O"):
                # A column of text gets plain Python's error for text.
                if type(_kind) is not _strings or not all(type(_v) is str or type(_v) is float for _v in _own):
                    _no(_what + " of a pandas value that holds objects")
        return None
    def _most_limbs(_xs):
        # Of its whole numbers, the longest one's limbs.
        if type(_xs) is range:
            return max(_limbs(_xs[0]), _limbs(_xs[-1])) if len(_xs) else 0
        _ids = _kinds_in(_xs)
        if _ids <= _whole_ids:
            return max(map(int.bit_length, _xs), default=-30) // 30 + 1
        return 0 if _ids.isdisjoint(_whole_ids) else max(map(_limbs, _xs))
    def _fsum(func, self, args, kwargs):
        for _x in args:
            _numbers("math.fsum()", _x)
    def _dist(func, self, args, kwargs):
        for _x in args:
            _numbers("math.dist()", _x)
    def _hypot(func, self, args, kwargs):
        _pay(len(args) * ${STDLIB_STEPS.argument})
        for _x in args:
            _number("math.hypot()", _x)
    def _gcd(func, self, args, kwargs):
        _had = 1
        _pay(len(args) * ${STDLIB_STEPS.argument})
        for _x in args:
            _number("math." + func.__name__ + "()", _x)
            _n = _limbs(_x)
            _times(_had, _n)
            _pay((_n - 1) * ${STDLIB_STEPS.limb})
            # gcd's result is never longer than its shortest argument, lcm's as long as all of them together.
            _had = max(_had, _n) if func is _gcd_f else _had + _n
    def _prod(func, self, args, kwargs):
        _no_keywords("math.prod()", kwargs, ("start",))
        _start = (kwargs or {}).get("start", 1)
        _number("math.prod()", _start)
        if _in(type(_start), _text) or _in(type(_start), _holders):
            _no("math.prod() from anything but a number")
        for _x in args:
            _xs = _numbers("math.prod()", _x)
            if _xs:
                # The product so far is as long as all the numbers before it together.
                _n, _each = len(_xs), _most_limbs(_xs)
                _pay((_n * _n * _each // 2 + _limbs(_start) * _n) * _each // ${STDLIB_STEPS.limbProducts})
    def _sumprod(func, self, args, kwargs):
        _both = [_numbers("math.sumprod()", _x) for _x in args]
        if len(_both) == 2 and _both[0] and _both[1]:
            _pay(min(map(len, _both)) * _most_limbs(_both[0]) * _most_limbs(_both[1]) // ${STDLIB_STEPS.limbProducts})
    def _isqrt(func, self, args, kwargs):
        for _x in args:
            _number("math.isqrt()", _x)
            if _in(type(_x), _whole):
                _product(int.bit_length(_x))
    def _count(func, self, args, kwargs):
        # factorial, comb and perm: priced by the numbers the call multiplies, as many as the smaller count says.
        for _x in args:
            _number("math." + func.__name__ + "()", _x)
        try:
            _ns = [operator.index(_x) for _x in args if _x is not None]
        except (TypeError, ValueError):
            return      # plain Python's own error
        if _ns and args[0] is not None:
            _n, _k = _ns[0], _ns[-1]
            if func is _comb_f:
                _k = min(_k, _n - _k)
            if _n > 0 and _k > 0:
                _product(min(_n, _k) * int.bit_length(_n))

    # --- json ---
    # A check can refuse and nothing else: an error it raises ends the run as a refusal. So the check leaves here what the
    # call it admits does next, and json's own two methods, wrapped below, take it. Emptied at the end of every inside run.
    _next = restricted._ml_json_next = []
    def _too_deep():
        raise RecursionError("maximum recursion depth exceeded")
    _tokens = re.compile(r'"[^"\\\\]*(?:\\\\.[^"\\\\]*)*(?:"|$)|[\\[{]+|[\\]}]+', re.S)
    def _loads(func, self, args, kwargs):
        _next.clear()
        _no_keywords("json.loads()", kwargs, ("s",))
        _s = args[0] if args else (kwargs or {}).get("s")
        _t = type(_s)
        if not _in(_t, _text):
            _known("json.loads()", _s)
            return      # plain Python's TypeError
        _pay(len(_s) * ${STDLIB_STEPS.jsonRead})
        if _t is not str:
            try:
                _s = _s.decode(_encoding(_s), "surrogatepass")
            except UnicodeDecodeError:
                return  # the call raises it
        if _s.count("[") + _s.count("{") > ${JSON_MAX_DEPTH}:
            _pay((sum(map(_s.count, "[]{}")) + _s.count('"') // 2) * ${STDLIB_STEPS.jsonToken})
            _depth = 0
            for _m in _tokens.finditer(_s):
                _c, _n = _m[0][0], _m.end() - _m.start()
                if _c == "[" or _c == "{":
                    _depth += _n
                    if _depth > ${JSON_MAX_DEPTH}:
                        _next.append("deep")
                        return
                elif _c != '"':
                    _depth -= _n
        _next.append("own")
    _flags = ("skipkeys", "ensure_ascii", "allow_nan", "sort_keys")
    _nested, _str_id = set(map(id, (list, tuple, *_maps))), {id(str)}
    _written = _nested | _str_id | _number_ids | {id(type(None))}
    def _dumps(func, self, args, kwargs):
        _next.clear()
        _k = dict(kwargs or {})
        _no_keywords("json.dumps()", _k, ("obj", "indent", "separators", *_flags))
        if args:
            _x = args[0]
        elif "obj" in _k:
            _x = _k["obj"]
        else:
            return
        for _n in _flags:
            if type(_k.get(_n, False)) is not bool:
                _no("json.dumps() with a " + _n + "= that is not True or False")
        _indent, _marks = _k.get("indent"), _k.get("separators")
        if not (_indent is None or type(_indent) is int and _indent <= ${JSON_MAX_INDENT} or type(_indent) is str and len(_indent) <= ${JSON_MAX_INDENT}):
            _no("json.dumps() with an indent= that is not a whole number up to ${JSON_MAX_INDENT} or a text up to ${JSON_MAX_INDENT} characters")
        if not (_marks is None or type(_marks) in (tuple, list) and len(_marks) == 2 and all(type(_m) is str for _m in _marks)):
            _no("json.dumps() with separators= that are not two texts")
        _wide = 0 if _indent is None else max(_indent, 0) if type(_indent) is int else len(_indent)
        _between, _colon = (2, 2) if _marks is None else map(len, _marks)
        _quoted = encode_basestring_ascii if _k.get("ensure_ascii", True) else encode_basestring
        def _length(_vs):
            # Characters of a list's items, or of a dict's keys or values, but for the lists, tuples and dicts among them.
            _n, _ids = len(_vs), _kinds_in(_vs)
            _pay(_n * ${STDLIB_STEPS.jsonValue})
            if _ids & _str_id:
                _all = "".join(_vs if len(_ids) == 1 else [_v for _v in _vs if type(_v) is str])
                _pay(len(_all) // ${STDLIB_STEPS.jsonChars})
                _n = len(_quoted(_all)) + _n * 25
            else:
                _n *= 25
            if _ids & _whole_ids:
                _n += len(_vs) * (max((int.bit_length(_v) for _v in _vs if type(_v) is int), default=0) // 3 if len(_ids) > 1
                                  else max(map(int.bit_length, _vs)) // 3)
            for _k in _ids - _written:
                if _k not in _data:
                    _no("json.dumps() of anything but a built-in, standard-library, numpy or pandas value")
                if issubclass(_data[_k], str):
                    _n += sum(str.__len__(_v) * 12 for _v in _vs if id(type(_v)) == _k)
            return _n
        # Each value once for each time it is written. An entry is (the container's id, those among its values still to go).
        _path, _stack = set(), []
        def _open(_v):
            # Priced at this depth, and the lists, tuples and dicts in it next.
            if id(_v) in _path:
                return      # circular: the call raises ValueError when it gets here
            if len(_stack) >= ${JSON_MAX_DEPTH}:
                raise RecursionError
            _pairs = _in(type(_v), _maps)
            _values = list(dict.values(_v)) if _pairs else _v
            _line = _between + (0 if _indent is None else 1 + _wide * (len(_stack) + 1))
            _n = 2 + _line * (len(_v) + 1) + _length(_values)
            if _pairs:
                _n += _colon * len(_v) + _length(list(dict.keys(_v)))
            _pay(_n // ${STDLIB_STEPS.jsonChars} + ${STDLIB_STEPS.jsonHolder})
            _path.add(id(_v))
            _inner = [_x for _x in _values if id(type(_x)) in _nested] if not _nested.isdisjoint(_kinds_in(_values)) else ()
            _stack.append((id(_v), iter(_inner)))
        if id(type(_x)) not in _nested:
            _pay(_length([_x]) // ${STDLIB_STEPS.jsonChars})
            return
        try:
            _open(_x)
            while _stack:
                for _v in _stack[-1][1]:
                    _open(_v)
                    break
                else:
                    _path.discard(_stack.pop()[0])
        except RecursionError:
            _next.append("deep")
    # A list or dict made in a lifted call is not the cell's, and json.loads makes many. So a text that parsed is parsed
    # once more by json's own C scanner, called from code marked as a cell's, where what is made is the cell's. The first
    # parse raises what plain Python raises; the charge covers both.
    _decoder = json._default_decoder
    _scan, _parse, _start = _decoder.scan_once, _decoder.decode, json.decoder.WHITESPACE.match
    def _gated(_scan, _s, _i):
        return _scan(_s, _i)
    _gated.__code__ = _gated.__code__.replace(co_flags=_gated.__code__.co_flags | restricted.CO_RESTRICTED)
    _restricted.allow_call(_scan, False, None)
    def decode(s, *args, **kwargs):
        _do = _next.pop() if _next else None
        if _do == "deep":
            _too_deep()
        _v = _parse(s, *args, **kwargs)
        return _gated(_scan, s, _start(s, 0).end())[0] if _do == "own" else _v
    _decoder.decode = decode
    _encode = json.JSONEncoder.encode
    def encode(self, o):
        if _next and _next.pop() == "deep":
            _too_deep()
        return _encode(self, o)
    encode.__qualname__, encode.__doc__ = _encode.__qualname__, _encode.__doc__
    json.JSONEncoder.encode = encode

    _checks = restricted._ml_member_checks = {"math": {"dist": _dist, "fsum": _fsum, "hypot": _hypot, "gcd": _gcd, "lcm": _gcd, "prod": _prod, "sumprod": _sumprod,
                        "isqrt": _isqrt, "factorial": _count, "comb": _count, "perm": _count},
               "json": {"loads": _loads, "dumps": _dumps}, "re": {}}
    for _mod, _names in ${JSON.stringify(Object.fromEntries(Object.entries(STDLIB_MEMBERS).map(([m, names]) => [m, Object.entries(names).map(([n, [kind]]) => [n, kind])])))}.items():
        _m = importlib.import_module(_mod)
        for _n, _kind in _names:
            if not hasattr(_m, _n):
                return _mod + "." + _n + " is listed but this Python has no such name"
            if _kind == "reads":
                _f = getattr(_m, _n)
                _restricted.allow_call(_f, True, _checks[_mod].get(_n) or _fixed(_n))
                _restricted.allow_fresh(_f)
        _all = sorted(set(_admitted.get(_mod, [])) | {_n for _n, _ in _names})
        _restricted.allow_module(_mod, _all)
        _admitted[_mod] = _all
    _ml_consumers(restricted)
    # A flag is an enum member, whose | & ^ ~ and text are written in Python.
    _restricted.allow_kind(re.RegexFlag, ["__^"])
    return ""
`;
