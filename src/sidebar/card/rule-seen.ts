// rule-seen.ts — which rules of a several-rule proposal the person was shown: what holds Accept back until each was.

import { ownCard } from "../transcript/call-statement";
import { signal } from "@preact/signals";
import type { RenderDescriptor, RuleCard } from "../../contract";

/** One rule of a several-rule proposal that has a card of fields. */
export type DeckRule = { effect: string; source: string; note: string; card: RuleCard };

/**
 * The rules a proposal is drawn as a DECK of, one card at a time, or undefined where it is drawn whole: a single rule, and
 * a proposal with a rule that has no card of fields, whose line in the list could not say that it carries a warning.
 * @param d the call as the worker drew it
 */
export function deckOf(d: RenderDescriptor | undefined): DeckRule[] | undefined {
    const rules = d?.type === "code" && Array.isArray(d.rules) ? d.rules : [];
    return rules.length > 1 && rules.every((r) => r?.card && typeof r.card === "object") ? rules as DeckRule[] : undefined;
}

/**
 * The deck of a step's call, by its tool: only a policy tool's proposal has one, whatever another call's render holds.
 * @param tool the step's tool name
 * @param d the step's renderIn
 */
export function deckRules(tool: string | undefined, d: RenderDescriptor | undefined): DeckRule[] | undefined {
    return deckOf(ownCard(tool, d));
}

/**
 * Whether a rule's card carries a warning: it says the rule covers more, or a row is wide. An ask and a deny let nothing
 * run, so theirs is no warning; an effect this version does not know keeps it.
 */
export function cardWarns(card: RuleCard): boolean {
    if (card.effect === "ask" || card.effect === "deny") return false;
    return !!(card.also?.effects?.length || card.also?.lines?.length || (Array.isArray(card.rows) && card.rows.some((r) => r?.wide)));
}

// state: ui — by step and proposal text, the places of the rules shown; a reload shows them again
const shown = signal<ReadonlyMap<string, ReadonlySet<number>>>(new Map());

/** A proposal's entry: the step, and the proposal's own text, so another proposal on the same step starts unseen. */
const entry = (gate: string, d: RenderDescriptor): string => `${gate}\n${d.type === "code" ? d.text : ""}`;

/**
 * Note that one rule's card was drawn on its first side as the shown card of the deck.
 * @param gate the step the deck is drawn for
 */
export function noteRuleShown(gate: string, d: RenderDescriptor, index: number): void {
    const key = entry(gate, d), had = shown.value.get(key);
    if (!had?.has(index)) shown.value = new Map(shown.value).set(key, new Set(had).add(index));
}

/** Whether one rule's card was shown. */
export function ruleShown(gate: string, d: RenderDescriptor, index: number): boolean {
    return !!shown.value.get(entry(gate, d))?.has(index);
}

/**
 * How many rules of a proposal's deck were not shown yet: Accept does nothing while it is not 0. It is 0 for a call drawn
 * without a deck, and without a `gate`, where the deck is not drawn either: every rule is then on screen at once.
 * @param gate the step the deck is drawn for
 */
export function unseenRules(gate: string | undefined, tool: string | undefined, d: RenderDescriptor | undefined): number {
    const rules = gate ? deckRules(tool, d) : undefined;
    return rules ? rules.filter((_, i) => !ruleShown(gate!, d!, i)).length : 0;
}
