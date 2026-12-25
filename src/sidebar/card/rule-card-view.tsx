// rule-card-view.tsx — a proposed policy rule's approval card drawn from its fields (`RuleCard`), in place of the prose note.

// Every string can hold text the model chose (a constant of its rule, its name for it), so each is a text node through
// `VisibleText`: no markdown, no HTML, no links. The card may come from a runtime of another version: a missing or
// misshapen field is drawn as nothing and never throws. The card has two sides: the fields, and, behind its "code" switch,
// the rule's code, or the model's own text of it where that differs. Only the rule in words folds.

import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { RuleCard } from "../../contract/contract-render";
import { CodeBlock } from "../code-block";
import { Disclosure } from "../disclosure";
import { codeLineNumbers } from "../store";
import { RawToggle } from "../transcript/user-text";
import { Code } from "../ui-kit";
import { VisibleText } from "../visible-text";

const arr = <T,>(v: readonly T[] | undefined): readonly T[] => (Array.isArray(v) ? v : []);
const obj = <T,>(v: T | undefined): Partial<T> => (v && typeof v === "object" ? v : {});

/** One field of the card as one line of text. */
function Text({ v }: { v: unknown }) {
    return <VisibleText text={typeof v === "string" ? v : v == null ? "" : String(v)} line />;
}

/**
 * Keep an Enter pressed on a button here from reaching the window, where the corner card would take it as Accept. The
 * button itself still works: nothing is prevented.
 */
export function enterStaysOnButton(e: KeyboardEvent): void {
    if (e.key === "Enter" && (e.target as Element | null)?.closest?.("button")) e.stopPropagation();
}

/**
 * The model's own text of a rule, read from the call's arguments at the place the card names: `rules[place].when`, or
 * `when` for a call of one rule (place 0). Undefined unless there is a non-empty string there.
 * @param args the step's arguments, of any shape or missing
 * @param place the card's `written`
 */
export function writtenText(args: unknown, place: unknown): string | undefined {
    if (typeof place !== "number" || !Number.isInteger(place) || place < 0 || !args || typeof args !== "object") return undefined;
    const { rules, when } = args as { rules?: unknown; when?: unknown };
    const text = Array.isArray(rules) ? (rules[place] as { when?: unknown } | null | undefined)?.when : place === 0 ? when : undefined;
    return typeof text === "string" && text ? text : undefined;
}

