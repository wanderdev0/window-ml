// page-tool-route.ts — `ml.dynamicTools["@page"]` in the worker: a call to a tool the run's page offered, and the listing of those tools (docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under "@page"").

// A call, in this order: the run's own names; detached code; where the tab is now; the arguments' card; the person's
// policies; the ask; where the tab is, again; the send of exactly what the card showed; the answer, cut and scrubbed.
// The page is reached only through the content script that holds the offer the run was given (`offerId`), and only its
// answer's text comes back. A refusal is an error whose message is one of PAGE_REFUSAL's sentences and nothing else.

import { WireError } from "./ml-wire-serve";
import type { DynamicCallCtx } from "./sw-ml-dynamic";
import type { PageTools } from "./page-tools-read";
import { PAGE_BUNDLE, PAGE_LISTING_BYTES, PAGE_REFUSAL, pageAnswerCut, pageHelpCut, pageListedName, pageListingHeader, pagePromptLine, pageToolLabel, pageToolNotShown, pageToolsNotListed, shownUnprinted, type PageToolsDropCause } from "./page-tool-text";
import { pageAskFacts, PAGE_ASK_KIND } from "./page-ask";
import { pageToolDescriptor } from "./page-descriptor";
import { pageToolFacts, pageToolPolicy } from "./sw-policies";
import { dropPageTools, pageToolsDropOf, pageToolsOf } from "./sw-runs";
import { raiseAsk, noteAskOutcome } from "./sw-asks";
import type { StopCheck } from "./sw-call-dispatch";
import { callTaskEnded } from "./sw-tasks";
import { recordRunLog } from "./sw-run-log";
import { runCovered } from "./run-covered";
import { privacyRefusal } from "./sw-privacy";
import { pageApproved } from "./sw-isolated-exec";
import { topFrame } from "./top-frame";
import { sessionFakeForms } from "./sw-fake-key";
import { cutSnapshot, forModel, forPerson } from "./sw-scrub";
import { FORMS_UNREADABLE } from "./worker-readonly-ml";
import { hasRemoteTool } from "./sw-local-tools";
import { UI_OUT_CAP } from "../contract";
import type { ServerOutcome } from "../tools/server-ask";

/** What an offered call sends the tab: the run, the tool, the arguments the card showed, and the offer's id for the content script alone. */
export interface OfferedCall { runId: string; name: string; args: unknown; offered: true; offerId: string }

/** What the turn hosting a run gives its page-tool calls. */
export interface PageToolHost {
    /** The run's tab now. */
    tabId: () => number;
    /** Send an offered call the way every delegated call is sent, pinned to one document, unless `stopped` (the calling turn's) says so in the send's own step. Rejects when it could not be delivered. */
    send: (call: OfferedCall, documentId: string, stopped: StopCheck) => Promise<unknown>;
    /** Store a drop of the run's page tools at once, on the snapshot a restarted worker would resume from. */
    storeDrop: () => void;
}
const hosts = new Map<string, PageToolHost>();   // state: plumbing — the turn each run's page-tool calls go through; an evicted worker has none, so a call then is refused

/**
 * Let a run's code call its page's tools while a turn hosts it.
 * @param runId the run
 * @param host the turn
 * @returns undoes it
 */
export function hostPageTools(runId: string, host: PageToolHost): () => void {
    hosts.set(runId, host);
    return () => { if (hosts.get(runId) === host) hosts.delete(runId); };
}

/**
 * A run's system prompt for one turn: the assembled one, then the line naming the tools its page offered. Composed at
 * each turn from what the run holds, never stored in the prompt: a run that lost the tools starts its next turn without it.
 * @param p the run
 * @returns the prompt
 */
export function promptWithPageTools(p: { systemPrompt: string; tools: readonly { name: string }[]; pageTools?: PageTools }): string {
    const calls = p.tools.some((t) => t.name === "exec" || t.name === "python_exec");
    return p.pageTools && calls ? `${p.systemPrompt}\n\n${pagePromptLine(p.pageTools.origin, p.pageTools.tools.map((t) => String(t.name)))}` : p.systemPrompt;
}

