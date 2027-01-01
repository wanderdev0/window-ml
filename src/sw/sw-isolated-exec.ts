// sw-isolated-exec.ts — run an approved exec in a world of its own on the run's tab, with `ml` bound by the worker.

// The page's scripts share the main world, so a script that needs the run's private data (a pointer value, `ml.current`)
// runs where they cannot reach it: a user-script world (`chrome.userScripts.execute`, a world per run), else a CDP
// isolated world (`Page.createIsolatedWorld`). Both share the page's DOM and nothing else (docs/spec/SITE_ACCESS.md,
// part 4; exec-routing.ts decides when).
//
// The script runs inside ONE self-contained wrapper, built here as source: it binds `ml` (the values the worker sent)
// and `state`, captures the console as the main-world exec does, and returns plain data. Nothing is evaluated from a
// string inside the page, so neither the page's CSP nor the world's matters: like `cdpEval`, the expression form is
// tried first and the statement body second. A pointer value is the page's own (isolated-kit.ts, spliced in as
// source); what it needs from the worker mid-script (a re-pipe, a stored table's columns) is asked over a channel only
// that world holds, answered for that call alone (iso-channel.ts).

import { endNamesCode, endOwnNames, namesBody, namesPrelude, takesPart, type NamesCall, type NamesReport } from "./js-scope";
import type { AnswerCuts } from "./page-tool-text";
import { parse } from "acorn";
import type { PreRead } from "../pointers/named-reads";
import type { RenderDescriptor } from "../contract";
import { currentForExec, type CurrentSnapshot, type ExecCurrent } from "../agent/current-context";
import { splitStages } from "../pointers/text-pipe";
import { execIn, execSource, TEMPLATE_AS_STRING_NOTE } from "./exec-source";
import { viewCallArgs } from "../view/view-call";
import { EMPTY_TEXT } from "../tools/tool-answer";
import { OUTPUT_CEILING, clipHeadTail, panelHead, ceilingNote, clampedNote, CONSOLE_FORWARDS } from "../agent/output-clip";
import { UI_OUT_CAP } from "../contract/contract-chat";
import { resolveOutputCap } from "../contract/contract-pointers";
import { clipOut, clipValue, type RawCut } from "../dom/dom";
import { grantableOrigin } from "../site-access";
import { pageGlobalHint, type ExecReason, type Isolation } from "./exec-routing";
import { ensureDebuggerAttached, touchDebugger, holdDebugger, hasDebuggerPermission, stillOn } from "./sw-cdp";
import { siteDecision } from "./sw-site-access";
import { ISOLATED_KIT_SOURCE } from "../isolated-kit.gen";
import { ISO_REFUSED, type IsoAnswer } from "./iso-channel";
import { coveredNow, onPrivacyChange, PRIVACY_REFUSAL, privacyRefusal, tabCovered } from "./sw-privacy";
import { runCovered, runCoveredBy } from "./run-covered";
import { execSourceUrl, type SourcePlace } from "./sw-exec-task";
import { TURN_STOPPED } from "./sw-call-dispatch";
import { EXEC_FS_WRITES } from "./sw-current-mounts";
import { PAGE_BUNDLE } from "./page-tool-text";
import { VARS_CHANGES } from "../ml/ml-vars";

/** What the worker binds in the isolated world: the pointer reads the script names, `ml.current` (or why not), and
 *  whether `ml.sh` is there (the script names it and the worker bound it to the step; its calls ride the channel). */
export interface IsolatedBindings { reads: readonly PreRead[]; current?: ExecCurrent; currentError?: string; sh?: boolean;
    /** `ml.tasks` is bound: the call's server waits for, cancels and reads the run's tasks (sw-ml-tasks.ts). */
    tasks?: boolean;
    /** `ml.vars` is bound: the call's server reads and sets the run's values (sw-vars-door.ts). */
    vars?: boolean;
    /** `ml.fs` is bound: the call's server answers its reads of the run's session (iso-channel.ts). */
    fs?: boolean;
    /** `ml.view` is bound: the call's server compiles its views against the run's own handles (sw-view-compile.ts). */
    view?: boolean;
    /** `ml.dynamicTools` is bound: the call's server asks for and performs the run's server tools (sw-ml-dynamic.ts). */
    dynamicTools?: boolean;
    /** `ml.settings()`'s entries, read for this exec (sw-change-setting.ts `settingEntries`); only in a run the worker built. */
    settings?: Record<string, unknown>;
    /** The script's part in the names that last across the run's execs (js-scope.ts). Absent: it has none. */
    names?: NamesCall }

/** What a run of the wrapper returns, the shape `cdpEval` reports. */
export type IsolatedResult = ({ ok: true; value: string; logs: string[]; dropped: number } | { error: string }) & {
    /** What it left of the run's names, when it took part in them. */
    names?: NamesReport };

/** The read-only helpers an isolated exec is given, the page's own functions from the kit (isolated-kit.ts `helpers`). */
export const ISOLATED_HELPERS = ["queryAll", "a11y", "pipe", "schema", "range"] as const;

/** The code the worker answers an `ml.dynamicTools` call with once the switch is off in an exec that started with it on:
 *  the world then throws the sentence for a member it lacks, naming the members it still has. */
export const ISO_DYN_OFF = "FunctionSurfaceOff";

/** The `ml` members an isolated exec is given; anything else throws a sentence saying so. */
export const ISOLATED_ML_MEMBERS = ["current", "settings", "dereference", ...ISOLATED_HELPERS, "sh", "tasks", "fs", "vars", "view", "dynamicTools"] as const;

/**
 * The members one isolated exec is given: `current` only when it was read for it (or failed to be), `settings`, `sh`, `tasks`,
 * `fs`, `vars`, `view` and `dynamicTools` only when the worker bound them.
 * @param b what was bound
 */
export const isolatedMembers = (b: IsolatedBindings): string[] =>
    ISOLATED_ML_MEMBERS.filter((m) => (m !== "current" || b.current || b.currentError) && (m !== "settings" || b.settings) && (m !== "sh" || b.sh) && (m !== "tasks" || b.tasks) && (m !== "fs" || b.fs) && (m !== "vars" || b.vars) && (m !== "view" || b.view) && (m !== "dynamicTools" || b.dynamicTools));

