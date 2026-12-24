// msg-links.ts — which earlier answer a `[label](msg:-N)` in the model's own reply names, and the click that scrolls to it (docs/spec/LINKS.md, "Slice 3").
//
// A link counts FINAL MESSAGES back from the message that holds it: a chat reply, or the answer that ends an agent turn.
// The count starts at the linking message's own place in the session's log, so nothing that arrives later moves it. It
// reads the session each time it is asked (a page of older events replays the session), and a click only scrolls.

import { CRASH_SUMMARY } from "../../agent/crash-summary";
import { sessionMap, type Session } from "../store";
import { services } from "../services";
import { onAddressClick } from "../links";
import { reveal } from "./transcript-window";
import { announceGone } from "./step-scroll";
import { onFileLinkClick } from "./file-links";

/** One message of a session's log, in order, as the count sees it: `final` for a chat reply or an agent turn's answer, else a message that counts for nothing (a steer, a turn that ended with no reply). */
export interface MsgItem { id: string; final: boolean }

/** What a `msg:-N` count came to: the final message it names, "text" (the log starts before N of them), or "on-click" (the loaded part ran out and older events can still be paged in). */
export type MsgResolution = { kind: "target"; id: string } | { kind: "text" } | { kind: "on-click" };

/**
 * Count N final messages back from a position in a session's log. Pure: the items, the position and whether older
 * history can still be loaded are all it reads, so a session counts the same wherever it is read.
 * @param items the loaded messages, oldest first
 * @param at the linking message's index in `items`, or `items.length` for one not in the log yet (a reply still streaming)
 * @param n how many final messages back, 1 or more
 * @param more whether events older than the first loaded one can still be loaded
 */
export function resolveMsgCount(items: readonly MsgItem[], at: number, n: number, more: boolean): MsgResolution {
    let seen = 0;
    for (let i = Math.min(at, items.length) - 1; i >= 0; i--) {
        if (items[i].final && ++seen === n) return { kind: "target", id: items[i].id };
    }
    return more ? { kind: "on-click" } : { kind: "text" };
}

/**
 * A session's messages as the count sees them. An agent session's answers (one that failed, was cancelled or hit its
 * step cap, or has no text, ends no final message; nor does one a page crash ended, told by its sentence because the
 * stored event carries no flag for it), a chat session's turns (final once it has a reply).
 * @param s the reduced session
 */
export function msgItemsOf(s: Session): MsgItem[] {
    if (s.kind === "agent") return (s.answers || []).map((a) => ({ id: `a${a.ts}`, final: !a.hitCap && !a.cancelled && !a.error && !!a.text && a.text !== CRASH_SUMMARY }));
    return s.turns.map((t) => ({ id: `t${t.id}`, final: t.status === "ok" && !!t.assistant }));
}

/** Which message holds a link: the session's key and the message's id in {@link msgItemsOf} (null while it is not in the log yet). */
export interface MsgLinker { key: string; self: string | null }

/** The attribute value a message's element carries (`data-final`), so a click can find the one a count names. */
export const finalAttr = (key: string, id: string): string => `${key}/${id}`;

/**
 * Where a link's count lands now, from the session as it is held at this moment.
 * @param l the message that holds the link
 * @param n how many final messages back
 */
export function msgResolve(l: MsgLinker, n: number): MsgResolution {
    const s = sessionMap.get(l.key);
    if (!s) return { kind: "text" };
    const items = msgItemsOf(s);
    const at = l.self == null ? items.length : items.findIndex((i) => i.id === l.self);
    if (at < 0) return { kind: "text" };
    return resolveMsgCount(items, at, n, !!services().earlierMore?.(l.key));
}

/** The `markdown()` option that draws a `msg:-N` link as a button: absent without a linker, so a surface that passes none draws the text it was written as. */
export const msgOpt = (l?: MsgLinker): ((n: number) => boolean) | undefined => l ? (n) => msgResolve(l, n).kind !== "text" : undefined;

/**
 * Scroll to the answer a `msg:-N` button names, through `reveal`: it pages and grows the window only as far as the
 * transcript's own paging would, and says so through the step citations' notice when no such answer is left.
 * @param l the message that holds the link
 * @param n how many final messages back
 */
export async function goToMsg(l: MsgLinker, n: number): Promise<void> {
    const find = (): Element | null => {
        const r = msgResolve(l, n);
        return r.kind === "target" ? document.querySelector(`[data-final="${CSS.escape(finalAttr(l.key, r.id))}"]`) : null;
    };
    if (await reveal(l.key, find) === "gone") { announceGone(); return; }
    const el = find();
    if (!el) { announceGone(); return; }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("astep-pulse");
    setTimeout(() => el.classList.remove("astep-pulse"), 1400);
}

/**
 * The click handler for a view drawn from `markdown()`'s HTML: a `window-ml:` link opens its view, a
 * `/files/` one opens the files panel at its file, a `msg:-N` one scrolls to its answer, and nothing else happens. The count is read again from the link's own attribute.
 * The view takes `linkKeys` (links.ts) beside it.
 * @param l the message that holds the links; absent where the view draws none
 */
export const linkClick = (l?: MsgLinker) => (e: Event): void => {
    if (onAddressClick(e) || onFileLinkClick(e, l)) return;
    const btn = l ? (e.target as Element | null)?.closest?.("span.md-msg") : null;
    const n = btn?.getAttribute("data-msg") ?? "";
    if (!l || !/^[1-9][0-9]{0,2}$/.test(n)) return;
    e.preventDefault();
    void goToMsg(l, Number(n));
};
