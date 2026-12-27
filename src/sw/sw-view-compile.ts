// sw-view-compile.ts — the worker's side of compiling a view: resolve the handle the run names, under the run's own
// claim, to the value the worker holds, check the template against it at both levels, and mint the view's id.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "Two levels", "What the model gets back" and "State". The value is read here and
// never leaves: the answer is ids, the required shape, the outline and errors, which carry kinds, key names and counts
// and no value. A handle the run does not hold (another session's, a forged one, a stored value the run's claim was
// refused) answers the one "unknown handle" text, so the answer is no oracle for what exists. Nothing is cached: the
// compiled tree and shape are recomputed from the source when needed, and the view id is derived, so this module keeps
// no state. The value is faked before level 2 reads it, as code's pointer reads are (ruling 133), so a key the answer
// lists is never a registered value. A run's code reaches it through `ml.view.compile` in an isolated exec (slice 1, PR 4).

import { withoutModelNotes } from "../sidebar/transcript/model-notes";
import type { TokenValue } from "../pointers/token-pipe";
import { isTokenShape, TOOL_NAME_SRC } from "../pointers/token-id";
import { UI_OUT_CAP } from "../contract/contract-chat";
import { checkTemplate } from "../view/view-compile";
import { checkAgainst } from "../view/view-value";
import { errorLine } from "../view/view-outline";
import { RENDER_TABLE_ROWS } from "../table/table-data";
import { bindTable, tableTotals, viewTooWide, VIEW_MAX_COLUMNS, type Totals } from "../view/view-table";
import { VIEW_MAX_CHARS, VIEW_MAX_ERRORS, type ViewError } from "../view/view-node";
import type { ViewCompileResult, ViewCompiled, ViewNotCompiled, ViewRecord } from "../contract/contract-view";
import type { IsoAnswer } from "./iso-channel";
import { fakeValue, FakedKeysClash, type FakedForm } from "../secret-fake";
import { type ViewMint, viewId } from "../view/view-id";
import { VIEW_NAME_NOT_KEPT, viewNameOf } from "../view/view-name";
/** Re-exported where PR 4 and its red-team rows import it from; the id itself is pure and lives in view-id.ts. */
export { viewId, type ViewMint };

/** What the worker reads a handle through: the run's own pointers, and the stored values the run holds. */
export interface HeldValues {
    /** The run's pointer under an id, or null when the run holds none (its store is the run's own; another run's is never asked). */
    pointer(id: string): TokenValue | null;
    /** The whole of a stored value the run holds; throws for one it does not hold or that is gone (`readStoredText`). */
    readStored(key: string): Promise<string>;
    /** The run's session's registered-secret forms with their fakes; null when they cannot be read, and then nothing is
     *  answered from the value (ruling 133: nothing unfaked crosses). */
    forms(): Promise<readonly FakedForm[] | null>;
    /** The id of a tool's latest output in the run's pointers, or null when it made none. Present only where a handle
     *  may name a tool (`compile_view`); without it a tool's name is no handle. */
    latestOf?(tool: string): string | null;
    /** Whether a text longer than `UI_OUT_CAP` is refused (`viewTooLong`): set by {@link heldValues} for `compile_view`
     *  and `ml.view.compile` alike, since the panel draws either's view against its copy of at most that many characters. */
    bounded?: boolean;
    /** The secret scrub at the crossing into model context (sw-scrub.ts `forModel`), which a view's name is checked
     *  against before it is kept. Without it no name is kept. */
    scrub?(text: string): Promise<{ changed: boolean }>;
}

/** The name a compile keeps: the cleaned one, or none when the scrub would change it as written or as cleaned. Cleaning
 *  alters a registered value (its case, a dropped character, the cut) into text the scrub no longer knows, so both are read. */
async function keptName(written: unknown, name: string | undefined, held: HeldValues): Promise<string | undefined> {
    if (!name || !held.scrub) return undefined;
    return (await held.scrub(String(written))).changed || (await held.scrub(name)).changed ? undefined : name;
}

/** Why a compile is withheld when the registered secrets cannot be read. */
export const VIEW_FORMS_UNREADABLE = "the registered secrets could not be read, so this compile is withheld";

/** Thrown by {@link refuseLongValue}: a stored text whose size alone says it is past what a view binds. */
class StoredTooLong extends Error {}

