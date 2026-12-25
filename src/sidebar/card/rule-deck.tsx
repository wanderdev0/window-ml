// rule-deck.tsx — a several-rule policy proposal drawn one card at a time: a list with a line per rule, and the shown rule's card.

// Every card must be shown once before Accept works (rule-seen.ts); this file draws the deck and notes what it showed.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RenderDescriptor } from "../../contract/contract-render";
import { CardDeck, Code } from "../ui-kit";
import { VisibleText } from "../visible-text";
import { enterStaysOnButton, RuleCardRender } from "./rule-card-view";
import { cardWarns, deckRules, noteRuleShown, ruleShown } from "./rule-seen";

/**
 * The rules of a proposal as a deck: a list naming each rule (number, effect, what it does, whether its card carries a
 * warning and was seen), and under it one card with previous and next. Draws nothing where {@link deckRules} gives no
 * deck.
 * @param d the call as the worker drew it
 * @param gate the step the deck is drawn for, under which what was shown is kept
 * @param hash the run, for the code block's links
 * @param atStep the last step a tool's name in a rule's text may mean
 * @param args the step's arguments, for the model's own text of a rule
 * @group card
 * @gallery three rules {"gate":"gallery:1","d":{"type":"code","lang":"javascript","note":"","text":"three rules","rules":[{"effect":"allow","source":"(c) => c.argv[0] === \"git\" && c.argv[1] === \"log\"","note":"","card":{"effect":"allow","title":"Run matching ml.sh calls without asking, in this session","under":["A stricter rule that matches the call still wins."],"rows":[{"label":"Program","value":"git","code":true},{"label":"Subcommand","value":"log","code":true},{"label":"Paths","value":"also secret files","wide":true}],"matches":"Matches 1 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Read the git log"},"sentence":"argv[0] is git and argv[1] is log.","sentenceOpen":false}},{"effect":"ask","source":"(c) => c.argv[0] === \"git\" && c.argv[1] === \"push\"","note":"","card":{"effect":"ask","title":"Ask before matching ml.sh calls, in this session","under":[],"rows":[{"label":"Program","value":"git","code":true},{"label":"Subcommand","value":"push","code":true}],"matches":"Matches 0 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Check before pushing"},"sentence":"argv[0] is git and argv[1] is push.","sentenceOpen":false}},{"effect":"deny","source":"(c) => c.argv[0] === \"rm\"","note":"","card":{"effect":"deny","title":"Refuse matching ml.sh calls without asking, in this session","under":[],"rows":[{"label":"Program","value":"rm","code":true}],"matches":"Matches 0 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Never delete"},"sentence":"argv[0] is rm.","sentenceOpen":false}}]}}
 */
export function RuleDeck({ d, gate, hash, atStep, args }: { d: Extract<RenderDescriptor, { type: "code" }>; gate: string; hash?: string; atStep?: number; args?: unknown }) {
    const [at, setAt] = useState(0);   // state: ui — the shown card
    const root = useRef<HTMLDivElement>(null);   // state: plumbing — for moving focus off a button that a move disabled
    const rules = deckRules(d) ?? [];
    const index = Math.min(at, Math.max(rules.length - 1, 0));
    useEffect(() => { if (rules.length) noteRuleShown(gate, d, index); }, [gate, d.text, index]);
    // A move to either end disables the button that was pressed; the deck takes the focus, so the arrow keys keep working.
    useLayoutEffect(() => {
        const active = (root.current?.getRootNode() as Document | undefined)?.activeElement as HTMLButtonElement | null;
        if (active?.disabled && root.current!.contains(active)) root.current!.querySelector<HTMLElement>(".card-deck")?.focus({ preventScroll: true });
    }, [index]);
    const rule = rules[index];
    if (!rule) return null;
    return (
        <div class="rule-proposal" ref={root} onKeyDown={enterStaysOnButton}>
            <div class="rule-list">
                {rules.map((r, i) => {
                    const seen = ruleShown(gate, d, i);
                    return (
                        <button type="button" class="rule-line" key={i} aria-current={i === index ? "true" : undefined} onClick={() => setAt(i)}>
                            <span class="rule-n">{i + 1}</span>
                            <span class={`rule-effect rule-${r.effect}`}><VisibleText text={String(r.effect)} line /></span>
                            <span class="rule-line-title"><VisibleText text={String(r.card.title ?? "")} line /></span>
                            <span class="rule-line-marks">
                                {cardWarns(r.card) ? <span class="rule-line-warn">carries a warning</span> : null}
                                <span class={`rule-line-seen${seen ? "" : " unseen"}`}>{seen ? "seen" : "not seen yet"}</span>
                            </span>
                        </button>
                    );
                })}
            </div>
            <CardDeck cls="rule-deck" index={index} count={rules.length} onMove={setAt} label="Proposed policies" prevLabel="Previous policy" nextLabel="Next policy">
                <RuleCardRender key={index} card={rule.card} args={args}><Code text={rule.source} lang={d.lang} format={d.format} hash={hash} atStep={atStep} /></RuleCardRender>
            </CardDeck>
        </div>
    );
}
