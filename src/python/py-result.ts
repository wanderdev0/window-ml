// py-result.ts — how a cell's pandas and numpy results become JSON text and a table: the Python the wrapper runs for them.

/**
 * Python functions run in the points module (ml-points.ts, `_ml_point_types`), whose globals no cell writes: the wrapper
 * calls them after the cell, when `any`, `zip` or `str` in the cell's own namespace may be the cell's variables.
 * - `writable(o)`: what `json.dumps` writes for a value it cannot write itself.
 * - `shown(result)`: the result as the model reads it. A Series is its printed text, as a frame is.
 * - `table_frame(result)`: the frame a returned frame's or Series' table and stored whole are made from, its index as columns.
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

def _labels(x):
    # An index level as its column. Labels of more than one kind (the numbers of the rows and a last one "Total") are
    # written as text: Arrow holds one kind a column, and would refuse the whole frame. A missing label stays missing.
    from pandas.api.types import infer_dtype
    _kind = infer_dtype(x, skipna=True) if x.dtype == object else ""
    if not _kind.startswith("mixed") or _kind == "mixed-integer-float":
        return _flat(x)
    return [None if _gone else str(_v) for _v, _gone in zip(x, x.isna())]

def _indexed(df, ix):
    # A frame with its index before its columns when the index holds data: a column per level, each under its own name.
    # Names must differ for Arrow and for ml.table, so an index column that would repeat one is renamed. The names become
    # text here, as the table and Arrow write them, so a name of a frame with two header rows stays one name.
    if _bare_index(ix):
        return df
    _df = df.reset_index(drop=True)
    _df.columns = [str(_c) for _c in _df.columns]
    _seen, _many = set(_df.columns), ix.nlevels > 1
    for _i in range(ix.nlevels):
        _alt = f"level_{_i}" if _many else "index"
        _name, _j = _alt if ix.names[_i] is None else str(ix.names[_i]), 0
        while _name in _seen:
            _name, _j = _alt if not _j else f"{_alt}_{_j}", _j + 1
        _seen.add(_name)
        _df.insert(_i, _name, _labels(ix.get_level_values(_i)))
    return _df

def table_frame(result):
    # A Series is one column of values; a frame is itself.
    if result.__class__.__name__ == "Series":
        return _indexed(_flat(result).to_frame("value" if result.name is None else str(result.name)), result.index)
    return _indexed(result, result.index)
`;
