// trusted-aim.ts — where trusted input may land: the canvas a selector names, and which element holds the focus, read from the page in a world of the worker's own.

import { isOwnUiId } from "../ids";

/** One CDP command on the tab the aim is for. */
export type AimSend = <T = Record<string, unknown>>(method: string, params: Record<string, unknown>) => Promise<T>;

/** What the canvas probe found: the canvas's centre in viewport CSS px and whether it is the topmost element there, or why there is none. */
export type CanvasAim = { x: number; y: number; hit: boolean } | { none: "selector" | "match" | "canvas" | "box" };

/** Where the keyboard's input goes: the page's own document, or a frame whose document the page cannot read (its node id); `own` when it is the extension's own UI. */
export type FocusAt = { frame: number | null; own?: true };

/** Does a CDP node's flat `[name, value, …]` attribute list carry an id of the shell's own UI ({@link isOwnUiId})? */
export const ownUiHost = (attrs: string[] | undefined): boolean => {
    for (let i = 0; attrs && i + 1 < attrs.length; i += 2) if (attrs[i] === "id" && isOwnUiId(attrs[i + 1])) return true;
    return false;
};

/**
 * Is a shadow root one of the shell's? Told by a child with an own-UI id, since the page can rename the host. A root that
 * cannot be read counts as ours.
 * @param send the tab's CDP commands
 * @param root the root, by either of its node ids
 */
export async function ownUiRoot(send: AimSend, root: { nodeId: number } | { backendNodeId: number }): Promise<boolean> {
    try {
        const r = await send<{ node?: { children?: { attributes?: string[] }[] } }>("DOM.describeNode", { ...root, depth: 1 });
        return (r?.node?.children || []).some((c) => ownUiHost(c.attributes));
    } catch { return true; }
}

/** What {@link canvasAim} asks about besides the call's own selector and index. */
export interface CanvasAsk {
    /** Hit-test this viewport point instead of the canvas's centre. */
    at?: { x: number; y: number };
}

/** How many shadow roots and frames a walk enters before it gives up. */
const DEPTH_MAX = 32;

/**
 * Find, measure and hit-test in ONE synchronous call, so nothing of the page runs between the three. The selector's hops
 * enter open shadow roots and same-origin frames; the hit test descends through the same two. A closed root or a frame of
 * another origin is not entered, so an element of one above the canvas is a miss.
 */
const CANVAS_FN = `function (hops, index, depth, given) {
    let scopes = [document];
    for (let i = 0; i < hops.length; i++) {
        const found = [];
        for (const s of scopes) { try { found.push(...s.querySelectorAll(hops[i])); } catch { return { none: "selector" }; } }
        if (i === hops.length - 1) { scopes = found; break; }
        scopes = [];
        for (const h of found) { let d = null; try { d = h.contentDocument; } catch {} const into = h.shadowRoot || d; if (into) scopes.push(into); }
    }
    const el = scopes[index];
    if (!el) return { none: "match" };
    if (el.localName !== "canvas") return { none: "canvas" };
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return { none: "box" };
    let x = r.left + r.width / 2, y = r.top + r.height / 2;
    for (let w = el.ownerDocument.defaultView, n = 0; w && w !== window && n < depth; w = w.parent, n++) {
        const f = w.frameElement; if (!f) return { none: "box" };
        const b = f.getBoundingClientRect(); x += b.left + f.clientLeft; y += b.top + f.clientTop;
    }
    x = given ? given.x : Math.round(x); y = given ? given.y : Math.round(y);
    let root = document, px = x, py = y, at = null;
    for (let n = 0; n < depth; n++) {
        const e = root.elementFromPoint(px, py);
        if (!e || e === at) break;
        at = e;
        if (e === el) break;
        if (e.shadowRoot) { root = e.shadowRoot; continue; }
        let d = null; try { d = e.contentDocument; } catch {}
        if (!d) break;
        const b = e.getBoundingClientRect(); px -= b.left + e.clientLeft; py -= b.top + e.clientTop; root = d;
    }
    return { x, y, hit: at === el };
}`;

/** The element at the end of `this` root's focus, or at a point of the viewport when one is given, through open shadow roots and same-origin frames. */
const DEEPEST_FN = `function (point, depth) {
    let root = this, at = null, px = point && point.x, py = point && point.y;
    for (let n = 0; n < depth; n++) {
        const e = point ? root.elementFromPoint(px, py) : root.activeElement;
        if (!e || e === at) break;
        at = e;
        if (e.shadowRoot) { root = e.shadowRoot; continue; }
        let d = null; try { d = e.contentDocument; } catch {}
        if (!d) break;
        if (point) { const b = e.getBoundingClientRect(); px -= b.left + e.clientLeft; py -= b.top + e.clientTop; }
        root = d;
    }
    return at;
}`;