/**
 * The size check of a stored text's read for a compile, made on its byte count BEFORE any of it is read: a UTF-16 unit is at
 * most three bytes of UTF-8, so a text over `3 × UI_OUT_CAP` bytes is over `UI_OUT_CAP` characters whatever it holds.
 * @param {number} bytes The stored value's size.
 * @returns {void} Throws for one that is certainly too long, which {@link resolveHandle} answers with `viewTooLong`.
 */
export function refuseLongValue(bytes: number): void {
    if (bytes > 3 * UI_OUT_CAP) throw new StoredTooLong();
}

const HANDLE = /^@tool:(\S+)$/;

/** A tool-name alias, told from an id by shape (`TokenStore.resolveRef`). */
const ALIAS = new RegExp(`^@tool:(${TOOL_NAME_SRC})$`);

/** The refusal for a value longer than the copy a `| view:` embed draws against keeps (`UI_OUT_CAP`): a view compiled
 *  over it would always draw as plain output. */
export const viewTooLong = (handle: string, chars: number = UI_OUT_CAP): string =>
    `${handle} is longer than a view draws (${chars} chars); compile a view over a smaller output`;

/**
 * A handle as the compile binds it: a tool's name resolved to its latest output's id, where the run's values allow a
 * name, so the record a step keeps names one output and a later call of the same tool changes nothing it draws.
 * @param {string} handle The handle as the run wrote it.
 * @param {HeldValues} held The run's own pointers.
 * @returns {{ handle: string } | { error: string }} The `@tool:<id>` handle, or the error for a tool with no output.
 */
export function boundHandle(handle: string, held: HeldValues): { handle: string } | { error: string } {
    const m = ALIAS.exec(handle);
    if (!m || isTokenShape(m[1]) || !held.latestOf) return { handle };
    const id = held.latestOf(m[1]);
    return id ? { handle: `@tool:${id}` } : { error: unknownHandle(handle) };
}

/** The one text for a handle the run does not hold, whatever the reason. */
export function unknownHandle(handle: string): string {
    return `unknown handle ${handle}`;
}

/**
 * The value a handle names, for the run that names it: parsed JSON or a table bound as `{ columns, rows }`, or the
 * error the answer carries. A stored JSON whole is read under the run's claim; a pointer that holds only its preview is
 * read from the capture the run kept. A table binds the rows the pointer holds, which are the rows the panel draws, so
 * its stored whole is never read; `totals` carries the source's row count.
 * @param {string} handle The handle as the run wrote it.
 * @param {HeldValues} held The run's own pointers and stored values.
 * @returns {Promise<{ value: unknown; totals?: Totals } | { error: string }>} The value, or the error text, which carries no value.
 */
export async function resolveHandle(handle: string, held: HeldValues): Promise<{ value: unknown; totals?: Totals } | { error: string }> {
    const m = HANDLE.exec(handle);
    if (!m || !isTokenShape(m[1])) return { error: "a handle is one @tool:<id> string, as a step's result names it" };
    const p = held.pointer(m[1]);
    if (!p) return { error: unknownHandle(handle) };
    // The run loop types a pointer "table" from the table it stores on it, so a table pointer always holds one.
    if (p.kind === "table" && p.table) {
        if (p.table.columns.length > VIEW_MAX_COLUMNS) return { error: `${handle} ${viewTooWide(p.table.columns.length)}` };
        const { data, total } = bindTable({ columns: p.table.columns, rows: p.table.rows, rowCount: p.table.shape?.[0] });
        const f = await faked(handle, data, held);
        return "error" in f ? f : { value: f.value, totals: tableTotals(f.value, total) };
    }
    if (p.kind !== "json") return { error: `${handle} holds ${p.kind === "image" ? "an image" : p.kind}, not JSON or a table; a view binds a JSON value or a table` };
    let text: string;
    if (p.value) {
        try { text = await held.readStored(p.value); }
        catch (e) { return { error: e instanceof StoredTooLong ? viewTooLong(handle) : unknownHandle(handle) }; }
    // Without the notes written to the model alone, as the embed draws it: compile and draw read one text.
    } else text = withoutModelNotes(p.full ?? p.out);
    // Past the panel's copy (UI_OUT_CAP), the embed would have no whole value to draw against.
    if (held.bounded && text.length > UI_OUT_CAP) return { error: viewTooLong(handle) };
    let value: unknown;
    try { value = JSON.parse(text); }
    // The parser's message quotes the text it stopped at, which is the value: it is not passed on.
    catch { return { error: `${handle} does not hold one whole JSON value (its result was cut, or it is not JSON)` }; }
    return faked(handle, value, held);
}

