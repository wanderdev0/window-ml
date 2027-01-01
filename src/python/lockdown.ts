// lockdown.ts — the readonly python_exec worker's boot: intrinsic taming and an allow-list strip of the JS realm.
// Chrome-free: takes the interpreter and the scope to strip, so tests run it against real Pyodide in Node.

// The readonly (auto-approved) `python_exec` sandbox exists because a hardened run genuinely cannot reach
// the outside world. The old model — `harden()` nulling a deny list of network globals and restoring them
// in `unharden()` — decays: every new host API is a hole until someone remembers to add it. This is the
// replacement: ONE boot step that (1) tames the JS intrinsics via Agoric's `ses` `lockdown()`, so the
// `Function`/`AsyncFunction`/`GeneratorFunction` constructors reached through a prototype chain throw;
// (2) strips the scope to an ALLOW LIST — only what Pyodide needs stays; `eval`, `Function`, the whole
// host surface, and every Node module go; (3) captures the harness's module references before any cell
// runs, so a cell that monkeypatches `ast.parse` or `json.loads` cannot change what the harness reports.
// `docs/plan/repl/PYODIDE_LOCKDOWN.md` is the spec; `docs/dev/python-sandbox.md` is the implementation note.
import "ses";
import { installCellGate, type CellGate } from "./cell-gate";
import { installLeftCells } from "./cell-left";
import { REFUSED_BRIDGES } from "./bridge-names";
import { installSpendQueue, type SpendQueue } from "./spend-queue";
import { SHARED_PACKAGES } from "./shared-packages";
import { PY_TRACEBACK } from "./py-traceback";

/** Once per realm: `lockdown()` freezes the intrinsics and throws if called twice. */
let locked = false;   // state: plumbing — the realm's lockdown latch, one-way
/** The realm's cell gate, installed with the lockdown (cell-gate.ts). */
let gate: CellGate | null = null;   // state: plumbing — installed once per realm, before `lockdown()`
/** Each interpreter's bridge lift (BRIDGE_GATE), so a second boot of the same interpreter hands back the same one. */
const bridgeLifts = new WeakMap<object, (on: boolean) => void>();   // state: plumbing — one per interpreter, set at its boot
/** The realm's loop queue (spend-queue.ts), installed with the gate. */
let queue: SpendQueue | null = null;   // state: plumbing — installed once per realm, before the gate

/** Whether this realm's `lockdown()` has run and left it frozen: the latch `lockdownReadonly` sets, for tests and the worker's own checks. */
export function realmLocked(): boolean { return locked; }

/**
 * The names a worker's `globalThis` must keep after the strip: the JS intrinsics Pyodide needs, plus a
 * few host APIs that carry no capability (console, timers — string arguments refused — the URL and
 * encoding constructors). Everything else — `eval`, `Function`, `fetch`, `importScripts`, `postMessage`,
 * `navigator`, `indexedDB`, every Node module — is removed. The strip is the allow list; there is no deny
 * list to keep current. A test enumerates `globalThis` after the strip and fails on anything outside this.
 */
export const ALLOWED_GLOBALS: readonly string[] = Object.freeze([
    // JS intrinsics Pyodide's WASM runtime and the stdlib reach.
    "globalThis", "undefined", "NaN", "Infinity",
    "Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Function",
    "Math", "JSON", "Reflect", "Proxy", "Promise", "Map", "Set", "WeakMap", "WeakSet", "WeakRef",
    "Date", "RegExp", "FinalizationRegistry", "Iterator",
    "Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError",
    "AggregateError", "DOMException", "SuppressedError",
    "ArrayBuffer", "SharedArrayBuffer", "DataView", "Atomics",
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array",
    "Int32Array", "Uint32Array", "Float32Array", "Float64Array",
    "BigInt64Array", "BigUint64Array", "Float16Array",
    "Intl", "decodeURI", "decodeURIComponent", "encodeURI", "encodeURIComponent", "escape", "unescape",
    "isFinite", "isNaN", "parseFloat", "parseInt",
    "DisposableStack", "AsyncDisposableStack",
    // Host APIs that carry no capability.
    "console", "queueMicrotask", "structuredClone", "atob", "btoa", "performance",
    "TextEncoder", "TextDecoder", "URL", "URLSearchParams",
    "WebAssembly", // compiles bytes, never a string: kept whole (Pyodide's WASM runtime needs it)
    "setTimeout", "setInterval", "clearTimeout", "clearInterval", // string arguments refused below
    "AbortController", "AbortSignal",
    "crypto", // computes on bytes the cell holds: kept whole, Pyodide's random source reads it per call (os.urandom, secrets, uuid4)
]);

/** The evaluator and host-surface names the strip must ensure are ABSENT (never kept, even if a realm adds one).
 *  `Function` is NOT here: it is an intrinsic Pyodide's runtime needs, and `lockdown()` already tames it
 *  (calling `Function("code")` throws). `eval` is stripped — Pyodide never uses it. */
export const STRIPPED_NAMES: readonly string[] = Object.freeze([
    "eval", "importScripts", "fetch", "XMLHttpRequest", "WebSocket", "EventSource",
    "Worker", "SharedWorker", "BroadcastChannel", "RTCPeerConnection",
    "postMessage", "addEventListener", "removeEventListener", "dispatchEvent",
    "onmessage", "onerror", "onmessageerror",
    "navigator", "indexedDB", "caches", "localStorage", "sessionStorage",
    "chrome",
]);

/** The timer entry points; replaced with wrappers that refuse a STRING argument (the browser's indirect-eval path). */
const TIMER_NAMES = ["setTimeout", "setInterval"];

/**
 * The Python bootstrap that captures the harness's module references and freezes them. Run once at boot,
 * before any cell: a cell that monkeypatches `ast.parse` or `json.loads` changes what the RUN's own later
 * cells see, but never what the harness parses, encodes or injects through. The frozen module is looked up
 * under `_ml_harness` in the wrapper (`wrapUserCode`); when it is absent (real-CPython tests) the wrapper
 * falls back to the normal module attributes.
 */
