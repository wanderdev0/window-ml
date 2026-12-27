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
//   (ml-points.ts), built once per interpreter, never here: the facade is rebuilt each cell.
// The request is `{ seq, call, args }` and, when it can tell, the call's `site`: where in the cell's own text the call was
// made (`AskSite`, display only; `_site` below), with the texts of the variables it uses (`values`). Which client and run it is for is stamped outside, by the offscreen
// document, so the facade sends nothing it did not get from the harness. It holds no JsProxy, and no function the cell can reach
// gets to the transport except through a member call.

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

    def _out(x):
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
        _words = _re.compile(r"(?<![\\w.])[^\\W\\d]\\w*").finditer
        _u16 = lambda s: s.encode("utf-16-le", "surrogatepass")
        _SKIP = (type(_re), type(_dumps), type(len), type)
    except Exception:
        _words = None
    _SENT, _NAMES, _ITEMS = 400, 32, 3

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

    def _values(src, near, far):
        out, seen = [], {"ml"}
        if _words is None: return out
        for m in _words(src):
            name = m.group()
            if name in seen or len(out) == _NAMES or len(name) > 64: continue
            seen.add(name)
            ns = near if name in near else far
            if name not in ns: continue
            v = ns[name]
            if type(v) in _SKIP: continue
            # Cut by UTF-16 units, as the worker counts.
            out.append({"name": name, "text": _u16(_text(v))[:_SENT * 2].decode("utf-16-le", "ignore")})
        return out

    _seq = [0]
    _run_sync, _charge, _frame, _asks, _points, _stopped = (getattr(_codec, _k, None) for _k in ("run_sync", "charge", "frame", "asks", "points", "stopped"))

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

    async def _ask(name, args, kwargs, site=None):
        _seq[0] += 1
        seq = _seq[0]
        wire_args = [_out(a) for a in args] + ([_out(kwargs)] if kwargs else [])
        req = {"seq": seq, "call": name, "args": wire_args}
        if site is not None: req["site"] = site
        if _cell["co"] is None or site is None: return seq, await _send(_dumps(req))
        # A call the cell awaits itself is sent while it still runs: it is about to stop where that await stands.
        at = _span(_cell_frame()) if _cell["on"] and _cell["at"] is None else _at()
        site["at"] = _cell["noted"] = at
        _open[seq] = True
        try: return seq, await _send(_dumps(req))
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
        if "pointer" in ans:
            p = ans["pointer"] if isinstance(ans["pointer"], dict) else {}
            return MlPointer(str(p.get("token", "")), str(p.get("label", "")), int(p.get("size", 0) or 0))
        if "value" in ans:
            if ans.get("truncated"):
                size = ans.get("size")
                print(f"[ml.{name}: this is a preview{f' of {size:,} chars' if isinstance(size, int) else ''}, not the whole value]")
            return _in(ans["value"])
        raise MlError("Failed", "the answer carried no value, pointer or error")

    def _call_sync(name, args, kwargs):
        # One call, waited on in place over JSPI: the cell's stack suspends until the answer, and nothing else runs
        # Python on its namespace meanwhile (docs/plan/repl/ML_TABLE.md, "The requirement of the JSPI route").
        if _run_sync is None: raise MlError("Absent", "ml." + name + " needs a sandbox that can wait in place, which this one cannot")
        site = _site()
        # The whole stack stops here, which the driver cannot see: the span is this call's own.
        _cell["at"] = None if site is None else {k: site[k] for k in ("line", "col", "endLine", "endCol")}
        if _open: _note()
        try: seq, raw = _run_sync(_ask(name, args, kwargs, site))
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
        \`ml.table\`, \`ml.fetch\` and \`ml.tasks\`, which answer in place: \`df = ml.table("current")\`, \`r = ml.fetch(url)\`,
        \`r = ml.tasks.wait(id)\`."""
        __slots__ = ()
        # \`_table\`, not \`table\`: a class body that assigns a name looks it up in the class and the module only, never in
        # this enclosing function, so \`table = staticmethod(table)\` is a NameError.
        table = staticmethod(_table)
        fetch = staticmethod(_fetch)
        tasks = _Tasks()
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