// Live console lines, keyed by the call's nonce: the user-script world posts them through `onUserScriptMessage`, which
// only a world this extension configured can reach. The nonce is the second check, the tab the first.
const isoStreams = new Map<string, { tabId: number; push: (text: string, ts?: number) => void; onCovered?: () => void }>();   // state: plumbing — one in-flight call each

/** One in-flight user-script exec that may ask the worker for pointer reads: where it runs, and its server. */
interface IsoCall { tabId: number; documentId: string; worldId: string; serve: (req: unknown) => Promise<IsoAnswer>; onCovered?: () => void }
// Keyed by the call's nonce, set for the call and deleted when it ends: a request after that, or under another call's
// nonce, finds nothing. Only `onUserScriptMessage` reaches it, which the page's world cannot send on.
const isoCalls = new Map<string, IsoCall>();   // state: plumbing — one in-flight call each

/**
 * Route a user-script world's message: a console line to its call, or a pointer read to its call's server. Registered
 * at startup (background.ts) on `onUserScriptMessage`. A read is answered only from the call's own tab, top frame,
 * document and world, under its nonce; anything else gets no answer at all.
 * @returns true while an answer is pending (the channel stays open)
 */
export function onIsolatedMessage(msg: unknown, sender: chrome.runtime.MessageSender, sendResponse?: (r: IsoAnswer) => void): boolean {
    const m = msg as { type?: string; nonce?: string; text?: string; ts?: number; req?: unknown } | null;
    if (!m || typeof m.nonce !== "string") return false;
    if (m.type === "ISO_EXEC_STREAM") {
        if (typeof m.text !== "string") return false;
        const s = isoStreams.get(m.nonce);
        if (!s || sender.tab?.id !== s.tabId || sender.frameId !== 0) return false;
        // Privacy mode: a world on a tab covered while it runs streams nothing more to the run (its result is dropped too).
        if (coveredNow(s.tabId)) { s.onCovered?.(); return false; }
        s.push(m.text, typeof m.ts === "number" ? m.ts : undefined);
        return false;
    }
    if (m.type !== "ISO_EXEC_ASK" || !sendResponse) return false;
    const c = isoCalls.get(m.nonce);
    // Every fact the browser gives about the sender must be the call's, and an absent one is not: a world this extension
    // configured on another tab, frame or document (or, where Chrome names it, another run's world) gets nothing.
    const world = (sender as { userScriptWorldId?: string }).userScriptWorldId;
    if (!c || sender.tab?.id !== c.tabId || sender.frameId !== 0 || sender.documentId !== c.documentId || (world !== undefined && world !== c.worldId)) return false;
    // Privacy mode: a world on a tab covered while it runs is served nothing more (no pointer, no ml.sh, no ml.fs).
    void tabCovered(c.tabId).then((covered) => { if (!covered) return c.serve(m.req); c.onCovered?.(); return { error: PRIVACY_REFUSAL }; })
        .then(sendResponse, (e) => sendResponse({ error: (e as Error)?.message || String(e) }));
    return true;
}

/** What a leased call adds (sw-exec-task.ts): the tag its wrapper's sourceURL carries, by which a cancel tells its frames
 *  from the page's, who is told the CDP world's context once it exists, who is given the read that ends the call's
 *  names from outside (`endNamesCode`), for a script that was stopped and cannot end them itself, and who hears that a
 *  gate of the call found the run covered. */
export interface IsoLeaseHooks { tag?: string; onContext?: (id: number) => void; onBody?: (at: SourcePlace) => void; stopped?: () => boolean; onCovered?: () => void; onNamesEnd?: (end: () => Promise<NamesReport | undefined>) => void }

/** The comment that names a call's script `wml-exec-<tag>`, ending its source; none without a tag. */
const sourceUrlTail = (tag: string | undefined): string => (tag ? `\n//# sourceURL=${execSourceUrl(tag)}` : "");

/** The wrapper around one form of the script, named for its call, and told where in it the script's own code begins. */
function namedWrapper(inner: string, b: IsolatedBindings, n: string, stream: string, ask: string, hooks: IsoLeaseHooks): string {
    const src = isolatedWrapper(inner, b, n, stream, ask);
    const before = src.slice(0, Math.max(0, src.lastIndexOf(inner))).split("\n");
    hooks.onBody?.({ lineNumber: before.length - 1, columnNumber: before[before.length - 1].length });
    return src + sourceUrlTail(hooks.tag);
}

/** A fresh random nonce for one call. */
const nonce = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The wrapper's source for one form of the script.
 * @param inner the script as an async arrow's body: `(EXPR)` or `{ BODY }`
 * @param b what to bind
 * @param n the call's nonce
 * @param stream the expression that sends one console line live (`__t` is the text, `__ts` the time), or "" for none
 * @param ask an expression for the call's channel to the worker, `(req) => Promise<IsoAnswer>`, or "" for none
 */
