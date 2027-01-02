// launch-hold.ts — holds a Stop read while a cell is being launched, and delivers it at the cell's first statement.

// The worker says `started` before it enters the cell's script, and the cell's own `try` opens later still. A Stop read
// in between was raised in our launch code: lost there, or answered as a failed cancel. It now acts exactly as one read
// a moment later.
//
// Nothing here outlives a cell in a form an approved one can rewrite: JavaScript keeps C functions, and what one launch
// notes is a dict made for it. `signal.signal` is Python that reads names a cell can rebind, so `_signal`'s is used.

/**
 * What a held launch hands to Python, a list: the signal's number, `getsignal`, `signal`, `interrupt_main`, the handler in
 * force for now, the one it stands in for, and the dict the handler (that dict's own `__setitem__`) notes a Stop in.
 */
export type Held = any;

/**
 * Python of the script (python-runtime.ts), run first inside the cell's `try`: the kept handler goes back, and a Stop
 * noted meanwhile is sent again, so the handler then in force takes it. Python's own raises KeyboardInterrupt; one an
 * approved cell set gets the call it would have got.
 */
export const LET_GO = /* python */ `
def _ml_let_go(_held):
    if _held:
        _num, _get, _put, _again, _hold, _back, _seen = _held
        _put(_num, _back)
        if _seen:
            _seen.clear()
            _again()
`;

/** The launch's hold on Stops, for the life of the interpreter. */
export interface LaunchHold {
    /** Hold from now on. Answers what to hand to Python, or null when the handler in force is none Python can put back. */
    begin: () => Held | null;
    /** Let go for a cell that never ran: the handler goes back unless another is in force by now, and nothing is sent. */
    release: (held: Held) => void;
}

/**
 * Take the C functions; nothing is held yet. Call it at boot, before any cell.
 * @param py the interpreter
 * @returns the two functions
 */
export function launchHold(py: any): LaunchHold {
    const own = py.toPy({});
    let parts: any;
    try { parts = py.runPython("import _signal, _thread, _operator\n[int(_signal.SIGINT), _signal.getsignal, _signal.signal, _thread.interrupt_main, dict, _operator.is_]", { globals: own }); }
    finally { own.destroy(); }
    const [num, get, put, again, dict, same] = [0, 1, 2, 3, 4, 5].map((i) => parts.get(i));
    parts.destroy();
    return {
        begin: () => {
            const back = get(num);
            if (back === undefined || back === null) return null;
            const seen = dict(), note = seen.__setitem__;
            try {
                const held = py.toPy([num, get, put, again, note, back, seen]);
                put(num, note)?.destroy?.();
                return held;
            } finally { for (const p of [seen, note, back]) p?.destroy?.(); }
        },
        release: (held) => {
            const now = get(num), note = held.get(4), back = held.get(5);
            try { if (same(now, note)) put(num, back)?.destroy?.(); }
            finally { for (const p of [now, note, back]) p?.destroy?.(); held.destroy(); }
        },
    };
}
