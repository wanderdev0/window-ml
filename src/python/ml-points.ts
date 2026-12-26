// ml-points.ts — Python's `ml.Point` and `ml.Box`: the two types, the search of a cell's return value for them, and the tokens minted from it (docs/spec/ML_PYTHON.md, "ml.Point and ml.Box").

// Two halves that do not trust each other. The PYTHON half (`ML_POINT_TYPES`) builds the types once per interpreter and
// lists the ones a finished cell returned. The TYPESCRIPT half (`readPoints`, `mintPoints`) checks that list again, every
// number and every place, because an approved cell can change anything on the Python side.

import { RESULT_SHAPES } from "./py-result";

/** The most tokens one call mints from the types. Each is one message to the page. */
export const POINTS_MAX_TOKENS = 16;
/** How many containers deep a point is looked for: `{"rows": [{"button": p}]}` is 3. */
export const POINTS_MAX_DEPTH = 3;
/** The most objects the search visits before it stops. */
export const POINTS_MAX_VISITED = 10_000;
/** The largest coordinate either type takes, in magnitude. */
export const POINTS_MAX_COORD = 1e6;

/** What `python_exec`'s description says of the types. */
export const POINTS_DESCRIPTION = "Return `ml.Point(x, y)` or `ml.Box(left, top, right, bottom)`, in viewport pixels, to get a clickable @pt or @box; a list or dict of them works too.";
/** The result's line when more were returned than are minted. */
export const pointsOverCount = (more: number): string => `Only the first ${POINTS_MAX_TOKENS} points and boxes became tokens; ${more} more are shown as numbers.`;
/** The result's line when the search stopped before the end of the value. */
export const POINTS_CUT = "The result is too large to search fully, so some points in it may not have become tokens. Return the points in a smaller value.";
/** The result's line when the call has an `image`, whose pixels the cell's numbers are. */
export const POINTS_WITH_IMAGE = "ml.Point and ml.Box are viewport pixels, and this cell worked on an image, so no token was minted. Return the image's pixels and set cast instead.";
/** The result's line when the cell returned points or boxes and the value reached us as something other than plain JSON, so
 *  none has a place a token could take. */
export const POINTS_NOT_JSON = "The result holds ml.Point or ml.Box values, but no token was minted: something else in it is not plain JSON (a NaN, for example). Return the points alone, or beside plain values only.";
/** `ml.Point`'s TypeError. */
export const POINT_TYPE_ERROR = "ml.Point takes two finite numbers, x and y, in viewport pixels";
/** `ml.Box`'s TypeError. */
export const BOX_TYPE_ERROR = "ml.Box takes four finite numbers, left, top, right and bottom, in viewport pixels";
/** The limit as a person reads it, from the constant: `1,000,000`. */
const MAX_COORD_TEXT = POINTS_MAX_COORD.toLocaleString("en-US");
/** `ml.Point`'s ValueError for a finite coordinate past the limit. */
export const POINT_RANGE_ERROR = `ml.Point takes coordinates in viewport pixels, at most ${MAX_COORD_TEXT} from zero`;
/** `ml.Box`'s ValueError for a finite coordinate past the limit. */
export const BOX_RANGE_ERROR = `ml.Box takes coordinates in viewport pixels, at most ${MAX_COORD_TEXT} from zero`;
/** The result's line after a refused mint inside a list or dict: how many of what the cell returned have no token. */
export const pointsLeft = (left: number, total: number): string => `Minting stopped there: ${left} of the ${total} points and boxes are left as numbers.`;
/** `ml.Box`'s ValueError for sides in the wrong order. */
export const BOX_ORDER_ERROR = "ml.Box takes left, top, right, bottom; right must be greater than left and bottom greater than top (it does not take a width and height)";
/** `help(ml.Point)`. */
export const POINT_DOC = "A point on the page, in viewport pixels. Return it to get a clickable @pt.";
/** `help(ml.Box)`. */
export const BOX_DOC = "A region of the page, in viewport pixels: left, top, right, bottom. Return it to get a @box.";