/**
 * One proposed rule, on two sides switched by its "code" button. First: what it does, what it admits by dimension, what
 * else it covers, how many calls it matches, the model's name for it and the rule in words. Code side: what it does and
 * what else it covers, then the rule's code; where the model's own text differs, two buttons over the block choose which of
 * the two it draws, the code that runs first. The model's text is coloured as code and has no links or tools. A card opens
 * on its first side. The "also" box is closed under the line the worker wrote for it, beside the lines marked to stay
 * outside; without that line it is open. The warning colour of the "also" box is dropped only for an "ask" or a "deny", so an effect this version does not
 * know keeps it.
 * @param card the worker's fields
 * @param source the rule's code, drawn highlighted when `children` is absent
 * @param children the code block to draw instead, with its own tools
 * @param args the step's arguments, where the model's own text is read from ({@link writtenText})
 * @group card
 * @gallery allow, several flags and a long folder {"source":"(c) => c.argv[0] === \"git\" && c.argv[1] === \"log\" && c.cwd.path === \"/Users/me/src/research/optimal-transport-experiments/sinkhorn_divergence_convergence_rates/runs/2026-12-22_entropic_regularisation_sweep\"","card":{"effect":"allow","title":"Run matching ml.sh calls without asking, in this session","under":["A call its program's manifest does not describe still asks.","A stricter rule that matches the call still wins."],"rows":[{"label":"Program","value":"git","code":true},{"label":"Subcommand","value":"log","code":true},{"label":"Arguments","value":"1 or more"},{"label":"Paths","value":"also outside your workspace folders, also secret files","wide":true},{"label":"Working folder","value":"/Users/me/src/research/optimal-transport-experiments/sinkhorn_divergence_convergence_rates/runs/2026-12-22_entropic_regularisation_sweep","code":true},{"label":"Repositories whose config can run a program","value":"matched, also when the config could not be read","wide":true},{"label":"Runs","value":"not known","wide":true}],"also":{"title":"This also allows","effects":[{"label":"Runs a program","flags":["--ext-diff","--textconv","--show-signature"]},{"label":"Writes a file","flags":["--output"]},{"label":"Names a path","flags":["--output","-O","--a-very-long-option-name-that-has-to-break-somewhere-in-a-narrow-panel"]}],"lines":[{"text":"a secret file"}]},"matches":"Matches 1 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Read the git log of the sweep folder"},"sentence":"argv[0] is git and argv[1] is log, in the sandbox on this computer.","sentenceOpen":false}}
 * @gallery allow, a program with no manifest {"source":"(c) => c.argv[0] === \"sinkhorn-bench\"","card":{"effect":"allow","title":"Run matching ml.sh calls without asking, in this session","under":["A stricter rule that matches the call still wins."],"rows":[{"label":"Program","value":"sinkhorn-bench","code":true},{"label":"Subcommand","value":"any subcommand"},{"label":"Arguments","value":"0 or more"},{"label":"Working folder","value":"anywhere","wide":true}],"also":{"title":"This also allows","effects":[],"lines":[{"code":"sinkhorn-bench","text":"no manifest describes this program, so what it can do is unknown"}]},"matches":"Matches 0 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Run the benchmark"},"sentence":"argv[0] is sinkhorn-bench.","sentenceOpen":false}}
 * @gallery ask {"source":"(c) => c.argv[0] === \"git\" && c.argv[1] === \"push\"","card":{"effect":"ask","title":"Ask before matching ml.sh calls, in this session","under":[],"rows":[{"label":"Program","value":"git","code":true},{"label":"Subcommand","value":"push","code":true}],"also":{"title":"This also covers","effects":[{"label":"Reaches the network","flags":["--force"]}],"lines":[]},"matches":"Matches 0 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Check before pushing"},"sentence":"argv[0] is git and argv[1] is push.","sentenceOpen":false}}
 * @gallery deny {"source":"(c) => c.argv[0] === \"rm\"","card":{"effect":"deny","title":"Refuse matching ml.sh calls without asking, in this session","under":[],"rows":[{"label":"Program","value":"rm","code":true},{"label":"Paths","value":"also outside your workspace folders"}],"matches":"Matches 0 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Never delete"},"sentence":"argv[0] is rm.","sentenceOpen":false}}
 * @gallery deny, its box closed {"source":"(c) => c.argv[0] === \"git\"","card":{"effect":"deny","title":"Refuse matching ml.sh calls without asking, in this session","under":[],"rows":[{"label":"Program","value":"git or git-lfs","code":true},{"label":"Subcommand","value":"any subcommand"}],"also":{"title":"This also covers","closed":"This also covers: runs a program (3), writes a file (2), a secret file","effects":[{"label":"Runs a program","flags":["git -c","git diff --ext-diff","git log --textconv"]},{"label":"Writes a file","flags":["git diff --output","git log --output"]}],"lines":[{"code":"git-lfs","text":"no manifest describes this program, so what it can do is unknown","outside":true},{"text":"a secret file"}]},"matches":"Matches 0 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"No git"},"sentence":"argv[0] is one of git, git-lfs.","sentenceOpen":false}}
 * @gallery the model wrote it differently (the code side offers both) {"source":"(c) => c.argv[0] === \"git\" && c.argv[1] === \"log\"","card":{"effect":"allow","title":"Run matching ml.sh calls without asking, in this session","under":["A stricter rule that matches the call still wins."],"rows":[{"label":"Program","value":"git","code":true},{"label":"Subcommand","value":"log","code":true}],"matches":"Matches 1 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Read the git log"},"written":0,"sentence":"argv[0] is git and argv[1] is log.","sentenceOpen":false},"args":{"rules":[{"when":"(c) => c.argv[0] == 'git' && c.argv[1] == 'log' // only reads"}]}}
 * @gallery the rule in words open {"source":"(c) => c.argv[0] === \"git\" && !c.argv.includes(\"--output\")","card":{"effect":"allow","title":"Run matching ml.sh calls without asking, in this session","under":[],"rows":[{"label":"Program","value":"git","code":true}],"matches":"Matches 2 of this run's 3 ml.sh calls.","label":{"title":"The model calls this rule","text":"Git without writing files"},"sentence":"argv[0] is git and no argument is --output.","sentenceOpen":true}}
 */
