// python-dialect-scan.ts — charges a built-in method that reads its whole receiver or argument, by the length it reads, before it runs.

import { COLLECTION_MEMBERS, COLLECTION_STEPS } from "./python-dialect-collections";

/** Items (characters, list items, dict keys) one step of the budget pays for, by what the method does. Set on the strict
 *  basis, as `FILE_BYTES_PER_STEP` is: the cheapest step takes 18.1 ns, and each figure is 18.1 divided by the family's
 *  worst measured time per item, rounded down. Measured on the shipped core c582a1f3 in Node on one laptop: 4,000,000
 *  items, the best of 3 runs, the slowest of the inputs tried. The time per item is beside each. */
export const SCAN_ITEMS_PER_STEP = {
    /** `find`, `index`, `count`, `partition` and their mirrors from the end: 1.86 ns (a two-character needle that almost
     *  matches everywhere). */
    find: 9,
    /** `isdigit`: 1.34 ns; `isalpha`, `isprintable` and the like: up to 1.27 ns. */
    isdigit: 13,
    /** `isalnum`: 2.61 ns; `istitle`: 2.19 ns. */
    isalnum: 6,
    /** `lower`: 6.95 ns; `title`: 6.8 ns; `swapcase`: 6.1 ns. */
    lower: 2,
    /** `upper`: 4.62 ns. */
    upper: 3,
    /** `split` at a separator: 6.41 ns. */
    split: 2,
    /** `split` and `rsplit` at white space: 2.30 ns; `splitlines`: 2.21 ns. */
    lines: 7,
    /** `strip` of white space, and a prefix or suffix compared: 0.29 ns. */
    strip: 60,
    /** `strip` of given characters: 2.80 ns, and 0.3 ns more for each character given. */
    stripChars: 6,
    /** `replace` where the new text is no longer than the old: 6.94 ns. */
    replace: 2,
    /** `replace` where it is longer, 12.17 ns; an item compared by `list.index` or `tuple.index`, 14.14 ns; an item
     *  added by `set.update`, 15.72 ns. */
    item: 1,
    /** `set.copy`, `dict.copy` and `dict.update` from a dict: 1.36 ns. */
    copy: 13,
    /** `list.copy`: 0.56 ns. */
    listCopy: 32,
    /** Characters `join` copies, and those an item's comparison reads: under 1 ns. */
    chars: 16,
    /** What `removeprefix` and `removesuffix` compare and copy: 0.65 ns. */
    cut: 27,
    /** A character of what `center`, `ljust`, `rjust` and `zfill` build: 0.19 ns. */
    width: 60,
    /** A character `expandtabs` reads or writes: 4.0 ns. */
    tabs: 2,
    /** A byte `hex` reads: 1.15 ns. */
    hex: 15,
    /** An item `list.extend` takes from a list or tuple: 0.91 ns. From anything else it is `item`. */
    extend: 19,
    /** A character `encode` reads: 1.27 ns. */
    encode: 14,
    /** A byte `decode` reads, and a character that UTF-8, ASCII or Latin-1 replaces, drops or escapes in the core: 3.67 ns. */
    decode: 4,
    /** A byte of a whole number: 0.47 ns. */
    digits: 38,
    /** Characters of new text `replace` writes: 0.082 ns. */
    written: 220,
    /** One character of a needle compared at one place of the text: 0.20 ns (30 characters or more, all but one the same). */
    compared: 90,
};

/** Steps for each character or byte where the core may call an error handler for it: 199 ns (`backslashreplace` of UTF-16). */
export const SCAN_STEPS_PER_HANDLED = 11;

/** Steps for each number a range compares with a value that is no int: 69.33 ns against a float. */
export const SCAN_STEPS_PER_NUMBER = 4;

/** Steps `join` is charged for each part (9.80 ns with a wide separator, and the check reads each part's length first). */
export const SCAN_STEPS_PER_PART = 4;

/** Steps for each pair a set takes from `d.items()`: 183 ns, since each is a new tuple and is hashed. */
export const SCAN_STEPS_PER_PAIR = 11;

/** The built-in types whose methods a cell may call. `bytearray` is none of them (a buffer another reader can see resized), nor is
 *  `slice` (a cell can make none as a value). */
export type MethodType = "str" | "bytes" | "list" | "tuple" | "dict" | "set" | "frozenset" | "range" | "int" | "float" | "complex" | "bool";

