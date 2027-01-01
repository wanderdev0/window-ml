// python-dialect-collections.ts — Counter, defaultdict, deque and OrderedDict inside the Python dialect: the members a cell may use, and what a call on one is checked and charged for.

/** The classes of `collections` a cell may call, and the members it may use of each. `charged` ones go through their
 *  receiver or argument and are priced before they run; `fixed` ones take the same time whatever they are called on;
 *  `writes` names those of either that change the receiver, which has to be the cell's own. */
export const COLLECTION_MEMBERS: Record<string, { charged: string[]; fixed: string[]; writes: string[] }> = {
    Counter: {
        charged: ["copy", "most_common", "subtract", "total", "update"], fixed: ["[]", "[]=", "get", "items", "keys", "values"],
        writes: ["subtract", "update"],
    },
    defaultdict: {
        charged: ["clear", "copy", "update"], fixed: ["[]", "[]=", "get", "items", "keys", "pop", "popitem", "setdefault", "values"],
        writes: ["clear", "pop", "popitem", "setdefault", "update"],
    },
    deque: {
        charged: ["clear", "copy", "count", "extend", "extendleft", "index", "insert", "remove", "reverse", "rotate"],
        fixed: ["[]", "[]=", "append", "appendleft", "maxlen", "pop", "popleft"],
        writes: ["append", "appendleft", "clear", "extend", "extendleft", "insert", "pop", "popleft", "remove", "reverse", "rotate"],
    },
    OrderedDict: {
        charged: ["clear", "copy", "update"], fixed: ["[]", "[]=", "get", "items", "keys", "move_to_end", "pop", "popitem", "setdefault", "values"],
        writes: ["clear", "move_to_end", "pop", "popitem", "setdefault", "update"],
    },
};

/** What a `defaultdict` may make for a missing key, beside `decimal.Decimal` and None. */
export const DEFAULT_FACTORIES = ["bool", "dict", "float", "int", "list", "set", "str", "tuple"];

/** Steps an item costs, on the basis of `STDLIB_STEPS`: the slowest input measured on the shipped core. */
export const COLLECTION_STEPS = {
    /** An item a Counter counts. */
    counted: 20,
    /** An item of a Counter that is sorted for `most_common` or written by `repr`. */
    sorted: 90,
    /** A count `total` adds. */
    added: 7,
    /** An item that becomes a key of a defaultdict or an OrderedDict. */
    keyed: 12,
    /** An item a deque takes, moves or compares. */
    moved: 3,
    /** An item of anything that makes each as it is read: pandas' own values. */
    read: 60,
};

/** The functions a generator expression is handed to as a list, beside the built-in ones the core knows, by module. */
export const MORE_CONSUMERS: Record<string, string[]> = { collections: ["Counter", "deque", "OrderedDict"], math: ["fsum", "prod"] };

/**
 * Python that defines `_ml_collections(_restricted, restricted, pay, sized, index)`, called by `_ml_scans`: it registers
 * the four classes and returns the checks of their members, by class. A member that is charged is admitted only where it
 * is called, as the built-in types' are. Also `_ml_consumers(restricted)`, which widens what the membership check
 * rewrites to {@link MORE_CONSUMERS}.
 */