/**
 * How many characters of value a compile over a handle reads at most, known before anything is read: what a read-only survey
 * is charged (`VIEW_STEPS_PER_TEMPLATE_CHAR`'s neighbour in readonly-exec/policy.ts). A stored whole counts as the longest a view binds.
 * @param {string} handle The handle as the run wrote it.
 * @param {HeldValues} held The run's own pointers.
 * @returns {number} The characters; 0 for a handle the run does not hold or a kind no view binds.
 */
export function boundSize(handle: string, held: HeldValues): number {
    const m = HANDLE.exec(handle);
    const p = m && isTokenShape(m[1]) ? held.pointer(m[1]) : null;
    if (!p) return 0;
    if (p.kind === "table" && p.table) {
        if (p.table.columns.length > VIEW_MAX_COLUMNS) return 0;
        let n = 0;
        for (const r of p.table.rows.slice(0, RENDER_TABLE_ROWS)) for (const c of r) n += typeof c === "string" ? c.length + 1 : 8;
        return n;
    }
    return p.kind !== "json" ? 0 : p.value ? UI_OUT_CAP : Math.min((p.full ?? p.out).length, UI_OUT_CAP);
}

/** The value as the compile reads it: faked as code reads a pointer (ruling 133), keys and column names included, before
 *  anything reads it, so a key that is a registered value lists as its fake. A registered NAME is not a form and passes
 *  unchanged, as on the pointer-read path. */
async function faked(handle: string, value: unknown, held: HeldValues): Promise<{ value: unknown } | { error: string }> {
    const forms = await held.forms().catch(() => null);
    if (!forms) return { error: VIEW_FORMS_UNREADABLE };
    try { return { value: fakeValue(value, forms) }; }
    catch (e) { if (e instanceof FakedKeysClash) return { error: `${handle}: ${e.message}` }; throw e; }
}

/**
 * Compile a template against a handle: both levels, in one answer. With an error about the handle, level 1's errors
 * still come back with it; level 2 runs only on a value the run holds. A tool's name, where `held` allows one, is
 * bound to its latest output first, and the answer and the view id carry that output's id.
 * @param {string} template The TSX text.
 * @param {string} written The handle as the run wrote it.
 * @param {ViewMint} mint Where the view is minted.
 * @param {HeldValues} held The run's own pointers and stored values.
 * @param {unknown} [named] The name the call gave the view, as written. One that cannot be a name is the compile's one error.
 * @returns {Promise<ViewCompileResult>} The compiled record, or the first errors and how many more.
 */
export async function compileView(template: string, written: string, mint: ViewMint, held: HeldValues, named?: unknown): Promise<ViewCompileResult> {
    const nm = viewNameOf(named);
    if ("error" in nm) return notCompiled([{ line: 0, col: 0, endLine: 0, endCol: 0, text: nm.error }]);
    const l1 = checkTemplate(template);
    const b = boundHandle(written, held);
    if ("error" in b) return notCompiled([{ line: 0, col: 0, endLine: 0, endCol: 0, text: b.error }, ...l1.errors]);
    const handle = b.handle;
    const r = await resolveHandle(handle, held);
    if ("error" in r) return notCompiled([{ line: 0, col: 0, endLine: 0, endCol: 0, text: r.error }, ...l1.errors]);
    const l2 = checkAgainst(l1, r.value, r.totals);
    if (l2.errors.length || l2.requires === undefined || l2.draws === undefined) return notCompiled(l2.errors);
    const name = await keptName(named, nm.name, held);
    return { view: viewId(mint, template, handle), handle, ...(name ? { name } : nm.name ? { note: VIEW_NAME_NOT_KEPT } : {}), requires: l2.requires, draws: l2.draws };
}

function notCompiled(errors: ViewError[]): ViewNotCompiled {
    return {
        errors: errors.slice(0, VIEW_MAX_ERRORS).map(e => ({ line: e.line, col: e.col, text: e.text })),
        more: Math.max(0, errors.length - VIEW_MAX_ERRORS),
    };
}

