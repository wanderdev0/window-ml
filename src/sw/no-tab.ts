// no-tab.ts — the one tab id a run with NO tab is filed under (docs/spec/TABLESS_RUN.md, "How it would work"), and the
// predicate every tab-keyed helper asks before it pins, buffers, sends or attaches anything.

import { builtinTool } from "../tools/tool-registry";
import { nsResetLine } from "../python/ns-reset";
import { SETTING_TEXT } from "../setting-text";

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
 * Whether a tool call needs the run's page: every page-realm builtin and every tool a site registered (an undeclared
 * name), and `look`/`locate` unless they look at an attached file's pages, which the worker drew. The worker's own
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
    if (name === "look" || name === "locate") return !Array.isArray(args?._images);
    const realm = builtinTool(name)?.realm;
    return realm === undefined || realm === "page";
}

/**
 * What the model reads for a page tool called by a run with no tab: the tool stays listed, and the result says why it
 * did not run and how the run gets a page.
 * @param name the tool's name
 * @param canNavigate whether the run has `navigate`, which from no tab opens a tab (no-tab-nav.ts)
 * @returns the tool result's text
 */
export const noPageText = (name: string, canNavigate = false): string =>
    `Error: "${name}" needs a page, and this run has no tab. The tools that need no page still work. ` +
    (canNavigate ? "A `navigate` to an absolute http(s) URL opens a tab once the person approves, or the person can bring this session to a tab." : "The person can bring this session to a tab.");

/** What a run with no tab can do with `exec` (TABLESS_RUN.md, "Tier 1"): the run and its box, never a page. */
export interface NoTabExecOffer {
    /** The run was offered `ml.sh` at its start (`StartRunPayload.shell`, from `shellOffered`): only then is it named. */
    sh: boolean;
    /** The run's tool list holds `python_exec`: only then is it named as where anything else goes. */
    python: boolean;
}

/** What a no-tab survey reads, naming `ml.sh` only for a run offered it. */
const surveyReach = (sh: boolean): string => (sh ? "the run's own context, its pointers and `ml.sh`" : "the run's own context and its pointers");

/**
 * The clause the no-tab context and the resumed-with-no-tab note carry for a run that has `exec` with `autoApproveReadonly`
 * on: its `exec` is answered by the worker's read-only survey, with no `document`.
 * @param o what the run was offered
 * @returns the clause, led by a space
 */
export const noTabExecClause = (o: NoTabExecOffer): string => ` \`exec\` runs a read-only script with no \`document\`: ${surveyReach(o.sh)}.`;

/**
 * An `exec` of a run with no tab that reached for a page (`needs-page`), named a world it cannot have, was held, or whose
 * survey threw: no page runs it, and no person is asked on a card no tab shows.
 * @param o what the run was offered
 * @returns the tool result's text
 */
export const noTabExecNoPage = (o: NoTabExecOffer): string =>
    `Error: this run has no tab, so a script here has no \`document\` or page. \`exec\` runs a read-only script of ${surveyReach(o.sh)}${o.python ? "; use `python_exec` for anything else" : ""}. The person can bring this session to a tab.`;

/** The most characters of a dialect refusal's reason {@link noTabExecOutside} gives the model; the rest is cut with an ellipsis. */
export const NO_TAB_REASON_MAX = 200;

/**
 * An `exec` of a run with no tab that is outside the read-only dialect: with no page and no card, it does not run.
 * @param reason the dialect's refusal (`NotInDialect`/`Denied` message), already through the turn's scrub; one line, cut
 *   to {@link NO_TAB_REASON_MAX} characters
 * @param o what the run was offered
 * @returns the tool result's text
 */
export const noTabExecOutside = (reason: string, o: NoTabExecOffer): string => {
    const line = Array.from(reason.replace(/\s+/g, " ").trim().replace(/\.$/, ""));
    const why = line.length <= NO_TAB_REASON_MAX ? line.join("") : `${line.slice(0, NO_TAB_REASON_MAX - 1).join("")}…`;
    return `Error: with no tab, \`exec\` runs only a read-only script, and this one is not: ${why || "it is outside the read-only dialect"}.${o.python ? " Use `python_exec` for anything else." : ""}`;
};

/**
 * What a run with no tab's read-only try of an `exec` came to ({@link noTabExecOnly}): answered in the worker,
 * outside the dialect (with the dialect's reason, already scrubbed), or one of the ways it would have gone on to the gate,
 * a card or a page: it reached for a page (`needs-page`), named a world it cannot have (`world-refused`), the run is held
 * on a page (`held`, not reachable with no tab today), the try threw (`threw`), or it declined for another reason (`declined`:
 * its `ml.current` snapshot could not be made).
 */
