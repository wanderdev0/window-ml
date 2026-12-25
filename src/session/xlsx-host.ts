// xlsx-host.ts — the offscreen document's side of the workbook worker: one file at a time, each killed at its own deadline, so a workbook that never ends costs its own preview only (XLSX_PREVIEW.md, "Where each step runs").

import { createWorkerSlot, type SlotReply, type SlotWorker } from "../worker-slot";
import type { XlsxReply, XlsxRequest } from "./xlsx-wire";

/** How long the worker is kept after its last answer. */
const IDLE_MS = 30_000;

/** The workbook reader as the preview server uses it: a reply, or null when the worker crashed or ran out of time. */
export type XlsxParse = (req: XlsxRequest, ms: number) => Promise<XlsxReply | null>;

/**
 * A host over the workbook worker.
 * @param start makes a fresh worker (`() => new Worker(url)`)
 * @returns `parse`, which never rejects; `ms` counts the wait for the files ahead of it too
 */
export function createXlsxHost(start: () => SlotWorker): { parse: XlsxParse } {
    const slot = createWorkerSlot(start, IDLE_MS, (why) => ({ error: why }));
    let chain: Promise<unknown> = Promise.resolve();   // state: plumbing, files read in order
    return {
        parse(req, ms) {
            return new Promise((resolve) => {
                let over = false, running = false;
                const timer = setTimeout(() => { over = true; if (running) slot.stop("the workbook took too long"); resolve(null); }, Math.max(0, ms));
                chain = chain.then(async () => {
                    if (over) return;
                    running = true;
                    const r: SlotReply = await slot.request({ ...req }, [req.bytes]);
                    running = false;
                    clearTimeout(timer);
                    resolve(over || typeof r.error === "string" ? null : r as unknown as XlsxReply);
                });
            });
        },
    };
}
