// sw-ml-fetch.ts — `ml.fetch` over the wire: the member a cell's `r = ml.fetch(url)` calls (docs/spec/ML_TABLE.md, "The member").

// One core, `fetchCall(ctx, args)`, judged and performed by the worker; the wire member is its first transport. The
// context is built by the worker from the handle it opened (run, realm, step), never from the request.
//
// The rule (PF-1, as Shane ruled it on 2026-12-14):
// - Only a client bound to a run the worker built has the member. A page-started cell has none.
// - A read-only client (a dialect cell) reads the run's fetch cache and never egresses: a miss is `Asks`.
// - An approved client fetches a URL that is covered (`cellFetchCovered`: exactly that URL approved in this run, or the
//   person's own allow policy). An origin grant does not cover it, and the page the run is on is never free. Anything
//   else is a nested ask on the step that started the code, once per URL; a policy that refuses it refuses with no ask.
// - Every redirect hop is judged by that rule alone, with no same-site pass; an uncovered hop is refused, naming its
//   target, and is never asked mid-chain. The answer is cached under the URL asked, never the landing URL.
// - No Markdown twin is requested (declared or derived): `markdown` is the asked URL's own body, negotiated or converted.
// - Only a plain fetch: credentials, rendered and fresh are absent here, each needing its own consent path.

import { WireError, type CallTask, type WireClient, type WireMember } from "./ml-wire-serve";
import { isWorkerRun } from "./sw-runs";
import { raiseAsk, unapprovedWords } from "./sw-asks";
import { judgeCall, fetchFacts, saidLabel } from "./sw-policies";
import { cellFetchCovered, grantRunFetch, settleCellFetch, workerFetchCached } from "./worker-tools";
import { fetchUrlFor } from "./sw-fetch-url";
import { fetchKey } from "../fetch-canon";
import { recordRunLog } from "./sw-run-log";
import type { FetchResult, WireRealm } from "../contract";
import { callTaskEnded, taskEndedRefusal } from "./sw-tasks";
import { clientTurnStopped } from "./sw-call-dispatch";

/** The longest URL `ml.fetch` takes from a cell. */
export const CELL_FETCH_URL_MAX = 4096;

/** What a fetch from code runs as: all of it the worker's own facts about the caller. */
export interface FetchCallCtx {
    /** The run the caller is bound to. */
    runId: string;
    /** `readonly`: the run's fetch cache only. `full`: a fetch, covered or asked. */
    realm: WireRealm;
    /** The running step that started the code: where an ask is shown. Absent: no ask can be raised. */
    step?: { seq: number };
    /** When the code is killed, so an ask ends before it. */
    deadline?: { at: number; limitMs: number };
    /** Where in the cell's code the call was made, for the ask it raises (`AskSite`): display only. */
    site?: import("../ask-site").SiteOfCall;
    /** The detached task the call is from, when its code's client is marked: its ask is that task's. */
    task?: import("./ml-wire-serve").CallTask;
    /** The task its code is now (sw-asks.ts `AskRequest.lateTask`): the code may detach while the call is judged. */
    lateTask?: () => string | undefined;
    /** Whether the code's turn is stopped and the code never detached, read right before the request. */
    stopped?: () => boolean;
    /** Charge the answer's size to the code's one budget. */
    charge(chars: number): void;
}

/** The fields of a fetch result that cross to the code. A parsed table does not: `ml.table(url)` reads it from the cache. */
export type FetchAnswer = Pick<FetchResult, "url" | "status" | "ok" | "type" | "contentType" | "text"> & Partial<Pick<FetchResult, "language" | "markdown" | "json" | "truncated" | "redirected" | "headers">>;

/**
 * The `fetch` member this client has, or undefined when it has none: only a client bound to a run the worker built.
 * @param client the wire client
 * @param charge its budget's meter
 * @param task the detached task the call is from, when the client is marked
 */
