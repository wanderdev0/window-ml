// frame-runs.mjs — reading a per-frame series of heights as runs of change, for the specs that sample the calm chat.

/**
 * Change runs in a series of heights: each maximal stretch of frames in which the height keeps changing, with how much it
 * changed, how long it took and its biggest single-frame step (a frame of over 90 ms is a machine stall and does not count). A one-frame change is a run of duration 0.
 */
export function runsOf(series, minDelta = 1) {
    const runs = [];
    // A frame that took this long was a stall on a loaded machine, not a snap: a long frame carries what several would, so it is not a step.
    const stalled = (i) => series[i].t - series[i - 1].t > 90;
    let cur = null;
    for (let i = 1; i < series.length; i++) {
        const d = series[i].v - series[i - 1].v;
        if (Math.abs(d) >= minDelta) {
            // A new run when the gap is long OR the direction turns: a rise and a fall are two changes, not one of their difference.
            if (!cur || series[i].t - cur.lastT > 60 || Math.sign(d) !== cur.dir) { cur = { from: series[i - 1].v, to: series[i].v, startT: series[i - 1].t, lastT: series[i].t, maxStep: stalled(i) ? 0 : Math.abs(d), dir: Math.sign(d) }; runs.push(cur); }
            else { cur.to = series[i].v; cur.lastT = series[i].t; cur.maxStep = Math.max(cur.maxStep, stalled(i) ? 0 : Math.abs(d)); }
        }
    }
    return runs.map((r) => ({ ...r, total: Math.abs(r.to - r.from), duration: r.lastT - r.startT }));
}

/** The least change, in px, that reads as a jump of a sampled cell: about a card's worth (the approval card is 100 px). */
export const CHANGE_PX = 60;
/** How far, in px, a child may move with nothing moving it, or end from its ease's target, and still count as still: the rounding of a measured box. */
export const KEEP_PX = 2;

/** The properties an animation may drive and still move a box's children rather than resize the box. */
export const TRANSFORM_PROPS = new Set(["transform", "translate", "scale"]);

/**
 * Whether an animation that drives `props` scales, rotates or skews its box in the frame its COMPUTED values were read (`scale`,
 * `rotate` and `transform` from getComputedStyle): only then does it change the measured height of the boxes inside it. A translate
 * never does. `transform` is read only in its computed form, `matrix(…)` or `matrix3d(…)`; anything else is not shown to reshape
 * the box, so it explains nothing.
 * @param {string[]} props the size properties the animation drives
 * @param {{ scale?: string, rotate?: string, transform?: string }} shape the box's computed values in that frame
 */
export function movesBoxes(props, shape) {
    if (!props.length || !props.every((p) => TRANSFORM_PROPS.has(p))) return false;
    const { scale, rotate, transform } = shape;
    if (scale && scale !== "none" && scale.trim().split(/\s+/).some((v) => Number(v) !== 1)) return true;
    if (rotate && rotate !== "none" && parseFloat(rotate.trim().split(/\s+/).at(-1)) !== 0) return true;
    if (!transform || transform === "none") return false;
    const m = /^matrix(3d)?\(([^()]*)\)$/.exec(transform.trim());
    if (!m) return false;
    const v = m[2].split(",").map(Number);
    if (v.some((x) => !Number.isFinite(x))) return false;
    if (!m[1]) return v.length === 6 && (v[0] !== 1 || v[1] !== 0 || v[2] !== 0 || v[3] !== 1);
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, null, null, null, 1];   // column-major; 12-14 are the translation
    return v.length === 16 && v.some((x, i) => id[i] !== null && x !== id[i]);
}

/**
 * One size animation as the sampler records it for a cell: `kid` is the id of the cell's child it runs on or inside (null when
 * it runs on the cell itself or around it), `self` that it runs on the cell element itself, `around` that it runs on the cell
 * or an ancestor of it, `move` that {@link movesBoxes} found it scaling, rotating or skewing its box in the frame it was read. A
 * translate is never `move`: it changes no measured height, so it can excuse none.
 * @typedef {{ kid: number | null, self: boolean, around: boolean, move: boolean }} SizeAnim
 */

/**
 * Whether a size animation explains a change of one child of the cell: it runs on that child or inside it; or it runs on the cell
 * or around it AND scales, rotates or skews it (`move`: that changes every descendant's measured height). A size animation on the
 * cell that RESIZES it (a padding or margin transition, a close) explains the cell's own box, never a child's jump; a translate
 * around it (`chat-tool-in`, `chat-turn-in`) explains nothing.
 * @param {SizeAnim} an the animation
 * @param {number} kid the child's id
 */
export function explainsChild(an, kid) {
    return an.kid === kid || (an.around && an.move);
}

