// cell-wire.ts — a Python worker's open `ml` calls: each goes out as the cell whose code made it, and its answer runs as that cell.

// The request is `{ seq, call, args }` and the call's `site` (display only, where in the cell it was made). Which client and
// run it is for is stamped by the offscreen document, from the id of the cell's run message: the cell's number
// (spend-queue.ts). The number is read here, from the queue, and never from the object the call came through: a function one
// cell defined and a later cell calls makes the later cell's calls.
//
// Each facade counts its own `seq`, so two cells' calls could carry the same one. A call goes out under a count of this
// worker's own, and the caller's is put back on its answer.

/** What the model's code reads when its call has no cell. */
export const NO_CELL = "this call could not be tied to a cell. Make it from a cell's own code.";

/** What a cell brings to its calls. */
export interface CellCalls {
    /** Bind a stored table's bytes, which an answer may carry beside its JSON, into the cell's namespace. */
    bind: (buffer: ArrayBuffer, name: string) => void;
    /** Told each request's `site` just before it is posted (stopped-note.ts). */
    carried: (site: unknown) => void;
}

/** One call waiting for its final answer. */
interface Open { cell: number; seq: number; bind: CellCalls["bind"]; resolve: (answerJson: string) => void }

/** What the offscreen document posts for a final answer; an `ask` is not one, and is never posted. */
export interface PostedAnswer { seq: number; answer: unknown; buffer?: unknown }

/**
 * The worker's side of the `ml` wire.
 * @param o `cellNow`: whose code runs now (0: nobody said); `enter`: the code about to run is this cell's; `post`: a
 * message to the offscreen document; `bytesOut`: a Python buffer's bytes, copied out of the interpreter's memory
 */
export function makeCellWire(o: { cellNow: () => number; enter: (n: number) => void; post: (m: unknown, opts?: { transfer: Transferable[] }) => void; bytesOut: (bytes: unknown) => ArrayBuffer }) {
    const cells = new Map<number, CellCalls>();   // state: plumbing — the cells whose calls are served now
    const open = new Map<number, Open>();         // state: plumbing — one in-flight ml call each
    let sent = 0;
    const failed = (seq: number, code: string, message: string): string => JSON.stringify({ seq, error: { code, message } });
    return {
        /** Serve the calls of cell `n` from here on. */
        open(n: number, calls: CellCalls): void { cells.set(n, calls); },
        /** Cell `n` ended: its calls are no longer served, and the ones still open are dropped. */
        close(n: number): void {
            cells.delete(n);
            for (const [k, c] of open) if (c.cell === n) open.delete(k);
        },
        /** Whether a call of cell `n` waits for its answer. */
        waiting(n: number): boolean { return [...open.values()].some((c) => c.cell === n); },
        /**
         * The transport `_ml_make` closes over: one request out, the FINAL answer back, as JSON text.
         * @param requestJson the request
         * @param bytes a DataFrame's Arrow bytes, which an `ml.vars.set` carries beside it
         */
        send(requestJson: string, bytes?: unknown): Promise<string> {
            const cell = o.cellNow();
            return new Promise((resolve) => {
                let req: { seq?: unknown; call: string; args?: unknown[]; site?: unknown };
                try { req = JSON.parse(requestJson); } catch { resolve(failed(-1, "Failed", "the request was not readable")); return; }
                const seq = Number(req?.seq);
                if (!Number.isFinite(seq)) { resolve(failed(-1, "Failed", "the request carried no seq")); return; }
                const calls = cells.get(cell);
                if (!calls) { resolve(failed(seq, "Refused", NO_CELL)); return; }
                const out = ++sent;
                open.set(out, { cell, seq, bind: calls.bind, resolve });
                try {
                    const { call, args, site } = req;
                    const table = bytes === undefined || bytes === null ? undefined : o.bytesOut(bytes);
                    calls.carried(site);
                    o.post({ id: cell, mlCall: { seq: out, call, args: args ?? [], ...(site !== undefined ? { site } : {}), ...(table ? { table } : {}) } }, { transfer: table ? [table] : [] });
                } catch (e) {
                    open.delete(out);
                    resolve(failed(seq, "Failed", String((e as Error)?.message || e)));
                }
            });
        },
        /** A final answer arrived: its caller goes on, as the cell that made the call. One nobody waits for is dropped. */
        answer(m: PostedAnswer): void {
            const c = open.get(m.seq);
            if (!c) return;
            open.delete(m.seq);
            const answer = m.answer as { value?: { data?: { kind?: unknown; buf?: unknown } }; table?: { buf?: unknown } } | null;
            // An `ml.table` answer over a STORED table carries its bytes beside the JSON (offscreen.ts `tableAnswerBytes`), and
            // so does a stored `ml.vars` table (ml-facade.ts `_Stored`): copied once into a bytearray named for this call,
            // which the frame builder takes from the namespace.
            const data = answer?.table ?? (answer?.value?.data?.kind === "value" ? answer.value.data : undefined);
            let text: string;
            try {
                if (m.buffer instanceof ArrayBuffer && data) {
                    const name = `_ml_wbuf_${m.seq}`;
                    try { c.bind(m.buffer, name); data.buf = name; }
                    catch { o.enter(c.cell); c.resolve(failed(c.seq, "Failed", "the table's bytes could not be handed to the sandbox")); return; }
                }
                text = JSON.stringify(answer && typeof answer === "object" && "seq" in answer ? { ...answer, seq: c.seq } : answer);
            } catch { text = failed(c.seq, "Failed", "the answer was not readable"); }
            o.enter(c.cell);
            c.resolve(text);
        },
    };
}