const HARNESS_BOOT = /* python */ `
import ast as _ml_a, json as _ml_j, base64 as _ml_b, textwrap as _ml_tw, traceback as _ml_tb, types as _ml_t, sys as _ml_s, io as _ml_io, contextlib as _ml_c, inspect as _ml_i, asyncio as _ml_aio, time as _ml_tm, threading as _ml_th

class _MlHarnessMod(_ml_t.ModuleType):
    """The harness's captured module references. A cell cannot patch through this."""
    def __getattribute__(self, name):
        if name.startswith("_"):
            return object.__getattribute__(self, name)
        refs = object.__getattribute__(self, "_MlHarnessMod__ml_refs")
        if name in refs:
            return refs[name]
        raise AttributeError(name)
    def __setattr__(self, name, value):
        raise AttributeError(f"{name} is frozen")
    def __delattr__(self, name):
        raise AttributeError(f"{name} is frozen")

# THE CELL GATE (cell-gate.ts): the wrapper opens its window and revokes what the cell handed to JavaScript. Held
# in closures, so the harness's refs are Python functions and no JsProxy lands in a cell's namespace.
def _ml_gate_calls(g):
    def begin():
        g.begin()
    def revoke():
        g.revoke()
    def spending():
        g.spending()
    # The loop's queue (spend-queue.ts): the spend's deadline, the cancel's own turn of the loop, and the cut at its end.
    def mark(budget):
        g.mark(budget)
    def turn(fn):
        g.turn(fn)
    def done():
        return g.done()
    # What a cell leaves running: whether this one may, that its last task ended, and what it prints.
    def keeping(tasks):
        return g.keeping(tasks)
    def last():
        g.last()
    def said(s):
        return g.said(s)
    # Whether the interrupt now pending is meant for the code that runs.
    def aimed(loop):
        return g.aimed(loop)
    return begin, revoke, spending, (mark, turn, done), (keeping, last, said, aimed)
_ml_cell_begin, _ml_cell_revoke, _ml_cell_spending, _ml_spend_queue, _ml_left_js = _ml_gate_calls(globals().pop("_ml_gate_js"))

# WHAT A CELL LEFT (docs/spec/ASYNC_CALLS.md "(b)", item 3): the Tasks of an approved cell that outlive it. Each cell runs
# under a token in a ContextVar, which every Task it starts copies, so Python can tell whose a Task is. Approved code can
# change all of it, so it decides which Tasks a cancel asks to stop and what the row says, never whose grant a call has,
# whose output a print is or what may still run: those follow the queue's number, in JavaScript.
def _ml_make_left(js, VAR, all_tasks, current_task, WeakSet, default_handler, isinstance_, str_, type_, len_, getattr_, setattr_, BaseException_, KeyboardInterrupt_, CancelledError_, sys_, signals, startswith_, LOOP, HELD):
    keeping, last, said, aimed = js
    kept = {}
    def of(t):
        try:
            return t.get_context().get(VAR)
        except BaseException_:
            return None
    def unfinished(tok, me=None):
        return [t for t in all_tasks() if t is not me and not t.done() and of(t) is tok]
    # A print of a kept cell's code goes to its row, whichever cell's capture stands in sys.stdout.
    def route(s):
        return True if kept and said(s) else False
    # Code of another cell that goes on: a spend's hook lets it pass.
    def others(tok):
        now = VAR.get(None)
        return now is not None and now is not tok and now in kept
    def text(e):
        try:
            m = str_(e)
        except BaseException_:
            m = ""
        n = type_(e).__name__
        return n + ": " + m if m else n
    class Left:
        def __init__(self, tok):
            self.tok = tok
            self.seen = WeakSet()
            self.failed = []
            self.error = ""
        # Hear the end of every Task of the cell, those its Tasks started included: with none left the row is over.
        def watch(self):
            live = unfinished(self.tok)
            if not live:
                last()
            for t in live:
                if t not in self.seen:
                    self.seen.add(t)
                    t.add_done_callback(self.ended)
        def ended(self, t):
            if kept.get(self.tok) is not self:
                return
            # Whether somebody awaits it is known only later: looked at again when the row ends.
            if not t.cancelled() and getattr_(t, "_log_traceback", False) and len_(self.failed) < HELD:
                self.failed.append(t)
            self.watch()
        # Ask every Task of the cell to stop, and say how many there still are. The host calls it as the cell's own code.
        def stop(self):
            live = unfinished(self.tok)
            for t in live:
                t.cancel()
            return len_(live)
        # The row is over: how many of the cell's Tasks still wait, and the first error nobody awaited.
        def close(self):
            kept.pop(self.tok, None)
            for t in self.failed:
                if getattr_(t, "_log_traceback", False):
                    t._log_traceback = False
                    self.error = self.error or text(t._exception)
            self.failed = []
            return (len_(unfinished(self.tok)), self.error)
    def handler(loop, ctx):
        left = kept.get(of(ctx.get("task"))) if ctx.get("task") is not None else None
        e = ctx.get("exception")
        if left is None or e is None:
            default_handler(ctx)
        else:
            left.error = left.error or text(e)
    # Whether the cell that just ended leaves something and may: Tasks of its own, or one of an ended cell's that it woke
    # (then it has something queued, which the host asks the queue).
    def leave(tok):
        me = current_task()
        mine = unfinished(tok, me)
        if not mine and not [t for t in all_tasks() if t is not me and not t.done() and of(t) not in kept]:
            return None
        if not keeping(len_(mine)):
            return None
        left = kept[tok] = Left(tok)
        # Until now CPython's own handler stood, which a read-only cell needs: ours is Python code, whose reads the dialect
        # would judge as the cell's. None runs in this sandbox any more (the outside mark). A cell's own handler stays.
        signal, getsignal, SIGINT, own = signals
        if getsignal(SIGINT) is own:
            signal(SIGINT, interrupt)
        left.watch() if mine else None
        return left
    # The interrupt's handler: one aimed at a cell raises in that cell's code only, one aimed at nobody in any. In work that
    # runs on it is the cancel arriving where no await lets it in, so the Task ends cancelled and the loop reports nothing.
    # Met by the loop's own code, before or after a cell's step, it is put off: raised there it would end no code and lose
    # the step that was due, so the cell it was meant for would wait for ever.
    def interrupt(signum, frame):
        while frame is not None and startswith_(frame.f_code.co_filename, LOOP):
            frame = frame.f_back
        how = aimed(frame is None)
        if how == 2:
            raise CancelledError_()
        if how:
            raise KeyboardInterrupt_()
    # What sys.stdout is while cells are kept and none runs, and what each cell's capture is laid over.
    class Routed:
        def __init__(self, real):
            self.real = real
        def write(self, s):
            return len_(s) if route(s) else self.real.write(s)
        def __getattr__(self, k):
            return getattr_(self.real, k)
    def outputs():
        for k in ("stdout", "stderr"):
            o = getattr_(sys_, k)
            if type_(o) is not Routed:
                setattr_(sys_, k, Routed(o))
    return leave, others, route, of, handler, kept, outputs, interrupt

# THE CANCEL (python-runtime.ts, "the cancel"; PYTHON_CANCEL_GAPS.md pins 7 to 12): everything a cell scheduled is
# spent, revoked or cancelled before its result is returned. Built HERE, at boot, as a closure over CALLABLES and plain
# values captured now, and called by the worker from JavaScript after the cell, in a finally. A cell's code is compiled
# in the wrapper's globals, so a cancel that looked anything up there (or in a module, or in builtins) could be undone
# by a cell rebinding the name. Classes the captured callables dispatch through (Task.cancel) are not closed by this.
class _MlSpendLate(BaseException):
    """Raised in a task the cancel's spend stopped: it kept running past the spend's budget, or reached for its hook."""

def _ml_make_cancel(revoke, spending, queue, proxy, loop_globals, schedule, loop, set_running_loop, all_tasks, current_task, Future,
                    sealing, get_objects, Handle, traces, th_hooks, monitoring, monotonic, StringIO, redirect_stdout, redirect_stderr, guarded,
                    skip_files, SpendLate, BaseException_, isinstance_, id_, len_, range_, sorted_, str_, getattr_, ref_, ROUNDS, BUDGET, CAP, left):
    # The spend's hook is a sys.monitoring tool (pins 18 to 20): a settrace hook that raises is taken down by CPython
    # itself, so every handler after the first SpendLate ran untraced; a monitoring callback that raises stays on.
    use_tool_id, free_tool_id, clear_tool_id, register_callback, set_events, get_tool, get_events, DISABLE, TOOL, EVENTS = monitoring
    PY_START, LINE, JUMP, CALL = EVENTS
    MASK = PY_START | LINE | JUMP | CALL
    NAME = "window.ml spend"
    leave, others, route, of, handler, kept, outputs, _interrupt = left
    # The tasks' own output during the spend: kept up to CAP characters, then counted.
    class Out:
        def __init__(self):
            self.buf = StringIO()
            self.n = 0
        def write(self, s):
            s = str_(s)
            if route(s):
                return len_(s)
            if self.n < CAP:
                self.buf.write(s[:CAP - self.n])
            self.n += len_(s)
            return len_(s)
        def flush(self):
            pass
    mark, turn, done = queue
    # The turn's one-shot sets a Future's result, and the Future wakes the cancel through loop.call_soon, looked up on
    # the loop when it fires. What that queues is the cancel's own link (spend-queue.ts), so a cell that rebound it on the
    # loop, its class or its class's __getattribute__ would run inside the one-shot and queue there. For that one call the
    # loop's class is a class made then, which no cell has seen, whose call_soon is a data descriptor (it wins over the
    # loop's own dict) reaching only what was captured here: webloop's scheduler and a once-callable over Context.run.
    set_class, type_, property_, object_, getattribute, once = sealing
    def wake(cb, *args, context=None):
        def run():
            try:
                if context is None:
                    cb(*args)
                else:
                    context.run(cb, *args)
            except BaseException_:
                pass
        schedule(once(run, _may_syncify=True), 0)
    # A cell can rebind the loop's methods (on the loop, its class or a base), so that the loop's own calls run its code:
    # every later call_soon, the harness's own included, would queue it again, across cells. Step 1 puts the loop back
    # as boot found it, as it does webloop's scheduler: its class, its classes' dicts, and no method shadowed on the loop.
    loop_cls = type_(loop)
    loop_bases = [(c, dict(c.__dict__)) for c in loop_cls.__mro__ if c is not object_]
    shadowable = {k for _c, snap in loop_bases for k, v in snap.items() if callable(v)}
    set_attr, del_attr = type_.__setattr__, type_.__delattr__
    def restore_loop():
        if type_(loop) is not loop_cls:
            set_class(loop, loop_cls)
        for c, snap in loop_bases:
            now = c.__dict__
            for k in [k for k in now if k not in snap]:
                del_attr(c, k)
            for k, v in snap.items():
                if now.get(k) is not v:
                    set_attr(c, k, v)
        d = getattribute(loop, "__dict__")
        for k in [k for k in d if k in shadowable]:
            del d[k]
    # The Future's own methods, taken from its C type here: an instance can shadow done and set_result.
    fut_done, fut_set = Future.done, Future.set_result
    def settle(fut):
        if fut_done(fut):
            return
        was = type_(loop)
        set_class(loop, type_("WebLoop", (object_,), {"__getattribute__": getattribute, "call_soon": property_(lambda self: wake)}))
        try:
            fut_set(fut, None)
        finally:
            set_class(loop, was)
    # Tasks whose cancel the queue's cut dropped (step 5), by id, each with a weak reference to tell a reused id apart.
    dead = {}
    def is_dead(t):
        r = dead.get(id_(t))
        return r is not None and r() is t
    # The running loop: a cell's new_event_loop() replaced it, and a handle on the orphan crashes the next pump. And the
    # loop's queue: a cell that rebound webloop's scheduleCallback would hold the cancel's wakeup, and one that rebound
    # the loop's methods would queue its own code from every call the loop makes.
    def own_loop():
        try:
            set_running_loop(loop)
        except BaseException_:
            pass
        loop_globals["scheduleCallback"] = schedule
        try:
            restore_loop()
            loop.set_exception_handler(handler)
        except BaseException_:
            pass
    def tools():
        found = []
        for i in range_(6):
            try:
                if get_tool(i) is not None:
                    found.append(i)
            except BaseException_:
                pass
        return found
    # The end of a cell that leaves work running: no Task is cancelled and nothing it queued is cut, but the loop is put
    # back, and no trace or profile function of its goes into the next cell. A cell that left a monitoring tool keeps nothing.
    def part(tok):
        if tools():
            return None
        own_loop()
        for _get, set_ in traces:
            set_(None)
        for k in ("_trace_hook", "_profile_hook"):
            th_hooks[k] = None
        left = leave(tok)
        if left is not None:
            outputs()
        return left
    async def cancel(tok=None):
        me = current_task()
        out = Out()
        unspent = []
        seen = []
        deadline = None
        cut = 0
        code = cancel.__code__
        def skip(c):
            return c is code or c.co_filename.startswith(skip_files)
        # Every line, backward jump and function start a task runs past the deadline raises, its handlers' included; a
        # call that would take a hook down raises at once. The machinery's own code is switched off where it stands.
        def late(c, *_):
            if skip(c):
                return DISABLE
            if kept and others(tok):
                return
            if monotonic() > deadline:
                raise SpendLate()
        def call(c, offset, fn, arg0):
            if skip(c):
                return DISABLE
            if kept and others(tok):
                return
            if id_(fn) in guarded:
                raise SpendLate()
        HOOKS = ((PY_START, late), (LINE, late), (JUMP, late), (CALL, call))
        # A guarded call made from C (functools.partial, map, a key= function) raises no CALL event, so the tool is
        # checked after every turn instead: its name, its events and its callbacks. One that changed is taken back, and
        # the cell's result refused; a handler that spins once the tool is off is left to the worker's kill.
        def arm():
            if get_tool(TOOL) != NAME:
                if get_tool(TOOL) is not None:
                    clear_tool_id(TOOL)
                    free_tool_id(TOOL)
                use_tool_id(TOOL, NAME)
            for ev, fn in HOOKS:
                register_callback(TOOL, ev, fn)
        def intact(mask):
            try:
                if get_tool(TOOL) != NAME or get_events(TOOL) != mask:
                    return False
                for ev, fn in HOOKS:
                    if register_callback(TOOL, ev, fn) is not fn:
                        return False
                return True
            except BaseException_:
                return False
        tampered = False
        # The same C path reaches sys.settrace and setprofile (and threading's), which change no tool: a trace or profile
        # function a task installed during the spend would run on every frame of the next cell. Each is read and cleared
        # after every turn and after the spend; the profile function sees the reads themselves, so a raise counts as set.
        # threading's are read from its module dict: its gettrace is Python, which the tool stops once the deadline passed.
        def untraced():
            clean = True
            for get, set_ in traces:
                try:
                    if get() is not None:
                        clean = False
                        set_(None)
                except BaseException_:
                    clean = False
                    try:
                        set_(None)
                    except BaseException_:
                        pass
            for k in ("_trace_hook", "_profile_hook"):
                try:
                    if th_hooks.get(k) is not None:
                        clean = False
                        th_hooks[k] = None
                except BaseException_:
                    clean = False
            return clean
        # A tool the cell left would run its callbacks during the spend, on no clock: cleared and freed first, and named.
        foreign = []
        for i in range_(6):
            try:
                name = get_tool(i)
                if name is not None:
                    foreign.append(str_(name) + " (id " + str_(i) + ")")
                    clear_tool_id(i)
                    free_tool_id(i)
            except BaseException_:
                pass
        untraced()
        hooked = False
        with redirect_stdout(out), redirect_stderr(out):
            # 1. The running loop and its queue, as boot found them.
            own_loop()
            # 2. SPEND every task of this cell, and every one that is no cell's: cancel it and let the loop turn, so it takes the CancelledError and finishes. A task
            #    that catches the cancel and awaits again is cancelled again, ROUNDS times. The rounds share ONE budget,
            #    enforced on every line, jump and start a task runs and on every call that would take the hook down (one
            #    sys.monitoring tool); a cell's own trace and profile hooks are cleared for the spend and left as None.
            try:
                for rnd in range_(ROUNDS + 1):
                    unspent = [t for t in all_tasks() if t is not me and not t.done() and not is_dead(t) and of(t) in (tok, None)]
                    if not unspent or rnd == ROUNDS:
                        break
                    for t in unspent:
                        if t not in seen:
                            seen.append(t)
                        t.cancel()
                    if deadline is None:
                        deadline = monotonic() + BUDGET
                        mark(BUDGET)
                        spending()
                        arm()
                        hooked = True
                    elif monotonic() > deadline:
                        break
                    if tampered:
                        arm()
                    set_events(TOOL, MASK)
                    # One turn of the loop, behind what is queued: the queue's own one-shot, never cut at the deadline, so
                    # a cell's flood of queued callbacks is dropped there instead of holding the cancel past it.
                    try:
                        turned = Future(loop=loop)
                        turn(proxy(lambda: settle(turned)))
                        await turned
                    finally:
                        if not untraced() or not intact(MASK):
                            tampered = True
                        try:
                            set_events(TOOL, 0)
                        except BaseException_:
                            pass
            except BaseException_:
                pass
            # 2b. A task that ended in an exception keeps its frames in the traceback, and whatever they held (a
            #     suspended coroutine, an object with __del__) is finalized when they are collected: in a later cell, on
            #     no clock. Cleared here, under the tool with the deadline forced past, so a finalizer stops at its first event.
            if hooked:
                deadline = 0.0
                try:
                    if tampered:
                        arm()
                    set_events(TOOL, MASK)
                    for t in seen:
                        try:
                            e = t.exception() if t.done() and not t.cancelled() else None
                            for _ in range_(64):
                                if e is None:
                                    break
                                tb = e.__traceback__
                                while tb is not None:
                                    try:
                                        tb.tb_frame.clear()
                                    except BaseException_:
                                        pass
                                    tb = tb.tb_next
                                e = e.__context__
                        except BaseException_:
                            pass
                except BaseException_:
                    pass
                finally:
                    if not untraced() or not intact(MASK):
                        tampered = True
                    try:
                        set_events(TOOL, 0)
                    except BaseException_:
                        pass
            # 3. CUT the loop's queue: nothing queued so far runs, and the deadline's count. First, so the revoke and the
            #    Handle walk below never pay for a flood the cut has already made inert.
            try:
                cut = done()
            except BaseException_:
                pass
            # 4. REVOKE what the cell handed to JavaScript (cell-gate.ts), leaving out the callbacks the cut dropped (the
            #    sweep destroys them), then cancel every asyncio.Handle left. Every Handle a loop queued was in the cut,
            #    so after a deadline cut the walk is skipped: over a flood it cost seconds, on objects already inert. It is
            #    skipped too while another cell's work goes on: a Handle does not say whose it is.
            try:
                revoke()
            except BaseException_:
                pass
            if not cut and not [k for k in kept if k is not tok]:
                try:
                    for obj in get_objects():
                        if isinstance_(obj, Handle) and not obj.cancelled():
                            obj.cancel()
                except BaseException_:
                    pass
            # 5. A task whose cancel the cut dropped can never run again: nothing is left to wake it. Close its coroutine
            #    now, under the tool with the deadline past, so its handlers stop at their first event instead of running
            #    whenever the task is collected; later spends leave it out.
            if cut and hooked:
                deadline = 0.0
                for t in unspent:
                    try:
                        dead[id_(t)] = ref_(t)
                    except BaseException_:
                        pass
                    try:
                        if tampered:
                            arm()
                        set_events(TOOL, MASK)
                        t.get_coro().close()
                    except BaseException_:
                        pass
                    finally:
                        if not untraced() or not intact(MASK):
                            tampered = True
                        try:
                            set_events(TOOL, 0)
                        except BaseException_:
                            pass
            if hooked:
                try:
                    clear_tool_id(TOOL)
                    free_tool_id(TOOL)
                except BaseException_:
                    pass
            if not untraced():
                tampered = True
        # A task the bound stopped ended with SpendLate (reading it also keeps asyncio from logging it as unretrieved).
        stopped = []
        for t in seen:
            try:
                if t.done() and not t.cancelled() and isinstance_(t.exception(), SpendLate):
                    stopped.append(t)
            except BaseException_:
                pass
        def names(tasks):
            try:
                return ", ".join(sorted_({t.get_name() + " (" + str_(getattr_(t.get_coro(), "__qualname__", "?")) + ")" for t in tasks}))
            except BaseException_:
                return str_(len_(tasks)) + " task(s)"
        refusal = ""
        if foreign:
            refusal += "RuntimeError: this cell left a sys.monitoring tool registered: " + ", ".join(foreign) + ". It was cleared before the cancel's spend, so the cell's result is refused rather than returned beside it.\\n"
        if tampered:
            refusal += "RuntimeError: a task this cell left changed the cancel's sys.monitoring tool or set a trace or profile function during the spend (a call made from C, such as functools.partial or map, which the hook does not see), so the cell's result is refused rather than returned beside it.\\n"
        if stopped:
            refusal += "RuntimeError: this cell left a task that kept running after it was cancelled: " + names(stopped) + ". It was stopped after " + str_(BUDGET) + " s (or when it tried to remove the cancel's hook), so the cell's result is refused rather than returned beside it.\\n"
        if unspent and cut:
            refusal += "RuntimeError: " + str_(cut) + " callbacks this cell queued were dropped at the spend's deadline, so " + names(unspent) + " never took its cancel; the result is refused rather than returned beside it.\\n"
        elif unspent:
            refusal += "RuntimeError: this cell left a task running that would not stop: " + names(unspent) + ". It was cancelled " + str_(ROUNDS) + " times and caught the cancel each time, so the cell's result is refused rather than returned beside it.\\n"
        text = out.buf.getvalue()
        if out.n > CAP:
            text += "\\n[the cancel cut " + str_(out.n - CAP) + " more characters the cell's tasks printed]"
        return (text, refusal)
    return cancel, part

# The cell's script and its cancel as ONE coroutine: the host awaits this instead of runPythonAsync, so nothing the
# cell queued on the JavaScript side (a microtask, a promise's then, a call_soon) runs between the two.
def _ml_make_run(eval_code_async, cancel, part, VAR, object_, unframed, format_exception, BaseException_, take, dumps):
    async def run(source, ns):
        err = ""
        tok = object_()
        VAR.set(tok)
        take()
        try:
            await eval_code_async(source, ns, return_mode="none")
        except BaseException_ as e:
            unframed()
            err = "".join(format_exception(e))
        # The pieces of the cell's own traceback, kept by the formatter the script called (py-traceback.ts).
        pieces = take()
        pieces = None if pieces is None else dumps(pieces)
        left = part(tok)
        if left is not None:
            return ("", "", err, pieces, left.close, left.stop)
        out, refusal = await cancel(tok)
        return (out, refusal, err, pieces, None, None)
    return run

# The calls that would take the spend's hook down, and the files whose frames the hook never stops: asyncio's and
# Pyodide's loop machinery (stopping them would break the loop, not the task) and the harness's own. Every sys.monitoring
# call but the three that only read is guarded, enumerated from the module so a later core's new one is too.
import gc as _ml_gc, os as _ml_os, pyodide as _ml_pyo, weakref as _ml_wr
_ml_mon = _ml_s.monitoring
_ml_spend_guarded = frozenset(id(f) for f in (_ml_s.settrace, _ml_s.setprofile, _ml_th.settrace, _ml_th.setprofile,
    getattr(_ml_th, "settrace_all_threads", None), getattr(_ml_th, "setprofile_all_threads", None),
    *(getattr(_ml_mon, n) for n in dir(_ml_mon) if not n.startswith("_") and n not in ("get_tool", "get_events", "get_local_events")
      and callable(getattr(_ml_mon, n)))) if f is not None)
_ml_spend_skip = (_ml_os.path.dirname(_ml_aio.__file__), _ml_os.path.dirname(_ml_pyo.__file__), _ml_c.__file__, _ml_s._getframe().f_code.co_filename)
from pyodide.ffi import create_proxy as _ml_proxy, create_once_callable as _ml_once, run_sync as _ml_run_sync
import pyodide.webloop as _ml_wl
import contextvars as _ml_cv, signal as _ml_signal, sys as _ml_cvsys
_ml_var = _ml_cv.ContextVar("window.ml cell")
_ml_left = _ml_make_left(_ml_left_js, _ml_var, _ml_aio.all_tasks, _ml_aio.current_task, _ml_wr.WeakSet,
    _ml_aio.get_event_loop().default_exception_handler, isinstance, str, type, len, getattr, setattr, BaseException, KeyboardInterrupt, _ml_aio.CancelledError, _ml_cvsys,
    (_ml_signal.signal, _ml_signal.getsignal, _ml_signal.SIGINT, _ml_signal.default_int_handler), str.startswith, _ml_spend_skip, 16)
# An interrupted cell's traceback ends where the cell was, as with CPython's own handler, which has no frame: ours is taken off.
def _ml_make_unframed(exception, BaseException_, CODE):
    def unframed():
        e = exception()
        try:
            t = e.__traceback__ if e is not None else None
            while t is not None:
                n = t.tb_next
                if n is not None and n.tb_frame.f_code is CODE:
                    t.tb_next = n = None
                t = n
        except BaseException_:
            pass
        return e
    return unframed
# The one harness function a cell's capture already names carries where a print goes (python-runtime.ts \`_MlTee\`).
_ml_cell_begin.route = _ml_left[2]
_ml_unframed = _ml_make_unframed(_ml_s.exception, BaseException, _ml_left[7].__code__)
_ml_cancel, _ml_part = _ml_make_cancel(_ml_cell_revoke, _ml_cell_spending, _ml_spend_queue, _ml_proxy, _ml_wl.__dict__, _ml_wl.scheduleCallback,
    _ml_aio.get_event_loop(), _ml_aio._set_running_loop, _ml_aio.all_tasks, _ml_aio.current_task, _ml_aio.Future,
    (object.__dict__["__class__"].__set__, type, property, object, object.__getattribute__, _ml_once), _ml_gc.get_objects, _ml_aio.Handle,
    ((_ml_s.gettrace, _ml_s.settrace), (_ml_s.getprofile, _ml_s.setprofile)), _ml_th.__dict__,
    (_ml_mon.use_tool_id, _ml_mon.free_tool_id, _ml_mon.clear_tool_id, _ml_mon.register_callback,
    _ml_mon.set_events, _ml_mon.get_tool, _ml_mon.get_events, _ml_mon.DISABLE, 4, (_ml_mon.events.PY_START, _ml_mon.events.LINE, _ml_mon.events.JUMP, _ml_mon.events.CALL)),
    _ml_tm.monotonic, _ml_io.StringIO, _ml_c.redirect_stdout, _ml_c.redirect_stderr,
    _ml_spend_guarded, _ml_spend_skip, _MlSpendLate, BaseException, isinstance, id, len, range, sorted, str, getattr, _ml_wr.ref,
    8, 1.0, 20000, _ml_left)
from _pyodide._base import eval_code_async as _ml_eval_async
${PY_TRACEBACK}
_ml_fmt_tb, _ml_tb_take = _ml_make_traceback(_ml_unframed, _ml_tb.format_exc, _ml_tb.TracebackException,
    _ml_tb.TracebackException.format, _ml_tb.StackSummary.format, _ml_tb.StackSummary.format_frame_summary, type, id, len,
    str.encode, BaseException)
_ml_run = _ml_make_run(_ml_eval_async, _ml_cancel, _ml_part, _ml_var, object, _ml_unframed, _ml_tb.format_exception, BaseException, _ml_tb_take, _ml_j.dumps)


_h = _MlHarnessMod("_ml_harness")
object.__setattr__(_h, "_MlHarnessMod__ml_refs", {
    "ast_parse": _ml_a.parse,
    # The tree surgery (line numbers, the trailing-expression return, the latex(...) detect) walks and
    # rebuilds the parse of the cell's SOURCE. Captured too: a patched ast.walk would observe the tree,
    # which is the code, and a patched ast.Return would replace what the harness builds.
    "ast_increment_lineno": _ml_a.increment_lineno,
    "ast_copy_location": _ml_a.copy_location,
    "ast_fix_missing_locations": _ml_a.fix_missing_locations,
    "ast_Return": _ml_a.Return,
    "ast_Expr": _ml_a.Expr,
    "ast_Call": _ml_a.Call,
    "ast_Attribute": _ml_a.Attribute,
    "ast_Name": _ml_a.Name,
    "ast_Assign": _ml_a.Assign,
    "ast_walk": _ml_a.walk,
    "json_loads": _ml_j.loads,
    "json_dumps": _ml_j.dumps,
    # The wrapper's SOURCE indent, the injected image decode and the result encode are the harness's own
    # paths: a patched textwrap.indent would receive the next cell's source, a patched base64 would decide
    # what the harness reports as the cell's bytes.
    "b64decode": _ml_b.b64decode,
    "b64encode": _ml_b.b64encode,
    "indent": _ml_tw.indent,
    "bytes_io": _ml_io.BytesIO,
    "string_io": _ml_io.StringIO,
    # The cell's exception as text, its pieces kept for the run's answer (py-traceback.ts).
    "format_exc": _ml_fmt_tb,
    "redirect_stdout": _ml_c.redirect_stdout,
    "redirect_stderr": _ml_c.redirect_stderr,
    "sys_stdout": _ml_s.stdout,
    # ASYNC CELL DRIVERS: the wrapper builds \`async def _user()\` so \`await ml.*\` is legal, and drives
    # the coroutine on the active loop (or a fresh one). Captured so a cell that patches
    # \`inspect.iscoroutine\` or \`asyncio.get_running_loop\` cannot change how the harness runs its own
    # code (LANE_1_PR2_DESIGN.md).
    "inspect": _ml_i,
    "asyncio": _ml_aio,
    "cell_begin": _ml_cell_begin,
    "cell_revoke": _ml_cell_revoke,
    # A print of a cell that goes on after its return goes to that cell's row (the wrapper's capture asks it first).
    # The worker runs every cell's script through this (python-worker.ts \`hostRunScript\`): the script, then the cancel.
    "run_script": _ml_run,
    # A synchronous \`ml\` member (\`ml.table\`) waits on its wire answer in place, over JSPI. \`pyodide.ffi\` is a
    # refused bridge, so a cell cannot import it; the facade is handed this one (ML_TABLE.md, ruling 77).
    "run_sync": _ml_run_sync,
})
del _ml_run_sync, _ml_gate_calls, _ml_cell_begin, _ml_cell_revoke, _ml_cell_spending, _ml_spend_queue, _ml_proxy, _ml_once, _ml_wl, _MlSpendLate, _ml_spend_guarded, _ml_spend_skip, _ml_make_left, _ml_left, _ml_left_js, _ml_make_unframed, _ml_unframed, _ml_var, _ml_cv, _ml_cvsys, _ml_signal, _ml_make_cancel, _ml_cancel, _ml_part, _ml_make_run, _ml_run, _ml_eval_async, _ml_make_traceback, _ml_fmt_tb, _ml_tb_take
_h
`;

