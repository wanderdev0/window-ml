// worker-page-read.ts — what a worker tool asks a run's page about the page's own content: a page table for python_exec, the live document for a fetch_url session render.

// Before site-access part 5 a worker-built run's python_exec over a page table, and its fetch_url session render of the
// page it is on, ran IN the page, and the page then sent `PYTHON_EXEC`/`FETCH_SHEET`/`FETCH_LLM` for them, which only
// the run-tab allowance (`RUN_TAB_TYPES`) let an unapproved page send. They now run in the worker (worker-tools.ts), and
// the page is asked only for what is its own: the table's cells, or its document's HTML, as plain data
// (`RUN_TOOL_IN_PAGE { runId, pageRead }`, answered by run-delegation.ts). Nothing of the call (the code, the question,
// the run's other tables) is sent. Each answer is pinned to the document the tab held when it was asked, bounded in
// time and size, and rebuilt field by field before a tool reads it: the page may misreport only its own content.

import type { PageReadRequest, PageToolEnvelope } from "../contract/contract-messages";
import { delegateSend } from "./delegate-send";
import { PageUnreachable } from "./page-reachable";
import { topDocument } from "./worker-vision";
import { isCurrentPage } from "../dom/dom";
import { refuseIfRunCovered } from "./run-covered";
import { topFrame } from "./top-frame";
import { isNoTab } from "./no-tab";
import { maskThenCut } from "./sw-secret-registry";
import { refuseIfStopped, type StopCheck } from "./sw-call-dispatch";
import { jsonBytes, PAGE_TABLE_CAPS, PAGE_TABLE_WIRE_MAX } from "../table/page-table-caps";

/** How long the page has to answer. A table's own walk stops itself sooner (`PAGE_WALK_MS`). */
export const PAGE_READ_MS = 15_000;
/** The caps a page table is held to: a larger pageRead answer is refused whole, by the page's own reader first and here
 *  whatever the page says. A page's answer to a delegated call is held to the SAME caps, cut to fit rather than refused
 *  (page-answer-caps.ts): one constant, so the two cannot drift. */
export { PAGE_TABLE_CAPS };
/** The longest document a session render reads (characters of HTML): {@link PAGE_TABLE_CAPS}' `html`. */
export const PAGE_HTML_MAX = PAGE_TABLE_CAPS.html;

/** The sentence for an answer that was malformed or too large. */
export const PAGE_READ_REFUSED = "the page's answer was malformed or too large, so it was not used.";
/** The sentence for a page that did not answer in time. */
export const PAGE_READ_SLOW = "the page did not answer in time, so nothing from it was used. Retry once the page settles.";
/** The sentence for a page that did not hand over a table in time. No retry advice: the same table takes as long again. */
export const PAGE_TABLE_SLOW = "the page took too long to hand over the whole table, so it was not read whole and nothing from it was used. Name a smaller table, or read the rows you need from the DOM.";
/** The sentence for an answer that says anything but "whole" about its table: a part is never read as the table. */
export const PAGE_TABLE_PART = "the page did not hand over the whole table, so it was not read whole and nothing from it was used. Name a smaller table, or read the rows you need from the DOM.";
/** The sentence for a page that changed while it was asked. */
export const PAGE_READ_MOVED = "the page changed while it was being read (it navigated, or was reloaded), so nothing from it was used. Run it again.";
/** The sentence for a session render whose tab is no longer on the URL the call names. */
export const PAGE_READ_ELSEWHERE = "the tab is not on that page any more, so it was not read as it. Fetch the URL the tab is on, or navigate back first.";
/** The sentence for a tab whose document the browser does not name. */
export const PAGE_READ_NO_DOCUMENT = "the browser does not say which page the tab holds now, so the page was not read. Run it again.";
/** The sentence for a run with no tab (no-tab.ts): there is no page to read, and running it again would not make one. */
export const PAGE_READ_NO_TAB = "this run has no tab, so there is no page to read. The person can bring this session to a tab.";

/** A page table's data, as `_hoistTable` reads a page table (ml-python.ts). */
export type PageTableData = { kind: "rows"; columns: string[]; rows: (string | number | boolean | null)[][] } | { kind: "html"; html: string };