export function isolatedWrapper(inner: string, b: IsolatedBindings, n: string, stream: string, ask = ""): string {
    const members = isolatedMembers(b);
    const bound = JSON.stringify({ reads: b.reads, current: b.current ?? null, currentError: b.currentError ?? null, settings: b.settings ?? null, members });
    return `(async () => {
    globalThis.__mlIsoStarted = ${JSON.stringify(n)};
    const __B = JSON.parse(${JSON.stringify(bound)});
    const __split = (${splitStages.toString()});
    const __stages = (p) => Array.isArray(p) ? p.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : (typeof p === "string" && p.trim() ? __split(p) : []);
    const __reads = new Map(__B.reads.map((r, i) => [JSON.stringify([r.ref, r.pipe]), { r, i }]));
    const __no = (k, gone) => { throw new Error("ml." + k + " is not available in this exec, which runs in an isolated world: it has ml." + __B.members.filter((m) => !gone || m !== k).join(", ml.") + "." + (k === "fetch" ? " Read the URL with the fetch_url tool." : " Do the rest in another call.")); };
    // The page's pointer value (deref-read.ts DerefText), from the kit; a re-pipe or a stored table's columns ask the
    // worker over the call's channel, which answers only for this call (iso-channel.ts).
    ${ISOLATED_KIT_SOURCE}
    // ml.current: this call's own copy of the snapshot. A write to it throws (current-read-only.ts): this body is not
    // strict, so a frozen object alone would drop the write and let the script go on as if it had worked.
    const __cur = __B.current ? __mlIsoKit.guardCurrent({ ...__B.current.current, log: Object.assign([...__B.current.current.log], { text: __B.current.logText }) }) : undefined;
    const __chan = ${ask || "undefined"};
    const __chanAsk = __chan && (async (req) => {
        const r = await __chan(req);
        if (!r || typeof r !== "object") throw new Error("The worker did not answer this exec's pointer read.");
        if (typeof r.error === "string") { const e = new Error(r.error); if (typeof r.code === "string") e.code = r.code; if (typeof r.task === "string") e.task = r.task; throw e; }
        return r.ok;
    });
    // ml.sh: each call goes to the worker over the call's channel, which judges it (a policy, or a card for the person)
    // and answers when the program has finished. Never the page's: this world is the run's alone.
    const __sh = __B.members.includes("sh") && __chanAsk ? Object.freeze({
        run(argv, opts) { return __chanAsk({ op: "sh", call: "run", args: opts === undefined ? [argv] : [argv, opts] }); },
        read(pointer, range) { return __chanAsk({ op: "sh", call: "read", args: range === undefined ? [pointer] : [pointer, range] }); },
        put(file, path) { return __chanAsk({ op: "sh", call: "put", args: [file, path] }); },
    }) : undefined;
    // ml.tasks: this run's own tasks, each call sent over the call's channel. The worker knows the run and which cell asks;
    // the script gives an id and an option.
    const __tasks = __B.members.includes("tasks") && __chanAsk ? Object.freeze({
        wait(id, opts) { return __chanAsk({ op: "tasks", call: "wait", args: opts === undefined ? [id] : [id, opts] }); },
        cancel(id) { return __chanAsk({ op: "tasks", call: "cancel", args: [id] }); },
        tail(id, opts) { return __chanAsk({ op: "tasks", call: "tail", args: opts === undefined ? [id] : [id, opts] }); },
    }) : undefined;
    // ml.fs: Node's fs/promises over the session's files (ml-fs.ts), each call sent over the call's channel to the worker,
    // which forwards it to the reader of the run's own session (its writes only when its own switch is on too).
    const __fs = __B.members.includes("fs") && __chanAsk ? __mlIsoKit.mlFs((op, args) => __chanAsk({ op: "fs", call: op, args }), { writes: ${EXEC_FS_WRITES} }) : undefined;
    // ml.vars: the run's values by name (ml-vars.ts). The value is copied to plain data in this world, before it is sent.
    const __vars = __B.members.includes("vars") && __chanAsk ? __mlIsoKit.mlVars((call, args) => __chanAsk({ op: "vars", call, args }), (t) => __mlIsoKit.isoTable(t, __chanAsk)) : undefined;
    // ml.view: compile a view against a handle, in the worker, which reads the value under the run's own claim. The call is
    // read by the one function the worker's survey reads it with too (view-call.ts), and only the strings it answers cross.
    const __viewCall = (${viewCallArgs.toString()});
    // ml.dynamicTools: \`ml.dynamicTools.<bundle>.<fn>(args)\`, each call ONE request carrying the bundle, the function and the
    // arguments as data; the worker holds it to the run's own tools and asks the person (sw-ml-dynamic.ts). A function is
    // frozen and has nothing under it, so a second dot reaches nothing.
    // Called itself, \`ml.dynamicTools("@page"[, "<name>"])\`, it asks the worker for the listing.
    const __dynAsk = (args) => __chanAsk({ op: "dyn", args }).catch((e) => { if (e && e.code === ${JSON.stringify(ISO_DYN_OFF)}) __no("dynamicTools", true); throw e; });
    const __dyn = __B.members.includes("dynamicTools") && __chanAsk ? new Proxy(Object.freeze(Object.setPrototypeOf(() => {}, null)), { apply(_t, _this, a) {
        // Only "@page" has a listing: any other bundle goes alone, so the worker says so and calls nothing.
        return __dynAsk(a.length > 1 && a[1] !== undefined && a[0] === ${JSON.stringify(PAGE_BUNDLE)} ? [a[0], a[1]] : [String(a[0])]);
    }, get(_t, b) {
        if (typeof b === "symbol" || b === "then" || b === "toJSON") return undefined;
        return new Proxy(Object.freeze(Object.create(null)), { get(_u, f) {
            if (typeof f === "symbol" || f === "then" || f === "toJSON") return undefined;
            return Object.freeze((args) => {
                if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) return Promise.reject(new TypeError("ml.dynamicTools." + b + "." + f + " takes its arguments as one object"));
                // Switched off since the exec started: the member is gone, and the call reads as one to a member it lacks.
                return __dynAsk([b, f, args === undefined ? {} : JSON.parse(JSON.stringify(args))]);
            });
        }, set() { return false; } });
    }, set() { return false; } }) : undefined;
    const __view = __B.members.includes("view") && __chanAsk ? Object.freeze({
        compile(template, data, opts) {
            const c = __viewCall(template, data, opts);
            // A refusal made here is reported to the worker too, by its key alone: a script that does not await the call never sees it.
            if (c.refused) __chanAsk({ op: "view", call: "refused", args: [c.refused] }).catch(() => {});
            const r = c.refused ? Promise.reject(new TypeError(${JSON.stringify({ viewTemplate: ISO_REFUSED.viewTemplate, viewOneHandle: ISO_REFUSED.viewOneHandle })}[c.refused])) : __chanAsk({ op: "view", call: "compile", args: c.args });
            // A call nobody awaited is told in the exec's result (sw-view-compile.ts unreadErrorsNote), so it raises no
            // uncaught rejection as well; a script that awaits it still gets the refusal.
            r.catch(() => {});
            // A promise prints as {}, which reads as an empty view.
            return Object.defineProperty(r, "toJSON", { value: () => ${JSON.stringify(ISO_REFUSED.viewAwait)} });
        },
    }) : undefined;
    const __t0 = {
        dereference(ref, opts) {
            const e = __reads.get(JSON.stringify([String(ref), __stages(opts && opts.pipe)]));
            // Since part 4b only the POINTER must be a literal: a pipe the script computes goes on the value's .pipe(),
            // which the worker answers while the script runs.
            if (!e) throw new Error(__stages(opts && opts.pipe).length
                ? "ml.dereference(" + JSON.stringify(String(ref)) + ", { pipe }) was not named in the script, so its value was not sent with it. Write the pointer as a literal and put a pipe the script computes on its value instead: ml.dereference('@tool:<id>').pipe(stages)."
                : "ml.dereference(" + JSON.stringify(String(ref)) + ") was not named in the script, so its value was not sent with it. Write the pointer as a literal (@tool:<id>) and run it again.");
            const r = e.r;
            if (r.error !== undefined && r.error !== null) throw new Error(r.error);
            if (r.warning) __C.warn(r.warning);
            return __mlIsoKit.isoValue(r, e.i, __chanAsk, (s) => __C.warn(s));
        },
        ...__mlIsoKit.helpers,
    };
    const ml = new Proxy(Object.freeze(__t0), { get(t, k) {
        if (typeof k === "symbol" || k === "then" || k === "toJSON") return undefined;
        if (k === "current") { if (__B.currentError) throw new Error(__B.currentError); if (__cur) return __cur; return __no(k); }
        if (k === "sh") return __sh ?? __no(k);
        if (k === "tasks") return __tasks ?? __no(k);
        if (k === "fs") return __fs ?? __no(k);
        if (k === "vars") return __vars ?? __no(k);
        if (k === "view") return __view ?? __no(k);
        if (k === "dynamicTools") return __dyn ?? __no(k);
        // A fresh copy each call, so a script that edits what it read changes nothing it reads next.
        if (k === "settings") return __B.settings ? () => JSON.parse(JSON.stringify(__B.settings)) : __no(k);
        return k in t ? t[k] : __no(k);
    }, set(_t, k) { if (k === "current" && __cur) throw new TypeError(__mlIsoKit.CURRENT_READ_ONLY); return false; },
    deleteProperty(_t, k) { if (k === "current" && __cur) throw new TypeError(__mlIsoKit.CURRENT_READ_ONLY); return true; } });
    const state = (globalThis.__mlState ??= {});
    ${takesPart(b.names) ? namesPrelude(n, b.names) : ""}
    // \`console\` is a parameter of the script bound to this collector, as in the main world (tools.ts): the world's own
    // console is never replaced, and a line after the call returns goes to it.
    const __logs = [], __M = ["log", "info", "warn", "error", "debug"], __N = console, __C = Object.create(null);
    for (const k of ${JSON.stringify(CONSOLE_FORWARDS)}) Object.defineProperty(__C, k, { configurable: true, enumerable: true, writable: true, value: (...a) => Reflect.apply(__N[k], __N, a) });
    let __c = 0, __d = 0, __on = true;
    for (const m of __M) Object.defineProperty(__C, m, { configurable: true, enumerable: true, writable: true, value: (...a) => { if (!__on) { Reflect.apply(__N[m], __N, a); return; } const __s = a.map((x) => { try { return typeof x === "string" ? x : JSON.stringify(x); } catch { return String(x); } }).join(" "); const __k = __s.length + (__logs.length || __d ? 1 : 0); if (__d || __c + __k > ${OUTPUT_CEILING}) { __d += __k; return; } __c += __k; __logs.push(__s); ${stream ? `try { const __t = __s + "\\n", __ts = Date.now(); ${stream}; } catch {}` : ""} } });
    try {
        const __v = await (async (ml, state, console) => ${inner})(ml, state, __C);
        const __vs = __v === undefined ? "(undefined)" : (typeof __v === "string" || __v instanceof String) ? String(__v) : (typeof Element !== "undefined" && __v instanceof Element) ? __v.outerHTML.slice(0, 2000) : (() => { try { return JSON.stringify(__v); } catch { return String(__v); } })();
        return { __mlWrapped: true, v: __vs, logs: __logs, dropped: __d${takesPart(b.names) ? `, names: ${endOwnNames(n)}` : ""} };
    } catch (e) {
        // The error's own text, never \`e.stack\`: its frames are the extension's file paths, which the model pays for and
        // cannot act on.
        let __e; try { __e = String(e); } catch { __e = "a value that cannot be printed"; }
        return { __mlWrapped: true, threw: __e, logs: __logs, dropped: __d${takesPart(b.names) ? `, names: ${endOwnNames(n)}` : ""} };
    } finally { __on = false; }
})()`;
}