/**
 * The Python half of taking `pyodide_js` (the Pyodide API object, and through it `_api` and `_module`) out of a cell's
 * reach. Pyodide's own modules import from it at THEIR import time (`webloop`'s `scheduleCallback`, the package loader's
 * `loadedPackages`), so both are imported first and keep what they bound; then every `pyodide_js*` entry leaves
 * `sys.modules`, and the import hook's loader for each old module (its `__loader__`, its spec's `loader`) lets go of
 * it: the old module's spec keeps that loader alive past a collection, where `gc.get_objects()` finds it.
 */
const PYODIDE_JS_SEAL = /* python */ `
def _ml_seal():
    import sys
    import pyodide.webloop, pyodide._package_loader
    from _pyodide._importhook import JsLoader
    for k in [k for k in sys.modules if k == "pyodide_js" or k.startswith("pyodide_js.")]:
        m = sys.modules.pop(k)
        for loader in (getattr(m, "__loader__", None), getattr(getattr(m, "__spec__", None), "loader", None)):
            if isinstance(loader, JsLoader):
                loader.jsproxy = None
_ml_seal()
del _ml_seal
`;

/**
 * The Python half of refusing `REFUSED_BRIDGES` to a cell. Each module is replaced, in `sys.modules`, on its parent
 * package and behind a first `sys.meta_path` finder, by a guard module that holds none of its names: a lookup through
 * it is answered from the real module only when no frame on the stack is the cell's. A frame is the LIBRARY's when its
 * code was compiled from a file under the stdlib's directory or zip, or under `/shared/packages` (where the installed
 * packages live: shared-packages.ts); anything else (the cell, the harness's `<exec>`, a string the cell compiled) counts
 * as the cell's. One exception: a library module running its own import (`<module>`) is answered, so pyarrow's
 * `unix_timezones` (`import js` at import time) loads from a cell. The caller unregisters `js` from Pyodide's finder
 * first, so popping the guard does not bring the real one back.
 * `_ml_bridge_gate` returns the LIFT: a setter only the worker's JavaScript holds, for the one cell whose approval card
 * said it reaches the browser's JavaScript, cleared when that cell ends (lockdownReadonly's `bridges`).
 *
 * What this does NOT claim (measured 2026-10-27, written into PYODIDE_LOCKDOWN.md step 2): a cell in full Python reaches
 * the same functions by introspection without an import (a library function's `__globals__`, a package's module
 * global, `gc` over any holder, this guard's own closure), by compiling code under a library filename, or by removing
 * the finder and re-importing a Python module from its file. Those keep the bounds they had: the strip and the cell gate.
 */