export function fetchMemberFor(client: WireClient, charge: (chars: number) => void, task?: CallTask): WireMember | undefined {
    const run = client.run;
    if (!run || !isWorkerRun(run)) return undefined;
    const ctx = (): FetchCallCtx => ({ runId: run, realm: client.realm, ...(client.step ? { step: { seq: client.step.seq } } : {}), ...(client.deadline ? { deadline: client.deadline } : {}), ...(task ? { task } : {}), lateTask: () => client.task, stopped: () => clientTurnStopped(client), charge });
    return { run: (url: unknown, opts?: unknown) => fetchCall(ctx(), [url, opts]), at: (site, url: unknown, opts?: unknown) => fetchCall({ ...ctx(), site: { ...site, call: "ml.fetch" } }, [url, opts]) };
}

/**
 * The options a cell may pass: `format` alone. The modes that need their own consent are named, so the refusal says why.
 * @param opts what the call passed
 * @returns the format
 */
function formatOf(opts: unknown): "markdown" | "html" {
    if (opts === undefined || opts === null) return "markdown";
    if (typeof opts !== "object" || Array.isArray(opts)) throw new WireError("BadRequest", "ml.fetch's options are keywords: format=\"markdown\" or \"html\"");
    const o = opts as Record<string, unknown>;
    for (const k of ["credentials", "rendered", "fresh"]) {
        if (k in o) throw new WireError("Absent", `ml.fetch(${k}=…) is not available to code: a ${k === "fresh" ? "fresh" : k === "rendered" ? "rendered" : "credentialed"} fetch needs its own approval. Use the fetch_url tool for it.`);
    }
    for (const k of Object.keys(o)) if (k !== "format") throw new WireError("BadRequest", `ml.fetch takes no option ${JSON.stringify(k.slice(0, 64))}`);
    if (o.format === undefined || o.format === "markdown") return "markdown";
    if (o.format === "html") return "html";
    throw new WireError("BadRequest", "ml.fetch: format is \"markdown\" or \"html\"");
}

/**
 * The URL a cell names, checked: a string, at most {@link CELL_FETCH_URL_MAX} characters, absolute, http(s). A relative
 * URL is refused rather than resolved, since no page is free to code.
 * @param url what the call passed
 * @returns `url`, the URL as the browser will request it ({@link fetchKey}), which is judged, approved, cached and fetched;
 *   and `spelled`, the URL as written when that differs, which a deny or an ask written for that spelling still matches
 */
function urlOf(url: unknown): { url: string; spelled?: string } {
    if (typeof url !== "string") throw new WireError("BadRequest", "ml.fetch takes a URL string");
    if (url.length > CELL_FETCH_URL_MAX) throw new WireError("BadRequest", `ml.fetch: the URL is longer than ${CELL_FETCH_URL_MAX} characters`);
    let scheme: string;
    try { scheme = new URL(url).protocol; } catch { throw new WireError("BadRequest", `ml.fetch(${JSON.stringify(url.slice(0, 200))}): give the full URL, starting with https://`); }
    if (scheme !== "http:" && scheme !== "https:") throw new WireError("Denied", `ml.fetch supports only http(s) URLs (got "${scheme.slice(0, 32)}")`);
    const canon = fetchKey(url);
    return canon === url ? { url } : { url: canon, spelled: url };
}

/**
 * What crosses of a fetch result: its own fields, never a table, a value key or the negotiation trace.
 * @param d the result
 */
function answerOf(d: FetchResult): FetchAnswer {
    const a: FetchAnswer = { url: d.url, status: d.status, ok: d.ok, type: d.type, contentType: d.contentType, text: d.text };
    if (d.language !== undefined) a.language = d.language;
    if (d.markdown !== undefined) a.markdown = d.markdown;
    if (d.json !== undefined) a.json = d.json;
    if (d.truncated) a.truncated = true;
    if (d.redirected) a.redirected = true;
    if (d.headers) a.headers = { ...d.headers };
    return a;
}

/**
 * Charge an answer's size and hand it over.
 * @param ctx the caller
 * @param d the result
 */
function crossing(ctx: FetchCallCtx, d: FetchResult): FetchAnswer {
    const a = answerOf(d);
    ctx.charge(JSON.stringify(a).length);
    return a;
}

/**
 * One `ml.fetch(url, opts)` from code, for any transport: checked, judged and performed by the worker.
 * @param ctx the caller, as the worker knows it
 * @param args the call's arguments: `[url, opts]`
 * @returns the answer
 * @throws WireError with the call's code
 */
