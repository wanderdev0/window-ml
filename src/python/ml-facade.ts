// ml-facade.ts — the Python `ml` object a cell calls the `ml` wire through (docs/spec/ML_WIRE.md;
// docs/plan/repl/LANE_1_PR2_DESIGN.md).

// The facade is Python source, built by a factory so the cell never holds what it is built from. `_ml_make(send, codec)`:
// - `send(request_json)` is the transport: one wire request out, the FINAL answer back, as JSON text. It is the harness's,
//   and how it reaches the worker's closure-held post is the channel's business, not the facade's. A call that needs the
//   person is the server's per-call suspension on the running step: the transport waits through it, so the facade has no
//   ask path of its own.
// - `codec` carries `loads`, `dumps`, `b64encode` and `b64decode`: the harness's own references, captured before any cell
//   ran, never the importable `json`/`base64`, which a cell may have patched. For the synchronous members (`ml.table`) it
//   also carries `run_sync` (Pyodide's, over JSPI; None where there is none), `charge(chars)`, which bills the dialect's
//   budget inside and does nothing outside, `frame(value)`, the DataFrame builder, and `asks`, the exception an inside
//   call raises when its source needs the person (None outside). `points` is the module holding `ml.Point` and `ml.Box`
//   (ml-points.ts), built once per interpreter, never here: the facade is rebuilt each cell. `arrow(value, cap)` is a DataFrame's
//   Arrow bytes (None for any other value) and `thaw(data)` the frame of a stored one (None when it is not Arrow), for `ml.vars`:
//   the bytes go to `send` as a second argument, never inside the request.
// The request is `{ seq, call, args }` and, when it can tell, the call's `site`: where in the cell's own text the call was
// made (`AskSite`, display only; `_site` below), with the texts of the variables it uses (`values`). Which client and run it is for is stamped outside, by the offscreen
// document, so the facade sends nothing it did not get from the harness. It holds no JsProxy, and no function the cell can reach
// gets to the transport except through a member call.

import { VAR_BYTES, VAR_DEPTH, VAR_JSON_BYTES } from "../ml/ml-vars";
import { VARS_RUN_BYTES } from "../pointers/vars-store";

/** The Python names the facade's install defines in a cell's namespace (for PY_RESERVED_NAMES when it is wired). */
export const ML_FACADE_NAMES = ["ml", "MlError"] as const;

/**
 * The facade's Python source: defines `_ml_make(send, codec)`, returning `(ml, MlError)`.
 * - A member is any public attribute: `await ml.config()`, `await ml.dereference("@tool:a1b2c3f", pipe=".rows")`. Which
 *   members a realm has is the SERVER's list, so nothing is copied here; an absent one is an `MlError` the cell can catch.
 * - Keyword arguments become one trailing options object, the wire's convention.
 * - Data shaped like a tag (one key starting with "$") crosses wrapped as `{"$": …}` both ways, unwrapped one level.
 * - An answer decodes to: a `value` as plain data (`{"$bytes": …}` as `bytes`, `{"$secret": …}` as an opaque handle); a
 *   `pointer` as an `MlPointer` naming its token, which reads back through `ml.dereference`; an `error` as a raised
 *   `MlError` with its `code`. A value marked `truncated` prints one line saying so, unasked.
 */