/** A refusal: an error whose whole message is one sentence the model reads. */
const refused = (sentence: string): WireError => new WireError("Denied", sentence);

/** The sentence for a run whose page tools were dropped. */
const droppedText = (name: string | undefined, d: { cause: PageToolsDropCause; origin: string }): string =>
    d.cause === "origin" ? PAGE_REFUSAL.originChanged(name, d.origin) : d.cause === "approval" ? PAGE_REFUSAL.deApproved(name, d.origin) : PAGE_REFUSAL.offerChanged(name);

/** Drop a run's page tools for good, and give the refusal that says why. */
function drop(runId: string, name: string, origin: string, cause: PageToolsDropCause): WireError {
    dropPageTools(runId, cause);
    hosts.get(runId)?.storeDrop();
    recordRunLog(runId, { subsystem: "page-tools", kind: "dropped", reason: cause, detail: { origin } });
    return refused(droppedText(name, { cause, origin }));
}

/** The run's page tools, or the refusal for a run that has none (never given any, or dropped). */
function heldBy(runId: string, name?: string): PageTools {
    const held = pageToolsOf(runId);
    if (held) return held;
    const gone = pageToolsDropOf(runId);
    throw refused(gone ? droppedText(name, gone) : `ml.dynamicTools: ${pageToolLabel(name)} is not one of this run's tools`);
}

/**
 * Whether the tab still shows what the run was offered tools by, read from the browser now: refuses while the tab is
 * covered (the run keeps its tools), and drops them when the document's origin or its approval has changed.
 * @returns the top document to send to
 */
async function samePlace(runId: string, host: PageToolHost, name: string, origin: string): Promise<string> {
    const tabId = host.tabId();
    const frame = await topFrame(tabId);
    if (await runCovered(runId, tabId, [frame?.url])) throw refused(privacyRefusal("delegate", { tabId, runId }));
    // Another call of this run may have dropped them while this one waited.
    heldBy(runId, name);
    let now: string | undefined;
    try { now = frame?.url ? new URL(frame.url).origin : undefined; } catch { /* no origin */ }
    // No document to read is no document that still holds the offer.
    if (!frame?.documentId || !frame.url || now === undefined) throw drop(runId, name, origin, "offer");
    if (now !== origin) throw drop(runId, name, origin, "origin");
    if (!(await pageApproved(frame.url))) throw drop(runId, name, origin, "approval");
    return frame.documentId;
}

/**
 * A page's text as the model may read it: cut to the top-level result's cap, then without a config secret or a registered
 * value, however the page spelled it. The cut comes first and splits no value; the count of what was kept is taken after
 * the masking, which can change its length, so it is the length of the text the code can measure.
 * @param raw the text
 * @param onCut told the page's whole length and the length of the masked start the code gets, when it was cut
 */
async function pageText(raw: string, onCut?: (total: number, first: number) => void): Promise<string> {
    if (raw.length <= UI_OUT_CAP) return (await forModel(raw, true)).text;
    const cut = await cutSnapshot(true);
    const masked = await forModel(raw.slice(0, cut ? cut(raw, UI_OUT_CAP, "head") : UI_OUT_CAP), true);
    const kept = masked.text;
    // The secrets could not be read: the text is that failure's sentence and nothing of the page's, so there is no count.
    if (masked.failed) return kept;
    onCut?.(raw.length, kept.length);
    return `${kept}${pageAnswerCut(raw.length, kept.length)}`;
}

/**
 * One `ml.dynamicTools["@page"].<name>(args)` from code.
 * @param ctx the caller, as the worker knows it
 * @param name the tool's name, as the code wrote it
 * @param args its arguments, as the code holds them
 * @returns the tool's answer text
 * @throws WireError with the refusal's sentence, or the tool's own failure
 */