/** The module's own source, run once in its own globals: no function in it can see, or keep alive, a cell's namespace. */
const POINTS_MODULE = /* python */ `
import sys
made = False
_set = object.__setattr__
_np_real = []

def _num(v):
    _t = type(v)
    if _t is not int and _t is not float:
        _np = sys.modules.get("numpy")
        if _np is None:
            return None
        if not _np_real:
            _np_real.extend(_k for _k in set(_np.sctypeDict.values()) if issubclass(_k, (_np.integer, _np.floating))
                            and _k is not _np.longdouble and not issubclass(_k, _np.timedelta64))
        if not any(_t is _k for _k in _np_real):
            return None
        v = v.item()
    return v if float("-inf") < v < float("inf") else None

def _take(vals, type_error, range_error):
    # Every value's type before any value's range, so the sentence raised is true of the call.
    global made
    _n = [_num(_v) for _v in vals]
    if any(_v is None for _v in _n):
        raise TypeError(type_error)
    if not all(-${POINTS_MAX_COORD} <= _v <= ${POINTS_MAX_COORD} for _v in _n):
        raise ValueError(range_error)
    made = True
    return _n

class _Value:
    __slots__ = ()
    def __setattr__(self, k, v): raise AttributeError("a " + type(self).__name__ + " is read-only")
    def __delattr__(self, k): raise AttributeError("a " + type(self).__name__ + " is read-only")
    # An operator runs its method under the dialect's gate, so these use only what a cell may, and _hash_of is admitted.
    def __hash__(self): return _hash_of(self)

class Point(_Value):
    ${JSON.stringify(POINT_DOC)}
    __slots__ = ("x", "y", "_image")
    def __init__(self, x, y):
        x, y = _take((x, y), ${JSON.stringify(POINT_TYPE_ERROR)}, ${JSON.stringify(POINT_RANGE_ERROR)})
        _set(self, "x", x); _set(self, "y", y); _set(self, "_image", None)
    def __repr__(self): return f"ml.Point({self.x!r}, {self.y!r})"
    # The exact type first, so no other value's code runs. Equal by numbers: 1 and 1.0 are, and hash alike.
    def __eq__(self, o): return self is o or (type(o) is Point and type(self) is Point and self.x == o.x and self.y == o.y)
    __hash__ = _Value.__hash__

class Box(_Value):
    ${JSON.stringify(BOX_DOC)}
    __slots__ = ("left", "top", "right", "bottom", "_image")
    def __init__(self, left, top, right, bottom):
        left, top, right, bottom = _take((left, top, right, bottom), ${JSON.stringify(BOX_TYPE_ERROR)}, ${JSON.stringify(BOX_RANGE_ERROR)})
        if right <= left or bottom <= top:
            raise ValueError(${JSON.stringify(BOX_ORDER_ERROR)})
        _set(self, "left", left); _set(self, "top", top); _set(self, "right", right); _set(self, "bottom", bottom)
        _set(self, "_image", None)
    def __repr__(self): return f"ml.Box({self.left!r}, {self.top!r}, {self.right!r}, {self.bottom!r})"
    def __eq__(self, o):
        return self is o or (type(o) is Box and type(self) is Box and self.left == o.left and self.top == o.top
                             and self.right == o.right and self.bottom == o.bottom)
    __hash__ = _Value.__hash__

for _c in (Point, Box):
    _c.__module__ = "ml"
_fields = {Point: ("x", "y"), Box: ("left", "top", "right", "bottom")}
_reads = {_c: [_c.__dict__[_f].__get__ for _f in _fs] for _c, _fs in _fields.items()}

def _numbers(o):
    _t = type(o)
    return [_r(o, _t) for _r in _reads[_t]] if _t is Point or _t is Box else None

def _hash_of(o):
    _n = _numbers(o)
    return object.__hash__(o) if _n is None else hash((type(o).__name__, *_n))

def plain(o):
    _n = _numbers(o)
    return None if _n is None else dict(zip(_fields[type(o)], _n))

# Functions, so each keeps its own container's path while the search is inside another.
def _items(path, pairs):
    for _i, _y in pairs:
        yield (*path, _i), _y

def _entries(path, d, dumps):
    # A key as json writes it, so the place is found again in the parsed value. json refuses any other key.
    for _k, _y in d.items():
        if type(_k) in (str, int, float, bool, type(None)):
            yield (*path, _k if type(_k) is str else dumps(_k)), _y

def found(value, dumps):
    _out, _total, _visited, _cut = [], 0, 0, False
    _todo = [iter([((), value)])]
    while _todo:
        _next = next(_todo[-1], None)
        if _next is None:
            _todo.pop()
            continue
        _visited += 1
        if _visited > ${POINTS_MAX_VISITED}:
            _cut = True
            break
        _path, _x = _next
        _t = type(_x)
        if _t is Point or _t is Box:
            _total += 1
            if len(_out) < ${POINTS_MAX_TOKENS}:
                _out.append([list(_path), _numbers(_x)])
        elif len(_path) < ${POINTS_MAX_DEPTH}:
            if _t is list or _t is tuple:
                _todo.append(_items(_path, enumerate(_x)))
            elif _t is dict:
                _todo.append(_entries(_path, _x, dumps))
    return dumps({"points": _out, "total": _total, "cut": _cut}) if _total or _cut else None

def admit(rx):
    for _c, _fs in _fields.items():
        rx.allow_kind(_c, list(_fs))
        rx.allow_call(_c, True, None)
    rx.allow_call(_hash_of, True, None)
`;