export const ML_FACADE = /* python */ `
def _ml_make(_send, _codec):
    _loads, _dumps, _b64e, _b64d = _codec.loads, _codec.dumps, _codec.b64encode, _codec.b64decode

    class MlError(Exception):
        """An ml call the server refused or that failed: \`code\` is the wire's (Absent, Denied, BadRequest, TooLarge, …).
        \`Detached\`: the call runs on as task \`task\`, and its result arrives later."""
        def __init__(self, code, message, task=None):
            super().__init__(f"{code}: {message}")
            self.code, self.message, self.task = code, message, task

    class MlSecret:
        """A secret handle: names a grant, carries no value. Passed back as it came; it has nothing to read."""
        __slots__ = ("_name",)
        def __init__(self, name): object.__setattr__(self, "_name", name)
        def __setattr__(self, k, v): raise AttributeError("a secret handle is read-only")
        def __repr__(self): return f"<secret {self._name!r}>"

    class MlPointer:
        """A value too large to cross: it stays where it is. Read part of it with \`await ml.dereference(p, pipe=…)\`."""
        __slots__ = ("token", "label", "size")
        def __init__(self, token, label, size): self.token, self.label, self.size = token, label, size
        def __str__(self): return self.token
        def __repr__(self): return f"<pointer {self.token} ({self.label}, {self.size:,} chars): read it with a pipe>"

    # A TAG is an object with one key starting with "$". Data shaped like one (a cell's {"$secret": …}, a fetched JSON
    # {"$bytes": …}) crosses wrapped as {"$": <object>} both ways, and the receiver unwraps one level, so data is never
    # read as a tag (ML_WIRE.md, "What crosses").
    def _tagshaped(d): return len(d) == 1 and str(next(iter(d))).startswith("$")

    class _Wire:
        """An argument already in wire form."""
        __slots__ = ("v",)
        def __init__(self, v): self.v = v

    def _out(x):
        if type(x) is _Wire: return x.v
        if isinstance(x, (bytes, bytearray, memoryview)): return {"$bytes": _b64e(bytes(x)).decode("ascii")}
        if isinstance(x, MlSecret): return {"$secret": x._name}
        if isinstance(x, MlPointer): return x.token
        if isinstance(x, dict):
            d = {str(k): _out(v) for k, v in x.items()}
            return {"$": d} if _tagshaped(d) else d
        if isinstance(x, (list, tuple)): return [_out(v) for v in x]
        return x

    def _in(x):
        if isinstance(x, dict):
            if len(x) == 1 and "$" in x:
                d = x["$"]
                return {k: _in(v) for k, v in d.items()} if isinstance(d, dict) else _in(d)
            if len(x) == 1 and "$bytes" in x and isinstance(x["$bytes"], str): return _b64d(x["$bytes"])
            if len(x) == 1 and "$secret" in x and isinstance(x["$secret"], str): return MlSecret(x["$secret"])
            return {k: _in(v) for k, v in x.items()}
        if isinstance(x, list): return [_in(v) for v in x]
        return x

    # WHERE THE CALL WAS MADE, for the card that asks about it (AskSite: display only, 1-based lines, 0-based UTF-16 columns,
    # in the cell's own text). The first frame outward from here that is the cell's own (compiled as "<python_exec>", its
    # lines already the user's) gives the CALL instruction's span. CPython counts columns in UTF-8 bytes of the line it
    # compiled, which the runner indented by four spaces; both are undone against the cell's text (the frame's _ml_src).
    try:
        import sys as _sys
        _gf, _exc = _sys._getframe, _sys.exc_info
    except Exception:
        _gf = None
    _CELL, _INDENT = "<python_exec>", 4

    def _cell_frame():
        """The first frame outward from here that is the cell's own, or None."""
        f, n = _gf(1), 0
        while f is not None and f.f_code.co_filename != _CELL:
            f, n = f.f_back, n + 1
            if n > 64: return None
        return f

    def _span(f, more=False):
        """The span of the instruction a cell's frame is at, or None; with \`more\`, also its raw position and the lines."""
        try:
            _src = None if f is None else f.f_globals.get("_ml_src")
            if type(_src) is not str:
                return None
            want, pos = f.f_lasti // 2, None
            for k, p in enumerate(f.f_code.co_positions()):
                if k == want:
                    pos = p
                    break
            if pos is None or None in pos:
                return None
            lines = _src.split("\\n")
            out = []
            for ln, bc in ((pos[0], pos[2]), (pos[1], pos[3])):
                if ln < 1 or ln > len(lines):
                    return None
                head = lines[ln - 1].encode("utf-8")[:max(0, bc - _INDENT)].decode("utf-8", "ignore")
                out.append((ln, len(head.encode("utf-16-le")) // 2))
            site = {"line": out[0][0], "col": out[0][1], "endLine": out[1][0], "endCol": out[1][1]}
            return (site, pos, lines) if more else site
        except Exception:
            return None

    def _site():
        if _gf is None:
            return None
        f = _cell_frame()
        found = _span(f, True)
        if found is None:
            return None
        site, pos, lines = found
        try:
            part = lines[pos[0] - 1:pos[1]]
            part[-1] = part[-1][:len(lines[pos[1] - 1].encode("utf-8")[:max(0, pos[3] - _INDENT)].decode("utf-8", "ignore"))]
            part[0] = part[0][len(lines[pos[0] - 1].encode("utf-8")[:max(0, pos[2] - _INDENT)].decode("utf-8", "ignore")):]
            values = _values("\\n".join(part), f.f_locals, f.f_globals)
            if values: site["values"] = values
        except Exception:
            pass
        return site

    # WHAT THE CALL'S VARIABLES HELD, for the same card (ask-values.ts: display only; the worker picks the names from its own
    # copy of the code, masks and cuts). Only plain values are read, by exact type: nothing of the cell's runs here, no
    # __repr__, no __str__, no property. Anything else is its type's name. A text is JSON's, so a registered value is found
    # in it as in any JSON.
    try:
        import re as _re
        # A name, and after it, not consumed, up to three simple subscripts: a bare name, a whole number or a plain quoted key each.
        _IDX = r"""\\[([^\\W\\d]\\w*|-?[0-9]{1,18}|"[^"'\\\\\\n<>]{0,40}"|'[^"'\\\\\\n<>]{0,40}')\\]"""
        _words = _re.compile(r"(?<![\\w.])([^\\W\\d]\\w*)(?=((?:" + _IDX + r"){1,3}(?!\\[))?)").finditer
        _steps = _re.compile(_IDX).finditer
        _u16 = lambda s: s.encode("utf-16-le", "surrogatepass")
        _SKIP = (type(_re), type(_dumps), type(len), type)
        _LOCALS = type((lambda: _gf().f_locals)())
    except Exception:
        _words = None
    _SENT, _NAMES, _ITEMS, _DICT_MAX, _MISS = 400, 32, 3, 10000, []

    def _text(v, deep=False):
        t = type(v)
        if v is None or t is bool or t is float: return repr(v)
        if t is int: return repr(v) if v.bit_length() < 1024 else "int"
        if t is str: return _dumps(v[:_SENT], ensure_ascii=False)
        if t is list or t is tuple or t is dict:
            a, b = ("{", "}") if t is dict else ("[", "]") if t is list else ("(", ")")
            n = len(v)
            if deep: return a + ("…" if n else "") + b
            parts = []
            for x in (v.items() if t is dict else v):
                if len(parts) == _ITEMS: break
                parts.append(_text(x[0], True) + ": " + _text(x[1], True) if t is dict else _text(x, True))
            if n > _ITEMS: parts.append("… " + str(n - _ITEMS) + " more")
            return a + ", ".join(parts) + ("," if t is tuple and n == 1 else "") + b
        name = type.__dict__["__name__"].__get__(t)
        return name if type(name) is str else "object"

    # What a name holds, or the element \`steps\` leads to, or _MISS. As it is NOW: the call may have changed it since its
    # arguments were read. A container is exactly a list, tuple or dict and an index exactly an int or a str, so no
    # __getitem__, __missing__, __index__, __hash__ or __eq__ of the cell's runs. A dict is walked, never looked up: a lookup
    # would compare a stored key of the cell's own type. \`left\` holds the entries the call may still walk, for all its subscripts.
    def _held(name, steps, near, far, left):
        def get(n):
            ns = near if n in near else far
            return ns[n] if n in ns else _MISS
        v = get(name)
        for m in _steps(steps or ""):
            k, t = m.group(1), type(v)
            k = k[1:-1] if k[0] in ("'", '"') else int(k) if k[0] in "-0123456789" else get(k)
            if t is list or t is tuple:
                if type(k) is not int or not -len(v) <= k < len(v): return _MISS
                v = v[k]
            elif t is dict and len(v) <= left[0] and (type(k) is int or type(k) is str):
                for a, b in v.items():
                    left[0] -= 1
                    if type(a) is type(k) and a == k: break
                else: return _MISS
                v = b
            else: return _MISS
        return v

    # A frame's names as a plain dict of exact str keys; None for a namespace of any other kind.
    def _plain(ns):
        if type(ns) is not dict and type(ns) is not _LOCALS: return None
        return {k: v for k, v in ns.items() if type(k) is str}

    def _values(src, near, far):
        out, seen, inside, left = [], {"ml"}, set(), [_DICT_MAX]
        if _words is None: return out
        near, far = _plain(near), _plain(far)
        if near is None or far is None: return out
        for m in _words(src):
            name, steps = m.group(1), m.group(2)
            for part in ((steps, None) if steps else (None,)):
                whole = name + (part or "")
                # Names and texts are cut by UTF-16 units, as the worker counts.
                if whole in seen or len(out) == _NAMES or len(_u16(whole)) > 128: continue
                seen.add(whole)
                v = _held(name, part, near, far, left)
                if v is _MISS or [t for t in _SKIP if type(v) is t]: continue
                out.append({"name": whole, "text": _u16(_text(v))[:_SENT * 2].decode("utf-16-le", "ignore")})
                if part: inside.add(name)
        # A container whose element is shown says nothing more.
        return [e for e in out if e["name"] not in inside]

    _seq = [0]
    _run_sync, _charge, _frame, _asks, _points, _arrow, _thaw, _stopped = (getattr(_codec, _k, None) for _k in ("run_sync", "charge", "frame", "asks", "points", "arrow", "thaw", "stopped"))

    # WHERE THE CELL IS STOPPED, for the arrow beside its code while a call waits (AskSite: display only, a position and
    # nothing else of the frame). The runner awaits the cell's coroutine through \`_Drive\`, which passes everything through
    # and so knows each stop and each resume. The position is read only when a call needs it: at a stop, the innermost
    # frame of the cell's along \`cr_await\`, read off exact coroutines only, so nothing the cell made is touched.
    async def _none(): pass
    _co = _none()
    _CORO = type(_co)
    try: _co.send(None)
    except Exception as _e: _STOP = type(_e)
    # co: the cell's coroutine; on: it is running; at: the span of an in-place call it stopped in; noted: the last one told.
    _cell, _open = {"co": None, "on": False, "at": None, "noted": None}, {}

    def _at():
        """The span the cell is stopped at, or None: it is running, or the position cannot be told."""
        if _cell["at"] is not None: return _cell["at"]
        c, f, n = None if _cell["on"] else _cell["co"], None, 0
        while type(c) is _CORO and c.cr_frame is not None and n < 64:
            if c.cr_frame.f_code.co_filename == _CELL: f = c.cr_frame
            c, n = c.cr_await, n + 1
        return _span(f)

    def _note():
        """Tell the span when it changed while a call has no answer."""
        try:
            at = _at()
            if at != _cell["noted"]:
                _cell["noted"] = at
                _stopped(_dumps(at))
        except Exception:
            pass

    class _Drive:
        __slots__ = ("_c",)
        def __init__(self, c): self._c = c
        def __await__(self):
            c, v, e = self._c, None, None
            _cell.update(co=c, at=None, noted=None)
            while True:
                _cell["on"] = True
                try:
                    y = c.send(v) if e is None else c.throw(e)
                except BaseException as r:
                    _cell["co"] = None
                    if type(r) is _STOP: return r.value
                    raise
                v = e = None
                # What arrives here, a cancel or an interrupt inside the note included, is thrown in where the cell waits.
                try:
                    _cell["on"] = False
                    if _open: _note()
                    v = yield y
                    _cell["on"] = True
                    if _open: _note()
                except BaseException as x:
                    e = BaseException.with_traceback(x, _exc()[2].tb_next)

    def _tidy():
        """Take the driver's frames out of the traceback of the error being handled, so its text is the cell's."""
        if _gf is None: return
        tb = _exc()[2]
        while tb is not None and tb.tb_next is not None:
            if tb.tb_next.tb_frame.f_code is _Drive.__await__.__code__: tb.tb_next = tb.tb_next.tb_next
            else: tb = tb.tb_next
    _codec.drive, _codec.tidy = _Drive if _gf is not None and _stopped is not None else (lambda c: c), _tidy

    # A stored table's answer (\`ml.vars.get\`), its own field of the answer: a stored JSON value cannot look like one.
    class _Stored:
        __slots__ = ("data",)
        def __init__(self, data): self.data = data

    async def _ask(name, args, kwargs, site=None, buf=None):
        _seq[0] += 1
        seq = _seq[0]
        wire_args = [_out(a) for a in args] + ([_out(kwargs)] if kwargs else [])
        req = {"seq": seq, "call": name, "args": wire_args}
        if site is not None: req["site"] = site
        go = lambda: _send(_dumps(req)) if buf is None else _send(_dumps(req), buf)
        if _cell["co"] is None or site is None: return seq, await go()
        # A call the cell awaits itself is sent while it still runs: it is about to stop where that await stands.
        at = _span(_cell_frame()) if _cell["on"] and _cell["at"] is None else _at()
        site["at"] = _cell["noted"] = at
        _open[seq] = True
        try: return seq, await go()
        finally: _open.pop(seq, None)

    async def _call(name, args, kwargs, site=None):
        seq, raw = await _ask(name, args, kwargs, site)
        return _answer(name, seq, raw)

    def _answer(name, seq, raw):
        try:
            ans = _loads(raw)
        except Exception:
            raise MlError("Failed", "the answer was not readable") from None
        if not isinstance(ans, dict) or ans.get("seq") != seq:
            raise MlError("Failed", "the answer was for another call")
        if "error" in ans:
            e = ans["error"] if isinstance(ans["error"], dict) else {}
            if e.get("code") == "Asks" and _asks is not None: raise _asks("not in dialect: ml." + name + ": " + str(e.get("message", "")))
            raise MlError(str(e.get("code", "Failed")), str(e.get("message", "")), e.get("task") if isinstance(e.get("task"), str) else None)
        if "table" in ans: return _Stored(ans["table"])
        if "pointer" in ans:
            p = ans["pointer"] if isinstance(ans["pointer"], dict) else {}
            return MlPointer(str(p.get("token", "")), str(p.get("label", "")), int(p.get("size", 0) or 0))
        if "value" in ans:
            if ans.get("truncated"):
                size = ans.get("size")
                print(f"[ml.{name}: this is a preview{f' of {size:,} chars' if isinstance(size, int) else ''}, not the whole value]")
            return _in(ans["value"])
        raise MlError("Failed", "the answer carried no value, pointer or error")

    def _call_sync(name, args, kwargs, buf=None):
        # One call, waited on in place over JSPI: the cell's stack suspends until the answer, and nothing else runs
        # Python on its namespace meanwhile (docs/plan/repl/ML_TABLE.md, "The requirement of the JSPI route").
        if _run_sync is None: raise MlError("Absent", "ml." + name + " needs a sandbox that can wait in place, which this one cannot")
        site = _site()
        # The whole stack stops here, which the driver cannot see: the span is this call's own.
        _cell["at"] = None if site is None else {k: site[k] for k in ("line", "col", "endLine", "endCol")}
        if _open: _note()
        try: seq, raw = _run_sync(_ask(name, args, kwargs, site, buf))
        finally:
            _cell["at"] = None
            if _open: _note()
        # The answer's size is charged HERE, on the cell's own stack, before it is decoded: inside run_sync the
        # awaited chain runs on the event loop, where the dialect's budget counts nothing (python-table-charge.test.mjs).
        if _charge is not None: _charge(len(raw))
        return _answer(name, seq, raw)

    def _table(src, raw=False, delimiter=None, header=None):
        """A table as a pandas DataFrame you own: \`df = ml.table("current")\`. \`src\` is a CSS selector, "current", a URL
        this run fetched, a Google Sheets URL, "@tool:<id>", "@file:<id>" or a /files/ path. \`raw\` keeps every cell a
        string; \`delimiter\` and \`header\` override discovery for delimited text. Where it came from is in \`df.attrs\`."""
        if type(src) is not str: raise TypeError("ml.table takes a source string (a CSS selector, 'current', a URL, '@tool:<id>', '@file:<id>' or a /files/ path), got " + type(src).__name__)
        if type(raw) is not bool: raise TypeError("ml.table: raw is True or False")
        if delimiter is not None and type(delimiter) is not str: raise TypeError("ml.table: delimiter is a string")
        if header is not None and type(header) is not bool: raise TypeError("ml.table: header is True, False or None")
        if _frame is None: raise MlError("Absent", "ml.table needs pandas, which this sandbox has not loaded")
        opts = {}
        if raw: opts["raw"] = True
        if delimiter is not None: opts["delimiter"] = delimiter
        if header is not None: opts["header"] = header
        return _frame(_call_sync("table", (src,), opts))
    _table.__name__ = _table.__qualname__ = "table"

    def _fetch(url, format="markdown", **kwargs):
        """A URL's body as a dict you own: \`r = ml.fetch("https://…")\`, then \`r["text"]\` (also \`status\`, \`ok\`, \`type\`, and
        \`markdown\` for HTML, \`json\` for JSON). A URL the person has not approved asks them once. For a CSV as a frame,
        \`ml.table(url)\` after it."""
        if type(url) is not str: raise TypeError("ml.fetch takes a URL string, got " + type(url).__name__)
        if type(format) is not str or format not in ("markdown", "html"): raise TypeError('ml.fetch: format is "markdown" or "html"')
        for k in kwargs:
            if k in ("credentials", "rendered", "fresh"): raise TypeError("ml.fetch(" + k + "=…) is not available to code: it needs its own approval. Use the fetch_url tool for it.")
            raise TypeError("ml.fetch takes no keyword " + repr(k)[:64])
        return _call_sync("fetch", (url,), {"format": format} if format != "markdown" else {})
    _fetch.__name__ = _fetch.__qualname__ = "fetch"

    def _wait(id, timeoutMs=None):
        """Wait for a task of this run and get its result: \`r = ml.tasks.wait(e.task)\`, then \`r["status"]\`, \`r["text"]\` and,
        when the whole result was stored, \`r["value"]\`. Past \`timeoutMs\` it raises MlError \`StillRunning\`; the task runs on."""
        return _call_sync("tasks.wait", (id,), {} if timeoutMs is None else {"timeoutMs": timeoutMs})

    def _cancel(id):
        """End a task of this run. \`cancelled\` is True only when this call ended it and that was confirmed."""
        return _call_sync("tasks.cancel", (id,), {})

    def _tail(id, lines=None):
        """A running task's last \`lines\` lines of output (default 20, at most 200), or an ended one's text, in \`text\`."""
        # Exact types: read-only code calls this lifted, so no method of an object the cell made may run here.
        if type(id) is not str: raise TypeError("ml.tasks.tail takes a task id string, got " + type(id).__name__)
        if lines is not None and (type(lines) is not int or lines <= 0): raise TypeError("ml.tasks.tail: lines is a whole number above 0")
        return _call_sync("tasks.tail", (id,), {} if lines is None else {"lines": lines})

    class _Tasks:
        """This run's tasks, from code: \`wait\`, \`cancel\` and \`tail\`, each answering in place."""
        __slots__ = ()
        wait, cancel, tail = staticmethod(_wait), staticmethod(_cancel), staticmethod(_tail)
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        def __repr__(self): return "<ml.tasks: wait, cancel, tail>"
    for _k, _f in (("wait", _wait), ("cancel", _cancel), ("tail", _tail)): _f.__name__, _f.__qualname__ = _k, "tasks." + _k

    # What \`ml.vars.set\` keeps, in wire form. Exact types only: read-only code calls this lifted, so no method of an object
    # the cell made runs here, and nothing is turned into something else: what JSON has no form for is refused by name.
    def _var(value):
        if type(value) in (bytes, bytearray):
            if len(value) > ${VAR_BYTES}: raise ValueError(f"ml.vars.set: the value is {len(value):,} bytes, past the ${VAR_BYTES.toLocaleString("en-US")} one such value may have. Nothing was set. Larger bytes go in a file under /files/agent.")
            if _charge is not None: _charge(len(value))
            return {"$bytes": _b64e(bytes(value)).decode("ascii")}
        n, told, on_path = 0, 0, set()
        def refused(what, path):
            at = " has " + what + " at " + (path if len(path) <= 80 else path[:80] + "…") + ", which" if path else " is " + what + ", which"
            return TypeError("ml.vars.set: the value" + at + " cannot be kept. Use str, int, float, bool, None, lists and dicts with str keys, or bytes or a DataFrame alone. Nothing was set.")
        def copy(v, path, depth):
            nonlocal n, told
            t = type(v)
            n += len(v) + 2 if t is str else 1
            if n > ${VAR_JSON_BYTES}: raise ValueError("ml.vars.set: the value is past the ${VAR_JSON_BYTES.toLocaleString("en-US")} bytes of JSON one such value may have. Nothing was set.")
            # Billed as it is copied, before the copy is whole: a value that shares its parts is far larger than it looks.
            if n - told >= 4096 and _charge is not None:
                _charge(n - told)
                told = n
            if v is None or t is str or t is bool: return v
            if t is int:
                if -${Number.MAX_SAFE_INTEGER} <= v <= ${Number.MAX_SAFE_INTEGER}: return v
                raise refused("an int past 2**53 - 1", path)
            if t is float:
                if v - v == 0: return v
                raise refused("nan" if v != v else "an infinite float", path)
            if t is MlPointer: return str(v.token)
            if t not in (list, tuple, dict): raise refused("a " + str(type.__dict__["__name__"].__get__(t))[:40], path)
            if id(v) in on_path: raise refused("a cycle", path)
            if depth >= ${VAR_DEPTH}: raise refused("more than ${VAR_DEPTH} levels", path)
            on_path.add(id(v))
            if t is dict:
                out = {}
                for k, x in v.items():
                    if type(k) is not str: raise refused("a key that is not a str", path)
                    n += len(k) + 3
                    out[k] = copy(x, path + "." + k[:80], depth + 1)
                if _tagshaped(out): out = {"$": out}
            else: out = [copy(x, path + "[" + str(i) + "]", depth + 1) for i, x in enumerate(v)]
            on_path.discard(id(v))
            return out
        out = copy(value, "", 0)
        if _charge is not None: _charge(n - told)
        return out

    def _var_name(name):
        if type(name) is not str: raise TypeError("ml.vars: a name is a str")
        return name

    def _var_get(name, pipe=None):
        """A value of this session by its name: \`rows = ml.vars.get("rows")\`. \`pipe\` reads less of it: \`pipe=".rows[0:20]"\`."""
        _var_name(name)
        if type(pipe) is list or type(pipe) is tuple:
            if not all([type(p) is str for p in pipe]): raise TypeError("ml.vars.get: a pipe is a str or a list of str")
            pipe = list(pipe)
        elif pipe is not None and type(pipe) is not str: raise TypeError("ml.vars.get: a pipe is a str or a list of str")
        got = _call_sync("vars.get", (name,), {} if pipe is None else {"pipe": pipe})
        if type(got) is not _Stored: return got
        if _thaw is None: raise MlError("Absent", "this name holds a table, which needs pandas, and this sandbox has not loaded it")
        frame = _thaw(got.data)
        if frame is None: raise MlError("Failed", str(got.data.get("name")) + " cannot be read: what was stored under it is not a valid Arrow table. Set it again.")
        return frame

    def _var_set(name, value):
        """Keep a value for this session under a name, for later cells and for exec: \`ml.vars.set("rows", rows)\`."""
        _var_name(name)
        buf = _arrow(value, ${VARS_RUN_BYTES}) if _arrow is not None else None
        if buf is not None: return _call_sync("vars.set", (name,), {}, buf)
        wire = _var(value)
        return _call_sync("vars.set", (name, _Wire(wire)), {})

    def _var_keys():
        """The names this session has set."""
        return _call_sync("vars.keys", (), {})

    def _var_delete(name):
        """Forget a name. One that is not set is no error."""
        return _call_sync("vars.delete", (_var_name(name),), {})

    class _Vars:
        """This run's kept values: \`get\`, \`set\`, \`keys\` and \`delete\`, each answering in place. exec reads the same ones."""
        __slots__ = ()
        get, set, keys, delete = staticmethod(_var_get), staticmethod(_var_set), staticmethod(_var_keys), staticmethod(_var_delete)
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        def __repr__(self): return "<ml.vars: get, set, keys, delete>"
    for _k, _f in (("get", _var_get), ("set", _var_set), ("keys", _var_keys), ("delete", _var_delete)): _f.__name__, _f.__qualname__ = _k, "vars." + _k

    class _Member:
        __slots__ = ("_name",)
        def __init__(self, name): object.__setattr__(self, "_name", name)
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        def __call__(self, *args, **kwargs): return _call(self._name, args, kwargs, _site())
        # A namespace member (ml.sh.run) is one call named by its dotted path: the server decides whether it exists.
        def __getattr__(self, name):
            if name.startswith("_") or "." in self._name: raise AttributeError(name)
            return _Member(self._name + "." + name)
        def __repr__(self): return f"<ml.{self._name}: await it>"

    class _DynFn:
        __slots__ = ("_b", "_f")
        def __init__(self, b, f): object.__setattr__(self, "_b", b); object.__setattr__(self, "_f", f)
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        # ONE wire call, \`dynamicTools(bundle, fn, args)\`: the bundle and the function travel as data, so the dotted form
        # never reaches the wire as a member name and \`_Member\` keeps refusing a second dot (docs/spec/FUNCTION_SURFACE.md).
        def __call__(self, *args, **kwargs):
            if len(args) > 1 or (args and kwargs): raise TypeError("ml.dynamicTools." + self._b + "." + self._f + " takes one dict of arguments, or keywords")
            if args and not isinstance(args[0], dict): raise TypeError("ml.dynamicTools." + self._b + "." + self._f + " takes its arguments as a dict, got " + type(args[0]).__name__)
            return _call("dynamicTools", (self._b, self._f, dict(args[0]) if args else dict(kwargs)), {}, _site())
        def __repr__(self): return f"<ml.dynamicTools.{self._b}.{self._f}: await it>"

    class _DynBundle:
        __slots__ = ("_b",)
        def __init__(self, b): object.__setattr__(self, "_b", b)
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        def __getattr__(self, name):
            if name.startswith("_"): raise AttributeError(name)
            return _DynFn(self._b, name)
        def __getitem__(self, name):
            if type(name) is not str: raise TypeError("a function name is a string")
            return _DynFn(self._b, name)
        def __repr__(self): return f"<ml.dynamicTools.{self._b}>"

    class _Dyn:
        """The server tools this run was given, called from code: \`await ml.dynamicTools.<bundle>.<fn>({...})\`; a bundle
        id that is not a Python name is \`ml.dynamicTools["<id>"].<fn>\`. Each call asks the person first."""
        __slots__ = ()
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        def __getattr__(self, name):
            if name.startswith("_"): raise AttributeError(name)
            return _DynBundle(name)
        def __getitem__(self, name):
            if type(name) is not str: raise TypeError("a bundle id is a string")
            return _DynBundle(name)
        def __call__(self, bundle, name=None):
            return _call("dynamicTools", (bundle, name) if bundle == "@page" and name is not None else (str(bundle),), {}, _site())
        def __repr__(self): return "<ml.dynamicTools: ml.dynamicTools.<bundle>.<fn>({...})>"

    _DYN = _Dyn()

    class _Ml:
        """window.ml, over the wire. Every member is awaited (\`rows = await ml.dereference("@tool:…", pipe=".rows")\`) but
        \`ml.table\`, \`ml.fetch\`, \`ml.tasks\` and \`ml.vars\`, which answer in place: \`df = ml.table("current")\`, \`r = ml.fetch(url)\`,
        \`r = ml.tasks.wait(id)\`."""
        __slots__ = ()
        # \`_table\`, not \`table\`: a class body that assigns a name looks it up in the class and the module only, never in
        # this enclosing function, so \`table = staticmethod(table)\` is a NameError.
        table = staticmethod(_table)
        fetch = staticmethod(_fetch)
        tasks = _Tasks()
        vars = _Vars()
        if _points is not None: Point, Box = _points.Point, _points.Box
        # \`dynamicTools\` is served here, not set on the class, so \`dir(ml)\` and \`help(ml)\` never list it: the facade
        # cannot tell whether this run has it, and no listing names a member the code cannot call (FUNCTION_SURFACE.md).
        def __getattr__(self, name):
            if name.startswith("_"): raise AttributeError(name)
            if name == "dynamicTools": return _DYN
            return _Member(name)
        def __setattr__(self, k, v): raise AttributeError("ml is read-only")
        def __repr__(self): return "<ml: await ml.<member>(…)>"

    return _Ml(), MlError
`;
