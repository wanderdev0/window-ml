// page-rule-source.ts — the policy a page ask's "Make a policy from this" link prefills: its source, written from the three literals the call was made under, and checked before the form shows it.

import { evalPolicy } from "./readonly-exec";
import { POLICY_SOURCE_MAX } from "./sw/policy-valid";

/** The three literals a `page` policy pins a call by (docs/spec/FUNCTION_SURFACE.md, "The ask"): the origin that offered the tool, the tool's name as the page wrote it, and the descriptor hash the person was shown. */
export interface PageRule { consumer: "page"; origin: string; tool: string; descriptor: string }

/** What the add form is filled with: the consumer, an effect and the source. The label is the person's to write; nothing is saved by the fill. */
export interface PolicyDraft { consumer: "page"; effect: "allow"; source: string }

/** A string as a source literal: `JSON.stringify`, so a quote, a backslash or a line break is escaped and nothing the page chose ends the literal. A character the policy dialect does not read back from the escape JSON writes for it (a control character) is caught by {@link pageRuleSource}'s own check, which then gives no source. */
const literal = (s: string): string => JSON.stringify(s);

/** A character a source the person must read may not hold: any control (C0, which takes tab, newline and carriage return, DEL and C1), any format character (bidi overrides, zero-width characters), the line and paragraph separators U+2028 and U+2029, and half of a surrogate pair, which draws as no character. A literal holding one gets no generated source, so no link and no draft; the card itself still draws. Checked on all three literals. The evaluator's read-back check below still runs on every source that is returned. */
const BREAKS_A_LINE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/** Whether a string is an origin as the browser writes one: a scheme, a host and a port, with no path, query, user or opaque `null`. */
function isOrigin(s: unknown): s is string {
    if (typeof s !== "string" || s === "null") return false;
    try { return new URL(s).origin === s; } catch { return false; }
}

/** The facts of a call under the three literals, as `pageToolFacts` gives them, for the probes. */
const probe = (origin: string, tool: string, descriptor: string): Record<string, unknown> => ({ kind: "page", origin, tool, descriptor, args: {}, effects: "unknown" });

/**
 * The source of a policy that matches exactly one call: this origin, this tool, this descriptor, together. Each literal is
 * written by `JSON.stringify`, so a name the page chose cannot write code into the source. The source passes the policy
 * dialect's own evaluator before it is returned: it must run, match the three literals and match none of them changed.
 * @param rule the three literals, as the card's facts hold them
 * @returns the source, or null when a literal is not the shape it must be or the source does not hold up (the form then opens with no source)
 */
export function pageRuleSource(rule: Partial<PageRule> | null | undefined): string | null {
    const { origin, tool, descriptor } = rule ?? {};
    if ([origin, tool, descriptor].some((v) => typeof v === "string" && BREAKS_A_LINE.test(v))) return null;
    if (!isOrigin(origin) || typeof tool !== "string" || !tool || typeof descriptor !== "string" || !/^[0-9a-f]{64}$/.test(descriptor)) return null;
    const source = `(c) => c.kind === "page" && c.origin === ${literal(origin)} && c.tool === ${literal(tool)} && c.descriptor === ${literal(descriptor)}`;
    if (source.length > POLICY_SOURCE_MAX) return null;
    const flipped = [probe(`${origin}.`, tool, descriptor), probe(origin, `${tool}\u0000`, descriptor), probe(origin, tool, `${descriptor}0`), { ...probe(origin, tool, descriptor), kind: "fetch" }];
    const held = evalPolicy(source, probe(origin, tool, descriptor), "allow");
    if (held.broken !== undefined || held.decision !== "allow") return null;
    for (const f of flipped) { const r = evalPolicy(source, f, "allow"); if (r.broken !== undefined || r.decision !== undefined) return null; }
    return source;
}

/**
 * What the Policies add form is filled with for a card's rule, or undefined when the literals do not make a source that
 * holds up: the form then opens plain.
 * @param rule the card's rule
 */
export function draftOf(rule: Partial<PageRule> | null | undefined): PolicyDraft | undefined {
    const source = pageRuleSource(rule);
    return source === null ? undefined : { consumer: "page", effect: "allow", source };
}
