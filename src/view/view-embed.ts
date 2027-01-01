// view-embed.ts — a `| view:` embed in an answer, resolved: the view a step of this run recorded, checked again against
// the output the embed cites, and drawn, or the one line saying why it is shown as plain output instead.

// docs/spec/PROVENANCE_TEMPLATES.md, "Applying a compiled view", "Compile versus fallback" and "State". Pure, so the
// sidebar, the chat page and the tests draw the same thing. The authority for which view an id names is the id itself:
// a step's record counts only when `viewId` mints exactly that id from the run's hash, the step's seq, the record's
// place, template and handle, so neither a result's text nor a model-written id can make a view. A view is drawn
// whole or not at all: any doubt (the saved copy is cut or is not JSON, the template no longer compiles, the value no
// longer fits) falls back to the output as the answer draws it without the cast.

import type { ViewRecord } from "../contract/contract-view";
import { checkTemplate } from "./view-compile";
import { viewId } from "./view-id";
import { cleanViewName } from "./view-name";
import { isTokenShape } from "../pointers/token-id";
import { checkAgainst } from "./view-value";
import { errorLine } from "./view-outline";
import { renderView, UNKNOWN_ORIGIN, viewOriginOf, type Drawn, type ViewOrigin } from "./view-render";
import { VIEW_EMBEDS_PER_ANSWER } from "./view-node";
import { bindTable, tableTotals, VIEW_MAX_COLUMNS, type TableSource, type Totals } from "./view-table";

/** The most views one answer draws, re-exported where the embed code and its tests have always read it. */
export { VIEW_EMBEDS_PER_ANSWER };

/** The longest reason a fallback line quotes from a check error, in UTF-16 code units: an error names key names, and a
 *  value's keys are a page's text. */
export const VIEW_WHY_MAX_CHARS = 200;

/** A step as the resolver reads it: its sequence number, its place in the session and the views its host recorded. */
export interface StepWithViews {
    seq?: number;
    step?: number;
    /** When the step's last event came (epoch ms). */
    ts?: number;
    views?: readonly ViewRecord[];
}

/**
 * The record of the view an embed names, from this run's own steps: the one whose id is what `viewId` mints from it. A
 * reference with an id's form is an id and never a name. Any other is a name, cleaned as the compile cleaned it: the LATEST
 * view so named, of those compiled by the time of the message that embeds it, so a name used again leaves an earlier message's
 * view as it was. A detached call's view counts from when it ARRIVED (`ViewRecord.arrived`), not from its step: a task that
 * ends after an answer changes nothing in that answer, and one stamped the same moment counts as after it. A name has no authority of its own: its record passes the same id check.
 * @param {readonly StepWithViews[]} steps The run's steps.
 * @param {string} runHash The run's hash, as the worker minted with it.
 * @param {string} ref The view id or name the embed wrote, without `@view:`.
 * @param {number} [atStep] The step the embedding message arrived at (`answers[].atStep`); without it every step counts.
 * @param {number} [atTs] When the embedding message came (epoch ms), which a detached call's view is placed by.
 * @returns {ViewRecord | null} The record, or null when no step of the run compiled that view.
 */
export function findViewRecord(steps: readonly StepWithViews[], runHash: string, ref: string, atStep?: number, atTs?: number): ViewRecord | null {
    const clean = cleanViewName(ref);
    if (!clean) return null;
    const name = isTokenShape(clean) ? undefined : clean;
    let found: { r: ViewRecord; seq: number; ts?: number } | null = null;
    for (const s of steps) {
        if (typeof s.seq !== "number" || !Array.isArray(s.views)) continue;
        for (const r of s.views) {
            if (!r || typeof r.view !== "string" || (name === undefined ? r.view !== `@view:${clean}` : r.name !== name) || typeof r.template !== "string" || typeof r.handle !== "string" || typeof r.n !== "number") continue;
            if (viewId({ runHash, seq: s.seq, n: r.n }, r.template, r.handle) !== r.view) continue;
            if (name === undefined) return r;
            if (atStep !== undefined && typeof s.step === "number" && s.step > atStep) continue;
            if (atTs !== undefined && r.arrived !== undefined && r.arrived >= atTs) continue;
            // In step order, except where either came late: then in the order they reached the run.
            const ts = r.arrived ?? s.ts;
            const byTime = found && (r.arrived !== undefined || found.r.arrived !== undefined) && ts !== undefined && found.ts !== undefined && ts !== found.ts;
            if (!found || (byTime ? ts! > found.ts! : s.seq > found.seq || (s.seq === found.seq && r.n > found.r.n))) found = { r, seq: s.seq, ts };
        }
    }
    return found?.r ?? null;
}