export async function fetchCall(ctx: FetchCallCtx, args: readonly unknown[]): Promise<FetchAnswer> {
    const { url, spelled } = urlOf(args[0]);
    const format = formatOf(args[1]);
    if (ctx.realm !== "full") {
        // Read-only: the run's fetch cache, never a request. Only the default format is cached.
        const hit = format === "markdown" ? workerFetchCached(ctx.runId, url) : undefined;
        if (!hit) throw new WireError("Asks", `ml.fetch(${JSON.stringify(url.slice(0, 200))}) is not among this run's fetches, and fetching it needs approval`);
        return crossing(ctx, hit);
    }
    /** Whether the code's task ended, or its turn was stopped. */
    const ended = (): boolean => callTaskEnded(ctx.runId, ctx) || ctx.stopped?.() === true;
    const refuseEnded = (): void => { if (ended()) throw new WireError("Denied", taskEndedRefusal(`ml.fetch(${JSON.stringify(url.slice(0, 200))})`)); };
    const j = judgeCall(ctx.runId, "fetch", fetchFacts(url, { spelled }));
    if (j.decision === "deny") throw new WireError("Denied", `ml.fetch(${JSON.stringify(url.slice(0, 200))}) is refused by a policy${j.by && j.by !== "builtin" ? ` (${saidLabel(j.by.label)})` : ""}`);
    // A URL the person allowed on this call's ask: covered for this one fetch even when an `ask` policy would ask again.
    let askedNow = false;
    if (!cellFetchCovered(ctx.runId, url, spelled)) {
        if (!ctx.step) throw new WireError("Denied", `ml.fetch(${JSON.stringify(url.slice(0, 200))}) needs the person's approval, and this code has no step to ask on`);
        const o = await raiseAsk(ctx.runId, ctx.step.seq, { kind: "fetch", consumer: "fetch", facts: fetchFacts(url, { spelled }), ...(ctx.deadline ? { deadline: ctx.deadline } : {}), ...(ctx.site ? { site: ctx.site } : {}), ...(ctx.task ? { task: ctx.task } : {}), ...(ctx.lateTask ? { lateTask: ctx.lateTask } : {}) });
        if (!o.allowed) throw new WireError("Denied", `ml.fetch(${JSON.stringify(url.slice(0, 200))}) was ${unapprovedWords(o)}`);
        refuseEnded();
        grantRunFetch(ctx.runId, url, false);
        askedNow = true;
    }
    // No tab and no page: none of the tab's grants, no same-origin pass and no relative URL apply. Every redirect hop is
    // judged by the same narrow rule alone (`hops`): no same-site pass. An uncovered target is refused, not asked: the
    // error names it, and the code asks for it by calling ml.fetch on it.
    const covered = (u: string, as?: string): boolean => (askedNow && u === url) || cellFetchCovered(ctx.runId, u, as ?? (u === url ? spelled : undefined));
    // Its task ended, or its turn was stopped, while the call was judged: no request is made.
    refuseEnded();
    const r = await fetchUrlFor({ url, format }, { untrusted: true, disclose: false, consented: covered, takeCred: () => false, hops: covered, onlyAsked: true });
    if (r.refusedHop) {
        const to = JSON.stringify(r.refusedHop.slice(0, 200));
        throw new WireError("Denied", `ml.fetch(${JSON.stringify(url.slice(0, 200))}) redirected to ${to}, which is not covered, so the redirect was not followed. Call ml.fetch(${to}) to ask for it.`);
    }
    if (r.error || !r.data) throw new WireError("Failed", r.error || `the fetch of "${url.slice(0, 200)}" returned nothing`);
    const data = await settleCellFetch(ctx.runId, r.data, url, format, ended);
    if (!data) throw new WireError("Absent", "ml.fetch is not available here: this run has no worker tools");
    recordRunLog(ctx.runId, { subsystem: "wire", kind: "fetch", reason: "a cell's ml.fetch", detail: { url: data.url, status: data.status, ...(askedNow ? { asked: true } : {}) } });
    return crossing(ctx, data);
}
