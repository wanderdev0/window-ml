// Parsing + resolving `@tool:<id>` references embedded in an agent's final answer (see docs/spec/TOOL_TOKENS.md).
//
// The model references a tool output it saw with one of two markdown forms whose URL is the token:
//   • `![label](@tool:e7ed9fa:out)` — IMAGE syntax = EMBED: the output EXPANDS IN PLACE (a table/image/value).
//     We use image syntax deliberately: the model already knows `![](…)` means "insert this content here", so
//     the macro is self-evident — no need to keep telling it "this isn't a clickable link".
//   • `[label](@tool:e7ed9fa:out)` — LINK syntax = LINK: renders as a clickable link that jumps to the output
//     (the source step), showing `label` as the link text rather than expanding the output inline.
// (`:in` cites the call/code, `:out` the result; `| fmt` is a render override, e.g. `latex`.) This module is the
// PURE core every surface (HUD card, sidebar, export sinks) shares; rendering lives in the surfaces (DOM-free here).
//   • splitAnswer  — cut the answer markdown into prose + token segments, GRAMMAR-GATED so only a real token is
//                    ever special-cased (a garbled / hallucinated-looking link just stays prose = ordinary markdown).
//   • resolveTokenStep — map a token id back to THIS run's step by the token the loop MINTED onto it.

/** One piece of a split answer: literal markdown, or a resolved-later token reference. `embed` = image form
 *  (`![…]`, expand in place); else the link form (`[…]`, a clickable jump to the output). */
import { CITABLE_BUILTINS } from "../tools/tool-registry";
import { TOKEN_HEX_SRC, TOOL_NAME_SRC, isTokenShape } from "./token-id";
import { drawnCitations } from "./citation-mention";
import { isViewRef, VIEW_REF_SRC } from "../view/view-name";

export type AnswerSegment =
    | { kind: "prose"; text: string }
    | { kind: "token"; embed: boolean; label: string; id: string; slot: "in" | "out"; fmt?: string; view?: string; bare?: true };

// The shape treated as a token: an OPTIONAL leading `!` (embed) + `[label](@tool:<id>[:in|:out][ | <fmt>])`. The id
// is EITHER a 6-hex minted token (util.toolToken) OR a TOOL-NAME ALIAS (`python_exec`, `exec`, …) the model wrote
// instead — models routinely reference "the last python_exec output" by NAME, never having seen the hex id (a
// citable builtin mints its token silently, without opting in). A 6-hex id is always a token; a NON-hex alias is a
// token ONLY when a caller-supplied `isAlias(name)` confirms that tool actually ran (else it's ordinary markdown,
// left as prose — the grammar gate). A bare `@tool:`, a normal link, etc. never match. `g` for matchAll; built
// fresh each call so no shared lastIndex state.
// The cast is one lowercase word, or `view:<id>` naming a compiled view (docs/spec/PROVENANCE_TEMPLATES.md,
// "Applying a compiled view"): a view id has a pointer id's shape, and the form counts only as an EMBED of an
// output by its minted id (`![caption](@tool:<id> | view:<id>)`). The id may keep the `@view:` its compile's answer writes
// (`| view:@view:<id>`), which says the same. Any other spelling of it stays prose.
// The BARE view form `![caption](@view:<id>)` (group 7) names a compiled view alone: the surface finds the view's record
// in this run and draws it over the output the record names (a segment with `bare`, and no `id` of its own). Only as
// an embed, with a well-formed id and nothing after it; the link form, a pipe or a slot stays prose.
// A label starts at its own bracket: it holds none, so an unclosed one before it (`on [0, 1) see [9](…)`) stays text.
// In both forms the view may be written by its NAME instead (view-name.ts); what has an id's form is an id.
// Two spellings are read as the bare view form only when the caller's `isView` says this session has that view:
// `![caption](view:<id or name>)` (group 8), and `![caption](@tool:<id>)` where the id is a view's and no output's.
const tokenLinkRe = (): RegExp => new RegExp(`(!?)\\[([^\\[\\]]*)\\]\\((?:@tool:(${TOKEN_HEX_SRC}|${TOOL_NAME_SRC})(?::(in|out))?(?:\\s*\\|\\s*(?:view:(?:@view:)?(${VIEW_REF_SRC})|([a-z][a-z0-9]*)))?|@view:(${VIEW_REF_SRC})|view:(${VIEW_REF_SRC}))\\)`, "g");
const isHex6 = (s: string): boolean => isTokenShape(s);
/** Whether a match wrote `| view:` in a form that is not a view embed, and so is no token at all. */
const badViewForm = (m: RegExpMatchArray): boolean =>
    m[5] !== undefined && (m[1] !== "!" || m[4] === "in" || !isHex6(m[3]) || !isViewRef(m[5]));
