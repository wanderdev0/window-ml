// exec-routing.ts — where an approved exec of a worker-built run runs: the page's world, an isolated world, or nowhere.

// A script run in the page's main world shares a realm with every script on the page, so whatever it is handed there is
// the page's too: the pointer values it names, `ml.current` (docs/spec/SITE_ACCESS.md, part 4), and the process host
// behind `ml.sh`, whose output the page would read and whose calls it could make (docs/spec/SHELL.md), the run's tasks
// behind `ml.tasks`, whose results the page would read and which it could end (docs/spec/ASYNC_CALLS.md "(b)"), and the session's
// files behind `ml.fs` (docs/spec/FILE_ATTACHMENTS.md, "`ml.fs`"), and its values behind `ml.vars` (docs/spec/ONE_EXECUTOR.md). Such a script, and
// every approved exec on a page the person has not approved, runs in a world of its own instead. Everything else runs
// in the world the call names (`world`), else the default world: the main world, which is full parity with how the
// page's own scripts see it, unless the build or the stored setting makes it the isolated one. With the function surface
// on, a script that names `ml.dynamicTools` is routed as one that names `ml.sh` is.

import { execSource } from "./exec-source";
import { namedReads } from "../pointers/named-reads";
import type { ExecWorld } from "../contract/contract-config";

/** What an approved exec's source asks for, read lexically. A miss is safe: what a script does not name literally is
 *  not sent with it (named-reads.ts), and the main world has no `ml.current`, so it fails there rather than leaking. */
export interface ExecNames { current: boolean; pointers: boolean; sh: boolean; tasks: boolean; settings: boolean; fs: boolean; vars: boolean; view: boolean }

