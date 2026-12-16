// survey-hints.ts — the hints in tool results and page notes that name a survey tool, worded from the run's offer.

// A hint names tools for the model's next step ("Re-run look/findByText to see the result."). Under the function
// surface (docs/spec/FUNCTION_SURFACE.md) a run may not be offered some of them; the hint then names what the run has.
// Only names that declare a function form (`hasFunctionForm`, the tool registry) are checked: every other name stays
// verbatim, so a run offered every tool (the switch off) reads today's text byte for byte. A name the run lacks is
// replaced by a survey in `exec` when `exec` is offered, and dropped when it is not.

import { hasFunctionForm } from "./tool-registry";

/** Whether the run offers a tool by that name (`ToolContext.hasTool`, or the run's tool list). */
export type HasTool = (name: string) => boolean;

/** Every tool is offered: the default, which words every hint as it read before the function surface. */
export const OFFERS_ALL: HasTool = () => true;

/**
 * The offer a tool context carries: the run's whole offer (`offers`, a worker-run tool's context) or its toolset
 * (`hasTool`), or every tool when it carries neither (a context built for one call, a test).
 * @param ctx the tool's context
 * @returns whether the run offers a tool
 */
export const offerOf = (ctx?: { hasTool?: (name: string) => boolean; offers?: (name: string) => boolean } | null): HasTool =>
    ctx?.offers ?? (ctx?.hasTool ? (n) => ctx.hasTool!(n) : OFFERS_ALL);

/**
 * A hint as the tail of a sentence before it: a space and the hint, or nothing when it is empty.
 * @param hint the hint
 * @returns " " + hint, or ""
 */
export const spaced = (hint: string): string => (hint ? ` ${hint}` : "");

/** The named tools a run keeps, and whether a survey in exec stands in for one it lacks. */
interface Via { kept: string[]; code: boolean; whole: boolean }

/**
 * Split a hint's named tools by the run's offer.
 * @param names the tools the hint names, in its order
 * @param has whether the run offers a tool
 * @returns the names kept, whether exec stands in, and whether nothing changed
 */
function via(names: readonly string[], has: HasTool): Via {
    const kept = names.filter((n) => !hasFunctionForm(n) || has(n));
    const lacks = kept.length < names.length;
    return { kept, code: lacks && has("exec"), whole: !lacks };
}

/** The hint kinds, each worded from the run's offer: `resee` takes what there is to see, and `look` and `findByText`
 *  (or `look`, `countMatches` and `findByText`, after a scroll) as the tools it names. */
export const SURVEY_HINTS = Object.freeze({
    /**
     * "Re-run look/findByText to see {what}." after an action.
     * @param what what there is to see ("the result", "any newly loaded content")
     * @param has the run's offer
     * @param names the tools named, in order
     * @returns the sentence, or "" when the run has none of them and no exec
     */
    resee(what: string, has: HasTool, names: readonly string[] = ["look", "findByText"]): string {
        const v = via(names, has);
        if (v.whole) return `Re-run ${names.join("/")} to see ${what}.`;
        if (v.kept.length) return `Re-run ${v.kept.join("/")}${v.code ? " or survey again in exec" : ""} to see ${what}.`;
        return v.code ? `Survey again in exec to see ${what}.` : "";
    },
    /**
     * The tail of "(verify was requested, but no vision model is available to capture the result — read it with
     * look/findByText next.)".
     * @param has the run's offer
     * @returns " — read it with … next" or ""
     */
    readNext(has: HasTool): string {
        const v = via(["look", "findByText"], has);
        if (v.whole) return " — read it with look/findByText next";
        const how = [...v.kept, ...(v.code ? ["an exec survey"] : [])];
        return how.length ? ` — read it with ${how.join(" or ")} next` : "";
    },
    /**
     * The clause of "check where you are (pageInfo) before acting".
     * @param has the run's offer
     * @returns "check where you are (…) before acting"
     */
    where(has: HasTool): string {
        const v = via(["pageInfo"], has);
        if (v.whole) return "check where you are (pageInfo) before acting";
        return v.code ? "check where you are (`location.href` in exec) before acting" : "check where you are before acting";
    },
    /**
     * The sentence "Verify the CURRENT page (look / findByText)" after a navigation mid-call.
     * @param has the run's offer
     * @returns the sentence, without its full stop
     */
    afterNav(has: HasTool): string {
        const v = via(["look", "findByText"], has);
        if (v.whole) return "Verify the CURRENT page (look / findByText)";
        const how = v.kept.join(" / ") + (v.code ? (v.kept.length ? ", or survey it in exec" : "survey it in exec") : "");
        return how ? `Verify the CURRENT page (${how})` : "Verify the CURRENT page";
    },
    /**
     * The parenthesis of a DOM legend's heading: "(use these selectors with click/type/findByText)".
     * @param has the run's offer
     * @returns the parenthesis
     */
    legend(has: HasTool): string {
        const v = via(["click", "type", "findByText"], has);
        if (v.whole) return "(use these selectors with click/type/findByText)";
        return `(use these selectors with ${v.kept.join("/")}${v.code ? ", or in exec" : ""})`;
    },
});
