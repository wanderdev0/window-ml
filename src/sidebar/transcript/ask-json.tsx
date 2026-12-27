// ask-json.tsx — an object or a list among an approval card's facts: on one line when the whole of it fits, else a JSON tree.

// "Fits" is MEASURED, never guessed from a count of characters: the line is laid out once, its width is kept in ems of
// its own font, and it is compared with the room its box has, again whenever that box changes size. It is measured before
// the first paint, so a card does not jump. Where nothing can be measured (no layout yet), the line holds the whole value.

import { createContext } from "preact";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { JsonLine, JsonNode, jtOpenSet } from "./json-tree";

/** How a card draws a fact that is an object or a list. */
export type JsonForm = "fit" | "tree";
/** The {@link JsonForm} of the cards under it; the gallery sets "tree" to show the other design. */
export const JsonFacts = createContext<JsonForm>("fit");

/** How many rows of a folded fact's tree start open (`jtOpenSet`): enough for one effect with its resource. */
const TREE_ROWS = 16;
/** Past this many characters of JSON a value is a tree without being laid out: no card is wide enough to hold it. */
const NEVER_FITS = 400;

/**
 * An object or a list among an ask's facts.
 * @group approval
 * @gallery fits {"v": {"accept": "application/json"}, "text": "{\"accept\":\"application/json\"}"}
 * @param v the fact's value
 * @param text its JSON, as the card's line holds it
 * @param folded it is inside the closed Details: a large tree may start with parts closed; outside it every member is drawn
 */
export function AskJson({ v, text, folded }: { v: object; text: string; folded?: boolean }) {
    const form = useContext(JsonFacts);
    const box = useRef<HTMLDivElement | null>(null);   // state: plumbing — the element whose width is the room
    const need = useRef<{ text: string; em: number } | null>(null);   // state: ui — the line's own width, in ems of its font
    const [wide, setWide] = useState<string | null>(null);   // state: ui — the value last found not to fit
    const line = form === "fit" && text.length <= NEVER_FITS && wide !== text;
    useLayoutEffect(() => {
        const el = box.current;
        if (!el || form !== "fit") return;
        const fit = (): void => {
            const room = el.clientWidth, font = parseFloat(getComputedStyle(el).fontSize);
            if (!room || !font) return;
            const span = el.querySelector<HTMLElement>(":scope > .ask-json-line > span");
            if (span?.offsetWidth) need.current = { text, em: span.offsetWidth / font };
            if (need.current?.text !== text) return;
            setWide(need.current.em * font > room ? text : null);
        };
        fit();
        if (typeof ResizeObserver !== "function") return;
        const watch = new ResizeObserver(fit);
        watch.observe(el);
        return () => watch.disconnect();
    }, [text, form, line]);
    return (
        <div ref={box} class="ask-json">
            {line ? <div class="ask-json-line"><span><JsonLine v={v} /></span></div>
                : <JsonNode v={v} inert {...(folded ? { opened: jtOpenSet(v, TREE_ROWS) } : { allOpen: true })} />}
        </div>
    );
}