const BRIDGE_GATE = /* python */ `
def _ml_bridge_gate(names):
    import sys, os, types, importlib, importlib.util
    if any(getattr(f, "__name__", None) == "_MlBridgeFinder" for f in sys.meta_path):
        return None
    root = tuple([os.path.dirname(os.__file__) + "/", "${SHARED_PACKAGES}/"] + [p + "/" for p in sys.path if p.endswith(".zip")])
    real = {}
    for n in names:
        m = sys.modules.get(n)
        if m is None and n != "js":
            try:
                m = importlib.import_module(n)
            except ImportError:
                m = None
        if m is not None:
            real[n] = m
    getframe = sys._getframe
    lift = [False]

    def answered(f):
        if lift[0]:
            return True
        while f is not None and f.f_code.co_filename.startswith("<frozen "):
            f = f.f_back
        if f is None:
            return True
        if f.f_code.co_filename.startswith(root) and f.f_code.co_name == "<module>":
            return True
        while f is not None:
            fn = f.f_code.co_filename
            if not fn.startswith(root) and not fn.startswith("<frozen "):
                return False
            f = f.f_back
        return True

    class _MlBridgeGuard(types.ModuleType):
        def __getattr__(self, attr):
            name = types.ModuleType.__getattribute__(self, "__name__")
            if attr.startswith("__") and attr.endswith("__"):
                raise AttributeError(attr)
            if not answered(getframe(1)):
                raise ImportError(f"{name} is refused in python_exec: a cell may not reach the browser's JavaScript ({name}.{attr})")
            return getattr(real[name], attr)

    guards = {n: _MlBridgeGuard(n) for n in real}

    class _MlBridgeLoader:
        @staticmethod
        def create_module(spec):
            return guards[spec.name]
        @staticmethod
        def exec_module(module):
            pass

    class _MlBridgeFinder:
        @staticmethod
        def find_spec(name, path=None, target=None):
            if name in guards:
                return importlib.util.spec_from_loader(name, _MlBridgeLoader)
            return None

    for n, g in guards.items():
        g.__spec__ = importlib.util.spec_from_loader(n, _MlBridgeLoader)
        g.__loader__ = _MlBridgeLoader
        sys.modules[n] = g
        parent, _, child = n.rpartition(".")
        if parent and parent in sys.modules and not isinstance(sys.modules[parent], _MlBridgeGuard):
            setattr(sys.modules[parent], child, g)
    sys.meta_path.insert(0, _MlBridgeFinder)
    # A module that imported a bridge before the gate holds the real module as a global (unix_timezones' \`js\`).
    by_id = {id(m): guards[n] for n, m in real.items()}
    for m in list(sys.modules.values()):
        d = getattr(m, "__dict__", None)
        if isinstance(d, dict) and not isinstance(m, _MlBridgeGuard):
            for k, v in list(d.items()):
                if id(v) in by_id:
                    d[k] = by_id[id(v)]

    def set_lift(on):
        lift[0] = bool(on)
    return set_lift
`;

