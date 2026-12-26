// py-result.ts — how a cell's pandas and numpy results become JSON text and a table: the Python the wrapper runs for them.

/**
 * Python functions run in the points module (ml-points.ts, `_ml_point_types`), whose globals no cell writes: the wrapper
 * calls them after the cell, when `any`, `zip` or `str` in the cell's own namespace may be the cell's variables.
 * - `writable(o)`: what `json.dumps` writes for a value it cannot write itself.
 * - `shown(result)`: the result as the model reads it. A Series is its printed text, as a frame is.
 * - `series_frame(s)`: a Series as the frame its table and its stored whole are made from.
 */
export const RESULT_SHAPES = /* python */ `
def _bare_index(ix):
    # Whether an index says nothing the position does not: 0, 1, 2, … with no name. Any other holds data (the values of a
    # value_counts, the keys of a groupby), so it goes with the values.
    return type(ix).__name__ == "RangeIndex" and ix.start == 0 and ix.step == 1 and ix.name is None

def writable(o):
    # An array, an Index or a Series is a list of its values: .item() is for a scalar and raises on any other length, which
    # made the whole result an empty object. A Series whose index holds data is a list of [label, value] pairs, so equal
    # labels stay apart. numpy hands a date in nanoseconds back as an integer, so an array's dates are written as text.
    _p = plain(o)
    if _p is not None:
        return _p
    if (getattr(type(o), "__module__", "") or "").split(".")[0] == "pandas" and hasattr(o, "tolist"):
        if type(o).__name__ == "Series" and not _bare_index(o.index):
            return [[_k, _v] for _k, _v in zip(o.index.tolist(), o.tolist())]
        return o.tolist()
    if any(_c.__name__ == "ndarray" and _c.__module__ == "numpy" for _c in type(o).__mro__):
        return (o.astype(str) if o.dtype.kind in "mM" else o).tolist()
    return o.item() if hasattr(o, "item") else str(o)

def shown(result):
    return str(result) if result.__class__.__name__ == "Series" and hasattr(result, "to_frame") else result

def _flat(x):
    # An interval or a period has no JSON or Arrow form a reader could use: its text is what a person reads.
    _kind = str(getattr(getattr(x.dtype, "categories", x), "dtype", x.dtype))
    return x.astype(str) if "interval" in _kind or "period" in _kind else x

def series_frame(s):
    # One column of values, with the index before it when it holds data: a column per level, each under its own name. Names
    # must differ for Arrow and for ml.table, so an index column that would repeat one is renamed.
    _val = "value" if s.name is None else str(s.name)
    _df = _flat(s).to_frame(_val).reset_index(drop=True)
    if _bare_index(s.index):
        return _df
    _seen, _many = {_val}, s.index.nlevels > 1
    for _i in range(s.index.nlevels):
        _alt = f"level_{_i}" if _many else "index"
        _name, _j = _alt if s.index.names[_i] is None else str(s.index.names[_i]), 0
        while _name in _seen:
            _name, _j = _alt if not _j else f"{_alt}_{_j}", _j + 1
        _seen.add(_name)
        _df.insert(_i, _name, _flat(s.index.get_level_values(_i)))
    return _df
`;
