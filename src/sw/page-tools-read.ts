// page-tools-read.ts — what a page offers a run a person starts on it (`ml.offerTools`), read once at the run's assembly.
//
// docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under "@page"". The worker asks the tab's top document, the one the
// browser names, and only once that document's origin is approved and the tab is not covered; it checks the answer as the
// content script did and keeps the five fields a run is given. Any failure is an empty set. Never on a resume, a page's
// run, a run with no tab or a hand-over: `startMinted` is the one caller.

import { offerToolsError } from "./run-payload-check";
import { topFrame } from "./top-frame";
import { pageApproved } from "./sw-isolated-exec";
import { tabCovered, urlCovered } from "./sw-privacy";
import { recordRunLog } from "./sw-run-log";
import { forStored } from "./sw-scrub";
import type { DebugPageTools } from "../contract";

/** The tools a page offered a run, and the origin of the document that offered them. */
export interface PageTools {
    origin: string;
    tools: Record<string, unknown>[];
    /** The id the content script minted for the offer it accepted (slice D): a call reaches the page only while the content script's own offer still has it. Never sent to the main world, the model or an export. */
    offerId?: string;
}

/** The fields of an offered tool a run keeps; `requiresApproval` and anything else the page sent is dropped. */
const HELD = ["name", "description", "parameters", "summary", "capabilities"] as const;

/** Whether no run may read this tab's document now. */
const covered = async (tabId: number, url: string): Promise<boolean> => (await tabCovered(tabId)) || (await urlCovered(url));

/**
 * Read the tools the tab's top document offers, for a run the person is starting there.
 * @param runId the run being assembled, whose run log gets the record
 * @param tabId its tab
 * @returns the offer, or null when there is none to take
 */
export async function readPageTools(runId: string, tabId: number): Promise<PageTools | null> {
    // The document first, then the checks on ITS origin, then the read sent to that document only.
    const frame = await topFrame(tabId);
    if (!frame?.documentId || !frame.url) return null;
    let origin: string;
    try { origin = new URL(frame.url).origin; } catch { return null; }
    if (!(await pageApproved(frame.url)) || (await covered(tabId, frame.url))) return null;
    let answer: { tools?: unknown; offerId?: unknown } | undefined;
    try { answer = await chrome.tabs.sendMessage(tabId, { type: "PAGE_TOOLS_READ" }, { documentId: frame.documentId }); } catch { return null; }
    // Covered while the page answered: nothing is taken and nothing recorded.
    if (await covered(tabId, frame.url)) return null;
    const tools = answer?.tools;
    const why = offerToolsError(tools);
    if (why) { recordRunLog(runId, { subsystem: "page-tools", kind: "offer-dropped", reason: "bad-offer", detail: { check: why } }); return null; }
    // A JSON copy of the worker's own: the descriptor a policy pins a tool by (page-descriptor.ts) is given for plain data only.
    const list = JSON.parse(JSON.stringify(tools)) as Record<string, unknown>[];
    if (!list.length) return null;
    recordRunLog(runId, { subsystem: "page-tools", kind: "offered", detail: { count: list.length, origin } });
    return { origin, ...(typeof answer?.offerId === "string" ? { offerId: answer.offerId } : {}), tools: list.map((t) => Object.fromEntries(HELD.filter((k) => t[k] !== undefined).map((k) => [k, t[k]]))) };
}

/**
 * The offer as a session stores it and its start event carries it: through the stored scrub, so a registered value is its
 * marker. Named field by field: the offer's id is not among them.
 * @param offer what the run was given
 * @returns the origin and the tools
 */
export async function storedPageTools(offer: PageTools): Promise<DebugPageTools> {
    // Tool by tool, so a parameter schema gets the scrub's whole depth.
    return { origin: await forStored(offer.origin), tools: await Promise.all(offer.tools.map((t) => forStored(t))) as unknown as DebugPageTools["tools"] };
}