/**
 * Whether a size animation explains the cell's own box (its change less its children's): it runs on the cell element itself.
 * @param {SizeAnim} an the animation
 */
export function explainsCell(an) {
    return an.self;
}

/**
 * The first jump of one sampled cell that no size animation explains, judged by FRAMES, never by the clock: a loaded runner can
 * draw no frame for longer than a whole ease, so how long a change took says nothing about whether it was animated.
 *
 * Each frame is `{ t, cells, ended, settled }`. A cell carries its height `h`, its children `ch` (`{ id, cls, h }`, `h` the
 * child's MARGIN box, so a card's margin leaves with the card) and its size animations `anims` (`{ run, fresh }`: each a list of
 * {@link SizeAnim}, those running in that frame and those started since the frame before). `ended` lists the ids of elements
 * whose size animation ran to its end since the frame before; `settled` lists the eases to a px height that ended since the
 * frame before (`{ cell, kid, name, cls, end, h, again }`: the cell and child holding the eased box, where it was going, where it
 * is, and whether a new size animation already moves it).
 *
 * Between two frames, a child whose height moved is explained ({@link explainsChild}) by a size animation running in the earlier
 * frame or started since; one that mounts, by one running in the later frame or started since; one that unmounts, only by its
 * own size animation having run to its end (a close cut short is a snap). An ease that ended short of its box (a stale target)
 * explains nothing: the difference between where it was going and where the box is was drawn in one frame. What no child
 * carries (the cell's padding, gap or border, or a margin that changed by itself: the cell's change less its children's) is
 * explained only by a size animation on the cell itself ({@link explainsCell}). What nothing explains is summed while the cell
 * keeps changing the same way (a still frame or a turn starts the sum over); the change is a jump once the sum's SIZE reaches
 * `changePx`, whichever way it went.
 * @param {any[]} frames the sampled frames, in order
 * @param {number} k which cell
 * @returns {null | { total: number, stale: boolean, from: number, to: number, startT: number, lastT: number, why: string[] }} the first jump, or null
 */
export function unexplainedJump(frames, k, changePx = CHANGE_PX, keepPx = KEEP_PX) {
    const rows = frames.filter((r) => r.cells[k]);
    let acc = 0, accFrom = 0, why = [];
    for (let i = 1; i < rows.length; i++) {
        const a = rows[i - 1], b = rows[i];
        const ca = a.cells[k], cb = b.cells[k];
        const A = new Map(ca.ch.map((c) => [c.id, c])), B = new Map(cb.ch.map((c) => [c.id, c]));
        const ranA = ca.anims?.run ?? [], ranB = cb.anims?.run ?? [], fresh = cb.anims?.fresh ?? [];
        const stale = b.settled.filter((s) => s.cell === k && s.h != null && !s.again && Math.abs(s.h - s.end) > keepPx);
        let open = 0, carried = 0; const here = [];
        for (const id of new Set([...A.keys(), ...B.keys()])) {
            const x = A.get(id), y = B.get(id);
            const d = (y?.h ?? 0) - (x?.h ?? 0);
            carried += d;
            if (Math.abs(d) <= keepPx) continue;
            const cls = (x ?? y).cls;
            const s = stale.find((z) => z.kid === id);
            if (s) { open += s.h - s.end; here.push(`stale target: the ${s.name} on ${s.cls} was going to ${s.end}px and ended with the box at ${s.h}px`); continue; }
            const by = (list) => list.some((an) => explainsChild(an, id));
            const moved = !y ? b.ended.includes(id) : !x ? (by(ranB) || by(fresh)) : (by(ranA) || by(fresh));
            if (!moved) { open += d; here.push(`${cls} ${!y ? "unmounted" : !x ? "mounted" : "moved"} ${d > 0 ? "+" : ""}${d}px with no size animation on it`); }
        }
        const dh = cb.h - ca.h;
        const rest = dh - carried;
        if (Math.abs(rest) > keepPx && !(ranA.some(explainsCell) || fresh.some(explainsCell))) { open += rest; here.push(`the cell's own box (padding, gap, border or a margin) ${rest > 0 ? "+" : ""}${rest}px with no size animation on the cell`); }
        if (dh === 0 || (acc !== 0 && Math.sign(dh) !== Math.sign(acc))) { acc = 0; why = []; }
        if (open !== 0) { if (acc === 0) accFrom = a.t; acc += open; why.push(`${Math.round(b.t)}ms: ${here.join("; ")}`); }
        if (Math.abs(acc) >= changePx) return { total: Math.abs(acc), stale: why.some((w) => w.includes("stale target")), from: ca.h, to: cb.h, startT: accFrom, lastT: b.t, why };
    }
    return null;
}