/**
 * Ask the run's page one question about its content, pinned to the document the tab holds now.
 * @param runId the run
 * @param tabId its tab
 * @param req the question
 * @param ms the bound on the answer
 * @param stopped the check of the turn the question belongs to
 * @param expectUrl a URL the tab's top frame must be on, or undefined
 * @returns the page's answer, unchecked
 * @throws a sentence when privacy mode covers the run, before the question or once it is answered, or when the page cannot be asked, is too slow, or changed meanwhile
 */
async function ask(runId: string, tabId: number, req: PageReadRequest, ms: number, stopped: StopCheck, expectUrl?: string): Promise<NonNullable<PageToolEnvelope["pageRead"]>> {
    // Privacy mode (gate 1) before the URL check below, whose refusal would say whether a covered tab is on a URL.
    await refuseIfRunCovered("delegate", runId, tabId);
    const got = await askPage(runId, tabId, req, ms, stopped, expectUrl).then((ok) => ({ ok }), (failed: unknown) => ({ failed }));
    // And on what came back, a failure too: its sentence would say what a tab covered meanwhile did.
    await refuseIfRunCovered("delegate", runId, tabId);
    if ("failed" in got) throw got.failed;
    return got.ok;
}

/** The question of {@link ask}, between its two privacy checks. */
async function askPage(runId: string, tabId: number, req: PageReadRequest, ms: number, stopped: StopCheck, expectUrl?: string): Promise<NonNullable<PageToolEnvelope["pageRead"]>> {
    if (isNoTab(tabId)) throw new Error(PAGE_READ_NO_TAB);
    const frame = await topFrame(tabId) as { documentId?: unknown; url?: unknown } | null;
    const documentId = typeof frame?.documentId === "string" ? frame.documentId : null;
    if (!documentId) throw new Error(PAGE_READ_NO_DOCUMENT);
    // The document is the browser's, and so is its URL: a page answering for a URL is answering only while the tab is on
    // it. The worker's own record of the tab's URL can be stale (an eviction loses it, and the run's start URL stands in).
    if (expectUrl !== undefined && !(typeof frame?.url === "string" && isCurrentPage(expectUrl, frame.url))) throw new Error(PAGE_READ_ELSEWHERE);
    const SLOW = Symbol("slow");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sent = delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: { runId, pageRead: req } }, documentId, undefined, stopped);
    sent.catch(() => { /* a late failure after the timeout is already refused */ });
    let env: unknown;
    try { env = await Promise.race([sent, new Promise<typeof SLOW>((r) => { timer = setTimeout(() => r(SLOW), ms); })]); }
    catch (e) {
        // A crashed renderer is said as itself: read as "refused" or "moved", the model was told the page declined or
        // navigated, and kept calling a tab whose tools cannot run until it is reloaded.
        if (e instanceof PageUnreachable && e.state === "crashed") throw e;
        refuseIfStopped(stopped);
        throw new Error((await topDocument(tabId).catch(() => null)) === documentId ? PAGE_READ_REFUSED : PAGE_READ_MOVED);
    }
    finally { clearTimeout(timer); }
    if (env === SLOW) throw new Error(req.kind === "table" ? PAGE_TABLE_SLOW : PAGE_READ_SLOW);
    if ((await topDocument(tabId).catch(() => null)) !== documentId) throw new Error(PAGE_READ_MOVED);
    const r = (env as { pageRead?: unknown } | null)?.pageRead;
    if (!r || typeof r !== "object") throw new Error(PAGE_READ_REFUSED);
    return r as NonNullable<PageToolEnvelope["pageRead"]>;
}

/** The page's error sentence, bounded and on one line, as the tool's own words about the page: its registered values
 *  masked before the fold and the cut (`maskThenCut`). */
const pageError = (e: unknown): string | null => (typeof e === "string" ? maskThenCut(e, (s) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " "), 300) : null);

/**
 * Whether a page's answer says its table is a part. Our own reader never sends the key: it hands over a whole table or
 * refuses, so any value but `false` is the page's own doing and refuses the answer.
 * @param got the page's `pageRead.table`
 * @returns true when `truncated` is there and is not `false`
 */
export function saysPart(got: unknown): boolean {
    return !!got && typeof got === "object" && "truncated" in got && got.truncated !== false;
}

/**
 * Rebuild a page's table field by field: the shape `_resolveTable` returns, within {@link PAGE_TABLE_CAPS} and
 * `PAGE_TABLE_WIRE_MAX`, or null. The bytes are counted as the page's own reader counts them or lower, so a table it
 * accepted is never refused here.
 * @param got the page's `pageRead.table`
 * @returns the table's label and data, or null for anything else
 */