/**
 * A script whose last top-level statement is an expression, with that statement returned: the value a main-world exec
 * gets from `eval` (tools.ts), which a function body would drop. Anything else, or a script that does not parse, as it
 * came.
 * @param code the script, pointers already expanded
 * @returns the script, its last expression statement made a `return`
 */
export function returnLastExpression(code: string): string {
    type Stmt = { type: string; start: number; end: number; expression?: { start: number; end: number }; directive?: string };
    let body: Stmt[];
    try { body = (parse(code, { ecmaVersion: "latest", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }) as unknown as { body: Stmt[] }).body; }
    catch { return code; }
    const last = body.filter((st) => st.type !== "EmptyStatement").at(-1);
    if (!last || last.type !== "ExpressionStatement" || !last.expression || last.directive !== undefined) return code;
    return `${code.slice(0, last.start)}return (${code.slice(last.expression.start, last.expression.end)});${code.slice(last.end)}`;
}

/** What a script that writes a view's template as bare JSX, in a form {@link execSource} does not read as a string, is told
 *  beside the engine's syntax error. */
export const VIEW_JSX_HINT = "JSX is not JavaScript here. ml.view.compile takes the template as a string, so put quotes or backticks around the whole arrow function.";

/** Whether a script failed to parse because of JSX outside quotes: the engine's error is a syntax error, which one path
 *  reports by its message alone ("Unexpected token '<'"), and the source stops parsing at a `<`. */
export function unquotedJsx(code: string, error: string): boolean {
    if (!/syntax ?error|unexpected token/i.test(error)) return false;
    const src = execSource(code, false).code;   // the script as written, its pointers expanded
    try { parse(src, { ecmaVersion: "latest", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }); return false; }
    catch (e) { const at = (e as { pos?: number }).pos; return typeof at === "number" && src[at] === "<"; }
}

/** The two forms, as `cdpEval` tries them: a trailing expression (its value), then a statement body that returns its
 *  last expression. A script that takes part in the run's names has been parsed, so its form is known and is both. */
const forms = (code: string, c: NamesCall | undefined, n: string): [string, string] => {
    const expr = code.trim().replace(/;\s*$/, "");
    if (!takesPart(c)) return [`(${expr})`, `{ ${returnLastExpression(code)}\n}`];
    const body = namesBody(c.names.form === "expression" ? expr : returnLastExpression(code), c, n);
    return [body, body];
};

type Wrapped = { __mlWrapped: true; v?: string; threw?: string; logs: string[]; dropped?: number; names?: NamesReport };