/**
 * Boot a readonly-only Python worker: tame the JS intrinsics, strip the scope to the allow list, and
 * capture the harness's module references before any cell runs. Never undone — the readonly worker is
 * locked down at boot and stays that way (`full` mode runs in a separate worker that is never locked).
 *
 * @param py the Pyodide interpreter (already booted and its packages loaded)
 * @param scope the JS object to strip — `globalThis` in the worker, a stand-in in tests
 * @returns the relay's `postMessage`/`close`, captured before the strip, the harness module the
 *   caller re-binds into every cell's namespace, and `bridges`, which lifts the refusal of `REFUSED_BRIDGES` for the
 *   cell about to run (true) and restores it (false). The CALLER keeps them in its closure — never on the
 *   scope, where a JsProxy of it would find them.
 */
export async function lockdownReadonly(py: any, scope: any = globalThis): Promise<{ postMessage?: unknown; close?: unknown; harness?: unknown; bridges: (on: boolean) => void }> {
    // 1. Intrinsic taming: the Function/AsyncFunction/GeneratorFunction constructors reached through a
    //    prototype chain throw. `lockdown()` is once per realm; a second call is a no-op here.
    if (!locked) {
        // Pyodide's PyProxy class factory (`Module.getPyProxyClass`) builds a descriptor map with
        // `n.constructor = ...` on a plain `{}`. A frozen `Object.prototype.constructor` is the override
        // mistake: the assignment throws `Cannot assign to read only property 'constructor'`, and the factory
        // caches per flag bitfield, so the table/DataFrame path hits a combination no warmup made (#735).
        // `overrideTaming: "severe"` is ses's own fix: it turns that property (and the rest of the tamed
        // prototypes') into an accessor whose setter defines an OWN property on `this` and refuses
        // `this === Object.prototype`. An accessor we define ourselves is refused by ses's permit check
        // ("Accessor not expected"), which left the realm unfrozen.
        // Warm up the basic eval path too (cheap, keeps the first cell from being the first conversion).
        try { await py.runPythonAsync("1", { globals: py.globals }); } catch { /* unwarmable: the later cells will say so */ }
        // The cell gate wraps `Promise.prototype.then`/`finally`, so it goes in before `lockdown()` freezes them.
        // It throws on a Pyodide without the internals it hooks: no worker boots then, rather than one whose cells
        // can schedule Python past their result (cell-gate.ts).
        // The loop's queue (spend-queue.ts) goes in first: the gate wraps the same call entry point, outside it.
        queue ??= installSpendQueue(py);
        gate ??= installCellGate(py);
        gate.skipping(queue.isDoomed);
        gate.numbered(queue.cell);
        try {
            (globalThis as any).lockdown({ errorTaming: "unsafe", overrideTaming: "severe" });
        } catch (e) {
            // A second call in a realm already locked is fine; a realm left unfrozen must not run a cell.
            if (!Object.isFrozen(Object.prototype) || !Object.isFrozen(Promise.prototype)) throw e;
        }
        locked = true;
    }
    if (!gate || !queue) throw new Error("lockdownReadonly: this realm is already locked down, so the cell gate cannot be installed");
    const q = queue, left = installLeftCells(q, gate);

    // 1b. `pyodide_js` out of a cell's reach: `import pyodide_js` reached `_api` (`runPythonInternal`, `rawRun`) and
    //     `_module` (`ccall`, `HEAP`, `PyProxy_getAttrsQuiet`). Two imports in `webloop` run at CALL time
    //     (`run_until_complete` and the patched `asyncio.run` read `pyodide_js._api.config`), so the name stays
    //     registered, as a stand-in holding `config.enableRunUntilComplete` and nothing else. It is the import
    //     hook's, not a `sys.modules` entry, so a cell that pops it gets it back on the next import. `_nodeSock` and
    //     `abortSignalAny` stay absent, so those imports fail as they do in a browser. A seal that throws fails the
    //     boot: the worker must not run a cell with the API in reach.
    // Only `config` is frozen: the import system sets `_api` on its parent whenever a cell re-imports it.
    const standIn = { _api: { config: Object.freeze({ enableRunUntilComplete: !!py._api?.config?.enableRunUntilComplete }) } };
    try { py.unregisterJsModule("pyodide_js"); } catch { /* a second boot of this interpreter, or a seal that threw before */ }
    // A second boot of this interpreter seals behind the bridge gate the first one installed (step 5).
    const lifted = bridgeLifts.get(py);
    lifted?.(true);
    try { py.runPython(PYODIDE_JS_SEAL); } finally { lifted?.(false); }
    py.registerJsModule("pyodide_js", standIn);

    // 2. Capture what the relay needs BEFORE the strip: the worker's `onmessage` is defined once and
    //    frozen; the closure holds `postMessage` so the relay can still answer.
    const heldPost = typeof scope.postMessage === "function" ? scope.postMessage.bind(scope) : undefined;
    const heldClose = typeof scope.close === "function" ? scope.close.bind(scope) : undefined;

    // 3. The allow-list strip. Delete everything outside ALLOWED_GLOBALS; also force-remove the known
    //    evaluator/host names even if a realm invents an alias for one. Timers become string-refusing
    //    wrappers. WebAssembly is kept whole — it compiles bytes, never a string. The prototype chain is
    //    the surface too: `location`, `navigator`, `onmessage`, `postMessage` etc. are accessors and
    //    methods on `WorkerGlobalScope.prototype` and up, not own properties of `self`, so an own-property
    //    delete alone leaves them readable. A name the scope still reaches after its delete is shadowed.
    //    The walk stops at the realm's own `globalThis`: a worker's chain never holds it, and a stand-in
    //    scope that inherits from it (a test's fake `self`) must not strip the test realm.
    const keep = new Set(ALLOWED_GLOBALS);
    const shadow = (name: string) => {
        try { Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false }); } catch { /* non-configurable */ }
    };
    for (const name of Object.getOwnPropertyNames(scope)) {
        if (keep.has(name)) continue;
        try { delete scope[name]; } catch { shadow(name); }
    }
    for (let proto = Object.getPrototypeOf(scope); proto && proto !== Object.prototype && proto !== globalThis; proto = Object.getPrototypeOf(proto)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
            if (keep.has(name) || name === "constructor") continue;
            try { delete proto[name]; } catch { /* non-configurable: shadowed below */ }
            if (name in scope && !Object.prototype.hasOwnProperty.call(scope, name)) shadow(name);
        }
    }
    for (const name of STRIPPED_NAMES) {
        try { delete scope[name]; } catch { /* gone or non-configurable */ }
        if (name in scope && !Object.prototype.hasOwnProperty.call(scope, name)) shadow(name);
    }
    // Timers: a STRING argument is the browser's indirect-eval path. Keep the function; refuse the string.
    for (const name of TIMER_NAMES) {
        const orig = scope[name];
        if (typeof orig !== "function") continue;
        try {
            scope[name] = (fn: unknown, ms?: number, ...rest: unknown[]) => {
                if (typeof fn === "string") throw new TypeError(`${name} refuses a string argument`);
                return (orig as (...a: unknown[]) => unknown)(fn, ms, ...rest);
            };
        } catch { /* non-configurable */ }
    }

    // 4. The harness's module references, captured before any cell runs. The wrapper looks the module
    //    up in the cell's NAMESPACE (which `injectInputs` re-binds before every cell), never through
    //    `sys.modules`: a cell that pops `sys.modules["_ml_harness"]` must not force the next cell into
    //    the import fallback, which imports the patched `ast`/`json`. The caller holds the PyProxy and
    //    re-sets it, so nothing a prior cell did in Python can unseat it.
    let harness: unknown;
    try {
        // `HARNESS_BOOT` ends with `_h` as its trailing expression: `runPython` returns the module object
        // directly. It is NOT placed in `sys.modules` — `import _ml_harness` must fail, and the wrapper
        // deletes `_ml_harness` from the cell's namespace after extracting the refs.
        // The gate reaches the boot as a temporary global the boot pops: the cell's namespace never holds it.
        py.globals.set("_ml_gate_js", {
            begin: () => gate!.begin(), revoke: () => gate!.revoke(), spending: () => gate!.spending(),
            mark: (budget: number) => q.mark(budget), turn: (fn: () => void) => q.turn(fn), done: () => q.done(),
            keeping: (tasks: number) => left.keeping(tasks), last: () => left.last(), said: (text: string) => left.said(text), aimed: (loop: boolean) => left.aimed(loop),
        });
        harness = py.runPython(HARNESS_BOOT);
    } catch { /* the wrapper falls back */ }

    // 5. The bridges a cell may not import (BRIDGE_GATE), installed last so the boot's own imports above are done. A
    //    gate that throws fails the boot: the worker must not run a cell with `js` importable.
    try { py.unregisterJsModule("js"); } catch { /* a second boot of this interpreter */ }
    py.runPython(BRIDGE_GATE);
    const install = py.globals.get("_ml_bridge_gate");
    py.globals.delete("_ml_bridge_gate");
    const setLift = install(py.toPy([...REFUSED_BRIDGES]));
    install.destroy?.();
    if (setLift) bridgeLifts.set(py, (on: boolean) => { setLift(on); });
    const bridges = bridgeLifts.get(py);
    if (!bridges) throw new Error("lockdownReadonly: the bridge gate did not install");

    // The relay keeps these in its own closure. Nothing is written to the scope: a JsProxy of it
    // must find neither the relay's functions nor a name that leads to them.
    return { postMessage: heldPost, close: heldClose, harness, bridges };
}
