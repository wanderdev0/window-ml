// seg.tsx — a segmented control: one choice of a few, the options joined in one bar (`.seg`), with a radio group's arrow keys.

import { useState } from "preact/hooks";

/** One option: what it stores and what it says. */
export interface SegOption<V extends string> { value: V; label: string; tip?: Record<string, unknown> }

/** Which option a key moves to from `at`, or null for a key that moves nothing. The arrows stop at the ends rather than
 *  wrapping; Home and End still go from one end to the other in one press, which is why a choice that grants something
 *  passes `grants`. */
function moveTo(key: string, at: number, n: number): number | null {
    if (key === "ArrowRight" || key === "ArrowDown") return Math.min(n - 1, at + 1);
    if (key === "ArrowLeft" || key === "ArrowUp") return Math.max(0, at - 1);
    if (key === "Home") return 0;
    if (key === "End") return n - 1;
    return null;
}

/**
 * A choice of a few options, drawn joined. A radio group: Tab reaches the chosen one, the arrows (and Home, End) choose
 * the next and take focus there. With `grants` those keys only move the focus. A thumb (`.seg-thumb`) is drawn for a stylesheet that slides one; `.seg` alone hides it.
 * @group primitives, controls
 * @gallery {"name": "steps", "label": "Step budget", "options": [{"value": "10", "label": "10"}, {"value": "30", "label": "30"}, {"value": "100", "label": "100"}], "value": "30"}
 * @param name what the control sets, kept on the element (`data-seg`)
 * @param label the group's accessible name
 * @param options the choices, in order
 * @param value the chosen one
 * @param onChange a different choice
 * @param cls extra classes on the bar
 * @param grants choosing gives something away (a site's access): the arrows, Home and End move the focus and the tab stop
 *   with it but choose nothing, and Enter, Space or a click chooses; once focus leaves the bar the chosen option is the tab
 *   stop again
 */
export function Seg<V extends string>({ name, label, options, value, onChange, cls, grants }: { name: string; label: string; options: readonly SegOption<V>[]; value: V; onChange?: (v: V) => void; cls?: string; grants?: boolean }) {
    const at = Math.max(0, options.findIndex((o) => o.value === value));
    const [focused, setFocused] = useState<number | null>(null);   // state: ui
    const stop = grants && focused !== null ? focused : at;
    const choose = (i: number): void => { if (options[i].value !== value) onChange?.(options[i].value); };
    const onKeyDown = (e: KeyboardEvent): void => {
        const bar = e.currentTarget as HTMLElement;
        const radios = [...bar.querySelectorAll<HTMLElement>('[role="radio"]')];
        const from = radios.indexOf(e.target as HTMLElement);
        if (grants && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();   // or the browser clicks the button as well, and the choice is made twice
            if (!e.repeat && from >= 0) choose(from);
            return;
        }
        const to = moveTo(e.key, from < 0 ? at : from, options.length);
        if (to === null) return;
        e.preventDefault();
        radios[to]?.focus();
        if (!grants) choose(to);
    };
    return (
        <div class={`seg${cls ? ` ${cls}` : ""}`} role="radiogroup" aria-label={label} data-seg={name} style={{ "--n": options.length, "--i": at }} onKeyDown={onKeyDown}>
            <span class="seg-thumb" aria-hidden="true" />
            {options.map((o, i) => (
                <button key={o.value} type="button" role="radio" class={`seg-opt${i === at ? " on" : ""}`} data-v={o.value} aria-checked={i === at} tabIndex={i === stop ? 0 : -1}
                    onFocus={() => setFocused(i)} onBlur={(e) => { if (!e.currentTarget.parentElement!.contains(e.relatedTarget as Node | null)) setFocused(null); }}
                    {...o.tip} onClick={() => choose(i)}>{o.label}</button>
            ))}
        </div>
    );
}
