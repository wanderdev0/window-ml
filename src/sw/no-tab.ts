// no-tab.ts — the one tab id a run with NO tab is filed under (docs/spec/TABLESS_RUN.md, "How it would work"), and the
// predicate every tab-keyed helper asks before it pins, buffers, sends or attaches anything.

import { builtinTool } from "../tools/tool-registry";
import { nsResetLine } from "../python/ns-reset";
import type { ScriptNames } from "./js-names";

/**
 * The tab id of a run that has no tab: the browser's own `chrome.tabs.TAB_ID_NONE`, which no tab ever has. A number, so
 * `bgRuns`, its snapshot and the turn's tab cell keep their type; a sentinel host rather than `tabId: number | null`,
 * which would put a guard on every send. Spelled as the value, so a module that loads with no `chrome` still has it.
 */
export const NO_TAB = -1;

/**
 * Whether a tab id is the no-tab sentinel. Every helper filed by tab asks this first: a pin, a replay ring, a debugger,
 * an arrival watcher or a page send for {@link NO_TAB} has no tab to act on.
 * @param tabId the tab id a run is filed under
 * @returns true for the sentinel
 */
export const isNoTab = (tabId: number | undefined): boolean => tabId === NO_TAB;

/**
 * Whether a `look` looks at pixels the run holds, which the loop handed down: the image of an `@tool:` pointer (`_image`)
 * or the drawn pages of an attached file (`_images`). The loop drops both keys from what a model writes.
 * @param args the call's arguments as the loop handed them on
 * @returns true when the page is asked nothing
 */
export const looksOffPage = (args?: Record<string, unknown>): boolean =>
    Array.isArray(args?._images) || (typeof args?._image === "string" && args._image !== "");

/**
 * Whether a `look` as the model WROTE it names pixels off the page, before the loop has resolved it: an `@tool:` pointer
 * or an attached file's `doc`. The loop answers one it cannot resolve with its own sentence, and hands on no call.
 * @param args the model's arguments
 * @returns true when the loop, not the page, settles what is looked at
 */
export const namesOffPage = (args?: Record<string, unknown>): boolean =>
    args?.doc != null || /^@tool:/.test(String(args?.selector ?? "").trim());

/**
 * Whether a tool call needs the run's page: every page-realm builtin and every tool a site registered (an undeclared
 * name), and `look`/`locate` unless they look at an attached file's pages, which the worker drew, or `look` at an image
 * the run holds ({@link looksOffPage}). The worker's own
 * tools (`python_exec`, `fetch_url`, `task`, ...), a server's remote tools and `chat_metadata`, which the loop answers,
 * need none, and nor does `navigate`, which from no tab opens the tab the run moves onto (no-tab-nav.ts).
 * @param name the tool's name
 * @param args the call's arguments
 * @param remote whether the run's tool of that name is a server's remote tool
 * @returns true when a run with no tab cannot run it
 */
export function needsPage(name: string, args?: Record<string, unknown>, remote = false): boolean {
    if (remote) return false;
    // The loop answers chat_metadata itself (agent-loop.ts, the `meta` capability), above the dispatch: no page is involved.
    if (name === "chat_metadata") return false;
    if (name === "navigate") return false;
    if (name === "look") return !looksOffPage(args);
    if (name === "locate") return !Array.isArray(args?._images);
    const realm = builtinTool(name)?.realm;
    return realm === undefined || realm === "page";
}

/** What {@link noPageText} adds for `look`, which reads an image the run holds with no page. */
const LOOK_POINTER_CLAUSE = "An `@tool:<id>` pointer to an image needs no page. ";

/**
 * What the model reads for a page tool called by a run with no tab: the tool stays listed, and the result says why it
 * did not run and how the run gets a page.
 * @param name the tool's name
 * @param canNavigate whether the run has `navigate`, which from no tab opens a tab (no-tab-nav.ts)
 * @returns the tool result's text
 */
export const noPageText = (name: string, canNavigate = false): string =>
    `Error: "${name}" needs a page, and this run has no tab. ${name === "look" ? LOOK_POINTER_CLAUSE : ""}The tools that need no page still work. ` +
    (canNavigate ? "A `navigate` to an absolute http(s) URL opens a tab once the person approves, or the person can bring this session to a tab." : "The person can bring this session to a tab.");

/** What a run with no tab can do with `exec` (TABLESS_RUN.md, "Tier 1"): the run and its box, never a page. */
export interface NoTabExecOffer {
    /** The run was offered `ml.sh` at its start (`StartRunPayload.shell`, from `shellOffered`): only then is it named. */
    sh: boolean;
    /** The run's tool list holds `python_exec`: only then is it named as where anything else goes. */
    python: boolean;
    /** `autoApproveReadonly` is on: a read-only script then runs without asking, and with it off every `exec` asks first. */
    ar: boolean;
}