/** Elements that hold a document of their own. */
const FRAMES = new Set(["IFRAME", "FRAME", "OBJECT", "EMBED", "FENCEDFRAME"]);

/**
 * A world of the worker's own in the tab's top frame, where the page has patched no builtin.
 * @param send the tab's CDP commands
 * @returns its execution context, or null when the browser made none
 */
export async function aimWorld(send: AimSend): Promise<number | null> {
    const tree = await send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree", {});
    const frameId = tree?.frameTree?.frame?.id;
    const world = frameId ? await send<{ executionContextId?: number }>("Page.createIsolatedWorld", { frameId, worldName: "wml-trusted-aim", grantUniveralAccess: false }) : null;
    return typeof world?.executionContextId === "number" ? world.executionContextId : null;
}

/**
 * The canvas the call's selector and index name, its centre, and whether it is topmost there.
 * @param send the tab's CDP commands
 * @param world {@link aimWorld}'s context
 * @param selector the MODEL's selector, `>>>` hops allowed
 * @param index the MODEL's index
 * @param ask what else to ask of it
 * @returns the aim, or null when the browser gave no answer of that shape
 */
export async function canvasAim(send: AimSend, world: number, selector: string, index: number, ask: CanvasAsk = {}): Promise<CanvasAim | null> {
    const hops = selector.split(">>>").map((h) => h.trim()).filter(Boolean);
    const r = await send<{ result?: { value?: CanvasAim } }>("Runtime.callFunctionOn", { executionContextId: world, functionDeclaration: CANVAS_FN,
        arguments: [{ value: hops }, { value: index }, { value: DEPTH_MAX }, { value: ask.at ?? null }], returnByValue: true });
    const v = r?.result?.value;
    if (!v || typeof v !== "object") return null;
    if ("none" in v) return v;
    return Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x, y: v.y, hit: v.hit === true } : null;
}

/**
 * The frame of another origin the keyboard's input goes to, or the one at a point; null when it is the page's own document.
 * Closed shadow roots are entered through the DOM domain, as the page's script cannot, but the shell's: those answer `own`.
 * @param send the tab's CDP commands
 * @param world {@link aimWorld}'s context
 * @param point a viewport point to ask about instead of the focus
 * @returns where it goes, or null when it could not be read (the caller sends nothing)
 */
export async function focusAt(send: AimSend, world: number, point?: { x: number; y: number }): Promise<FocusAt | null> {
    const held: string[] = [];
    const hold = (id: string | undefined): string | undefined => { if (id) held.push(id); return id; };
    try {
        let root = hold((await send<{ result?: { objectId?: string } }>("Runtime.evaluate", { expression: "document", contextId: world }))?.result?.objectId);
        for (let n = 0; root && n < DEPTH_MAX; n++) {
            const r = await send<{ result?: { objectId?: string; subtype?: string } }>("Runtime.callFunctionOn", { objectId: root, functionDeclaration: DEEPEST_FN,
                arguments: [{ value: point ?? null }, { value: DEPTH_MAX }] });
            if (r?.result?.subtype === "null") return { frame: null };   // nothing there: the document itself
            const el = hold(r?.result?.objectId);
            if (!el) return null;
            const { node } = await send<{ node?: { nodeName?: string; backendNodeId?: number; attributes?: string[]; shadowRoots?: { shadowRootType?: string; backendNodeId?: number }[] } }>("DOM.describeNode", { objectId: el, depth: 0, pierce: true });
            if (!node?.nodeName || typeof node.backendNodeId !== "number") return null;
            if (ownUiHost(node.attributes)) return { frame: null, own: true };
            if (FRAMES.has(node.nodeName.toUpperCase())) return { frame: node.backendNodeId };
            const closed = node.shadowRoots?.find((s) => s.shadowRootType === "closed" && typeof s.backendNodeId === "number");
            if (!closed) return { frame: null };
            if (await ownUiRoot(send, { backendNodeId: closed.backendNodeId! })) return { frame: null, own: true };
            root = hold((await send<{ object?: { objectId?: string } }>("DOM.resolveNode", { backendNodeId: closed.backendNodeId, executionContextId: world }))?.object?.objectId);
        }
        return null;
    } finally {
        for (const objectId of held) await send("Runtime.releaseObject", { objectId }).catch(() => { /* best-effort */ });
    }
}