export async function pageToolCall(ctx: DynamicCallCtx, name: string, args: Record<string, unknown>): Promise<string> {
    const { runId } = ctx;
    const held = heldBy(runId, name);
    const tool = held.tools.find((t) => Object.hasOwn(t, "name") && t.name === name);
    if (!tool) throw refused(`ml.dynamicTools: ${pageToolLabel(name)} is not one of this run's tools`);
    // Before anything reads the tab or judges the call: detached code has no step the person is looking at.
    const host = hosts.get(runId);
    if (ctx.task || !ctx.step || !host) throw refused(PAGE_REFUSAL.detached(name));
    if (!held.offerId) throw drop(runId, name, held.origin, "offer");
    const { seq } = ctx.step;

    await samePlace(runId, host, name, held.origin);
    const forms = await sessionFakeForms(runId).catch(() => null);
    if (!forms) throw new WireError("Failed", `ml.dynamicTools: ${pageToolLabel(name)}: ${FORMS_UNREADABLE}`);
    const opts = { isServerTool: (n: string) => hasRemoteTool(runId, n) };
    const facts = await pageAskFacts(held, name, args, forms, {}, opts);
    if (!facts) throw refused(PAGE_REFUSAL.unshowable(name));
    if (ctx.lateTask?.() !== undefined) throw refused(PAGE_REFUSAL.detached(name));
    const verdict = pageToolPolicy(runId, pageToolFacts(held.origin, name, await pageToolDescriptor(tool), args));
    if (verdict.decision === "deny") throw refused(verdict.text);
    let askId: string | undefined;
    if (verdict.decision === "ask") {
        const why = verdict.askWhy;
        const o = await raiseAsk(runId, seq, {
            kind: PAGE_ASK_KIND, facts: { ...facts, ...(why ? { why: { ...why } } : {}) } as unknown as Record<string, unknown>, ...(why ? { why: { ...why } } : {}),
            ...(ctx.deadline ? { deadline: ctx.deadline } : {}), ...(ctx.site ? { site: ctx.site } : {}),
        });
        if (!o.allowed) throw refused(`ml.dynamicTools: ${pageToolLabel(name)} was ${o.state === "denied" ? "declined" : `not approved (${o.note ?? o.state})`}`);
        askId = o.askId;
    }

    const t0 = Date.now();
    /** Record the call's end: the run log's line, then the outcome its ask keeps. */
    const ended = async (outcome: { chars: number } | { error: string }): Promise<void> => {
        const ms = Date.now() - t0;
        const failed = "error" in outcome;
        recordRunLog(runId, { subsystem: "wire", kind: "page-tool", reason: "a cell's ml.dynamicTools", ms, detail: { fn: pageListedName(forPerson(name)), seq, ...(failed ? { failed: true } : {}) } });
        const span: ServerOutcome = { server: { ms, ...(failed ? { error: outcome.error.slice(0, 500) } : { chars: outcome.chars }) } };
        if (askId) await noteAskOutcome(runId, seq, askId, span as unknown as Record<string, unknown>);
    };
    let answer: { result?: unknown; offerStale?: unknown } | undefined;
    let undelivered: string | undefined;
    try {
        // The person may have taken minutes: where the tab is, once more, and the document that check read is the one sent to.
        const documentId = await samePlace(runId, host, name, held.origin);
        if (callTaskEnded(runId, ctx)) throw refused(PAGE_REFUSAL.detached(name));
        try { answer = await host.send({ runId, name, args: facts.args, offered: true, offerId: held.offerId }, documentId, ctx.stopped) as typeof answer; }
        catch (e) { undelivered = (e as Error)?.message || String(e); }
        if (undelivered !== undefined || !answer || answer.offerStale === true) {
            // The document moved under the send: say what became of the place first, then that its offer is gone.
            const at = await samePlace(runId, host, name, held.origin);
            if (undelivered === undefined || at !== documentId) throw drop(runId, name, held.origin, "offer");
        } else {
            await coveredSince(runId, host);
            await dropIfMoved(runId, host, name, held.origin, documentId);
        }
    } catch (e) {
        await ended({ error: (e as Error)?.message || String(e) });
        throw e;
    }
    // Only the text: nothing else a page's answer carries is read.
    const raw = undelivered !== undefined ? `Error: ${undelivered}` : typeof answer?.result === "string" ? answer.result : "";
    const threw = raw.startsWith("Error: ");
    const onCut = (total: number, first: number): void => ctx.cuts?.note(name, total, first, threw);
    if (threw) {
        const why = await pageText(raw.slice(7), onCut);
        await ended({ error: why });
        throw new WireError("Failed", `ml.dynamicTools: ${pageToolLabel(name)}: ${why}`);
    }
    const text = await pageText(raw, onCut);
    await ended({ chars: text.length });
    ctx.charge(text.length);
    return text;
}

