// python-dialect-scan.ts — charges a built-in method that reads its whole receiver or argument, by the length it reads, before it runs.

/** Items (characters, list items, dict keys) one step of the budget pays for, by what the method does. Set on the strict
 *  basis, as `FILE_BYTES_PER_STEP` is: the cheapest step takes 18.1 ns, and each figure is 18.1 divided by the family's
 *  worst measured time per item, rounded down. Measured on the shipped core c582a1f3 in Node on one laptop: 4,000,000
 *  items, the best of 3 runs, the slowest of the inputs tried. The time per item is beside each. */
export const SCAN_ITEMS_PER_STEP = {
    /** `find`, `index` of a text: 1.83 ns (a two-character needle that almost matches everywhere). */
    find: 9,
    /** `isdigit`: 1.34 ns. */
    isdigit: 13,
    /** `lower`: 6.95 ns. */
    lower: 2,
    /** `upper`: 4.62 ns. */
    upper: 3,
    /** `split` at a separator: 6.41 ns. */
    split: 2,
    /** `split` at white space: 2.25 ns; `splitlines`: 2.11 ns. */
    lines: 8,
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
    /** Characters of new text `replace` writes: 0.082 ns. */
    written: 220,
    /** One character of a needle compared at one place of the text: 0.20 ns (30 characters or more, all but one the same). */
    compared: 90,
};

/** Steps `join` is charged for each part (9.80 ns with a wide separator, and the check reads each part's length first). */
export const SCAN_STEPS_PER_PART = 4;

/** Steps for each pair a set takes from `d.items()`: 183 ns, since each is a new tuple and is hashed. */
export const SCAN_STEPS_PER_PAIR = 11;

/** The listed methods that are charged, by built-in type. The other listed ones (`append`, `get`, `items`, `keys`,
 *  `values`, `hex`) take the same time whatever they are called on. */
export const SCAN_METHODS: Record<"str" | "list" | "tuple" | "dict" | "set", string[]> = {
    str: ["endswith", "find", "index", "isdigit", "join", "lower", "replace", "split", "splitlines", "startswith", "strip", "upper"],
    list: ["copy", "index"],
    tuple: ["index"],
    dict: ["copy", "update"],
    set: ["copy", "update"],
};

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
    import dis, opcode, sys, types
    _views = {}.keys(), {}.values(), {}.items()
    _pairs = type(_views[2])
    _charge, _sized = _restricted.charge, {_t: _t.__len__ for _t in (str, bytes, list, tuple, dict, set, frozenset, range, *map(type, _views))}
    _size = lambda _x: _sized[type(_x)](_x) if type(_x) in _sized else 0
    _str = str.__len__
    def _pay(_n):
        if _n > 0:
            _charge(_n)
    def _arg(_args, _kw, _at, _name, _default=None):
        # The argument at a position (the receiver is 0) or under its keyword. A call Python itself refuses pays little.
        return _args[_at] if len(_args) > _at else (_kw or {}).get(_name, _default)
    def _total(_x):
        # The characters in a container of texts, or 0 where one is no text: the method itself then raises.
        try:
            return sum(map(_str, _x))
        except TypeError:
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
        _pay(sum(_size(_x) * (${SCAN_STEPS_PER_PAIR} if type(_x) is _pairs else 1) for _x in args[1:]) // ${SCAN_ITEMS_PER_STEP.item})
    def _dict_update(func, self, args, kwargs):
        _x = _arg(args, None, 1, "")
        if type(_x) is dict:    # update reads .keys of anything else, which asks
            _pay(_size(_x) // ${SCAN_ITEMS_PER_STEP.copy})
    _checks = {
        str: {"endswith": _affix, "startswith": _affix, "find": _find, "index": _find,
              "isdigit": _by(${SCAN_ITEMS_PER_STEP.isdigit}), "join": _join, "lower": _by(${SCAN_ITEMS_PER_STEP.lower}), "upper": _by(${SCAN_ITEMS_PER_STEP.upper}),
              "replace": _replace, "split": _split, "splitlines": _by(${SCAN_ITEMS_PER_STEP.lines}), "strip": _strip},
        list: {"copy": _by(${SCAN_ITEMS_PER_STEP.listCopy}), "index": _index},
        tuple: {"index": _index},
        dict: {"copy": _by(${SCAN_ITEMS_PER_STEP.copy}), "update": _dict_update},
        set: {"copy": _by(${SCAN_ITEMS_PER_STEP.copy}), "update": _set_update},
    }
    for _t, _names in _checks.items():
        for _n, _f in _names.items():
            _restricted.allow_call(_t.__dict__[_n], False, _f)
    _load, _frame = opcode.opmap["LOAD_ATTR"], sys._getframe
    def _called(_names):
        def _rule(obj, name):
            # Whether the cell's own code is at the read a direct call makes: LOAD_ATTR in its method form.
            if name not in _names:
                return False
            _f = _frame(1)
            _i, _b = _f.f_lasti, _f.f_code.co_code
            return _b[_i] == _load and bool(_b[_i + 1] & 1)
        return _rule
    for _t, _names in _checks.items():
        _restricted.allow_dynamic(_t, _called(frozenset(_names)))
    _every = frozenset(_n for _names in _checks.values() for _n in _names)
    # The names off the lists now, and those off them for good: a library's function that reads one is called by any cell.
    _off, _always = [frozenset()], set()
    def _only(_names):
        # Set the lists for one cell: a scanning method in _names is off them, every other one on.
        _names = frozenset(_names) | _always
        if _names != _off[0]:
            for _t, _scans in _checks.items():
                _restricted.allow_kind(_t, [_n for _n in _kinds[_t.__name__] if _n not in _names or _n not in _scans])
            _off[0] = _names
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
