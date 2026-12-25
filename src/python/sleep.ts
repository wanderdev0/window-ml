// sleep.ts — a `time.sleep` that a Stop can end: it waits in short slices, so the interpreter looks at the interrupt between them.

// Pyodide sees an interrupt at a bytecode, and there is none inside one sleep: `time.sleep(30)` answered a Stop after
// 30 s, long past the grace (`PY_INTERRUPT_KILL_MS`), so the sandbox was ended and every variable of the run lost.

/** The longest one slice waits, in seconds: how late a Stop can be seen, well inside the grace. */
export const SLEEP_SLICE_S = 0.05;

/**
 * Python source that replaces `time.sleep`, run once at boot, before any cell and before the names are recorded
 * (python-worker.ts). Everything it uses is held in the closure, so a name a cell rebinds later changes nothing here.
 * The arguments keep CPython's results: a float (a subclass by its own value), or what `operator.index` takes; the C
 * sleep itself raises for a negative number and for NaN. Infinity, and a number past what C can hold, wait until the
 * cell's cap ends them, where CPython raises OverflowError.
 */
export const SLEEP_INSTALL = `
def _install():
    import time
    from functools import wraps
    from operator import index
    whole, now = time.sleep, time.monotonic
    c_sleep = getattr(whole, "__wrapped__", whole)
    is_a, real, plain, too_big, step, forever = isinstance, float, float.__pos__, OverflowError, ${SLEEP_SLICE_S}, float("inf")
    @wraps(whole)
    def sleep(seconds, /):
        secs = plain(seconds) if is_a(seconds, real) else index(seconds)
        if not secs > step:
            return whole(secs) if secs >= 0 else c_sleep(secs)
        try:
            end = now() + secs
        except too_big:
            end = forever
        while (left := end - now()) > 0:
            whole(left if left < step else step)
    time.sleep = sleep
_install()
`;