/**
 * The Python half: defines `_ml_point_types()`, returning the module `sys.modules["_ml_point_types"]`, built on the first
 * call in an interpreter and the same one after. A point kept from one cell is therefore the type the next cell's search
 * looks for, though the `ml` facade is rebuilt each cell. The module holds:
 * - `Point`, `Box`: read-only values, equal when their type and numbers are. Every argument is matched on its EXACT type before any method of it could run.
 * - `made`: whether one was ever built here. With none, a cell's result is not searched.
 * - `found(value, dumps)`: `{"points": [[path, numbers], …], "total": n, "cut": bool}` as JSON text, or None. It compares
 *   types by identity, enters only an exact `list`, `tuple` or `dict`, and calls nothing the cell could have defined.
 * - `plain(o)`: a point or box as the dict its place in the result holds, else None.
 * - `writable`, `shown`, `series_frame`: how a pandas or numpy result is written (py-result.ts).
 * - `admit(rx)`: lets a cell inside the read-only dialect call the two and read their fields, and nothing else. Reading them
 *   off `ml` is the facade's one entry (python-runtime.ts, `_ml_table_inside`).
 */
export const ML_POINT_TYPES = /* python */ `
def _ml_point_types():
    import sys
    # A module's class, from a module: a name in \`types\` is what an earlier full cell last put there.
    _module = type(sys)
    _m = sys.modules.get("_ml_point_types")
    if type(_m) is not _module:
        _m = _module("_ml_point_types")
        exec(${JSON.stringify(POINTS_MODULE + RESULT_SHAPES)}, _m.__dict__)
        sys.modules["_ml_point_types"] = _m
    return _m
`;

/** One point or box of a cell's result, checked: where it sits in the parsed value, and its numbers. */
export interface FoundPoint { path: (string | number)[]; pt?: { x: number; y: number }; box?: { left: number; top: number; right: number; bottom: number } }
/** What a cell's result held, checked. `total` counts those past the bound too. */
export interface FoundPoints { points: FoundPoint[]; total: number; cut: boolean }

const isCoord = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= POINTS_MAX_COORD;

/** The value at `path`, own properties only; undefined where there is none. */
function at(value: unknown, path: (string | number)[]): unknown {
    let v = value;
    for (const k of path) {
        if (v === null || typeof v !== "object" || !Object.prototype.hasOwnProperty.call(v, k)) return undefined;
        v = (v as Record<string | number, unknown>)[k];
    }
    return v;
}

/** Whether `v` is exactly the plain object a point or box leaves in its place: these fields, these numbers. */
const isPlain = (v: unknown, want: Record<string, number>): boolean => !!v && typeof v === "object" && !Array.isArray(v)
    && Object.keys(v).length === Object.keys(want).length && Object.entries(want).every(([k, n]) => (v as Record<string, unknown>)[k] === n);

/**
 * Check what the sandbox says of the points a cell returned. Nothing in it is trusted: at most {@link POINTS_MAX_TOKENS}
 * entries are read, each needs a short path, finite numbers in range, a box in order, and the same numbers at that place
 * in the value the model is shown. An entry that fails is dropped.
 * @param raw the sandbox's report (`found`, parsed), or anything
 * @param value the cell's value, parsed
 * @returns the checked points, or null when there is nothing to say
 */