export function RuleCardRender({ card, source, children, args }: { card: RuleCard; source?: string; children?: ComponentChildren; args?: unknown }) {
    const c = obj(card), also = obj(c.also), label = obj(c.label);
    const effects = arr(also.effects), lines = arr(also.lines);
    const quiet = c.effect === "ask" || c.effect === "deny";
    const [code, setCode] = useState(false), [own, setOwn] = useState(false);
    const written = writtenText(args, c.written);
    // Closed only under the line the worker wrote for it: a card stored before there was one stays open.
    const folds = !!also.closed;
    const effectRows = effects.map((e, i) => (
        <div class="rulec-effect" key={i}>
            <span class="rulec-effect-label"><Text v={obj(e).label} /></span>
            <span class="rulec-flags">{arr(obj(e).flags).map((f, k) => <code class="rulec-flag" key={k}><Text v={f} /></code>)}</span>
        </div>
    ));
    const lineRows = (outside: boolean) => lines.filter((l) => !!obj(l).outside === outside)
        .map((l, i) => <div class="rulec-line" key={i}>{obj(l).code ? <><code><Text v={obj(l).code} /></code>{": "}</> : null}<Text v={obj(l).text} /></div>);
    return (
        <div class="rulec" data-effect={c.effect} onKeyDown={enterStaysOnButton}>
            <div class="rulec-head">
                <div class="rulec-title"><Text v={c.title} /></div>
                <button type="button" class="rulec-switch" aria-pressed={code ? "true" : "false"} onClick={() => { setCode(!code); setOwn(false); }}>code</button>
            </div>
            {arr(c.under).map((t, i) => <div class="rulec-under" key={i}><Text v={t} /></div>)}
            {code ? null : <dl class="rulec-rows">
                {arr(c.rows).map((r, i) => (
                    <div class="rulec-row" key={i}>
                        <dt><Text v={obj(r).label} /></dt>
                        <dd class={obj(r).wide ? "rulec-warn" : undefined}>{obj(r).code ? <code><Text v={obj(r).value} /></code> : <Text v={obj(r).value} />}</dd>
                    </div>
                ))}
            </dl>}
            {effects.length || lines.length
                ? <div class={`rulec-also${quiet ? "" : " warn"}`}>
                    {folds
                        ? <Disclosure label={<span class="rulec-also-title"><Text v={also.closed} /></span>}>
                            <div class="rulec-folded">{effectRows}{lineRows(false)}</div>
                        </Disclosure>
                        : <><div class="rulec-also-title"><Text v={also.title} /></div>{effectRows}{lineRows(false)}</>}
                    {lineRows(true)}
                </div>
                : null}
            {code
                ? <div class="rulec-code">
                    {written
                        ? <div class="rulec-which" role="group" aria-label="Which text of the rule">
                            <RawToggle raw={own} onRaw={setOwn} labels={{ rendered: "What runs", raw: "As the model wrote it" }} />
                        </div>
                        : null}
                    {written && own
                        ? <div class="rulec-written"><CodeBlock text={written} lang="javascript" lineNumbers={codeLineNumbers.value} visible="prose" /></div>
                        : children ?? <Code text={source || ""} lang="javascript" format />}
                </div>
                : <>
                    <div class="rulec-matches"><Text v={c.matches} /></div>
                    {label.text ? <div class="rulec-name"><Text v={label.title} />: <q><Text v={label.text} /></q></div> : null}
                    {c.sentence
                        ? <Disclosure label="The rule in words" defaultOpen={c.sentenceOpen !== false}><div class="rulec-sentence"><Text v={c.sentence} /></div></Disclosure>
                        : null}
                </>}
        </div>
    );
}