/** A wrapped value as the caller's result. */
function unwrap(w: Wrapped): IsolatedResult {
    const names = w.names ? { names: w.names } : {};
    if (w.threw !== undefined) return { ...names, error: `The exec threw: ${w.threw}${w.logs.length ? `\nconsole:\n${w.logs.join("\n")}` : ""}` };
    return { ...names, ok: true, value: w.v ?? "(undefined)", logs: Array.isArray(w.logs) ? w.logs : [], dropped: typeof w.dropped === "number" ? w.dropped : 0 };
}

const isWrapped = (x: unknown): x is Wrapped => !!x && typeof x === "object" && (x as Wrapped).__mlWrapped === true;

/** Whether `chrome.userScripts` can be used: present, and allowed (Chrome throws on access while the person's "Allow
 *  User Scripts" toggle is off). */
export async function userScriptsAvailable(): Promise<boolean> {
    try {
        const us = (chrome as unknown as { userScripts?: typeof chrome.userScripts }).userScripts;
        if (!us || typeof us.execute !== "function") return false;
        await us.getWorldConfigurations();
        return true;
    } catch { return false; }
}

/**
 * Run the script in a user-script world of the run's own (`wml-<runId>`), in one document only.
 * @param tabId the run's tab
 * @param documentId the top-frame document its route was decided for
 * @param runId the run, which names the world
 * @param code the approved source, pointer macros expanded
 * @param b what to bind
 * @param onStream the call's live-output sink
 * @param serve the call's pointer-read server (iso-channel.ts), or undefined when it has nothing to ask for
 */
export async function runInUserScriptWorld(tabId: number, documentId: string, runId: string, code: string, b: IsolatedBindings, onStream?: (text: string, ts?: number) => void, serve?: (req: unknown) => Promise<IsoAnswer>, hooks: IsoLeaseHooks = {}): Promise<IsolatedResult> {
    const us = chrome.userScripts;
    const worldId = `wml-${runId}`;
    const n = nonce();
    if (onStream) isoStreams.set(n, { tabId, push: onStream, onCovered: hooks.onCovered });
    if (serve) isoCalls.set(n, { tabId, documentId, worldId, serve, onCovered: hooks.onCovered });
    const stream = onStream ? `chrome.runtime.sendMessage({ type: "ISO_EXEC_STREAM", nonce: ${JSON.stringify(n)}, text: __t, ts: __ts })` : "";
    const ask = serve ? `((req) => chrome.runtime.sendMessage({ type: "ISO_EXEC_ASK", nonce: ${JSON.stringify(n)}, req }))` : "";
    const run = async (inner: string): Promise<unknown> => {
        if (hooks.stopped?.()) return undefined;
        const [res] = await us.execute({ target: { tabId, documentIds: [documentId] }, worldId, injectImmediately: true, js: [{ code: namedWrapper(inner, b, n, stream, ask, hooks) }] });
        return (res as { result?: unknown } | undefined)?.result;
    };
    try {
        await us.configureWorld({ worldId, messaging: !!onStream || !!serve });
        const [expr, body] = forms(code, b.names, n);
        // In this document only: a world on a later one never had this call.
        const key = b.names?.key;
        if (key && takesPart(b.names)) hooks.onNamesEnd?.(async () => {
            const [res] = await us.execute({ target: { tabId, documentIds: [documentId] }, worldId, injectImmediately: true, js: [{ code: endNamesCode(n, key) }] });
            return ((res as { result?: unknown } | undefined)?.result ?? undefined) as NamesReport | undefined;
        });
        let out: unknown;
        try { out = await run(expr); } catch { out = undefined; }
        if (!isWrapped(out) && hooks.stopped?.()) return { error: TURN_STOPPED };
        if (!isWrapped(out)) {
            // Not run, or stopped. Only a script that never started (the expression form did not parse), in the document
            // it was routed for, is tried again: a second run of one that started would repeat what it did, and a new
            // document is not the one the route was decided for.
            if (!(await stillOn(tabId, documentId))) return { error: "The exec stopped before it finished: the page navigated." };
            const [probe] = await us.execute({ target: { tabId, documentIds: [documentId] }, worldId, js: [{ code: "globalThis.__mlIsoStarted" }] });
            if ((probe as { result?: unknown } | undefined)?.result === n) return { error: "The exec stopped before it finished (did the page navigate?)." };
            out = await run(body);
        }
        return isWrapped(out) ? unwrap(out) : { error: "The exec could not run in its isolated world (a syntax error?)." };
    } catch (e) {
        return { error: `The isolated exec failed (${(e as Error)?.message || e}).` };
    } finally {
        isoStreams.delete(n);
        isoCalls.delete(n);
    }
}

/** The CDP binding an isolated world streams console lines through; scoped to that world's name, never the page's. */
const ISO_BINDING = "__mlIsoStream";

/**
 * Run the script in a CDP isolated world on the tab's top frame, created for this call, in one document only.
 * @param tabId the run's tab
 * @param documentId the top-frame document its route was decided for
 * @param runId the run, which names the world
 * @param code the approved source, pointer macros expanded
 * @param b what to bind
 * @param onStream the call's live-output sink
 * @param serve the call's pointer-read server (iso-channel.ts), or undefined when it has nothing to ask for
 */