/**
 * Drop the run's page tools when the tab holds another document than the one that just answered, so the next call is
 * refused with nothing asked. The answer itself stands: it is the offering document's own.
 */
async function dropIfMoved(runId: string, host: PageToolHost, name: string, origin: string, documentId: string): Promise<void> {
    const frame = await topFrame(host.tabId());
    if (frame?.documentId === documentId || !pageToolsOf(runId)) return;
    let now: string | undefined;
    try { now = frame?.url ? new URL(frame.url).origin : undefined; } catch { /* no origin */ }
    drop(runId, name, origin, now !== undefined && now !== origin ? "origin" : "offer");
}

/** Refuse an answer that arrived from a tab the person has covered since the send. */
async function coveredSince(runId: string, host: PageToolHost): Promise<void> {
    const tabId = host.tabId();
    if (await runCovered(runId, tabId)) throw refused(privacyRefusal("delegate", { tabId, runId }));
}

const bytesOf = (s: string): number => new TextEncoder().encode(s).length;

/** The start of a text that fits in `max` UTF-8 bytes, ending between two characters. */
function headBytes(s: string, max: number): string {
    let used = 0, out = "";
    for (const c of s) { const n = bytesOf(c); if (used + n > max) break; used += n; out += c; }
    return out;
}

/** One tool as the listing prints it: its name, then what the page wrote about it, as JSON on one line. */
async function entryOf(tool: Record<string, unknown>): Promise<string> {
    const about = Object.fromEntries((["description", "summary", "parameters"] as const).filter((k) => tool[k] !== undefined).map((k) => [k, tool[k]]));
    return (await forModel(`${pageListedName(String(tool.name))} ${shownUnprinted(JSON.stringify(about))}`, true)).text;
}

/**
 * `ml.dynamicTools("@page")`: the run's page tools as data, from what the run holds. Nothing is asked, judged or sent.
 * @param ctx the caller
 * @param name one tool, for its help alone; every tool when absent
 * @returns the text, under the label line in both forms
 * @throws WireError with the sentence of a run that has none, or no tool of that name
 */
export async function pageToolListing(ctx: DynamicCallCtx, name?: string): Promise<string> {
    const held = heldBy(ctx.runId, name);
    const label = pageListingHeader(held.origin);
    let text: string;
    if (name !== undefined) {
        const tool = held.tools.find((t) => Object.hasOwn(t, "name") && t.name === name);
        if (!tool) throw refused(`ml.dynamicTools: ${pageToolLabel(name)} is not one of this run's tools`);
        const entry = await entryOf(tool);
        const head = headBytes(entry, PAGE_LISTING_BYTES - bytesOf(label) - 1);
        text = `${label}\n${head}${head.length === entry.length ? "" : pageHelpCut(bytesOf(entry) - bytesOf(head))}`;
    } else {
        const lines = [label];
        let used = bytesOf(lines[0]), counted = 0;
        for (const tool of held.tools) {
            const entry = await entryOf(tool);
            const size = bytesOf(entry);
            const short = pageToolNotShown((await forModel(pageListedName(String(tool.name)), true)).text, size);
            const line = [entry, short].find((l) => used + 1 + bytesOf(l) <= PAGE_LISTING_BYTES);
            if (line === undefined) { counted++; continue; }
            lines.push(line);
            used += 1 + bytesOf(line);
        }
        if (counted) lines.push(pageToolsNotListed(counted));
        text = lines.join("\n");
    }
    recordRunLog(ctx.runId, { subsystem: "wire", kind: "page-tool", reason: "a cell's listing", detail: { bundle: PAGE_BUNDLE, chars: text.length, ...(ctx.step ? { seq: ctx.step.seq } : {}) } });
    ctx.charge(text.length);
    return text;
}