/**
 * The gate an answer's reader passes for a view written another way (`view:<name>`, `@tool:<view id>`; answer-tokens.ts):
 * whether a step of this session recorded the view, and for one written as an output's id, that no step's output has that id.
 * @param {readonly (StepWithViews & { token?: string })[]} steps The session's steps.
 * @param {string} runHash The run's hash, as the worker minted with it.
 * @param {number} [atStep] The step the embedding message arrived at, as {@link findViewRecord} takes it.
 * @param {number} [atTs] When the embedding message came, as {@link findViewRecord} takes it.
 * @returns {(ref: string, asOutput: boolean) => boolean} The gate.
 */
export const ownViews = (steps: readonly (StepWithViews & { token?: string })[], runHash: string, atStep?: number, atTs?: number) => (ref: string, asOutput: boolean): boolean =>
    !(asOutput && steps.some((s) => s.token === ref)) && !!findViewRecord(steps, runHash, ref, atStep, atTs);

/**
 * The origin of the output an embed cites, read from the STORED step the record's handle names: the same class rule the
 * compile applies (`viewOriginOf`), so sidebar and chat page draw what the worker compiled. A step with no tool is COMPUTED.
 * @param {{ tool?: string; step: number; localStep?: number; seq?: number } | null | undefined} step The cited step.
 * @returns {ViewOrigin} The origin.
 */
export function stepOrigin(step: { tool?: string; step: number; localStep?: number; seq?: number } | null | undefined): ViewOrigin {
    return step ? viewOriginOf(step.tool, { step: step.localStep ?? step.step, ...(step.seq !== undefined ? { seq: step.seq } : {}) }) : UNKNOWN_ORIGIN;
}

/** What drawing an embed answers: the drawn view, or the reason it is shown as plain output. */
export type EmbedDraw = { drawn: Drawn } | { why: string };

/** The fallback line for an id or a name no step of this run compiled. */
export const viewNotInSession = (id: string): string => `view @view:${id} is not in this session, shown as plain output`;
/** The fallback line for a view over a JSON output past the panel's copy (`UI_OUT_CAP`), which the step keeps no copy of to
 *  draw against (`AgentStep.viewCopyChars`). */
export const viewTooLargeToDraw = (id: string, chars: number): string =>
    `this output is ${chars.toLocaleString("en-US")} characters, too large to draw here, so view @view:${id} is shown as plain output`;
/** The fallback line for an answer past `VIEW_EMBEDS_PER_ANSWER`. */
export const viewPastCap = (id: string): string =>
    `this answer embeds more than ${VIEW_EMBEDS_PER_ANSWER} views, so view @view:${id} is shown as plain output`;

/** A check error cut to `VIEW_WHY_MAX_CHARS`, never inside a surrogate pair. */
function capWhy(s: string): string {
    if (s.length <= VIEW_WHY_MAX_CHARS) return s;
    let end = VIEW_WHY_MAX_CHARS;
    if (/[\uD800-\uDBFF]/.test(s[end - 1])) end--;
    return `${s.slice(0, end)}…`;
}

/**
 * Draw a recorded view against the output an embed cites, checked again first: a table output is bound as the compile
 * bound it, any other saved copy must be one whole JSON value, and the template must still compile and fit it, or the embed is drawn as plain output with the reason.
 * @param {ViewRecord} rec The view's record.
 * @param {string} id The view id, without `@view:`.
 * @param {string | undefined | TableSource} saved The cited output's saved text, or its table where its render is one.
 * @param {ViewOrigin} [origin] Where the cited output came from ({@link stepOrigin}); COMPUTED when not given.
 * @returns {EmbedDraw} The drawn view, or why not.
 */
export function drawViewEmbed(rec: ViewRecord, id: string, saved: string | undefined | TableSource, origin: ViewOrigin = UNKNOWN_ORIGIN): EmbedDraw {
    let value: unknown, totals: Totals | undefined;
    if (typeof saved === "object") {
        try {
            if (saved.columns.length > VIEW_MAX_COLUMNS) return { why: `this output has ${saved.columns.length} columns, more than a view draws, so view @view:${id} is shown as plain output` };
            const b = bindTable(saved);
            value = b.data;
            totals = tableTotals(b.data, b.total);
        } catch { return { why: `this output's table could not be read, so view @view:${id} is shown as plain output` }; }
    } else try { value = JSON.parse(saved ?? ""); }
    catch { return { why: `this output's saved copy is not one whole JSON value, so view @view:${id} is shown as plain output` }; }
    const l1 = checkTemplate(rec.template);
    if (l1.errors.length || !l1.tree) return { why: `view @view:${id} does not compile in this version, shown as plain output` };
    const l2 = checkAgainst(l1, value, totals);
    if (l2.errors.length) return { why: `view @view:${id} does not fit this output (${capWhy(errorLine(l2.errors[0]))}), shown as plain output` };
    // The render throws only where the check passed and it should not have: drawn as plain output, never half drawn.
    try { return { drawn: renderView(l1.tree, value, origin, totals) }; }
    catch { return { why: `view @view:${id} could not be drawn, shown as plain output` }; }
}
