// thumb-host.ts — the offscreen document's side of drawing a thumbnail in the image worker: one draw at a time, a bounded queue, and a wall-clock cap that terminates the worker (FILE_THUMBNAILS.md, "Which worker"; the discipline of pdf-host.ts).

// The worker is the image worker (image-worker.ts), shared with the WebP compaction of saved screenshots; the offscreen
// document owns it, so this host is given how to send it one request and how to kill it. A kill fails whatever else
// the worker held (a compaction then keeps its PNG, which is that path's own worst case) and the next request starts a
// fresh worker.

import { THUMB_QUEUE_MAX, THUMB_TIMEOUT_MS, type PictureKind, type ThumbDrawRequest, type ThumbDrawn } from "./files-thumb-serve";
import { OVER_CAP } from "./thumb-draw";

/** One message to the image worker asking for a picture, under its kind's name; its answer has the same name, or is `{ error }`. */
export type ThumbWorkerRequest = { thumb: ThumbDrawRequest } | { image: ThumbDrawRequest };

/** What the host needs: send one request to the worker (the bytes transferred) and resolve with its reply; kill it. */
export interface ThumbHostOptions {
    send: (req: ThumbWorkerRequest, transfer: Transferable[]) => Promise<unknown>;
    kill: () => void;
    timeoutMs?: number;
    queueMax?: number;
}

/** A host over the image worker. Tiles and the viewer's pictures wait in lines of their own, each of `queueMax` places, and
 *  the worker takes from the two in turn while both wait, so neither can fill the other's line. `draw` resolves with the picture, or why there is none; it never rejects. */
export function createThumbHost(opts: ThumbHostOptions) {
    const timeoutMs = opts.timeoutMs ?? THUMB_TIMEOUT_MS, queueMax = opts.queueMax ?? THUMB_QUEUE_MAX;
    const lines: Record<PictureKind, (() => Promise<void>)[]> = { tile: [], image: [] };   // state: plumbing, the draws waiting, by kind, in order
    let last: PictureKind = "image";   // state: plumbing, the line the latest draw came from
    let pumping = false;   // state: plumbing
    let inFlight = false;   // state: plumbing

    const run = (req: ThumbDrawRequest): Promise<ThumbDrawn> => new Promise((resolve) => {
        let done = false;
        inFlight = true;
        const finish = (r: ThumbDrawn) => { if (done) return; done = true; inFlight = false; clearTimeout(timer); resolve(r); };
        const timer = setTimeout(() => { try { opts.kill(); } catch { /* already gone */ } finish({ refused: "timeout" }); }, timeoutMs);
        let sent: Promise<unknown>;
        try { sent = opts.send(req.kind === "image" ? { image: req } : { thumb: req }, [req.bytes]); } catch { finish({ refused: "error" }); return; }
        sent.then((reply) => {
            type Drawn = { image?: unknown; width?: unknown; height?: unknown };
            const r = reply as { thumb?: Drawn; image?: Drawn; error?: unknown } | undefined, t = req.kind === "image" ? r?.image : r?.thumb;
            if (t && typeof t.image === "string" && typeof t.width === "number" && typeof t.height === "number") finish({ image: t.image, width: t.width, height: t.height });
            else finish({ refused: r?.error === OVER_CAP ? "over-cap" : "error" });
        }, () => finish({ refused: "error" }));
    });

    /** Run the waiting draws one at a time, the line that did not have the last turn first. */
    const pump = async (): Promise<void> => {
        if (pumping) return;
        pumping = true;
        await null;   // a caller asking for several in one go fills the line before the first is taken from it
        for (;;) {
            const other: PictureKind = last === "tile" ? "image" : "tile", kind = lines[other].length ? other : last;
            const next = lines[kind].shift();
            if (!next) break;
            last = kind;
            await next();
        }
        pumping = false;
    };

    return {
        /** Draw one picture after those ahead of it in its line; past `queueMax` waiting there, answer busy at once. */
        draw(req: ThumbDrawRequest): Promise<ThumbDrawn> {
            const line = lines[req.kind === "image" ? "image" : "tile"];
            if (line.length >= queueMax) return Promise.resolve({ refused: "busy" });
            return new Promise((resolve) => {
                line.push(async () => { resolve(await run(req)); });
                void pump();
            });
        },
        /** Whether a draw is in flight, for tests. */
        get busy() { return inFlight; },
        /** How many draws wait, for tests. */
        get waiting() { return lines.tile.length + lines.image.length; },
    };
}