/** Whether a match is the bare view form written as one: an embed with a well-formed view id. */
const bareView = (m: RegExpMatchArray): boolean => m[7] !== undefined && m[1] === "!" && isViewRef(m[7]);

/** Whether this session has the view `ref` names; for `asOutput`, a ref written as an output's id (`@tool:<ref>`), also that no output has that id. */
export type IsView = (ref: string, asOutput: boolean) => boolean;
/** The view a match names in one of the two spellings only a session's own view is read from, or undefined. */
const ownView = (m: RegExpMatchArray, isView?: IsView): string | undefined => {
    if (!isView || m[1] !== "!") return undefined;
    if (m[8] !== undefined) return isViewRef(m[8]) && isView(m[8], false) ? m[8] : undefined;
    return m[3] !== undefined && isHex6(m[3]) && m[4] !== "in" && m[5] === undefined && m[6] === undefined && isView(m[3], true) ? m[3] : undefined;
};

/** Every citation written in `md`, drawn or only mentioned, in order. */
function candidates(md: string, isAlias: (name: string) => boolean, isView?: IsView): RegExpMatchArray[] {
    // A view embed names the output by its minted id, as an embed of its result, and the view by a well-formed id:
    // anything else written with `| view:` is not a token (an alias, `:in`, the link form, a bad check character).
    return [...md.matchAll(tokenLinkRe())].filter((m) => m[8] !== undefined ? ownView(m, isView) !== undefined : m[7] !== undefined ? bareView(m) : !badViewForm(m) && (isHex6(m[3]) || isAlias(m[3])));
}
/** Which of the citations written in `md` are drawn, by their place in that order. */
function drawnPlaces(md: string, isAlias: (name: string) => boolean, isView?: IsView): Set<number> {
    const spans = candidates(md, isAlias, isView).map((m): [number, number] => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
    const drawn = drawnCitations(md, spans);
    return new Set(spans.flatMap((s, i) => drawn.has(s) ? [i] : []));
}
/** The citations of `md` that are DRAWN, in order: each written as a token (`isAlias` confirms a tool name) and used, not mentioned (citation-mention.ts). What every reader below starts from, so none disagrees. */
function citations(md: string, isAlias: (name: string) => boolean, among?: string, isView?: IsView): RegExpMatchArray[] {
    const found = candidates(md, isAlias, isView);
    const spans = found.map((m): [number, number] => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
    const also = among === undefined ? null : drawnPlaces(among, isAlias, isView);
    const drawn = drawnCitations(md, also ? spans.filter((_, i) => also.has(i)) : spans);
    return found.filter((_, i) => drawn.has(spans[i]));
}

/**
 * Split answer markdown into prose + token segments. A 6-hex token always splits; a non-hex TOOL-NAME alias splits
 * only when `isAlias(name)` confirms that tool ran (accommodating `@tool:python_exec`). Everything else — a
 * malformed id with no such tool, a bare `@tool:`, a normal link — stays `prose`. No tokens → one prose segment.
 * `among` is the reply as written, when `md` is it with its open Markdown closed (streaming-md.tsx): only a citation drawn there is drawn here.
 * `isView` confirms a view of this session, for the two spellings read as `@view:` only then; without it they are what they were.
 */
export function splitAnswer(md: string, isAlias?: (name: string) => boolean, among?: string, isView?: IsView): AnswerSegment[] {
    const out: AnswerSegment[] = [];
    let last = 0;
    for (const m of citations(md, (name) => !!isAlias?.(name), among, isView)) {
        const [full, bang, label, id, slot, view, fmt] = m, bare = m[7] ?? ownView(m, isView);
        const at = m.index ?? 0;
        if (at > last) out.push({ kind: "prose", text: md.slice(last, at) });
        last = at + full.length;
        if (bare !== undefined) out.push({ kind: "token", embed: true, label: label || "", id: "", slot: "out", view: bare, bare: true });
        else out.push({ kind: "token", embed: bang === "!", label: label || "", id, slot: (slot as "in" | "out") || "out", ...(fmt ? { fmt } : {}), ...(view ? { view } : {}) });
    }
    if (last < md.length) out.push({ kind: "prose", text: md.slice(last) });
    return out.length ? out : [{ kind: "prose", text: md }];
}

/** Does this answer contain at least one real `@tool` token? (Lets a surface skip the split/toggle entirely.)
 *  Same gates as `splitAnswer`: pass `isAlias` so a tool-name alias counts, and `isView` so a view's other spellings do. */
export const hasTokens = (md: string, isAlias?: (name: string) => boolean, isView?: IsView): boolean =>
    splitAnswer(md, isAlias, undefined, isView).some(s => s.kind === "token");

/** The set of tool-output ids referenced in a piece of markdown (the model's final answer) — EMBED or LINK form,
 *  hex OR a tool-name alias `isAlias` confirms, exactly the ones {@link splitAnswer} draws given the same `isAlias`. Used to DEDUP the bottom-of-answer render (an output shown inline shouldn't also be
 *  appended) and to drive `res.outputs`; an alias that resolves to no render is harmlessly skipped downstream. */
export function tokenIdsIn(md: string, isAlias?: (name: string) => boolean): Set<string> {
    const ids = new Set<string>();
    // The same rule as `splitAnswer`, or a citation that is only MENTIONED would still dedup the
    // bottom-of-answer render — removing an output on the strength of a mention that never showed it.
    // The bare view form names no output id of its own: its record does, and only the surface reads records.
    for (const m of citations(md || "", (name) => !!isAlias?.(name))) if (m[3] !== undefined) ids.add(m[3]);
    return ids;
}

/**
 * Resolve a token ref to its item: an EXACT minted-id match first (`idOf(it) === ref`), else a TOOL-NAME ALIAS →
 * the LAST item that tool produced with a minted id (`toolOf(it) === ref`). The alias accommodates the model
 * naming `@tool:python_exec` = "the last python_exec output" — a friendly reference whose intent is unambiguous
 * (it never saw the hex id). Returns null when nothing matches — a hallucinated ref → an "unresolved" chip.
 */
export function resolveToken<T>(ref: string, items: readonly T[], idOf: (t: T) => string | undefined, toolOf: (t: T) => string | undefined, aliasScope?: readonly T[]): T | null {
    // An EXACT minted id anchors ONE specific step — search the WHOLE run, since a hex id is a permanent
    // reference that a LATER turn's answer can legitimately point back at (it never drifts). Only the coarse
    // tool-name ALIAS ("that tool's latest call") is narrowed by `aliasScope` (a single turn/block's steps), so
    // a prior answer's alias resolves within its own turn instead of drifting to a later call.
    for (const it of items) if (idOf(it) === ref) return it;
    let alias: T | null = null;
    for (const it of (aliasScope ?? items)) if (idOf(it) && toolOf(it) === ref) alias = it;   // LAST tool-name match that has a token
    return alias;
}

/**
 * Find the step a token id refers to by the token the loop MINTED onto that step (`st.token`), or — for a
 * tool-name alias — the LAST step of that tool. An exact hex id is matched against ALL `steps` (it anchors a
 * specific step in any turn); a tool-name alias is narrowed to `aliasScope` when given (the citing turn's
 * steps), so it doesn't drift to a later turn's call. Returns null when nothing matches. (See {@link resolveToken}.)
 */
export function resolveTokenStep<T extends { token?: string; tool?: string }>(id: string, steps: readonly T[], aliasScope?: readonly T[]): T | null {
    return resolveToken(id, steps, s => s.token, s => s.tool, aliasScope);
}

/** What the citations in one text of a run stand for: which tool names count as citations, and the call each id or name means. */
export interface CitedCalls<T> {
    /** Whether a tool name written `@tool:<name>` is a citation: the tool ran in reach of the text, or it is a citable builtin of ours. */
    isAlias: (name: string) => boolean;
    /** The call an id or a name means, or null when none does. */
    resolve: (id: string) => T | null;
}

/** The one rule for a tool NAME cited in a run's text, which every reader of an answer uses: it means that tool's last
 *  tokened call at or before the text's own step (`atStep`), so a later turn's call never changes what an earlier text
 *  shows. A minted id means its one call, in any turn. A citable builtin with no such call is still a citation, an
 *  unresolved one; a site's own tool with none is text as written, since the name alone says nothing about it.
 *  @param atStep the step the text arrived at (`answers[].atStep`); omitted, the whole run is in reach */
export function citedCalls<T extends { token?: string; tool?: string; step?: number }>(steps: readonly T[], atStep?: number): CitedCalls<T> {
    const reach = atStep === undefined ? steps : steps.filter((s) => (s.step ?? 0) <= atStep);
    return {
        isAlias: (name) => CITABLE_BUILTINS.has(name) || reach.some((s) => s.tool === name && !!s.token),
        resolve: (id) => resolveTokenStep(id, steps, reach),
    };
}

/** The last step in reach of what the call `seq` wrote (its code, its claim about a revision): the one before the call's own, since a reply is written before its calls run. Undefined, so the whole run, when no step has that `seq`. */
export function stepBefore(steps: readonly { seq?: number; step?: number }[], seq?: number): number | undefined {
    const own = seq === undefined ? undefined : steps.find((s) => s.seq === seq)?.step;
    return own === undefined ? undefined : own - 1;
}

/** Each tool NAME `md` cites, once and in order, with the minted id of the call it means (null: none). A citation by id is not listed: it names its call itself. */
export function citedNames<T extends { token?: string; tool?: string; step?: number }>(md: string, calls: CitedCalls<T>): { name: string; token: string | null }[] {
    return [...tokenIdsIn(md, calls.isAlias)].filter((id) => !isHex6(id)).map((name) => ({ name, token: calls.resolve(name)?.token ?? null }));
}

/** Remove from an ANSWER SET anything the model already showed inline in its prose.
 *
 *  The model routinely does both: it embeds `![table](@tool:a1b2c3f:out)` mid-sentence AND calls the `answer`
 *  tool with the same output. Rendering the answer set underneath then shows the table twice — once where it
 *  was quoted and once appended at the end of the turn.
 *
 *  Identity is the resolved STEP, never the raw id: the prose may cite the hex while the answer set holds the
 *  tool-NAME alias (or the other way round), and comparing the strings would miss that they are the same
 *  output. `resolve` maps an id to whatever identifies the step it points at.
 *
 *  Returns the answer markdown with the duplicated citations dropped — which may be empty, meaning the whole
 *  set was already shown inline and the block should not render at all. */
export function answerWithoutShown(
    answerMd: string,
    shownMd: string,
    resolve: (id: string) => unknown,
    isAlias?: (name: string) => boolean,
): string {
    const shown = new Set<unknown>();
    for (const id of tokenIdsIn(shownMd, isAlias)) { const step = resolve(id); if (step != null) shown.add(step); }
    if (!shown.size) return answerMd;
    return splitAnswer(answerMd, isAlias)
        .filter(seg => {
            if (seg.kind !== "token" || seg.bare) return true;
            const step = resolve(seg.id);
            return step == null || !shown.has(step);
        })
        .map(seg => (seg.kind === "prose" ? seg.text : seg.bare ? `![${seg.label}](@view:${seg.view})` : `${seg.embed ? "!" : ""}[${seg.label}](@tool:${seg.id}:${seg.slot}${seg.view ? ` | view:${seg.view}` : seg.fmt ? ` | ${seg.fmt}` : ""})`))
        .join("");
}