/** Read what a script names. */
export function execNames(js: string): ExecNames {
    const { code, expansions } = execSource(js, true);
    return {
        current: /\bml\s*\.\s*current\b/.test(code),
        // The person's settings (docs/spec/MODEL_SETTINGS.md): read only in a world of the run's own, like ml.current.
        settings: /\bml\s*\.\s*settings\b/.test(code),
        // `ml["sh"]` and a destructured `{ sh }` are misses, and safe ones: the main world has no `ml.sh` to reach.
        sh: /\bml\s*\.\s*sh\b/.test(code),
        // The run's tasks: the same misses, as safe, since the main world has no `ml.tasks`.
        tasks: /\bml\s*\.\s*tasks\b/.test(code),
        // The session's files (FILE_ATTACHMENTS.md, "`ml.fs`"): the same misses, as safe, since the main world has no `ml.fs`.
        fs: /\bml\s*\.\s*fs\b/.test(code),
        // The run's named values (ONE_EXECUTOR.md, section 4): the same misses, as safe, since the main world has no `ml.vars`.
        vars: /\bml\s*\.\s*vars\b/.test(code),
        // Compiling a view (PROVENANCE_TEMPLATES.md, "Where it is reachable"): the same misses, as safe, since the main
        // world has no `ml.view`.
        view: /\bml\s*\.\s*view\b/.test(code),
        pointers: expansions.length > 0 || namedReads(code).length > 0 || /\bml\s*\.\s*dereference\s*\(/.test(code),
    };
}

/**
 * Whether a script names `ml.dynamicTools` (FUNCTION_SURFACE.md, "`ml.dynamicTools`"), read as {@link execNames} reads.
 * Not one of its names: it counts only where the function surface is on (`WorldAsk.surface`), and there it decides the
 * route, whether the world binds the member, and whether the read-only survey puts the script to the person.
 * @param js the script
 */
export function namesDynamicTools(js: string): boolean {
    return /\bml\s*\.\s*dynamicTools\b/.test(execSource(js, true).code);
}

/** The mechanisms this browser offers for running a script in a world of its own, in order of preference. */
export interface Isolation { userScripts: boolean; cdp: boolean }

/** Every reason a route can give, as a runtime list, so a test can place each one (`surveyMayEnterPage`). */
export const EXEC_REASONS = ["plain", "current", "settings", "sh", "tasks", "fs", "vars", "view", "dynamic-tools", "pointer", "unapproved-page", "kept-name", "requested", "default"] as const;

/** Why a route was taken, for the execution log and the note the model is given. `requested`: the call's `world`;
 *  `default`: the default world, isolated. */
export type ExecReason = typeof EXEC_REASONS[number];

/** Where one approved exec runs. `main` with a `note` is the approved-page fallback when no isolation is available. */
export type ExecRoute =
    | { where: "main"; reason: ExecReason; note?: string }
    | { where: "isolated"; how: "userScripts" | "cdp"; reason: ExecReason }
    | { where: "refused"; reason: ExecReason; result: string };

/** The sentence a refused or fallen-back exec names as the remedy. */
const ENABLE = "Turn on Debugger-based actions, or allow user scripts, in window.ml Settings → Advanced → \"Debugger-based actions and user scripts\"";

/** Why policy keeps a script out of the page's world, as a `world: "page"` refusal says it. */
const FORCED: Record<"current" | "settings" | "sh" | "tasks" | "fs" | "vars" | "view" | "dynamic-tools" | "pointer" | "unapproved-page", string> = {
    current: "it reads ml.current",
    settings: "it reads ml.settings",
    sh: "it runs programs through ml.sh",
    tasks: "it reads or ends tasks through ml.tasks",
    fs: "it reads the session's files through ml.fs",
    vars: "it uses the run's values through ml.vars",
    view: "it compiles views through ml.view",
    "dynamic-tools": "it calls tools through ml.dynamicTools",
    pointer: "it reads pointer values",
    "unapproved-page": "this site is not approved for window.ml",
};

/** What the call asked for, and the default for a call that asks nothing. */
export interface WorldAsk {
    world?: unknown; defaultWorld?: ExecWorld;
    /** The function surface is on for this run, so `ml.dynamicTools` is one of the members only an isolated world is given;
     *  not given, it is off. */
    surface?: boolean;
    /** A name of an earlier exec's the script uses or deletes (js-names-plan.ts `keptNameIn`): it lives in the isolated
     *  world only, so the script runs there. */
    keptName?: string;
}

/**
 * Decide where an approved exec of a worker-built run runs.
 *
 * POLICY first: isolated when the page is not approved (whatever the script names), or when the script names
 * `ml.current`, `ml.sh`, `ml.tasks`, `ml.fs`, `ml.vars`, `ml.view` or a pointer, and `world: "page"` never overrides it (refused, with why). With no isolation
 * available: refused on an unapproved page and for `ml.current`, `ml.sh`, `ml.tasks`, `ml.fs`, `ml.vars` and `ml.view` (which the main world never has); a pointer-naming script on
 * an approved page runs in the main world as before, with a note (owner's decision, 2026-10-08), unless the call asked
 * for `world: "isolated"`. With the function surface on, `ml.dynamicTools` is treated as `ml.sh` is.
 *
 * Then a KEPT NAME (docs/spec/ONE_EXECUTOR.md section 9): isolated, or refused, never the page's world.
 *
 * Then the CALL: `world: "isolated"` runs isolated or is refused, never downgraded to the main world; `world: "page"`
 * runs in the main world. A call without `world` takes the default: isolated where available, else the main world as
 * before (owner's decision, 2026-10-14: a default is not a request).
 * @param js the approved source
 * @param approvedPage whether the tab's origin is approved now
 * @param iso what this browser offers
 * @param ask the call's `world`, the default world (`page` when not given), and whether the function surface is on
 * @returns the route
 */
export function routeExec(js: string, approvedPage: boolean, iso: Isolation, ask: WorldAsk = {}): ExecRoute {
    // null is omitted: some OpenAI-compatible models send null for an optional field.
    const world = ask.world === null ? undefined : ask.world, defaultWorld = ask.defaultWorld ?? "page";
    if (world !== undefined && world !== "page" && world !== "isolated")
        return { where: "refused", reason: "requested", result: `Error: world must be "page" or "isolated", or omitted.` };
    const names = execNames(js);
    const forced = !approvedPage ? "unapproved-page" : names.sh ? "sh" : names.tasks ? "tasks" : names.fs ? "fs" : names.vars ? "vars" : names.view ? "view" : ask.surface === true && namesDynamicTools(js) ? "dynamic-tools" : names.current ? "current" : names.settings ? "settings" : names.pointers ? "pointer" : null;
    const kept = ask.keptName;
    const noKept = (): ExecRoute => ({ where: "refused", reason: "kept-name", result: `Error: \`${kept}\` is kept from an earlier exec, and no isolated world is available to read it in. Nothing ran. Declare it again.` });
    const isolated = (reason: ExecReason): ExecRoute | null =>
        iso.userScripts ? { where: "isolated", how: "userScripts", reason } : iso.cdp ? { where: "isolated", how: "cdp", reason } : null;
    const unavailable = (reason: ExecReason): ExecRoute =>
        ({ where: "refused", reason, result: `Error: world "isolated" was asked for and no isolated world is available, so this exec did not run. ${ENABLE}, or omit world.` });
    if (forced) {
        if (world === "page")
            return { where: "refused", reason: forced, result: `Error: world "page" is refused here: ${FORCED[forced]}, so this exec runs only in an isolated world. Omit world.` };
        const r = isolated(forced);
        if (r) return r;
        if (world === "isolated") return unavailable(forced);
        // The page's world has the pointer script's fallback, and none of the run's names.
        if (forced === "pointer" && kept !== undefined) return noKept();
        if (forced === "pointer")
            return { where: "main", reason: forced, note: `(Ran in the page's own world, where its scripts can read the pointer values it was sent: no isolated world is available. ${ENABLE} to isolate it. A stored text was sent as its preview; the dereference tool or a read-only exec reads the whole.)` };
        return {
            where: "refused", reason: forced,
            result: forced === "current"
                ? `Error: this exec reads ml.current, which only an isolated world is given, and none is available. Read ml.current in a read-only exec and act on the page in the next. ${ENABLE}.`
                : forced === "settings"
                ? `Error: this exec reads ml.settings, which only an isolated world is given, and none is available. change_setting still works, and its result names the old value. ${ENABLE}.`
                : forced === "sh"
                ? `Error: this exec runs programs through ml.sh, which only an isolated world is given, and none is available. ${ENABLE}.`
                : forced === "tasks"
                ? `Error: this exec reads or ends tasks through ml.tasks, which only an isolated world is given, and none is available. The task tool awaits, tails and cancels them. ${ENABLE}.`
                : forced === "view"
                ? `Error: this exec compiles views through ml.view, which only an isolated world is given, and none is available. ${ENABLE}.`
                : forced === "vars"
                ? `Error: this exec uses the run's values through ml.vars, which only an isolated world is given, and none is available. python_exec reads and sets them too. ${ENABLE}.`
                : forced === "dynamic-tools"
                ? `Error: this exec calls tools through ml.dynamicTools, which only an isolated world is given, and none is available. ${ENABLE}.`
                : forced === "fs"
                ? `Error: this exec reads the session's files through ml.fs, which only an isolated world is given, and none is available. python_exec reads them at /files. ${ENABLE}.`
                : `Error: this page's site is not approved for window.ml, so an approved exec runs here only in an isolated world, and none is available. ${ENABLE}, or use the other tools.`,
        };
    }
    if (kept !== undefined) {
        if (world === "page")
            return { where: "refused", reason: "kept-name", result: `Error: \`${kept}\` is kept from an earlier exec, and world: "page" has no such names. Nothing ran. Omit world, or declare it again.` };
        return isolated("kept-name") ?? noKept();
    }
    if (world === "page") return { where: "main", reason: "requested" };
    if (world === "isolated") return isolated("requested") ?? unavailable("requested");
    if (defaultWorld === "isolated") return isolated("default") ?? { where: "main", reason: "plain" };
    return { where: "main", reason: "plain" };
}

/** Isolation as if every mechanism were available, for a decision made on the script alone. */
const ANY_ISOLATION: Isolation = { userScripts: true, cdp: true };

/**
 * Whether a read-only survey of a worker-built run's exec may be handed to the page to evaluate, decided on the SCRIPT
 * alone: only one whose route reason is `plain`. The page's mediated interpreter lives in its main world, so a script
 * naming `ml.sh`, `ml.current` or a pointer never goes there, whatever the setting or the browser offers; nor, with the
 * function surface on, one naming `ml.dynamicTools`; nor one a reason added later reads off the script. The page's approval is not consulted: on an unapproved page the person's own
 * run keeps its survey (the site, not the script, is what is unapproved), and the exec itself is routed by `routeExec`.
 * @param js the exec's source
 * @param surface whether the function surface is on for the run
 * @param keptName a name of an earlier exec's it uses: never the page's to see
 */
export function surveyMayEnterPage(js: string, surface = false, keptName?: string): boolean {
    return routeExec(js, true, ANY_ISOLATION, { surface, keptName }).reason === "plain";
}

/** The one line an isolated exec's failure adds when the page's world was open to it: what it read is likely a global
 *  of the page's, which only that world has. */
export const PAGE_GLOBAL_HINT = `Page globals need world: "page".`;

/** The same line for an exec that ran isolated for a kept name, which the page's world would not have. */
export const PAGE_GLOBAL_KEPT_HINT = `Page globals need world: "page", which has no names from earlier execs.`;

/**
 * The hint for an isolated exec's error, or "" when there is none: only for a route the call could have taken to the
 * page's world (`requested` or `default`; never one policy isolated, where `world: "page"` is refused), and only for
 * the errors a missing page global throws.
 * @param route the route the exec ran on
 * @param error the error it reported
 */
export function pageGlobalHint(route: { where: string; reason: ExecReason }, error: string): string {
    if (route.where === "isolated" && route.reason === "kept-name") return /\bis not defined\b/.test(error) ? PAGE_GLOBAL_KEPT_HINT : "";
    if (route.where !== "isolated" || (route.reason !== "requested" && route.reason !== "default")) return "";
    return /\bis not defined\b|Cannot read properties of undefined/.test(error) ? PAGE_GLOBAL_HINT : "";
}

/**
 * A call's arguments without `world`, `expect_ms` and `on_ask`, for what goes to the page: the worker routes the call, so the page is
 * not told which world was asked for, nor the estimate and the option only an isolated exec's lease reads.
 * @param args the call's arguments
 */
export function withoutWorld(args: Record<string, unknown>): Record<string, unknown> {
    if (!("world" in args) && !("expect_ms" in args) && !("on_ask" in args)) return args;   // null too: it is removed, as omitted
    // `expect_ms` and `on_ask` are the worker's (sw-exec-task.ts): the page's exec never detaches, and is told of neither.
    const { world: _world, expect_ms: _expect, on_ask: _onAsk, ...rest } = args;
    return rest;
}

/** What the approval card says when a call's `world` sends it somewhere other than where an exec without one would run.
 *  User-facing text (owner-approved strings). */
export const WORLD_CARD = {
    main: "Runs in the page's own world, where the page's scripts can see and change it.",
    isolated: "Runs in an isolated world, hidden from the page's scripts.",
} as const;

/**
 * The approval card's line for an exec whose `world` moves it away from where the default would run it, or "" when it
 * lands where an exec without `world` would (or is refused, which is decided before any card). Under an isolated default
 * this is what shows a person that the model, perhaps steered by the page, asked for the page's world.
 * @param asked the route with the call's `world`
 * @param byDefault the route of the same script without one
 */
export function worldCardNote(asked: ExecRoute, byDefault: ExecRoute): string {
    if (asked.where === byDefault.where || asked.where === "refused") return "";
    return WORLD_CARD[asked.where];
}
