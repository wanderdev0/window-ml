// code-template-preview.tsx — the floating preview of an unquoted JSX template, opened from the box round its string literal in a code block.
//
// The boxes are spans inside the block's highlighted HTML (`boxLineHtml`, marked `data-tpl="<n>"`), so this listens on the
// block rather than wrapping them, and finds them again after every render.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, RefObject } from "preact";
import { HOVER_CARD_IN_MS, HOVER_CARD_OUT_MS, lineAt } from "../hover-card";
import { placePreview } from "./code-preview-place";
import { watchTrigger } from "../tooltip-layer";

/** One template a preview can show: its title and the model's own source. */
export interface TemplatePreviewItem { title: string; from: string }

/** What the preview never covers: the buttons that answer a gate, and the HUD card's foot that holds them. */
const KEEP_CLEAR = ".appr-btn, .card-foot";

/**
 * The preview for the template boxes of one code block: opens while the pointer or keyboard focus is on a box, and is
 * PINNED by a click, a tap, Enter or Space, so its text can be scrolled and copied. Escape, a second click, a press
 * outside it, or focus moving elsewhere closes it. Every key it takes is stopped there: on the approval card Enter and
 * Escape otherwise answer the gate.
 * @param pre the block that holds the boxes
 * @param items the templates, indexed by a box's `data-tpl`
 * @param render the highlighted source of one template, as nodes
 * @gallery none draws nothing until a box in a code block is hovered; see `shot CodeRender --variant 'unquoted JSX template' --do 'hover:.tpl-box'`
 */