export async function runInCdpWorld(tabId: number, documentId: string, runId: string, code: string, b: IsolatedBindings, onStream?: (text: string, ts?: number) => void, serve?: (req: unknown) => Promise<IsoAnswer>, hooks: IsoLeaseHooks = {}): Promise<IsolatedResult> {
    const at = await ensureDebuggerAttached(tabId, hooks.stopped ?? null);
    if ("error" in at) return { error: at.error === PRIVACY_REFUSAL || at.error === TURN_STOPPED ? at.error : `Couldn't attach the debugger to run exec in an isolated world (${at.error}).` };
    const target: chrome.debugger.Debuggee = { tabId };
    const worldName = `wml-${runId}`;
    const n = nonce();
    let contextId: number | undefined, bound = false;
    const onEvent = (src: chrome.debugger.Debuggee, method: string, params?: object) => {
        if (src.tabId !== tabId || method !== "Runtime.bindingCalled") return;
        const p = params as { name?: string; payload?: string; executionContextId?: number } | undefined;
        if (!p || p.name !== ISO_BINDING || contextId === undefined || p.executionContextId !== contextId) return;
        let m: { nonce?: string; text?: string; ts?: number; ask?: unknown; req?: unknown };
        try { m = JSON.parse(p.payload || "{}"); } catch { return; }
        if (!m || m.nonce !== n) return;
        // Privacy mode: nothing more is streamed or served to a world whose tab was covered while it ran (gate 2 is
        // letting go of the debugger, which ends it).
        if (coveredNow(tabId)) { hooks.onCovered?.(); return; }
        if (typeof m.text === "string" && m.text && onStream) { onStream(m.text, m.ts); return; }
        // A pointer read: answered into the same world, by context id, so nothing else sees it. A late answer (the world
        // gone with its document) fails quietly.
        if (serve && Number.isInteger(m.ask)) {
            const ctxNow = contextId;
            // A server that throws still answers, with its error, as onIsolatedMessage does: an unanswered read would
            // leave the script awaiting it for good.
            void serve(m.req).catch((e): IsoAnswer => ({ error: (e as Error)?.message || String(e) })).then((ans) => chrome.debugger.sendCommand(target, "Runtime.evaluate",
                { expression: `globalThis.__mlIsoAnswer(${JSON.stringify(m.ask)}, ${JSON.stringify(ans)})`, contextId: ctxNow })).catch(() => {});
        }
    };
    // Held until the finally: the idle timer must not detach under the pending evaluate (a detach rejects it while the
    // script runs on). The run's end, a Stop, a navigation or the tab's closing still detach.
    const release = holdDebugger(tabId);
    try {
        await chrome.debugger.sendCommand(target, "Runtime.enable");
        if (onStream || serve) {
            try {
                // Before the world exists, so it is installed there; named, so no other world (the page's) has it.
                await chrome.debugger.sendCommand(target, "Runtime.addBinding", { name: ISO_BINDING, executionContextName: worldName });
                chrome.debugger.onEvent.addListener(onEvent);
                bound = true;
            } catch { bound = false; }
        }
        const tree = await chrome.debugger.sendCommand(target, "Page.getFrameTree") as { frameTree?: { frame?: { id?: string } } };
        const frameId = tree?.frameTree?.frame?.id;
        if (!frameId) return { error: "The isolated exec could not find the page's frame." };
        const world = await chrome.debugger.sendCommand(target, "Page.createIsolatedWorld", { frameId, worldName, grantUniveralAccess: false }) as { executionContextId?: number };
        contextId = world?.executionContextId;
        if (contextId === undefined) return { error: "The isolated exec could not create its world." };
        hooks.onContext?.(contextId);
        // Created on whatever document the frame held; checked AFTER, so a world on any later document is refused (a
        // context dies with its document, so one created on the routed document cannot outlive it).
        if (!(await stillOn(tabId, documentId))) { contextId = undefined; return { error: "The exec did not run: the page navigated before it started." }; }
        const stream = bound && onStream ? `${ISO_BINDING}(JSON.stringify({ nonce: ${JSON.stringify(n)}, text: __t, ts: __ts }))` : "";
        // The binding carries a read out; the answer comes back by an evaluate in this context, to the pending promise.
        const ask = bound && serve ? `(() => { const P = new Map(); let k = 0; globalThis.__mlIsoAnswer = (id, r) => { const f = P.get(id); if (f) { P.delete(id); f(r); } }; return (req) => new Promise((res) => { const id = ++k; P.set(id, res); ${ISO_BINDING}(JSON.stringify({ nonce: ${JSON.stringify(n)}, ask: id, req })); }); })()` : "";
        type EvalResult = { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
        const evaluate = (inner: string) => chrome.debugger.sendCommand(target, "Runtime.evaluate",
            { expression: namedWrapper(inner, b, n, stream, ask, hooks), contextId, awaitPromise: true, returnByValue: true, userGesture: true }) as Promise<EvalResult>;
        const syntaxErr = (r: EvalResult) => /SyntaxError/.test(r?.exceptionDetails?.exception?.description || r?.exceptionDetails?.text || "");
        const [expr, body] = forms(code, b.names, n);
        if (hooks.stopped?.()) return { error: TURN_STOPPED };
        const inWorld = contextId;
        const key = b.names?.key;
        if (key && takesPart(b.names)) hooks.onNamesEnd?.(async () => {
            const r = await chrome.debugger.sendCommand(target, "Runtime.evaluate", { expression: endNamesCode(n, key), contextId: inWorld, returnByValue: true }) as EvalResult;
            return (r?.result?.value ?? undefined) as NamesReport | undefined;
        });
        let r = await evaluate(expr);
        if (syntaxErr(r)) { if (hooks.stopped?.()) return { error: TURN_STOPPED }; r = await evaluate(body); }
        // A description is V8's stack (the message, then its frames): only the message reaches the model.
        if (r?.exceptionDetails) return { error: `The exec threw: ${(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "error").split("\n    at ")[0]}` };
        const out = r?.result?.value;
        return isWrapped(out) ? unwrap(out) : { error: "The isolated exec returned nothing." };
    } catch (e) {
        // A world dies with its document, and the debugger then says only that the context is gone.
        if (!(await stillOn(tabId, documentId))) return { error: "The exec stopped before it finished: the page navigated." };
        return { error: `The isolated exec failed (${(e as Error)?.message || e}).` };
    } finally {
        release();
        if (bound) {
            chrome.debugger.onEvent.removeListener(onEvent);
            await chrome.debugger.sendCommand(target, "Runtime.removeBinding", { name: ISO_BINDING }).catch(() => {});
        }
        touchDebugger(tabId);
    }
}

/** What this browser offers for isolation now: user scripts if the person allowed them, else CDP if its setting is on
 *  and the debugger permission is held. */
export async function isolationAvailable(cdpOn: boolean): Promise<Isolation> {
    return { userScripts: await userScriptsAvailable(), cdp: cdpOn && await hasDebuggerPermission() };
}

/** Whether the page at `url` is on an approved origin now (the site-access lists; sw-site-access.ts). */
export async function pageApproved(url: string): Promise<boolean> {
    const g = grantableOrigin({ origin: (() => { try { return new URL(url).origin; } catch { return undefined; } })(), url, frameId: 0 });
    if ("refused" in g) return false;
    const d = await siteDecision(g.origin);
    return d === "always" || d === "session";
}

/** Each reason, as the note's clause. */
const WHY: Record<ExecReason, string> = {
    "unapproved-page": "this site is not approved for window.ml",
    current: "it reads ml.current",
    settings: "it reads ml.settings",
    sh: "it runs programs through ml.sh",
    tasks: "it reads or ends tasks through ml.tasks",
    fs: "it reads the session's files through ml.fs",
    vars: "it uses the run's values through ml.vars",
    view: "it compiles views through ml.view",
    "dynamic-tools": "it calls tools through ml.dynamicTools",
    pointer: "it reads pointer values",
    "kept-name": "it uses a name from an earlier exec",
    requested: "you asked for it",
    default: "it is the default here",
    plain: "",
};

type NavEvent = { addListener(fn: (d: { tabId: number; frameId: number; url: string }) => void): void };
// state: plumbing — who is told of a tab's new address, while an exec runs
const addressWatchers = new Set<(tabId: number, url: string) => void>();
// state: plumbing — the browser's events already listened to: one listener each, for every exec
const heardEvents = new WeakSet<NavEvent>();

/**
 * Tell `onUrl` each address the tab's top frame moves to, a change without a new document included, until the returned
 * function is called.
 */
function watchAddress(tabId: number, onUrl: (url: string) => void): () => void {
    const nav = globalThis.chrome?.webNavigation;
    for (const e of [nav?.onCommitted, nav?.onHistoryStateUpdated, nav?.onReferenceFragmentUpdated] as (NavEvent | undefined)[]) {
        if (!e || heardEvents.has(e)) continue;
        heardEvents.add(e);
        e.addListener((d) => { if (d.frameId === 0) for (const w of [...addressWatchers]) w(d.tabId, d.url); });
    }
    const watcher = (id: number, url: string): void => { if (id === tabId) onUrl(url); };
    addressWatchers.add(watcher);
    return () => { addressWatchers.delete(watcher); };
}

/** Does this call, as the script's world sent it, set or delete a variable (`ml.vars`)? */
const changesVars = (req: unknown): boolean => {
    const q = req as { op?: unknown; call?: unknown } | null | undefined;
    return q?.op === "vars" && (VARS_CHANGES as readonly unknown[]).includes(q.call);
};

/**
 * Run an approved exec of a worker-built run in an isolated world, and shape what it returns as the page's exec does.
 * @param o the call: its tab, the document its route was decided for (it runs there or nowhere), its run, the approved source, the mechanism and why, the pointer reads it names, and
 *   `current`, which makes `ml.current` for a script that names it (undefined: the run offers none)
 * @returns the tool result, with its In/Out renders and the one-line note on what differs from the page's world
 */
export async function runIsolatedExec(o: {
    tabId: number; documentId: string; runId: string; js: string; how: "userScripts" | "cdp"; reason: ExecReason; reads: readonly PreRead[];
    current?: () => Promise<CurrentSnapshot | undefined>; onStream?: (text: string, ts?: number) => void;
    /** The call's server (iso-channel.ts): given to the world only when a read was sent or `ml.sh` is bound, so a call
     *  with neither has no channel. */
    serve?: (req: unknown) => Promise<IsoAnswer>;
    /** `ml.sh` is bound: the server answers its calls for this exec's step. */
    sh?: boolean;
    /** `ml.tasks` is bound: the server answers its calls, with this exec as the waiting cell. */
    tasks?: boolean;
    /** `ml.vars` is bound: the server reads and sets the run's values. */
    vars?: boolean;
    /** `ml.fs` is bound: the server answers its reads of the run's session. */
    fs?: boolean;
    /** `ml.view` is bound: the server compiles its views for this exec's step. */
    view?: boolean;
    /** `ml.dynamicTools` is bound: the server asks for and performs the run's server tools for this exec's step. */
    dynamicTools?: boolean;
    /** Reads `ml.settings()`'s entries for a script that names it, in a run the worker built (undefined: none). */
    settings?: () => Promise<Record<string, unknown>>;
    /** The tag its sourceURL carries and who learns its CDP world's context: given by its lease (sw-exec-task.ts). */
    tag?: string;
    onContext?: (id: number) => void;
    /** Told where the script's own code begins in its wrapper: what a cancel's breakpoints start at. */
    onBody?: (at: SourcePlace) => void;
    /** Whether the call was stopped, read right before the script is sent: a stopped one is not. */
    stopped?: () => boolean;
    /** Where the scrub after the call (the step's hook, `forStored` for the render) would cut each clip of the console
     *  (sw-scrub.ts `cutSnapshot`): absent, the clips cut at their caps. */
    cut?: RawCut;
    /** The call's `maxChars`: the model's copy of the console and of the value is each cut to the cap it resolves to
     *  (`resolveOutputCap`), as a page-world exec's is. Absent, the default. */
    maxChars?: unknown;
    /** The call's record of page tool answers cut before the script received them, told after the result's own cut. */
    cuts?: AnswerCuts;
    /** The script's part in the run's names, and who is told what it left of them (js-scope.ts). */
    names?: NamesCall;
    onNames?: (r: NamesReport) => Promise<unknown>;
    /** Given what ends the script's names when it is stopped: they are recorded as at an end of its own. */
    atStop?: (end: () => Promise<void>) => void;
}): Promise<{ result: string; renderIn: RenderDescriptor; renderOut?: RenderDescriptor }> {
    const renderIn = execIn(o.js, true);
    // Privacy mode (PRIVACY_MODE.md, gate 4), judged by the run and not by its tab alone: refused before anything is read
    // for the world or sent to the tab.
    const refused = async (was = false): Promise<{ result: string; renderIn: RenderDescriptor } | null> =>
        was || await runCovered(o.runId, o.tabId) ? { result: privacyRefusal("isolated-exec", { tabId: o.tabId, runId: o.runId }), renderIn } : null;
    const before = await refused();
    if (before) return before;
    const b: IsolatedBindings = { reads: o.reads, ...(o.sh && o.serve ? { sh: true } : {}), ...(o.tasks && o.serve ? { tasks: true } : {}), ...(o.fs && o.serve ? { fs: true } : {}), ...(o.vars && o.serve ? { vars: true } : {}), ...(o.view && o.serve ? { view: true } : {}), ...(o.dynamicTools && o.serve ? { dynamicTools: true } : {}) };
    // Not read, not bound: a script whose settings cannot be read is told ml.settings is not available.
    if (o.settings) b.settings = await o.settings().catch(() => undefined);
    if (o.current) {
        try {
            const c = currentForExec(await o.current(), true);
            if (c && "error" in c) b.currentError = c.error; else if (c) b.current = c.value;
        } catch (e) { b.currentError = `ml.current could not be read (${(e as Error)?.message || e}).`; }
    }
    const { code, templates } = execSource(o.js, true);
    if (o.names) b.names = o.names;
    const serve = o.reads.some((r) => r.error === undefined) || b.sh || b.tasks || b.fs || b.vars || b.view || b.dynamicTools ? o.serve : undefined;
    // A run covered at any moment while its script runs gets no result, even when the cover has ended by then: the value
    // cannot be told apart from what was read under cover. Later calls and lines are judged afresh.
    let wasCovered = false;
    const covered = async (): Promise<boolean> => {
        const c = await runCovered(o.runId, o.tabId);
        if (c) wasCovered = true;
        return c;
    };
    // And each console line, at its delivery: one chain a call, so the lines keep their order and none comes after the result.
    let lines: Promise<void> = Promise.resolve();
    const onStream = o.onStream && ((text: string, ts?: number): void => {
        lines = lines.then(async () => { if (!await covered()) o.onStream!(text, ts); }).catch(() => { /* a sink that throws loses its line */ });
    });
    // Every change of the switch meanwhile is judged as well, by its value at that change, and every address the tab takes
    // (a page changes its own without ending the script): a cover no call and no line falls in counts too.
    let changes: Promise<unknown> = Promise.resolve();
    const judge = (j: Promise<boolean>): void => { const done = j.then((c) => { if (c) wasCovered = true; }); changes = changes.then(() => done); };
    const unwatch = onPrivacyChange((s) => judge(runCoveredBy(s, o.runId, o.tabId)));
    const unwatchNav = watchAddress(o.tabId, (url) => judge(runCovered(o.runId, o.tabId, [url])));
    // An exec that was covered at any moment leaves no name and stores no variable after it.
    const keepsNames = async (): Promise<boolean> => { await covered(); await changes; return !wasCovered; };
    // A stop's end of the names, judged by the run before the world is asked and before what it answered is kept. Names a
    // covered moment touched are not kept, as the result is not.
    const endAtStop = async (end: () => Promise<NamesReport | undefined>): Promise<void> => {
        if (await covered()) return;
        const left = await end();
        if (left && await keepsNames()) await o.onNames?.(left);
    };
    // Each call the script makes to the worker is judged by the run too, on both routes; one that changes a variable, by
    // what decides its names.
    const judged = serve && (async (req: unknown): Promise<IsoAnswer> =>
        (changesVars(req) ? !await keepsNames() : await covered()) ? { error: PRIVACY_REFUSAL } : serve(req));
    const hooks: IsoLeaseHooks = { ...(o.tag ? { tag: o.tag } : {}), ...(o.onContext ? { onContext: o.onContext } : {}), ...(o.onBody ? { onBody: o.onBody } : {}), ...(o.stopped ? { stopped: o.stopped } : {}), onCovered: () => { wasCovered = true; },
        // Undefined when the script had ended them itself: its own result brings them.
        ...(o.atStop ? { onNamesEnd: (end) => o.atStop!(() => endAtStop(end)) } : {}) };
    let r: Awaited<ReturnType<typeof runInCdpWorld>>;
    try { r = o.how === "userScripts" ? await runInUserScriptWorld(o.tabId, o.documentId, o.runId, code, b, onStream, judged, hooks) : await runInCdpWorld(o.tabId, o.documentId, o.runId, code, b, onStream, judged, hooks); }
    finally { unwatch(); unwatchNav(); }
    await changes;
    await lines;
    // A tab covered while the world ran: its result is dropped. The script itself is not stopped (a user-scripts world
    // cannot be, from outside; the CDP world ends when gate 2 lets go of the debugger), but nothing it found reaches the run.
    const after = await refused(wasCovered);
    if (after) return after;
    // A stopped script's own end changes no name: the Stop recorded what it had set (`endAtStop`).
    if (r.names && !o.stopped?.()) await o.onNames?.(r.names);
    const note = `${templates.length ? `${TEMPLATE_AS_STRING_NOTE}\n` : ""}(Ran in an isolated world because ${WHY[o.reason]}: it shares the page's DOM (clicks and reads work), but the page's own scripts and globals are not visible there; ml has only ${isolatedMembers(b).map((m) => `ml.${m}`).join(", ")}, and ml.queryAll does not cross closed shadow roots. If the page behaved differently, read what you need in a read-only exec and act in the next.)`;
    // A page global's miss, where the call could have run in the page's world: the one line that says how.
    const hint = "error" in r ? pageGlobalHint({ where: "isolated", reason: o.reason }, r.error) : "";
    // Not where the templates were read as strings: such a script parsed, and an error like this one is its own.
    const jsx = "error" in r && b.view && !templates.length && unquotedJsx(o.js, r.error) ? `\n${VIEW_JSX_HINT}` : "";
    const cuts = o.cuts?.text();
    const cutLines = cuts ? `\n\n${cuts}` : "";
    if ("error" in r) return { result: `Error: ${r.error}${hint ? `\n${hint}` : ""}${jsx}${cutLines}\n\n${note}`, renderIn, renderOut: { type: "exec-out", error: r.error } };
    const { cap, clamped } = resolveOutputCap("exec", o.maxChars);
    const kept = r.logs.join("\n");
    const v = clipValue(r.value, cap, UI_OUT_CAP, o.cut);
    const stdout = r.dropped ? `${kept}\n${ceilingNote(r.dropped)}` : kept;
    const text = r.logs.length ? `console:\n${clipOut(kept, cap, o.cut)}${r.dropped ? `\n${ceilingNote(r.dropped)}` : ""}\n\nvalue: ${v.model}` : v.model || EMPTY_TEXT;
    return {
        result: `${text}${clamped ? `\n\n${clampedNote(cap)}` : ""}${cutLines}\n\n${note}`, renderIn,
        // No console, no `stdout`: an empty one would stand before `value` as the copy the pointer keeps (`fullerOutCopy`).
        renderOut: { type: "exec-out", ...(stdout ? { stdout: clipHeadTail(stdout, UI_OUT_CAP, panelHead(cap), o.cut), seen: kept.length > cap && o.cut ? o.cut(kept, cap, "head") : Math.min(kept.length, cap) } : {}), ...(stdout.length > UI_OUT_CAP ? { capture: clipOut(stdout, UI_OUT_CAP, o.cut) } : {}), value: v.ui, ...(v.seen != null ? { valueSeen: v.seen } : {}) },
    };
}
