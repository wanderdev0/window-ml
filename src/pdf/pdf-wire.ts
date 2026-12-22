// pdf-wire.ts — the messages between the offscreen document, its PDF worker and the service worker.
//
// The service worker reaches the offscreen document with `chrome.runtime.sendMessage`, which carries JSON: bytes cross
// as base64 there, and as a transferred ArrayBuffer between the offscreen document and its worker.
import type { PdfDoc, PdfRender, Refusal } from "./pdf-read";

/** What the service worker sends the offscreen document (`PDF_READ`, `PDF_RENDER`); `b64` is the PDF's bytes. */
export type PdfMessage =
    | { type: "PDF_READ"; b64: string; pageCap?: number; pageTextCap?: number; budgetMs?: number }
    | { type: "PDF_RENDER"; b64: string; n: number; scale: number };

/** What the offscreen document answers a `PDF_READ` with. */
export type PdfReadReply = { ok: true; doc: PdfDoc } | Refusal;
/** What it answers a `PDF_RENDER` with: the PNG as base64, or a refusal. */
export type PdfRenderReply = ({ ok: true; pngB64: string } & Omit<PdfRender, "ok" | "png">) | Refusal;

/** What the offscreen document posts its worker: one request, the PDF's bytes transferred beside it. */
export type PdfWorkerRequest =
    | { id: number; op: "read"; bytes: ArrayBuffer; pageCap?: number; pageTextCap?: number; budgetMs?: number }
    | { id: number; op: "render"; bytes: ArrayBuffer; n: number; scale: number };
/** A worker request before the host numbers it. */
export type PdfCall = PdfWorkerRequest extends infer R ? (R extends unknown ? Omit<R, "id"> : never) : never;
/** What the worker posts back (a render's PNG bytes transferred). */
export type PdfWorkerReply = { id: number; result: { ok: true; doc: PdfDoc } | PdfRender | Refusal };