const TEXT = ["capitalize", "center", "count", "endswith", "expandtabs", "find", "index", "isalnum", "isalpha", "isascii", "isdigit", "islower",
    "isspace", "istitle", "isupper", "join", "ljust", "lower", "lstrip", "partition", "removeprefix", "removesuffix", "replace", "rfind", "rindex",
    "rjust", "rpartition", "rsplit", "rstrip", "split", "splitlines", "startswith", "strip", "swapcase", "title", "upper", "zfill"];
const SET_READS = ["difference", "intersection", "isdisjoint", "issubset", "issuperset", "symmetric_difference", "union"];
const NUMBER = ["as_integer_ratio", "conjugate", "imag", "is_integer", "real"];
const WHOLE = [...NUMBER, "bit_length", "denominator", "numerator"];

/** Items a step pays for in the text methods whose charge is the receiver's length alone. */
const TEXT_RATES: Record<string, number> = Object.fromEntries((Object.entries({
    isdigit: ["isalpha", "isascii", "isdecimal", "isdigit", "isidentifier", "isnumeric", "isprintable", "isspace"],
    isalnum: ["isalnum", "islower", "istitle", "isupper"], lower: ["capitalize", "casefold", "lower", "swapcase", "title"],
    upper: ["upper"], lines: ["splitlines"], hex: ["hex"],
}) as [keyof typeof SCAN_ITEMS_PER_STEP, string[]][]).flatMap(([rate, names]) => names.map((n) => [n, SCAN_ITEMS_PER_STEP[rate]])));

/** The methods that are charged, by built-in type: each reads its whole receiver or argument, or builds a result as long
 *  as an argument says. */
export const SCAN_METHODS: Record<MethodType, string[]> = {
    str: [...TEXT, "casefold", "encode", "isdecimal", "isidentifier", "isnumeric", "isprintable"].sort(),
    bytes: [...TEXT, "decode", "hex"].sort(),
    list: ["clear", "copy", "count", "extend", "index", "insert", "pop", "remove", "reverse"],
    tuple: ["count", "index"],
    dict: ["clear", "copy", "update"],
    set: [...SET_READS, "clear", "copy", "difference_update", "intersection_update", "symmetric_difference_update", "update"].sort(),
    frozenset: SET_READS,
    range: ["count", "index"],
    int: ["bit_count", "to_bytes"], float: [], complex: [], bool: ["bit_count", "to_bytes"],
};

/** The other methods and attributes a cell may use: they take the same time whatever they are called on. */
export const FIXED_METHODS: Record<MethodType, string[]> = {
    str: [], bytes: [], tuple: [], list: ["append"],
    dict: ["get", "items", "keys", "pop", "popitem", "setdefault", "values"],
    set: ["add", "discard", "pop", "remove"],
    frozenset: ["copy"],
    range: ["start", "step", "stop"],
    int: WHOLE, bool: WHOLE, float: [...NUMBER, "hex"], complex: ["conjugate", "imag", "real"],
};

/** The encodings `str.encode` and `bytes.decode` take, each spelling as a cell must write it. The core converts each itself. Any
 *  other name goes through Python's codec registry, which imports a module by that name and calls what an approved cell registered. */
export const CODECS = [
    "utf-8", "utf8", "utf_8", "UTF-8", "UTF8", "utf-16", "utf16", "utf_16", "UTF-16", "utf-32", "utf32", "utf_32", "UTF-32",
    "ascii", "ASCII", "us-ascii", "US-ASCII", "latin-1", "latin1", "latin_1", "Latin-1", "iso-8859-1", "iso8859-1", "ISO-8859-1",
];

/** The error names the two take. Each is run only while the handler Python started with is still the one registered. */
export const CODEC_ERRORS = ["strict", "ignore", "replace", "backslashreplace", "xmlcharrefreplace", "surrogateescape"];

/**
 * Python that defines `_ml_scans(_restricted, restricted, kinds)`, called last in `dialectSetup`.
 *
 * A direct call `s.find(x)` hands the gate the method itself, whose check pays before it runs. A bound method (`f =
 * s.find`, `s.find(*a)`) has no check the gate can find, so a scanning name read other than to call it must ask. Those
 * reads are found in the bytecode before the cell starts (`restricted._ml_scan_values`), over the cell and every function
 * it was left, and `restricted._ml_scan_only(names)` takes those names off the types' lists for that cell: a rule then
 * admits only the read a direct call makes. The names are taken off by type, never by text, so `df.index` is untouched.
 */