/**
 * The answer as text, for the tool form: the compiled record's three lines, or the error lines.
 * @param {ViewCompileResult} r What compiling answered.
 * @returns {string} `compiled @view:<id> for @tool:<id>`, for a named view how to embed it by name or that no name was kept, `requires …`, `draws …`; or `not compiled, N errors` and the lines.
 */
export function compileAnswerText(r: ViewCompileResult): string {
    if ("view" in r) return `compiled ${r.view} for ${r.handle}\n${r.name ? `name ${r.name}, embed it with ![caption](@view:${r.name})\n` : r.note ? `${r.note}\n` : ""}requires ${r.requires}\ndraws ${r.draws}`;
    const total = r.errors.length + r.more;
    return [`not compiled, ${total} error${total === 1 ? "" : "s"}`, ...r.errors.map(errorLine), ...(r.more ? [`+${r.more} more`] : [])].join("\n");
}

/** The most text of a compile's errors the note below quotes; an error past it is left out whole, never cut. */
const UNREAD_ERRORS_CHARS = 600;

/** A text as Python prints it inside a dict or list (`repr`), without the quotes round it: an apostrophe is escaped only
 *  when the text holds a double quote too. */
const printedInPython = (text: string): string => {
    const t = text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r");
    return t.includes('"') ? t.replace(/'/g, "\\'") : t;
};

/**
 * The line an exec's result ends with when a compile in it failed or was refused and the result does not say so: a
 * failed compile returns `{ errors }`, and a refused call that is not awaited rejects unseen, so either script reads as
 * one that made its view. A failure is not repeated when the result already shows any of its errors, as printed or
 * inside a JSON string. One parenthesised line, so `withoutModelNotes` takes it off again where a view reads the exec's result
 * as JSON.
 * @param {(ViewCompileResult | { error: string })[]} answers What each compile of the exec answered, in order; `{ error }` for a refused call.
 * @param {string} result The exec's result, as the model gets it.
 * @param {boolean} [cell] A python_exec cell's: said in Python's words, and an error its result holds in a printed string
 *   (`printedInPython`) is shown too.
 * @returns {string} The note, or "" when every failure is in the result.
 */
export function unreadErrorsNote(answers: (ViewCompileResult | { error: string })[], result: string, cell = false): string {
    const shown = (text: string): boolean => result.includes(text) || result.includes(JSON.stringify(text).slice(1, -1)) || (cell && result.includes(printedInPython(text)));
    const unread = answers.map((r): ViewCompileResult => "error" in r ? { errors: [{ line: 0, col: 0, text: r.error }], more: 0 } : r).filter((r): r is ViewNotCompiled => !compiled(r) && !r.errors.some(e => shown(e.text)));
    if (!unread.length) return "";
    const lines: string[] = [];
    let used = 0;
    for (const line of unread.flatMap(r => r.errors.map(errorLine))) {
        if (line.includes("\n") || used + line.length > UNREAD_ERRORS_CHARS) continue;
        lines.push(line);
        used += line.length;
    }
    const n = unread.length;
    return `(${n === 1 ? "An ml.view.compile call" : `${n} ml.view.compile calls`} in this ${cell ? "cell" : "exec"} did not compile and made no view${lines.length ? `: ${lines.join("; ").replace(/\.$/, "")}` : ""}. ${cell ? "End the cell with" : "Use return await"} ml.view.compile(...) to see its answer.)`;
}

/**
 * An exec's channel server that also keeps the answer of each `ml.view` request, for {@link unreadErrorsNote}: a
 * request is kept when it arrives, so one the script did not wait for can still be waited for after it ends.
 * @param {Promise<IsoAnswer>[]} into Where the answers are kept.
 * @param {(req: unknown) => Promise<IsoAnswer>} serve The exec's server.
 * @returns {(req: unknown) => Promise<IsoAnswer>} The same server.
 */
export function noteViewAsks(into: Promise<IsoAnswer>[], serve: (req: unknown) => Promise<IsoAnswer>): (req: unknown) => Promise<IsoAnswer> {
    return (req) => {
        const a = serve(req);
        if ((req as { op?: unknown } | null)?.op === "view") into.push(a.catch((e) => ({ error: (e as Error)?.message || String(e) })));
        return a;
    };
}

/** Whether a result compiled. */
export const compiled = (r: ViewCompileResult): r is ViewCompiled => "view" in r;

/** What {@link heldValues} reads a run's pointers through: a store's own resolver, which says how it resolved. */
export interface PointerStore {
    resolveRef(ref: string): { value: TokenValue | null; via: "id" | "tool" | "label" };
}

/**
 * The values a run holds, for a compile: a pointer by its exact id only, never by a label as `TokenStore.get` also
 * resolves, so a handle binds only the value the code named; a tool's name only with `forTool`, bound to its latest
 * output's id before anything is read; the stored values the run holds; the session's registered-secret forms.
 * @param {PointerStore} store The run's pointer store (`sessionTokens(runId)`).
 * @param {(key: string) => Promise<string>} readStored A stored value's whole, under the run's claim (`readStoredText(key, runId)`).
 * @param {() => Promise<readonly FakedForm[] | null>} forms The session's forms (`sessionFakeForms(runId)`).
 * @param {boolean} [forTool] For `compile_view`: a tool's name is a handle, meaning its latest output, resolved as
 *   `TokenStore.resolveRef` resolves one (the compile then binds that output's id).
 * @returns {HeldValues} What `compileView` reads through; a text longer than `UI_OUT_CAP` is refused, whichever form asks.
 */
export function heldValues(store: PointerStore, readStored: (key: string) => Promise<string>, forms: () => Promise<readonly FakedForm[] | null>, forTool?: boolean): HeldValues {
    return {
        pointer: (id) => { const r = store.resolveRef(id); return r.via === "id" ? r.value : null; },
        readStored,
        forms,
        bounded: true,
        ...(forTool ? { latestOf: (tool: string) => { const r = store.resolveRef(tool); return r.via === "tool" && r.value ? r.value.id : null; } } : {}),
    };
}

/**
 * `ml.view.compile` for one exec: each call compiles against the run's held values and is minted at the exec's step
 * with its index among this exec's calls, so two calls in one cell differ; a replay of the cell mints the same ids
 * where it compiles the same template and handle, and new ones where it does not.
 * @param {{ runHash: string; seq: number }} at The run and the step's sequence number.
 * @param {HeldValues} held The run's held values.
 * @returns {(template: string, handle: string, name?: unknown) => Promise<ViewCompileResult>} The exec's compile. `name`: a
 *  name to embed the view by, `![caption](@view:<name>)`, beside its id. a-z, 0-9, `_` and `-`; spaces become `-` and upper
 *  case becomes lower. The result's `name` is the spelling to write. The latest view under a name is the one later messages draw.
 */
export function viewCallFor(at: { runHash: string; seq: number }, held: HeldValues, minted?: (r: ViewCompileResult, template: string, handle: string, n: number, name: unknown) => void): (template: string, handle: string, name?: unknown) => Promise<ViewCompileResult> {
    let n = 0;
    return async (template, handle, name) => {
        const k = n++;
        const r = await compileView(template, handle, { runHash: at.runHash, seq: at.seq, n: k }, held, name);
        minted?.(r, template, handle, k, name);
        return r;
    };
}

/**
 * The saved record of a view a step compiled, or null: none for a refused compile, none for a template or handle the
 * secret scrub would change, and none for a view whose name the compile did not keep (`keptName`), so the record never holds a registered value the step's own text would not show (the
 * embed then draws as plain output). Docs/spec/PROVENANCE_TEMPLATES.md, "State".
 * @param {ViewCompileResult} r The compile's result.
 * @param {string} template The template as compiled.
 * @param {string} handle The handle as compiled.
 * @param {number} n The call's place within the step.
 * @param {(text: string) => Promise<{ changed: boolean }>} scrub The scrub at the crossing into model context (sw-scrub.ts `forModel`).
 * @param {unknown} [named] The name the call gave, as written.
 * @returns {Promise<ViewRecord | null>} The record.
 */
export async function viewRecordOf(r: ViewCompileResult, template: string, handle: string, n: number, scrub: (text: string) => Promise<{ changed: boolean }>, named?: unknown): Promise<ViewRecord | null> {
    if (!compiled(r) || template.length > VIEW_MAX_CHARS) return null;
    const asked = viewNameOf(named);
    if ("error" in asked || asked.name !== r.name) return null;
    if ((await scrub(template)).changed || (await scrub(handle)).changed) return null;
    return { view: r.view, template, handle, n, ...(r.name ? { name: r.name } : {}) };
}