/** What a no-tab survey reads, naming `ml.sh` only for a run offered it. */
const surveyReach = (sh: boolean): string => (sh ? "the run's own context, its pointers, files (`ml.fs`) and `ml.sh`" : "the run's own context, its pointers and files (`ml.fs`)");

/** What the JS sandbox's `ml` has (docs/spec/JS_SANDBOX.md, "Its `ml`"), naming `ml.sh` only for a run offered it. */
const sandboxReach = (sh: boolean): string => (sh ? "`ml.sh`, `ml.fetch` and its pointers" : "`ml.fetch` and its pointers");

/**
 * The clause the no-tab context and the resumed-with-no-tab note carry for a run that has `exec` (JS_SANDBOX.md, "The
 * text"): with no `document`, a read-only script is the worker's survey, and anything else that needs no page runs in the
 * JS sandbox once the person approves; a script that reaches for the page reads C2 ({@link noTabExecNoPage}). With
 * `autoApproveReadonly` off every `exec` asks first.
 * @param o what the run was offered
 * @returns the clause, led by a space
 */
export const noTabExecClause = (o: NoTabExecOffer): string => o.ar
    ? ` \`exec\` runs with no \`document\`: a read-only script that reads ${surveyReach(o.sh)} runs without asking; anything else that needs no page runs once the person approves, in a sandbox whose \`ml\` has ${sandboxReach(o.sh)}.`
    : ` \`exec\` runs with no \`document\`, once the person approves: a read-only script reads ${surveyReach(o.sh)}; anything else that needs no page runs in a sandbox whose \`ml\` has ${sandboxReach(o.sh)}.`;

/**
 * An `exec` of a run with no tab that reached for a page (`needs-page`), named a world it cannot have, was held, or whose
 * survey threw or declined: no realm without a page has a `document`, so it runs nowhere, before any gate
 * (JS_SANDBOX.md, "What happens to tier 1's refusal").
 * @param o what the run was offered (only `python` is read)
 * @returns the tool result's text
 */
export const noTabExecNoPage = (o: Pick<NoTabExecOffer, "python">): string =>
    `Error: this run has no tab, so a script here has no \`document\` or page, and \`exec\` runs only scripts that use neither.${o.python ? " Use `python_exec` for anything else." : ""} The person can bring this session to a tab.`;

/**
 * An `exec` of a run with no tab that names `ml.fs` and is outside the dialect, because it writes or uses a construct the
 * dialect lacks. The JS sandbox has no `ml.fs`, so it runs nowhere and nobody is asked.
 * @param o what the run was offered (only `python` is read)
 * @returns the tool result's text
 */
export const noTabExecFsReads = (o: Pick<NoTabExecOffer, "python">): string =>
    `Error: this run has no tab, so \`ml.fs\` only reads, and only in a read-only script. Nothing ran.${o.python ? " To write a file, use `python_exec`." : ""}`;

/**
 * The standard names a page's script has and the JS sandbox lacks (QuickJS has the language and no web platform). Held
 * equal to the sandbox by tests/no-tab-missing-names.test.mjs, which reads the engine. The page's own roots (`document`,
 * `window`, `location`) are not here: a script that reaches for the page reads {@link noTabExecNoPage}.
 */
export const SANDBOX_LACKS: ReadonlySet<string> = new Set([
    "Atomics", "Intl", "Temporal", "WebAssembly", "SuppressedError", "DisposableStack", "AsyncDisposableStack",
    "URL", "URLSearchParams", "URLPattern", "TextEncoder", "TextDecoder", "TextEncoderStream", "TextDecoderStream", "atob", "btoa",
    "setTimeout", "setInterval", "clearTimeout", "clearInterval", "structuredClone",
    "fetch", "Headers", "Request", "Response", "FormData", "Blob", "File", "WebSocket", "EventSource",
    "AbortController", "AbortSignal", "Event", "EventTarget", "CustomEvent", "MessageEvent", "CloseEvent", "ErrorEvent",
    "BroadcastChannel", "MessageChannel", "MessagePort", "QuotaExceededError",
    "ReadableStream", "ReadableStreamDefaultReader", "ReadableStreamBYOBReader", "ReadableStreamBYOBRequest",
    "ReadableStreamDefaultController", "ReadableByteStreamController", "WritableStream", "WritableStreamDefaultWriter",
    "WritableStreamDefaultController", "TransformStream", "TransformStreamDefaultController", "ByteLengthQueuingStrategy",
    "CountQueuingStrategy", "CompressionStream", "DecompressionStream",
    "crypto", "Crypto", "CryptoKey", "SubtleCrypto", "navigator", "Navigator", "Storage", "localStorage", "sessionStorage",
    "Performance", "PerformanceEntry", "PerformanceMark", "PerformanceMeasure", "PerformanceObserver",
    "PerformanceObserverEntryList", "PerformanceResourceTiming",
]);

