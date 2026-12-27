// image-workers.ts — the offscreen document's two image workers, built in one place so a unit row can load the real wiring: screenshot compaction and thumbnails, each its own worker slot, so a thumbnail's timeout kill fails only thumbnails and a compaction's crash answers only compactions, in its own `{ url: null, error }` shape.

import { createThumbHost } from "./session/thumb-host";
import { createWorkerSlot, type SlotReply, type SlotWorker } from "./worker-slot";

/** How long an image worker is kept after its last answer: libwebp's memory is worth nothing between batches. */
export const IMAGE_WORKER_IDLE_MS = 60_000;

/**
 * The compaction slot and the thumbnail host, each over its own worker from `start`.
 * @param start makes a fresh image worker (`() => new Worker(url)`); called once per slot start, never shared
 * @param opts the thumbnail host's cap and queue, for a test; the shipped bounds when absent
 */
export function createImageWorkers(start: () => SlotWorker, opts: { thumbTimeoutMs?: number; thumbQueueMax?: number } = {}) {
    // A crash answers each pending compaction `{ url: null, error }`, and the compaction keeps its PNG.
    const compact = createWorkerSlot(start, IMAGE_WORKER_IDLE_MS, (why) => ({ url: null, error: why }));
    const thumbWorker = createWorkerSlot(start, IMAGE_WORKER_IDLE_MS, (why) => ({ error: why }));
    const thumbHost = createThumbHost({
        send: (req, transfer) => thumbWorker.request({ ...req }, transfer),
        kill: () => thumbWorker.stop("a thumbnail took too long"),
        timeoutMs: opts.thumbTimeoutMs,
        queueMax: opts.thumbQueueMax,
    });
    return {
        /** One compaction of a PNG data URL: the worker's `{ url }`, or `{ url: null, error }`. */
        compact: (req: { url: string }): Promise<SlotReply> => compact.request(req),
        /** One thumbnail draw, under the host's cap and the tiles' own line. */
        draw: (req: Parameters<typeof thumbHost.draw>[0]) => thumbHost.draw({ ...req, kind: "tile" }),
        /** One draw at the file viewer's size, in the same worker under the same cap, in a line of its own. */
        drawImage: (req: Parameters<typeof thumbHost.draw>[0]) => thumbHost.draw({ ...req, kind: "image" }),
    };
}