export function checkPageTable(got: unknown): { label: string; data: PageTableData } | null {
    if (saysPart(got)) return null;
    if (!got || typeof got !== "object") return null;
    const g = got as { label?: unknown; data?: unknown };
    const label = typeof g.label === "string" ? g.label.slice(0, 1000) : null;
    const d = g.data as { kind?: unknown; columns?: unknown; rows?: unknown; html?: unknown } | null;
    if (label === null || !d || typeof d !== "object") return null;
    if (d.kind === "html") return typeof d.html === "string" && d.html.length <= PAGE_TABLE_CAPS.html && jsonBytes(d.html) <= PAGE_TABLE_WIRE_MAX ? { label, data: { kind: "html", html: d.html } } : null;
    if (d.kind !== "rows" || !Array.isArray(d.columns) || !Array.isArray(d.rows) || d.columns.length > PAGE_TABLE_CAPS.columns || d.rows.length > PAGE_TABLE_CAPS.rows) return null;
    if (!d.columns.every((c) => typeof c === "string" && c.length <= PAGE_TABLE_CAPS.cell)) return null;
    const cell = (v: unknown): boolean => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= PAGE_TABLE_CAPS.cell);
    const size = (v: unknown): number => (typeof v === "string" ? jsonBytes(v) + 3 : String(v).length + 1);
    let cells = 0, bytes = 0, chars = 0;
    // The text and the bytes so far, as the page's reader counts them (`TableMeter.text`).
    const over = (v: unknown): boolean => (typeof v === "string" && (chars += v.length) > PAGE_TABLE_CAPS.html) || (bytes += size(v)) > PAGE_TABLE_WIRE_MAX;
    if (d.columns.some(over)) return null;
    const rows: (string | number | boolean | null)[][] = [];
    for (const row of d.rows) {
        if (!Array.isArray(row) || row.length > PAGE_TABLE_CAPS.columns) return null;
        cells += row.length;
        if (cells > PAGE_TABLE_CAPS.cells || !row.every(cell)) return null;
        if (row.some(over)) return null;
        rows.push(row as (string | number | boolean | null)[]);   // plain data, parsed from the message: a copy would hold the table twice
    }
    return { label, data: { kind: "rows", columns: (d.columns as string[]).slice(), rows } };
}

/**
 * A page table for a python_exec the worker runs, read by the run's page from its DOM and checked here.
 * @param runId the run
 * @param tabId its tab
 * @param src a CSS selector, or `"current"` (the page's one table)
 * @param raw keep every cell a string
 * @param stopped the check of the turn the call belongs to
 * @param ms the bound on the page's answer
 * @returns the table's label and data
 * @throws the page's own sentence (no match, an empty table), or this module's (slow, moved, malformed)
 */
export async function workerPageTable(runId: string, tabId: number, src: string, raw: boolean, stopped: StopCheck, ms = PAGE_READ_MS): Promise<{ label: string; data: PageTableData }> {
    const r = await ask(runId, tabId, { kind: "table", src, raw }, ms, stopped);
    const err = pageError(r.error);
    if (err !== null) throw new Error(err);
    if (saysPart(r.table)) throw new Error(`ml.table: ${PAGE_TABLE_PART}`);
    const t = checkPageTable(r.table);
    if (!t) throw new Error(`pythonExec tables — ${PAGE_READ_REFUSED}`);
    // The worker names the source, as the page's own loader would (ml-python.ts `pageTable`): the page's label is not read.
    return { label: src === "current" ? "current page table" : src, data: t.data };
}

/**
 * The HTML of the document the run's page holds now, for a `fetch_url` session render of that page, checked here.
 * @param runId the run
 * @param tabId its tab
 * @param url the URL the call reads as this page: the tab must be on it
 * @param stopped the check of the turn the call belongs to
 * @param ms the bound on the page's answer
 * @returns the document's HTML (its doctype first)
 * @throws a sentence when the page could not be read
 */
export async function workerPageDocument(runId: string, tabId: number, url: string, stopped: StopCheck, ms = PAGE_READ_MS): Promise<string> {
    const r = await ask(runId, tabId, { kind: "document" }, ms, stopped, url);
    const err = pageError(r.error);
    if (err !== null) throw new Error(err);
    if (typeof r.html !== "string" || r.html.length > PAGE_HTML_MAX) throw new Error(PAGE_READ_REFUSED);
    return r.html;
}