export function TemplatePreview({ pre, items, render }: { pre: RefObject<HTMLPreElement>; items: TemplatePreviewItem[]; render: (from: string) => ComponentChildren }) {
    // state: ui — which template's preview is open, and whether it is pinned
    const [open, setOpen] = useState<{ i: number; pinned: boolean } | null>(null);
    const card = useRef<HTMLDivElement>(null);
    // state: ui — the listeners are bound once, so they read the open preview from here
    const now = useRef(open);
    now.current = open;
    // state: ui — the pending hover open or close, and the two focus moves a render has to make
    const hold = useRef({ timer: 0, focusBody: false, quiet: false, pressed: false, hover: null as string | null, focus: null as string | null, y: null as number | null });

    const boxes = (i?: number): HTMLElement[] => [...(pre.current?.querySelectorAll<HTMLElement>(i == null ? "[data-tpl]" : `[data-tpl="${i}"]`) ?? [])];
    const set = (next: { i: number; pinned: boolean } | null): void => {
        clearTimeout(hold.current.timer);
        now.current = next;
        setOpen(next);
    };
    /** Close, and give focus back to the box if it was inside the preview. */
    const close = (): void => {
        const was = now.current;
        if (!was) return set(null);
        const root = card.current?.getRootNode() as Document | ShadowRoot | undefined;
        const inside = !!card.current?.contains(root?.activeElement ?? null);
        set(null);
        if (inside) { hold.current.quiet = true; boxes(was.i)[0]?.focus(); hold.current.quiet = false; }
    };
    const place = (): void => {
        const el = card.current, mine = now.current ? boxes(now.current.i) : [];
        if (!el || !mine.length) return;
        const rects = mine.flatMap((b) => { const lines = [...b.getClientRects()]; return lines.length ? lines : [b.getBoundingClientRect()]; });
        const whole = { left: rects[0].left, top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
        const vh = window.innerHeight;
        const y = hold.current.y;
        const root = el.getRootNode() as Document | ShadowRoot;
        const keep = [...root.querySelectorAll(KEEP_CLEAR)].map((k) => k.getBoundingClientRect()).filter((r) => r.height > 0 && r.bottom > 0 && r.top < vh);
        el.style.maxHeight = "";
        const size = el.getBoundingClientRect();
        const pos = placePreview(whole, { w: size.width, h: el.scrollHeight }, { w: window.innerWidth, h: vh }, keep, y != null ? lineAt(rects, y) : null);
        el.style.left = `${pos.left}px`;
        el.style.top = `${pos.top}px`;
        el.style.maxHeight = `${pos.maxHeight}px`;
    };
    /** Outline every piece of the argument under the pointer or holding the keyboard's focus, and of the open one. */
    const paint = (): void => {
        for (const b of boxes()) {
            const i = b.dataset.tpl!, on = now.current != null && i === String(now.current.i);
            b.classList.toggle("is-open", on);
            b.classList.toggle("is-hover", i === hold.current.hover);
            b.classList.toggle("is-focus", i === hold.current.focus);
            if (b.hasAttribute("aria-expanded")) b.setAttribute("aria-expanded", String(on));
        }
    };

    // After every render: the block's HTML may have been written again, so the boxes are marked anew.
    useLayoutEffect(() => {
        paint();
        if (!open || !card.current) return;
        // The top layer: above every neighbour, and clipped by no ancestor's overflow.
        try { if (!card.current.matches(":popover-open")) card.current.showPopover?.(); } catch { /* no popover here: z-index places it */ }
        place();
        if (hold.current.focusBody) { hold.current.focusBody = false; card.current.querySelector<HTMLElement>(".tpl-pop-body")?.focus(); }
    });

    // The boxes' own events, on the block that holds them. A LAYOUT effect: a box that is drawn must already be taking its
    // keys, or an Enter in the gap goes on to the approval card and answers its gate.
    useLayoutEffect(() => {
        const el = pre.current;
        if (!el) return;
        const boxOf = (t: EventTarget | null) => (t as Element | null)?.closest?.<HTMLElement>("[data-tpl]") ?? null;
        const later = (fn: () => void, ms: number) => { clearTimeout(hold.current.timer); hold.current.timer = window.setTimeout(fn, ms); };
        const pin = (i: number, byKey: boolean) => {
            if (now.current?.pinned && now.current.i === i) return close();
            hold.current.focusBody = byKey;
            set({ i, pinned: true });
        };
        const over = (e: PointerEvent) => {
            const box = boxOf(e.target);
            if (!box || e.pointerType === "touch") return;
            hold.current.hover = box.dataset.tpl!;
            hold.current.y = e.clientY;
            paint();
            if (now.current?.pinned) return;
            const i = Number(box.dataset.tpl);
            if (now.current?.i === i) return clearTimeout(hold.current.timer);
            later(() => set({ i, pinned: false }), HOVER_CARD_IN_MS);
        };
        const out = (e: PointerEvent) => {
            const box = boxOf(e.target);
            if (!box || e.pointerType === "touch" || boxOf(e.relatedTarget)?.dataset.tpl === box.dataset.tpl) return;
            hold.current.hover = null;
            paint();
            clearTimeout(hold.current.timer);
            if (now.current && !now.current.pinned) later(close, HOVER_CARD_OUT_MS);
        };
        const click = (e: MouseEvent) => {
            const box = boxOf(e.target);
            // A link inside the template's string is followed, not pinned over.
            if (!box || (e.target as Element).closest("a")) return;
            e.stopPropagation();   // an ancestor's click (a citation jumping to its step) is not this one
            const root = box.getRootNode() as Document & { getSelection?: () => Selection | null };
            const sel = root.getSelection?.() ?? document.getSelection?.();
            if (sel && !sel.isCollapsed && sel.containsNode?.(box, true)) return;   // text was being selected
            pin(Number(box.dataset.tpl), false);
        };
        const key = (e: KeyboardEvent) => {
            const box = boxOf(e.target);
            if (!box || (e.target as Element).closest("a") || (e.key !== "Enter" && e.key !== " ") || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) pin(Number(box.dataset.tpl), true);
        };
        const focus = (e: FocusEvent) => {
            const box = boxOf(e.target);
            if (!box || hold.current.quiet || (e.target as Element).closest("a")) return;
            // A press focuses the box too, and its click decides.
            if (hold.current.pressed) return;
            hold.current.focus = box.dataset.tpl!;
            hold.current.y = null;
            paint();
            if (!now.current?.pinned) set({ i: Number(box.dataset.tpl), pinned: false });
        };
        const blur = (e: FocusEvent) => {
            if (!boxOf(e.target)) return;
            hold.current.focus = null;
            paint();
        };
        const press = (e: Event) => {
            if (!boxOf(e.target)) return;
            hold.current.pressed = true;
            const done = () => { window.setTimeout(() => { hold.current.pressed = false; }, 0); window.removeEventListener("pointerup", done, true); window.removeEventListener("pointercancel", done, true); };
            window.addEventListener("pointerup", done, true);
            window.addEventListener("pointercancel", done, true);
        };
        const on: [string, (e: never) => void][] = [["pointerdown", press], ["pointerover", over], ["pointerout", out], ["click", click], ["keydown", key], ["focusin", focus], ["focusout", blur]];
        for (const [type, fn] of on) el.addEventListener(type, fn as EventListener);
        return () => { for (const [type, fn] of on) el.removeEventListener(type, fn as EventListener); clearTimeout(hold.current.timer); };
    }, []);

    // While open: what closes it, and what moves it.
    const up = open != null;
    useLayoutEffect(() => {
        const el = pre.current;
        if (!up || !el) return;
        const root = el.getRootNode() as Document | ShadowRoot;
        const host = (root as ShadowRoot).host as Element | undefined;
        const ours = (t: EventTarget | null) => {
            const node = t as Element | null;
            return !!node && (!!card.current?.contains(node) || node.closest?.("[data-tpl]")?.getAttribute("data-tpl") === String(now.current?.i) && el.contains(node));
        };
        const elsewhere = (e: Event) => { if (!ours(e.target)) set(null); };
        // A closed shadow root shows the document only its host, so what is outside the root is watched there.
        const beyond = (e: Event) => { if (e.target !== host) set(null); };
        const escape = (e: Event) => {
            if ((e as KeyboardEvent).key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close();
        };
        const moved = (e: Event) => { if (!card.current?.contains(e.target as Node)) place(); };
        const blurred = () => { if (!now.current?.pinned) set(null); };
        const listen: [EventTarget, string, (e: Event) => void][] = [
            [root, "pointerdown", elsewhere], [root, "focusin", elsewhere], [window, "keydown", escape],
            [root, "scroll", moved], [window, "resize", place], [window, "blur", blurred],
            ...(host ? [[document, "pointerdown", beyond], [document, "focusin", beyond]] as [EventTarget, string, (e: Event) => void][] : []),
        ];
        for (const [t, type, fn] of listen) t.addEventListener(type, fn, true);
        const unwatch = watchTrigger(el, () => set(null));
        return () => { for (const [t, type, fn] of listen) t.removeEventListener(type, fn, true); unwatch(); };
    }, [up]);

    const item = open && items[open.i];
    if (!item) return null;
    return (
        <div ref={card} class={`tpl-pop${open!.pinned ? " pinned" : ""}`} popover="manual" role="dialog" aria-label={item.title}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}
            onPointerEnter={() => clearTimeout(hold.current.timer)}
            onPointerLeave={(e) => { if (e.pointerType !== "touch" && !now.current?.pinned) { clearTimeout(hold.current.timer); hold.current.timer = window.setTimeout(close, HOVER_CARD_OUT_MS); } }}>
            <div class="tpl-pop-head"><span class="tpl-pop-title">{item.title}</span><span class="tpl-pop-sub">turned into text</span></div>
            <div class="tpl-pop-body" tabIndex={0}>{render(item.from)}</div>
        </div>
    );
}
