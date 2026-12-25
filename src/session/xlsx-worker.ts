// xlsx-worker.ts — the dedicated worker that reads a workbook for the file preview: one request, its bytes and bounds in, one sheet's unmasked values out to the offscreen document that started it (xlsx-host.ts). It is given no session, path or registered value.

import { readWorkbook } from "./xlsx-read";
import type { XlsxRequest } from "./xlsx-wire";

const scope = globalThis as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage(m: unknown): void };

scope.onmessage = (e) => {
    const { id, bytes, sheet, over } = e.data as XlsxRequest & { id: number };
    void readWorkbook(new Uint8Array(bytes), sheet, over)
        .then((reply) => scope.postMessage({ ...reply, id }), () => scope.postMessage({ id, error: "the workbook reader failed" }));
};
