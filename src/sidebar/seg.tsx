// seg.tsx — a segmented control: one choice of a few, the options joined in one bar (`.seg`), with a radio group's arrow keys.

/** One option: what it stores and what it says. */
export interface SegOption<V extends string> { value: V; label: string; tip?: Record<string, unknown> }

/** Which option a key moves to from `at`, or null for a key that moves nothing. It stops at the ends rather than
 *  wrapping, so one stray arrow cannot jump from the first option to the last (from Off to Always). */
function moveTo(key: string, at: number, n: number): number | null {
    if (key === "ArrowRight" || key === "ArrowDown") return Math.min(n - 1, at + 1);
    if (key === "ArrowLeft" || key === "ArrowUp") return Math.max(0, at - 1);
    if (key === "Home") return 0;
    if (key === "End") return n - 1;
    return null;
}

/**
 * A choice of a few options, drawn joined. A radio group: Tab reaches the chosen one, the arrows (and Home, End) choose
 * the next and take focus there. A thumb (`.seg-thumb`) is drawn for a stylesheet that slides one; `.seg` alone hides it.
 * @group primitives, controls
 * @gallery {"name": "steps", "label": "Step budget", "options": [{"value": "10", "label": "10"}, {"value": "30", "label": "30"}, {"value": "100", "label": "100"}], "value": "30"}
 * @param name what the control sets, kept on the element (`data-seg`)
 * @param label the group's accessible name
 * @param options the choices, in order
 * @param value the chosen one
 * @param onChange a different choice
 * @param cls extra classes on the bar
 */
export function Seg<V extends string>({ name, label, options, value, onChange, cls }: { name: string; label: string; options: readonly SegOption<V>[]; value: V; onChange?: (v: V) => void; cls?: string }) {
    const at = Math.max(0, options.findIndex((o) => o.value === value));
    const choose = (i: number): void => { if (options[i].value !== value) onChange?.(options[i].value); };
    const onKeyDown = (e: KeyboardEvent): void => {
        const bar = e.currentTarget as HTMLElement;
        const radios = [...bar.querySelectorAll<HTMLElement>('[role="radio"]')];
        const from = radios.indexOf(e.target as HTMLElement);
        const to = moveTo(e.key, from < 0 ? at : from, options.length);
        if (to === null) return;
        e.preventDefault();
        radios[to]?.focus();
        choose(to);
    };
    return (
        <div class={`seg${cls ? ` ${cls}` : ""}`} role="radiogroup" aria-label={label} data-seg={name} style={{ "--n": options.length, "--i": at }} onKeyDown={onKeyDown}>
            <span class="seg-thumb" aria-hidden="true" />
            {options.map((o, i) => (
                <button key={o.value} type="button" role="radio" class={`seg-opt${i === at ? " on" : ""}`} data-v={o.value} aria-checked={i === at} tabIndex={i === at ? 0 : -1}
                    {...o.tip} onClick={() => choose(i)}>{o.label}</button>
            ))}
        </div>
    );
}