export const COLLECTIONS_SETUP = /* python */ `
def _ml_collections(_restricted, restricted, _pay, _sized, _index):
    import collections, decimal
    _iterators, _data, _members = restricted._ml_iterators, restricted._ml_data, ${JSON.stringify(COLLECTION_MEMBERS)}
    _Counter, _default, _deque, _Ordered = (getattr(collections, _n) for _n in ("Counter", "defaultdict", "deque", "OrderedDict"))
    _np = _ml_lib["ndarray"]
    _plain = set(map(id, (str, bytes, bytearray, *_sized, _np, _Counter, _default, _deque, _Ordered)))
    def _no(_what):
        raise restricted.NotInDialect("not in dialect: " + _what)
    def _take(_what, _xs, _kw, _per):
        # What the call goes through: charged by its length. Anything else plain Python refuses by itself.
        for _x in _xs:
            _t = type(_x)
            if id(_t) in _iterators:
                _no(_what + " of an iterator: wrap it in list(...)")
            if id(_t) not in _data:
                _no(_what + " of anything but a built-in, standard-library, numpy or pandas value")
            if _t is _np:
                _pay(_x.size * _per)
            elif hasattr(_t, "__len__"):
                _pay(len(_x) * (_per if id(_t) in _plain else ${COLLECTION_STEPS.read}))
        _pay(len(_kw or ()) * _per)
    def _by_length(_per):
        def _check(func, self, args, kwargs):
            _pay(len(args[0]) * _per)
        return _check
    def _taking(_what, _from, _per):
        def _check(func, self, args, kwargs):
            _take(_what, args[_from:], kwargs, _per)
        return _check
    _factories = restricted._ml_factories = {id(_f): _f for _f in (${DEFAULT_FACTORIES.join(", ")}, decimal.Decimal, None)}
    def _make_default(func, self, args, kwargs):
        if args and id(args[0]) not in _factories:
            _no("collections.defaultdict() of anything but ${DEFAULT_FACTORIES.join(", ")}, Decimal or None")
        _take("collections.defaultdict()", args[1:], kwargs, ${COLLECTION_STEPS.keyed})
    def _make_deque(func, self, args, kwargs):
        _kw = dict(kwargs or {})
        _xs = [*args[:1], *([_kw["iterable"]] if "iterable" in _kw else [])]
        _most = [*args[1:], *([_kw["maxlen"]] if "maxlen" in _kw else [])]
        if any(type(_x) is not int and _x is not None for _x in _most):
            _no("collections.deque() with a maxlen that is not a whole number or None")
        _take("collections.deque()", _xs, None, ${COLLECTION_STEPS.moved})
    def _shown(func, self, args, kwargs):
        _pay(len(args[0]) * ${COLLECTION_STEPS.sorted})
    _makes = {_Counter: _taking("collections.Counter()", 0, ${COLLECTION_STEPS.counted}), _default: _make_default, _deque: _make_deque,
              _Ordered: _taking("collections.OrderedDict()", 0, ${COLLECTION_STEPS.keyed})}
    _moves, _keys = _by_length(${COLLECTION_STEPS.moved}), _by_length(${COLLECTION_STEPS.keyed})
    _checks = {
        _Counter: {"copy": _moves, "most_common": _shown, "total": _by_length(${COLLECTION_STEPS.added}),
                   **{_n: _taking(".{}() of a Counter".format(_n), 1, ${COLLECTION_STEPS.counted}) for _n in ("subtract", "update")}},
        _default: {"clear": None, "copy": _moves, "update": None},
        _deque: {**{_n: _moves for _n in ("clear", "copy", "insert", "reverse", "rotate")}, **{_n: _index for _n in ("count", "index", "remove")},
                 **{_n: _taking(".{}() of a deque".format(_n), 1, ${COLLECTION_STEPS.moved}) for _n in ("extend", "extendleft")}},
        _Ordered: {"clear": _keys, "copy": _keys, "update": _taking(".update() of an OrderedDict", 1, ${COLLECTION_STEPS.keyed})},
    }
    # Each is put back whole when a run that wrote it is refused.
    def _dict_back(_x, _was):
        dict.clear(_x)
        dict.update(_x, _was)
    def _ordered_back(_x, _was):
        _Ordered.clear(_x)
        for _k, _v in _was:
            _Ordered.__setitem__(_x, _k, _v)
    def _deque_back(_x, _was):
        _deque.clear(_x)
        _deque.extend(_x, _was)
    for _t, _save, _back in ((_Counter, dict, _dict_back), (_default, dict, _dict_back), (_Ordered, lambda _x: list(_Ordered.items(_x)), _ordered_back), (_deque, list, _deque_back)):
        _restricted.allow_snapshot(_t, _save, _back)
        _restricted.allow_call(_t, True, _makes[_t])
        _restricted.allow_fresh(_t)
        _restricted.allow_mutators(_t, _members[_t.__name__]["writes"] + (["_keep_positive"] if _t is _Counter else []))
        _sized[_t] = _t.__len__
        for _n, _f in list(_checks[_t].items()):
            if _f is None:          # dict's own method, charged there
                continue
            # Written in Python, or making one of its class: lifted, and what it makes is the cell's.
            _restricted.allow_call(getattr(_t, _n), True, _f)
            if _n in ("copy", "most_common"):
                _restricted.allow_fresh(getattr(_t, _n))
    # Counter's text sorts its items in Python that reads names no cell may: one call, lifted and charged.
    _show = _Counter.__repr__
    _restricted.allow_call(_show, True, _shown)
    def __repr__(self):
        return _show(self)
    __repr__.__qualname__, __repr__.__doc__ = _show.__qualname__, _show.__doc__
    _Counter.__repr__ = __repr__
    # A missing key read from a defaultdict is written to it, with no check of whose it is. So a cell that can reach one
    # it does not own may read no item of any, and what a refused cell added to its own is taken out again.
    _met = restricted._ml_defaults = []
    def _owned():
        return all(map(_restricted.owned, _met))
    def _kept():
        return [(_x, dict(_x)) for _x in _met]
    def _put_back(_was):
        for _x, _items in _was:
            _dict_back(_x, _items)
    restricted._ml_defaults_owned, restricted._ml_defaults_kept, restricted._ml_defaults_back = _owned, _kept, _put_back
    return _checks, {_t: [_n for _n in _members[_t.__name__]["fixed"]] + (["_keep_positive"] if _t is _Counter else []) for _t in _checks}

def _ml_consumers(restricted):
    import ast
    _more = ${JSON.stringify(MORE_CONSUMERS)}
    _bare = {_n for _names in _more.values() for _n in _names}
    _class = restricted._Membership
    _call = _class.visit_Call
    def _import(self, node):
        # What this cell's own imports call the modules and the functions: import collections as c, from math import prod as p.
        _names = self.__dict__.setdefault("_ml_alias", {})
        for _a in node.names:
            _whole = isinstance(node, ast.Import)
            if _whole and _a.name in _more:
                _names[_a.asname or _a.name] = _a.name
            elif not _whole and _a.name in _more.get(node.module, ()):
                _names[_a.asname or _a.name] = (node.module, _a.name)
        return self.generic_visit(node)
    def visit_Call(self, node):
        _f, _names, _is = node.func, self.__dict__.get("_ml_alias", {}), None
        if isinstance(_f, ast.Name):
            _is = _names.get(_f.id, _f.id)
            _is = _is[1] if type(_is) is tuple else _is if _is in _bare else None
        elif isinstance(_f, ast.Attribute) and isinstance(_f.value, ast.Name):
            _m = _names.get(_f.value.id, _f.value.id)
            _is = _f.attr if type(_m) is str and _f.attr in _more.get(_m, ()) else None
        if _is and node.args and len(node.args) <= (2 if _is == "deque" else 1) and isinstance(node.args[0], ast.GeneratorExp):
            _g = node.args[0]
            node.args[0] = ast.copy_location(ast.ListComp(elt=_g.elt, generators=_g.generators), _g)
        return _call(self, node)
    _class.visit_Call, _class.visit_Import, _class.visit_ImportFrom = visit_Call, _import, _import
`;
