// plus-menu.tsx — the composer's "+" on the chat page where the session has a page to choose: a small menu above it with
// "Upload a file" and the page's row, which opens the attach form. Elsewhere "+" opens the file chooser itself
// (composer.tsx), so there is never a menu of one row.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { IconFile, IconGlobe } from "../sidebar/icons";
import { useDismiss } from "../sidebar/use-dismiss";
import { MenuItem } from "./menu";
import { useNoHover } from "./narrow";
import type { PagePickState } from "./page-pick";

/** Why the page row cannot be used, or undefined where it can. */
function pageRowWhy(page: PagePickState): string | undefined {
    if (!page.canPick) return "This device may not resume this session, so it cannot pick its page.";
    if (page.busy) return "Picking a tab waits for the turn to end.";
    return undefined;
}

/**
 * The menu's two rows. The tab's title is the page's own words: it is the row's detail, drawn as text and cut with an
 * ellipsis. It is left out where the row's reason is drawn under the label (no hover), which needs the row's width.
 *
 * @group chat
 * @gallery between turns, on a tab {"uploadLabel":"Upload a file","page":{"onTab":true,"label":"Fare search results for the cheapest flights from Lisbon","busy":false,"canPick":true,"detachTab":true},"onUpload":null,"onPage":null}
 * @gallery no page {"uploadLabel":"Upload a file","page":{"onTab":false,"label":"none","busy":false,"canPick":true,"detachTab":true},"onUpload":null,"onPage":null}
 * @gallery a turn is going {"uploadLabel":"Upload an image","page":{"onTab":true,"label":"Fare search","busy":true,"canPick":true,"detachTab":true},"onUpload":null,"onPage":null}
 */
export function PlusRows({ uploadLabel, page, onUpload, onPage }: { uploadLabel: string; page: PagePickState; onUpload: () => void; onPage: () => void }) {
    const why = pageRowWhy(page);
    const reasonDrawn = useNoHover() && !!why;
    return (
        <>
            <MenuItem icon={<IconFile />} label={uploadLabel} onPick={onUpload} />
            <MenuItem icon={<IconGlobe />} label={page.onTab ? "Page" : "No page"} detail={page.onTab && !reasonDrawn ? page.label : undefined}
                off={!!why} note={why} onPick={onPage} />
        </>
    );
}

/**
 * The "+" and its menu. Arrows move between the rows, Escape closes and returns to the "+", a press outside closes. The
 * file chooser is opened inside the row's own click, which is what the browser requires.
 *
 * @group chat
 * @param onPage open the attach form; the "+" is focused first, so the form gives focus back to it
 * @gallery {"uploadLabel":"Upload a file","page":{"onTab":true,"label":"Fare search","busy":false,"canPick":true,"detachTab":true},"upload":"fn","onPage":"fn"}
 */
export function PlusMenu({ uploadLabel, upload, page, onPage }: { uploadLabel: string; upload: () => void; page: PagePickState; onPage: () => void }) {
    const [open, setOpen] = useState(false);
    const { show, closing } = useDismiss(open);
    const btn = useRef<HTMLButtonElement>(null);
    const sheet = useRef<HTMLDivElement>(null);
    const [room, setRoom] = useState<number>();
    const rows = () => [...(sheet.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    // Focus goes to the first row, and a press outside closes, from the step that draws the menu.
    useLayoutEffect(() => {
        if (!open) return;
        setRoom(btn.current!.getBoundingClientRect().top - 14);
        rows()[0]?.focus();
        const off = (e: Event) => { const t = e.target as Node; if (!sheet.current?.contains(t) && !btn.current?.contains(t)) setOpen(false); };
        document.addEventListener("pointerdown", off);
        return () => document.removeEventListener("pointerdown", off);
    }, [open]);
    const pick = (run: () => void) => () => { setOpen(false); btn.current?.focus(); run(); };
    const onKey = (e: KeyboardEvent): void => {
        if (!open) return;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.current?.focus(); return; }
        // Tab leaves from the "+", to what follows it.
        if (e.key === "Tab") { setOpen(false); btn.current?.focus(); return; }
        const all = rows(), at = all.indexOf(document.activeElement as HTMLElement);
        const to = e.key === "ArrowDown" ? (at + 1) % all.length : e.key === "ArrowUp" ? (at - 1 + all.length) % all.length
            : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
        if (to === null) return;
        e.preventDefault();
        all[to]?.focus();
    };
    return (
        <span class="chat-plus" onKeyDown={onKey}>
            <button ref={btn} class="tt cbtn chat-plus-btn" aria-label="Add a file or change the page" aria-haspopup="menu" aria-expanded={open}
                onClick={() => setOpen(!open)}>＋{open ? null : <span class="tt-pop left above" role="tooltip">Upload a file, or change the page</span>}</button>
            {show ? (
                <div ref={sheet} class={`chat-menu chat-plus-menu${closing ? " leaving" : ""}`} role="menu" aria-label="Add a file or change the page"
                    style={room ? { maxHeight: `${room}px` } : undefined}>
                    <PlusRows uploadLabel={uploadLabel} page={page} onUpload={pick(upload)} onPage={pick(onPage)} />
                </div>
            ) : null}
        </span>
    );
}