export function readPoints(raw: unknown, value: unknown): FoundPoints | null {
    const r = raw as { points?: unknown; total?: unknown; cut?: unknown } | null | undefined;
    if (!r || typeof r !== "object" || !Array.isArray(r.points)) return null;
    const points: FoundPoint[] = [];
    for (const e of r.points.slice(0, POINTS_MAX_TOKENS)) {
        if (!Array.isArray(e) || !Array.isArray(e[0]) || !Array.isArray(e[1])) continue;
        const [path, n] = e as [unknown[], unknown[]];
        if (path.length > POINTS_MAX_DEPTH || !path.every((k) => typeof k === "string" || (Number.isInteger(k) && (k as number) >= 0)) || !n.every(isCoord)) continue;
        const [a, b, c, d] = n as number[];
        const pt = n.length === 2 ? { x: a, y: b } : undefined;
        const box = n.length === 4 && c > a && d > b ? { left: a, top: b, right: c, bottom: d } : undefined;
        if (!(pt || box) || !isPlain(at(value, path as string[]), (pt ?? box)!)) continue;
        points.push({ path: path as (string | number)[], ...(pt ? { pt } : { box }) });
    }
    const total = Number.isInteger(r.total) ? Math.min(Math.max(r.total as number, points.length), POINTS_MAX_VISITED) : points.length;
    const cut = r.cut === true;
    return points.length || cut ? { points, total, cut } : null;
}

/**
 * Whether the sandbox listed points and {@link readPoints} found a place for none. Only the presence of a list is read:
 * all it decides is whether a fixed sentence is said.
 * @param raw the sandbox's report, or anything
 * @param found what {@link readPoints} made of it
 */
export const pointsLost = (raw: unknown, found: FoundPoints | null): boolean => {
    const listed = (raw as { points?: unknown } | null | undefined)?.points;
    return !found?.points.length && Array.isArray(listed) && listed.length > 0;
};

/** A point or box's numbers as the model reads them, rounded as `cast` rounds: `(640, 412)`. */
const coords = (p: FoundPoint): string => `(${(p.pt ? [p.pt.x, p.pt.y] : [p.box!.left, p.box!.top, p.box!.right, p.box!.bottom]).map((n) => Math.round(n)).join(", ")})`;

/** What minting a cell's points gave. */
export interface MintedPoints {
    /** The value with each minted point's token in its place; the value itself when none was minted. */
    value: unknown;
    /** The token and the line for a value that WAS a point or box; `token` is absent when its mint failed. */
    whole?: { token?: string; text: string };
    /** Lines said after the value. */
    notes: string[];
}

/**
 * Mint the checked points, one `mint` call each, in reading order. The first refusal ends it (the page would refuse the
 * rest for the same reason): what was minted stays, the others stay numbers, and one line carries the reason and how many.
 * @param found what {@link readPoints} returned
 * @param value the cell's value, parsed; not changed
 * @param mint mints one token, as `cast` does
 */
export async function mintPoints(found: FoundPoints, value: unknown, mint: (p: FoundPoint) => string | Promise<string>): Promise<MintedPoints> {
    const notes: string[] = [];
    let out = value;
    let failed = false;
    let minted = 0;
    for (const p of found.points) {
        const kind = p.pt ? "@pt" : "@box";
        let token: string;
        try { token = await mint(p); }
        catch (e) {
            const text = `${coords(p)}, but no ${kind} token was minted: ${(e as Error)?.message || e}`;
            if (!p.path.length) return { value, whole: { text }, notes };
            notes.push(`${text}. ${pointsLeft(found.total - minted, found.total)}`);
            failed = true;
            break;
        }
        if (!p.path.length) return { value, whole: { token, text: `→ ${token} at ${coords(p)}` }, notes };
        minted++;
        if (out === value) out = structuredClone(value);
        (at(out, p.path.slice(0, -1)) as Record<string | number, unknown>)[p.path[p.path.length - 1]] = `${token} ${coords(p)}`;
    }
    if (!failed && found.total > POINTS_MAX_TOKENS) notes.push(pointsOverCount(found.total - POINTS_MAX_TOKENS));
    if (found.cut) notes.push(POINTS_CUT);
    return { value: out, notes };
}