export const SCANS_SETUP = /* python */ `
def _ml_scans(_restricted, restricted, _kinds):
    import codecs, dis, opcode, operator, sys, types
    _views = {}.keys(), {}.values(), {}.items()
    _pairs = type(_views[2])
    _charge, _sized = _restricted.charge, {_t: _t.__len__ for _t in (str, bytes, list, tuple, dict, set, frozenset, range, *map(type, _views))}
    _size = lambda _x: _sized[type(_x)](_x) if type(_x) in _sized else 0
    _str = str.__len__
    def _pay(_n):
        if _n > 0:
            _charge(min(_n, 1 << 60))
    def _arg(_args, _kw, _at, _name, _default=None):
        # The argument at a position (the receiver is 0) or under its keyword. A call Python itself refuses pays little.
        return _args[_at] if len(_args) > _at else (_kw or {}).get(_name, _default)
    def _total(_x):
        # The characters in a list or tuple of texts (or of bytes), or 0 where one is neither: the method itself then raises.
        for _len in (_str, bytes.__len__):
            try:
                return sum(map(_len, _x))
            except TypeError:
                pass
        return 0
    # The library classes a size may have: what each answers is read in C and cannot differ between this check and the call.
    _np = sys.modules.get("numpy")
    _whole_types = frozenset(() if _np is None else (_np.ndarray, *(_t for _t in _np.sctypeDict.values() if issubclass(_t, _np.integer))))
    def _whole(func, _x):
        # The number the method will read from a size argument. CPython takes the number an int subclass holds and never asks
        # its __index__. A type with no __index__ is 0: the method raises TypeError. Any other type that has one asks.
        _t = type(_x)
        if issubclass(_t, int):
            return int.__add__(_x, 0)
        if _t in _whole_types:
            try:
                return operator.index(_x)
            except TypeError:
                return 0
        if hasattr(_t, "__index__"):
            raise restricted.NotInDialect("not in dialect: ." + func.__name__ + "() with a size that is not a plain whole number")
        return 0
    def _compared(_s, _x, _from=0, _to=None):
        # What a search adds where CPython compares the needle at each place of the text (Objects/stringlib/fastsearch.h): in a
        # short text at every place, in a longer one at those of its last 2,001 places whose last character is the needle's.
        if type(_x) is not type(_s):
            return 0
        _m = _size(_x)
        if _m < 2:
            return 0
        _to = _size(_s) if _to is None else _to
        _n = _to - _from
        if _m > _n:
            return 0
        if _n < 2500 or (_m < 100 and _n < 30000):
            return (_n - _m + 1) * _m // ${SCAN_ITEMS_PER_STEP.compared}
        _last = min(_n - _m + 1, 2001)
        return _last // ${SCAN_ITEMS_PER_STEP.find} + _s.count(_x[-1:], _to - _last, _to) * _m // ${SCAN_ITEMS_PER_STEP.compared}
    def _find(func, self, args, kwargs):
        _s = args[0]
        _n = _size(_s)
        if not _n:
            return
        if len(args) < 3:
            _more = _compared(_s, args[1]) if len(args) == 2 else 0
        elif all(_b is None or type(_b) is int for _b in args[2:4]):
            _from, _to, _ = slice(*args[2:4], None).indices(_n) if len(args) > 3 else slice(args[2], None).indices(_n)
            _more = _compared(_s, args[1], _from, _to)
        else:    # a bound that is no plain number is read after this check: the most any part of the text can take
            _more = min(_n, 2001) * _size(args[1]) // ${SCAN_ITEMS_PER_STEP.compared}
        _pay(_n // ${SCAN_ITEMS_PER_STEP.find} + _more)
    def _backwards(_s, _x):
        # A search from the end compares the needle at each place, whatever the lengths.
        _n, _m = _size(_s), _size(_x)
        return (_n - _m + 1) * _m // ${SCAN_ITEMS_PER_STEP.compared} if 2 <= _m <= _n else 0
    def _rfind(func, self, args, kwargs):
        _pay(_size(args[0]) // ${SCAN_ITEMS_PER_STEP.find} + _backwards(args[0], _arg(args, None, 1, "")))
    def _items(_x):
        # What taking each item of a container costs a set or a list, in items: a pair of d.items() is a new tuple each time.
        return _size(_x) * (${SCAN_STEPS_PER_PAIR} if type(_x) is _pairs else 1)
    def _by(_per):
        def _check(func, self, args, kwargs):
            _pay(_size(args[0]) // _per)
        return _check
    def _affix(func, self, args, kwargs):
        _x = _arg(args, None, 1, "")
        if type(_x) is tuple:
            _pay(len(_x))
            _pay(_total(_x) // ${SCAN_ITEMS_PER_STEP.strip})
        else:
            _pay(min(_size(_x), _size(args[0])) // ${SCAN_ITEMS_PER_STEP.strip})
    def _strip(func, self, args, kwargs):
        _n, _x = _size(args[0]), _arg(args, None, 1, "")
        _pay(_n // ${SCAN_ITEMS_PER_STEP.strip} if _x is None else _n // ${SCAN_ITEMS_PER_STEP.stripChars} + _n * _size(_x) // ${SCAN_ITEMS_PER_STEP.strip})
    def _split(func, self, args, kwargs):
        _s, _x = args[0], _arg(args, kwargs, 1, "sep")
        _pay(_size(_s) // ${SCAN_ITEMS_PER_STEP.lines} if _x is None else _size(_s) // ${SCAN_ITEMS_PER_STEP.split} + _compared(_s, _x))
    def _rsplit(func, self, args, kwargs):
        _s, _x = args[0], _arg(args, kwargs, 1, "sep")
        _pay(_size(_s) // ${SCAN_ITEMS_PER_STEP.lines} if _x is None else _size(_s) // ${SCAN_ITEMS_PER_STEP.split} + _backwards(_s, _x))
    def _replace(func, self, args, kwargs):
        _s, _x = args[0], _arg(args, kwargs, 1, "old")
        _n, _old, _new = _size(_s), _size(_x), _size(_arg(args, kwargs, 2, "new"))
        _read = _n // (${SCAN_ITEMS_PER_STEP.item} if _new > _old else ${SCAN_ITEMS_PER_STEP.replace}) + _compared(_s, _x)
        _pay(_read)
        # The new text, at each place the old one is. Where that could outweigh the reading, the places are counted first.
        _most, _at = _arg(args, kwargs, 3, "count", -1), _n // _old if _old else _n + 1
        if _at * _new // ${SCAN_ITEMS_PER_STEP.written} > _read:
            if _old and type(_x) is type(_s):
                _pay(_read)
                _at = _s.count(_x)
            _pay((min(_at, _most) if type(_most) is int and _most >= 0 else _at) * _new // ${SCAN_ITEMS_PER_STEP.written})
    def _join(func, self, args, kwargs):
        _x = _arg(args, None, 1, "")
        _n = _size(_x)
        _pay(_n * ${SCAN_STEPS_PER_PART})
        # The separator is written once a part, a text's characters included. An iterator would be used up by the reading.
        _pay((_n * _size(args[0]) + (_total(_x) if type(_x) in _sized and type(_x) not in (str, bytes, range) else 0)) // ${SCAN_ITEMS_PER_STEP.chars})
    def _index(func, self, args, kwargs):
        _x = _arg(args, None, 1, "")
        _pay(_size(args[0]) * (1 + (_size(_x) // ${SCAN_ITEMS_PER_STEP.chars} if type(_x) in (str, bytes) else 0)))
    def _set_update(func, self, args, kwargs):
        _pay(sum(map(_items, args[1:])) // ${SCAN_ITEMS_PER_STEP.item})
    def _dict_update(func, self, args, kwargs):
        _x = _arg(args, None, 1, "")
        if type(_x) is dict:
            _pay(_size(_x) // ${SCAN_ITEMS_PER_STEP.copy})
        elif type(_x) in _more:     # update reads .keys of anything else, which asks
            _pay(_size(_x) * ${COLLECTION_STEPS.keyed})
    def _width(func, self, args, kwargs):
        # The result is as long as the width says, and never shorter than the receiver.
        _pay(max(_size(args[0]), _whole(func, _arg(args, None, 1, ""))) // ${SCAN_ITEMS_PER_STEP.width})
    def _tabs(func, self, args, kwargs):
        _s, _tab = args[0], _whole(func, _arg(args, kwargs, 1, "tabsize", 8))
        _pay((_size(_s) + _s.count("\t" if type(_s) is str else b"\t") * max(0, _tab)) // ${SCAN_ITEMS_PER_STEP.tabs})
    def _both(func, self, args, kwargs):
        # The set and everything it is compared or merged with.
        _pay(sum(map(_items, args)) // ${SCAN_ITEMS_PER_STEP.item})
    def _extend(func, self, args, kwargs):
        _x = _arg(args, None, 1, "")
        _pay(_items(_x) // (${SCAN_ITEMS_PER_STEP.extend} if type(_x) in (list, tuple) else ${SCAN_ITEMS_PER_STEP.item}))
    def _range(func, self, args, kwargs):
        # A range answers for an int without looking; anything else is compared with each number in it.
        if type(_arg(args, None, 1, 0)) not in (int, bool):
            _r = args[0]
            _pay(max(0, (_r.stop - _r.start + _r.step - (1 if _r.step > 0 else -1)) // _r.step) * ${SCAN_STEPS_PER_NUMBER})
    def _bits(func, self, args, kwargs):
        _pay(int.bit_length(args[0]) // 8 // ${SCAN_ITEMS_PER_STEP.digits})
    def _to_bytes(func, self, args, kwargs):
        _pay((int.bit_length(args[0]) // 8 + _whole(func, _arg(args, kwargs, 1, "length", 1))) // ${SCAN_ITEMS_PER_STEP.digits})
    _codecs, _errors = frozenset(${JSON.stringify(CODECS)}), {_n: codecs.lookup_error(_n) for _n in ${JSON.stringify(CODEC_ERRORS)}}
    # The encodings whose error handling calls the handler for each fault, whatever its name.
    _wide = frozenset(_c for _c in _codecs if _c[-2:] in ("16", "32"))
    def _codec(func, self, args, kwargs):
        # Only the encodings the core converts itself, and only the error handlers Python started with. Both names are compared
        # as plain text, so nothing of the cell's is called to compare them.
        _what = "not in dialect: ." + func.__name__ + "() with "
        _enc, _err = _arg(args, kwargs, 1, "encoding", "utf-8"), _arg(args, kwargs, 2, "errors", "strict")
        if type(_enc) is not str or type(_err) is not str:
            raise restricted.NotInDialect(_what + "an encoding or errors that is not a plain string")
        if _enc not in _codecs:
            raise restricted.NotInDialect(_what + "the encoding " + repr(_enc[:40]))
        if _err not in _errors or codecs.lookup_error(_err) is not _errors[_err]:
            raise restricted.NotInDialect(_what + "errors " + repr(_err[:40]))
        _n = _size(args[0])
        if _err != "strict" and (_err in ("backslashreplace", "xmlcharrefreplace") or _enc in _wide):
            _pay(_n * ${SCAN_STEPS_PER_HANDLED})
        else:
            _pay(_n // (${SCAN_ITEMS_PER_STEP.encode} if type(args[0]) is str and _err == "strict" else ${SCAN_ITEMS_PER_STEP.decode}))
    _own = {"endswith": _affix, "startswith": _affix, "removeprefix": _by(${SCAN_ITEMS_PER_STEP.cut}), "removesuffix": _by(${SCAN_ITEMS_PER_STEP.cut}), "join": _join, "replace": _replace,
            "split": _split, "rsplit": _rsplit, "find": _find, "index": _find, "count": _find, "partition": _find, "rfind": _rfind, "rindex": _rfind, "rpartition": _rfind, "strip": _strip, "lstrip": _strip, "rstrip": _strip, "expandtabs": _tabs,
            "center": _width, "ljust": _width, "rjust": _width, "zfill": _width, "encode": _codec, "decode": _codec}
    _per = ${JSON.stringify(TEXT_RATES)}
    _sets = {"clear": _by(${SCAN_ITEMS_PER_STEP.copy}), "copy": _by(${SCAN_ITEMS_PER_STEP.copy}), "update": _set_update}
    _methods = {
        str: {}, bytes: {},
        list: {"clear": _by(${SCAN_ITEMS_PER_STEP.listCopy}), "copy": _by(${SCAN_ITEMS_PER_STEP.listCopy}), "reverse": _by(${SCAN_ITEMS_PER_STEP.listCopy}), "insert": _by(${SCAN_ITEMS_PER_STEP.listCopy}), "pop": _by(${SCAN_ITEMS_PER_STEP.listCopy}),
               "count": _index, "index": _index, "remove": _index, "extend": _extend},
        tuple: {"count": _index, "index": _index},
        dict: {"clear": _by(${SCAN_ITEMS_PER_STEP.copy}), "copy": _by(${SCAN_ITEMS_PER_STEP.copy}), "update": _dict_update},
        set: _sets, frozenset: {}, range: {"count": _range, "index": _range},
        int: {"bit_count": _bits, "to_bytes": _to_bytes}, bool: {"bit_count": _bits, "to_bytes": _to_bytes},
    }
    _listed, _checks = ${JSON.stringify(SCAN_METHODS)}, {}
    for _t in (str, bytes, list, tuple, dict, set, frozenset, range, int, bool):
        _checks[_t] = {_n: _methods[_t].get(_n) or _own.get(_n) or (_by(_per[_n]) if _n in _per else _both) for _n in _listed[_t.__name__]}
    _fixed = ${JSON.stringify(FIXED_METHODS)}
    _more, _more_fixed = _ml_collections(_restricted, restricted, _pay, _sized, _index)
    _fixed.update({_t.__name__: _names for _t, _names in _more_fixed.items()})
    for _t, _names in _more.items():
        _checks[_t] = {_n: _f or _checks[dict][_n] for _n, _f in _names.items()}
    for _t in (*_checks, float, complex):
        _names = {*_kinds.get(_t.__name__, ()), *_fixed[_t.__name__], *_checks.get(_t, ())}
        if _t in (bytes, range):
            _names.add("[]")
        _kinds[_t.__name__] = sorted(_names)
        _restricted.allow_kind(_t, _kinds[_t.__name__])
    for _t, _names in _checks.items():
        for _n, _f in {} if _t in _more else _names.items():
            _restricted.allow_call(getattr(_t, _n), False, _f)
    _written = {**restricted.MUTATORS, **{_t: ${JSON.stringify(Object.fromEntries(Object.entries(COLLECTION_MEMBERS).map(([n, m]) => [n, m.writes])))}[_t.__name__] for _t in _more}}
    _load, _frame = opcode.opmap["LOAD_ATTR"], sys._getframe
    def _called(_names, _writes):
        def _rule(obj, name):
            # Whether the cell's own code is at the read a direct call makes: LOAD_ATTR in its method form.
            if name not in _names:
                return False
            _f = _frame(1)
            _i, _b = _f.f_lasti, _f.f_code.co_code
            if _b[_i] != _load or not _b[_i + 1] & 1:
                return False
            # A method that writes its value asks when the cell does not own the value.
            if name in _writes:
                if not _restricted.owned(obj):
                    raise restricted.NotInDialect("not in dialect: a method that writes a value the cell does not own: " + repr(name) + " of " + type(obj).__name__)
                _restricted.write_barrier(obj)
            return True
        return _rule
    for _t, _names in _checks.items():
        _restricted.allow_dynamic(_t, _called(frozenset(_names), frozenset(_written.get(_t, ()))))
    _every = frozenset(_n for _names in _checks.values() for _n in _names)
    # The names off the lists now, and those off them for good: a library's function that reads one is called by any cell.
    _off, _always = [(frozenset(), True)], set()
    _default = _ml_std["collections"].defaultdict
    def _only(_names, _reads=True):
        # Set the lists for one cell: a scanning method in _names is off them, every other one on. _reads: whether it may
        # read a defaultdict's items.
        _names = frozenset(_names) | _always
        if (_names, _reads) != _off[0]:
            for _t, _scans in _checks.items():
                _restricted.allow_kind(_t, [_n for _n in _kinds[_t.__name__] if (_n not in _names or _n not in _scans)
                                              and (_reads or _t is not _default or _n != "[]")])
            _off[0] = _names, _reads
    def _values(_co):
        # The scanning names this code reads other than to call them directly, in it and every code it holds.
        _out, _todo = set(), [_co]
        while _todo:
            _c = _todo.pop()
            _todo.extend(_k for _k in _c.co_consts if type(_k) is types.CodeType)
            if not _every.isdisjoint(_c.co_names):
                _out.update(_i.argval for _i in dis.get_instructions(_c)
                            if _i.opname == "LOAD_ATTR" and _i.argval in _every and not _i.arg & 1)
        return _out
    restricted._ml_scan_values, restricted._ml_scan_only, restricted._ml_scan_always = _values, _only, _always
    return ""
`;