/** The page's own roots, which no realm without a page has: a script outside the dialect that uses one reads {@link noTabExecNoPage}. */
export const PAGE_NAMES: ReadonlySet<string> = new Set(["document", "window", "location"]);

/** The most missing names {@link noTabExecMissing} spells out; the rest are counted. */
const MISSING_SHOWN = 5;

/** The names of a fixed list a script uses, declares nowhere, never assigns and never asks the `typeof` of, in source order. */
const relied = (names: ScriptNames | null, list: ReadonlySet<string>): string[] =>
    names ? names.uses.filter((n) => list.has(n) && !names.writes.includes(n) && !names.typeofAsked.includes(n)) : [];

/**
 * The names a script would miss in the JS sandbox: those of {@link SANDBOX_LACKS} it relies on. `globalThis["URL"]` is not
 * seen, and such a script goes to the gate.
 * @param names what the script does with names, or null for one that does not parse
 * @returns the names, in source order
 */
export const missingInSandbox = (names: ScriptNames | null): string[] => relied(names, SANDBOX_LACKS);

/**
 * Whether a script relies on one of {@link PAGE_NAMES}, read as {@link missingInSandbox} reads its names, so
 * `globalThis.document` is not seen either.
 * @param names what the script does with names, or null for one that does not parse
 * @returns true when it does
 */
export const namesPage = (names: ScriptNames | null): boolean => relied(names, PAGE_NAMES).length > 0;

/**
 * An `exec` of a run with no tab, outside the dialect, that uses names the JS sandbox lacks: it would fail there after the
 * person approved it, so it is refused before any gate (JS_SANDBOX.md, "The text").
 * @param missing the names, each from {@link SANDBOX_LACKS}, at least one
 * @param o what the run was offered (only `python` is read)
 * @returns the tool result's text
 */
export const noTabExecMissing = (missing: string[], o: Pick<NoTabExecOffer, "python">): string => {
    const more = missing.length - MISSING_SHOWN;
    const list = missing.slice(0, MISSING_SHOWN).map((n) => `\`${n}\``).join(", ") + (more > 0 ? ` and ${more} more` : "");
    return `Error: this run has no tab, so this script would run in a sandbox that has no ${list}. Nothing ran. Write it without ${missing.length > 1 ? "them" : list}.${o.python ? " Or use `python_exec`." : ""}`;
};

/**
 * What a run with no tab's read-only try of an `exec` came to when it neither answered nor goes on to the gate
 * ({@link noTabExecOnly}): it reached for a page (`needs-page`), named a world it cannot have (`world-refused`), the run
 * is held on a page (`held`, not reachable with no tab today), the try threw (`threw`), or it declined for another
 * reason (`declined`: its `ml.current` snapshot could not be made). Each reads C2 ({@link noTabExecNoPage}), before any
 * gate. A script outside the dialect is none of these: the try returns `null` for it, and it goes to the gate.
 */
export type NoTabSurvey = { kind: "needs-page" | "world-refused" | "held" | "threw" | "declined" };

/**
 * Wraps a run's read-only try so that, for an `exec` while the run has no tab, a throw never sends the call on: a throw
 * is answered as `threw` (C2 through `answer`). A `null` goes on to the gate, as for a run on a tab: with no tab the
 * gate's card is the session's, and an approved script runs in the JS sandbox (JS_SANDBOX.md). Any other call, and an
 * `exec` while the run has a tab, reaches `inner` unchanged.
 * @param noTab whether the run has no tab now (read per call: a run moves)
 * @param inner the read-only try
 * @param answer the result for an outcome, drawn by the run host
 * @param onThrew told what the try threw, for the run log; a throw of its own is dropped
 * @returns the wrapped try
 */
