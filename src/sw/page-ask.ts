// page-ask.ts — the facts of the card for a call to a tool a page offered, built by the worker from the run's own record (docs/spec/FUNCTION_SURFACE.md, "The ask"; slice C).

// UNREACHED until the routes slice: nothing calls {@link pageAskFacts} yet, and no "page" ask is raised. The `@page` route
// raises it through `raiseAsk` (sw-asks.ts) beside `SERVER_ASK_KIND`, with `kind` {@link PAGE_ASK_KIND}, these facts and
// the judgement's reason as the ask's `why`; the card is drawn from `src/page-ask.ts` by `src/sidebar/transcript/page-ask-card.tsx`.

import { fakeValue, type FakedForm } from "../secret-fake";
import { isBuiltinTool } from "../tools/tool-registry";
import type { AskWhy } from "../contract";
import type { PageAskFacts } from "../page-ask";
import { pageRuleSource } from "../page-rule-source";
import { pageToolDescriptor } from "./page-descriptor";
import type { PageTools } from "./page-tools-read";

export { PAGE_ASK_KIND, type PageAskFacts } from "../page-ask";

/** What the builder may be told beyond the record: whether a name is one of the server's tools (it only picks an extra line). */
export interface PageAskOptions { isServerTool?: (name: string) => boolean }

/** Whether a string is an origin as `new URL(...).origin` writes one: no path, no opaque `null`. */
function isOrigin(s: unknown): s is string {
    if (typeof s !== "string" || s === "null") return false;
    try { return new URL(s).origin === s; } catch { return false; }
}

/**
 * The facts of a page-tool call's card: the origin, the tool's name, the arguments as the page will receive them, the
 * registered secrets they hold (the secret's name beside its fake, never its value), the reason the call asks and the
 * literals a policy from the card would pin. Every field comes from the worker. The page's own `render` and every other
 * field it wrote are not read.
 *
 * THE ORIGIN IS THE RUN'S STORED ONE (`readPageTools`: the tab's top frame, read by the worker at assembly), never a sender
 * (a call from code has none), a subframe, or anything the page says. The CALLER must re-read the tab's top-frame origin at
 * call time and compare it to `pageTools.origin`: a mismatch never reaches this builder, because the routes slice refuses the
 * call and drops the offered tools. This function does not know the tab.
 *
 * `args` is the same transform the call sends the page (`fakeValue` over a JSON copy), so the card shows what the page
 * receives. That holds only if the caller sends exactly `facts.args`.
 * @param pageTools the run's record of what the page offered
 * @param tool the tool's name, as the run holds it
 * @param args the arguments as the code holds them
 * @param forms the session's forms with their fakes
 * @param judgement the call's decision from `pageToolPolicy`; its `askWhy` is the reason shown
 * @param opts what else the caller knows
 * @returns the facts, or null when there is no card to show: the origin is not an origin, the run does not hold the tool, or the arguments cannot be shown (not JSON, or two keys read the same once faked)
 */
export async function pageAskFacts(pageTools: PageTools, tool: string, args: unknown, forms: readonly FakedForm[], judgement: { askWhy?: AskWhy }, opts: PageAskOptions = {}): Promise<PageAskFacts | null> {
    const origin = pageTools?.origin;
    if (!isOrigin(origin) || typeof tool !== "string" || !Array.isArray(pageTools.tools)) return null;
    const held = pageTools.tools.find((t) => t !== null && typeof t === "object" && Object.hasOwn(t, "name") && t.name === tool);
    if (!held) return null;
    let shown: unknown;
    try { shown = fakeValue(JSON.parse(JSON.stringify(args ?? null)), forms); } catch { return null; }
    const seen = JSON.stringify(shown);
    const secrets: PageAskFacts["secrets"] = [];
    for (const f of forms) {
        if (!f.fake || !seen.includes(f.fake) || secrets.some((s) => s.name === f.name && s.fake === f.fake)) continue;
        secrets.push({ name: f.name, fake: f.fake });
    }
    const descriptor = await pageToolDescriptor(held);
    // A rule whose source `pageRuleSource` refuses (a control or format character, an over-long name) is left out, so the card has no link and no draft; the rest of the card is the same.
    const rule = descriptor !== null ? { consumer: "page" as const, origin, tool, descriptor } : null;
    return {
        origin, tool, builtinName: isBuiltinTool(tool) || opts.isServerTool?.(tool) === true, args: shown, secrets,
        ...(judgement?.askWhy ? { why: { ...judgement.askWhy } } : {}),
        ...(rule && pageRuleSource(rule) !== null ? { rule } : {}),
    };
}