export type NoTabSurvey<R extends { result: string }> =
    | { kind: "answered"; result: R }
    | { kind: "out-of-dialect"; reason: string }
    | { kind: "needs-page" | "world-refused" | "held" | "threw" | "declined" };

/**
 * What the model reads for an `exec` of a run with no tab, from what its read-only try came to: an answered survey's own
 * result, C3 for a script outside the dialect, and C2 for every other outcome. Never `null`: with no tab, nothing goes on
 * to the gate, a card or a page.
 * @param t what the try came to
 * @param o what the run was offered
 * @returns the tool result (an answered one as it is; the others a text only)
 */
export function noTabExecAnswer<R extends { result: string }>(t: NoTabSurvey<R>, o: NoTabExecOffer): R | { result: string } {
    if (t.kind === "answered") return t.result;
    if (t.kind === "out-of-dialect") return { result: noTabExecOutside(t.reason, o) };
    return { result: noTabExecNoPage(o) };
}

/**
 * Wraps a run's read-only try so that, for an `exec` while the run has no tab, it never returns `null` and never throws:
 * either would send the call on to the gate, a card no tab shows, or a page. A throw is answered as `threw` and a `null`
 * as `declined` (both C2 through `answer`); any other call, and an `exec` while the run has a tab, reaches `inner` unchanged.
 * @param noTab whether the run has no tab now (read per call: a run moves)
 * @param inner the read-only try
 * @param answer the result for an outcome ({@link noTabExecAnswer}, drawn by the run host)
 * @param onThrew told what the try threw, for the run log; a throw of its own is dropped
 * @returns the wrapped try
 */
export function noTabExecOnly<R extends { result: string }, P extends unknown[]>(
    noTab: () => boolean,
    inner: (name: string, args: Record<string, unknown>, ...rest: P) => Promise<R | null>,
    answer: (t: NoTabSurvey<R>, args: Record<string, unknown>) => R,
    onThrew?: (e: unknown) => void,
): (name: string, args: Record<string, unknown>, ...rest: P) => Promise<R | null> {
    return async (name, args, ...rest) => {
        if (!noTab() || name !== "exec") return inner(name, args, ...rest);
        let r: R | null;
        try { r = await inner(name, args, ...rest); } catch (e) {
            try { onThrew?.(e); } catch { /* a log that fails must not send the call on to the gate */ }
            return answer({ kind: "threw" }, args);
        }
        return r ?? answer({ kind: "declined" }, args);
    };
}

/** The setting's name as Settings shows it (setting-text.ts), so the model can tell the person which one. */
const AUTO_RO_LABEL = SETTING_TEXT.autoApproveReadonly?.name ?? "Auto-approve read-only exec calls";

/**
 * An `exec` of a run with no tab while "Auto-approve read-only exec calls" is off: the survey is what would run it, and it
 * does not run, so no `exec` can.
 * @param o what the run was offered
 * @returns the tool result's text
 */
export const noTabExecOff = (o: NoTabExecOffer): string =>
    `Error: with no tab, \`exec\` runs only read-only scripts, and "${AUTO_RO_LABEL}" is off in Settings, so none can run.${o.python ? " Use `python_exec`." : ""}`;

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
 *   loss it was not told of (named in the clause), whether it has `navigate`, and, for a run with `exec` and
 *   `autoApproveReadonly` on, what its read-only `exec` reaches ({@link noTabExecClause}); `restarted`, a run live on a tab
 *   when the browser restarted (browser-session.ts), is told that instead of a tab that is not open
 * @returns the note
 */
export const resumedNoTabNote = (o: { fromUrl?: string; nsGone: boolean; nsLoss?: { at: number; reason: string }; navigate: boolean; exec?: NoTabExecOffer; restarted?: boolean }): string =>
    `[this session was resumed with no tab: ${o.restarted ? "the browser restarted after it ran on a tab" : "the tab it ran on"}${o.fromUrl ? ` (${noteUrl(o.fromUrl)})` : ""}${o.restarted ? "" : " is not open"}. The tools that need a page answer that they need one; the others work.${o.exec ? noTabExecClause(o.exec) : ""}${o.nsGone ? nsGoneClause(o.nsLoss) : ""}${o.navigate ? NO_TAB_NAV_CLAUSE : ""}]`;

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
