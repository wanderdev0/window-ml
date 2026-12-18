// thumb-host.ts — the offscreen document's side of drawing a thumbnail in the image worker: one draw at a time, a bounded queue, and a wall-clock cap that terminates the worker (FILE_THUMBNAILS.md, "Which worker"; the discipline of pdf-host.ts).

// The worker is the image worker (image-worker.ts), shared with the WebP compaction of saved screenshots; the offscreen
// document owns it, so this host is given how to send it one request and how to kill it. A kill fails whatever else
// the worker held (a compaction then keeps its PNG, which is that path's own worst case) and the next request starts a
// fresh worker.

import { THUMB_QUEUE_MAX, THUMB_TIMEOUT_MS, type ThumbDrawRequest, type ThumbDrawn } from "./files-thumb-serve";

/** One message to the image worker asking for a thumbnail; its answer is `{ thumb }` or `{ error }`. */
export interface ThumbWorkerRequest { thumb: ThumbDrawRequest }

/** What the host needs: send one request to the worker (the bytes transferred) and resolve with its reply; kill it. */
export interface ThumbHostOptions {
    send: (req: ThumbWorkerRequest, transfer: Transferable[]) => Promise<unknown>;
    kill: () => void;
    timeoutMs?: number;
    queueMax?: number;
}

/** A host over the image worker. `draw` resolves with the picture, or why there is none; it never rejects. */
export function createThumbHost(opts: ThumbHostOptions) {
    const timeoutMs = opts.timeoutMs ?? THUMB_TIMEOUT_MS, queueMax = opts.queueMax ?? THUMB_QUEUE_MAX;
    let chain: Promise<unknown> = Promise.resolve();   // state: plumbing, draws run in order
    let waiting = 0;   // state: plumbing, draws queued behind the one in flight
    let inFlight = false;   // state: plumbing

    const run = (req: ThumbDrawRequest): Promise<ThumbDrawn> => new Promise((resolve) => {
        let done = false;
        inFlight = true;
        const finish = (r: ThumbDrawn) => { if (done) return; done = true; inFlight = false; clearTimeout(timer); resolve(r); };
        const timer = setTimeout(() => { try { opts.kill(); } catch { /* already gone */ } finish({ refused: "timeout" }); }, timeoutMs);
        let sent: Promise<unknown>;
        try { sent = opts.send({ thumb: req }, [req.bytes]); } catch { finish({ refused: "error" }); return; }
        sent.then((reply) => {
            const t = (reply as { thumb?: { image?: unknown; width?: unknown; height?: unknown } } | undefined)?.thumb;
            if (t && typeof t.image === "string" && typeof t.width === "number" && typeof t.height === "number") finish({ image: t.image, width: t.width, height: t.height });
            else finish({ refused: "error" });
        }, () => finish({ refused: "error" }));
    });

    return {
        /** Draw one picture after those ahead of it; past `queueMax` waiting, answer busy at once. */
        draw(req: ThumbDrawRequest): Promise<ThumbDrawn> {
            if (waiting >= queueMax) return Promise.resolve({ refused: "busy" });
            waiting++;
            const next = chain.then(() => { waiting--; return run(req); }, () => { waiting--; return run(req); });
            chain = next;
            return next;
        },
        /** Whether a draw is in flight, for tests. */
        get busy() { return inFlight; },
        /** How many draws wait, for tests. */
        get waiting() { return waiting; },
    };
}