export function noTabExecOnly<R extends { result: string }, P extends unknown[]>(
    noTab: () => boolean,
    inner: (name: string, args: Record<string, unknown>, ...rest: P) => Promise<R | null>,
    answer: (t: NoTabSurvey, args: Record<string, unknown>) => R,
    onThrew?: (e: unknown) => void,
): (name: string, args: Record<string, unknown>, ...rest: P) => Promise<R | null> {
    return async (name, args, ...rest) => {
        if (!noTab() || name !== "exec") return inner(name, args, ...rest);
        try { return await inner(name, args, ...rest); } catch (e) {
            try { onThrew?.(e); } catch { /* a log that fails must not send the call on to the gate */ }
            return answer({ kind: "threw" }, args);
        }
    };
}

/** Appended to {@link NO_TAB_CONTEXT} for a run that has `navigate`, which from no tab opens a tab (no-tab-nav.ts). */
export const NO_TAB_NAV_CLAUSE = " `navigate` to an absolute http(s) URL opens a tab there once the person approves, and the run goes on there.";

/** The most characters of a URL a worker note gives the model; the rest is cut and the cut said. */
export const NOTE_URL_MAX = 300;

/**
 * A tab's URL as a worker note gives it to the model (MOVE_RUN.md, "What the model is told"): the browser's URL, never
 * the page's title, with its brackets and parentheses percent-encoded so it can close neither the note nor the `(…)` a
 * note puts it in, and cut to {@link NOTE_URL_MAX} characters with the cut stated, since a query string is the page's
 * words too. The cut never ends inside an escape: a `%` or `%X` left at the end goes with the cut part.
 * @param url the URL as the browser reports it
 * @returns the URL as the note prints it
 */
export const noteUrl = (url: string): string => {
    const u = url.replace(/[()[\]]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    if (u.length <= NOTE_URL_MAX) return u;
    const kept = u.slice(0, NOTE_URL_MAX).replace(/%[0-9A-Fa-f]?$/, "");
    return `${kept}…(${u.length - kept.length} more characters)`;
};

/** What a run resumed with no tab is told of its Python names when its namespace is gone (offscreen.ts `PY_HAS_RUN`). */
const NS_GONE_CLAUSE = " Its Python namespace was not kept: names defined in earlier cells are gone.";

/**
 * {@link NS_GONE_CLAUSE} naming the loss the session's record holds, which the run was not told: the cell line's own
 * words (`nsResetLine`), so the note and the line read alike.
 * @param loss the stored loss
 * @returns the clause
 */
const nsGoneClause = (loss?: { at: number; reason: string }): string =>
    loss ? ` Its Python namespace was not kept (${nsResetLine(loss.at, loss.reason).replace(/^namespace /, "")}): names defined in earlier cells are gone.` : NS_GONE_CLAUSE;

/**
 * The note a run resumed with NO tab reads at the head of its next turn (TABLESS_RUN.md, "Resuming with no page"): its
 * page context still describes the page it was on, so it is told that tab is not open. A system message, the
 * worker's words, through the moved-note slot (move-run.ts `takeMovedNote`).
 * @param o the page it ran on (its URL, printed by {@link noteUrl}), whether its Python namespace is gone, the stored
 *   loss it was not told of (named in the clause), whether it has `navigate`, and, for a run with `exec`, what its
 *   `exec` reaches ({@link noTabExecClause}); `restarted`, a run live on a tab
 *   when the browser restarted (browser-session.ts), is told that instead of a tab that is not open; `tabMoved`, its
 *   tab is open and shows another page, which is never named
 * @returns the note
 */
export const resumedNoTabNote = (o: { fromUrl?: string; nsGone: boolean; nsLoss?: { at: number; reason: string }; navigate: boolean; exec?: NoTabExecOffer; restarted?: boolean; tabMoved?: boolean }): string =>
    `[this session was resumed with no tab: ${o.restarted ? "the browser restarted after it ran on a tab" : "the tab it ran on"}${o.fromUrl ? ` (${noteUrl(o.fromUrl)})` : ""}${o.restarted ? "" : o.tabMoved ? " is now on another page" : " is not open"}. The tools that need a page answer that they need one; the others work.${o.exec ? noTabExecClause(o.exec) : ""}${o.nsGone ? nsGoneClause(o.nsLoss) : ""}${o.navigate ? NO_TAB_NAV_CLAUSE : ""}]`;

/**
 * A payload without the no-tab note it last gave the model (`StartRunPayload.noTabTold`): what every way onto a tab
 * stores, so a run that had a tab and lost it is told again.
 * @param p the payload
 * @returns `p` itself when it holds none, else a copy without it
 */
export function offNoTab<T extends { noTabTold?: string }>(p: T): T {
    if (p.noTabTold === undefined) return p;
    const { noTabTold: _told, ...rest } = p;
    return rest as T;
}
