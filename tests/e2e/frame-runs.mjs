// frame-runs.mjs — reading a per-frame series of heights as runs of change, for the specs that sample the calm chat.

/** How far, in ms, time may move over one sampled step before the step is a machine stall and not a frame. */
const STALL_MS = 90;

/**
 * Change runs in a series of heights: each maximal stretch of frames in which the height keeps changing, with how much it
 * changed, how long it took and its biggest single-frame step (a frame of over 90 ms is a machine stall and does not count). A one-frame change is a run of duration 0.
 *
 * A sample may carry `clock`, the `currentTime` of the animation driving the height: a step over which it advanced more than 90 ms is a
 * stall too. After a long frame the page can sample twice in quick succession, the animation's time standing still in the first and
 * catching up in the second, so the sampler's own clock reads about 10 ms over a step the animation spent 130 ms on. A snap moves
 * the height while that clock advances as usual, and still counts. Without a `clock` on both sides only `t` is asked.
 * @param {{ t: number, v: number, clock?: number | null }[]} series the samples, in order
 */
export function runsOf(series, minDelta = 1) {
    const runs = [];
    // A frame that took this long was a stall on a loaded machine, not a snap: a long frame carries what several would, so it is not a step.
    const stalled = (i) => series[i].t - series[i - 1].t > STALL_MS
        || (series[i].clock != null && series[i - 1].clock != null && series[i].clock - series[i - 1].clock > STALL_MS);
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

/**
 * The properties by which an animation changes a box's LAYOUT size: only an animation of one of these explains a height change.
 * A transform, translate, scale or rotate explains none: it moves or reshapes the box as drawn and leaves the layout where it was,
 * and nothing on the page animates a height that way. One that does in future fails rule 4b by name, and the rule is extended
 * then, with that animation's own rows. `top`, `bottom` and `inset` are left out too: they move a box unless its opposite edge
 * is set, and nothing in a cell animates them.
 */
export const LAYOUT_PROPS = new Set(["height", "max-height", "min-height", "grid-template-rows", "margin-top", "margin-bottom", "padding-top", "padding-bottom"]);

/**
 * One size animation as the sampler records it for a cell, or one that ended: `kid` is the id of the cell's child it runs on or
 * inside (null when it runs on the cell itself or around it), `self` that it runs on the cell element itself, `props` the size
 * properties it drives.
 * @typedef {{ kid: number | null, self: boolean, props: string[] }} SizeAnim
 */

/**
 * Whether an animation drives a layout size property ({@link LAYOUT_PROPS}).
 * @param {{ props: string[] }} an the animation
 */
export function resizes(an) {
    return an.props.some((p) => LAYOUT_PROPS.has(p));
}

/**
 * Whether a size animation explains a change of one child of the cell: it resizes, and runs on that child or inside it. One on the
 * cell or around it explains no child's jump, whatever it drives.
 * @param {SizeAnim} an the animation
 * @param {number} kid the child's id
 */
export function explainsChild(an, kid) {
    return an.kid === kid && resizes(an);
}

/**
 * Whether a size animation explains the cell's own box (its change less its children's): it resizes, and runs on the cell element itself.
 * @param {SizeAnim} an the animation
 */
export function explainsCell(an) {
    return an.self && resizes(an);
}

/** How many frames back a cell is looked for when frames between hold no cell at its place (about a second at 60 Hz). */
export const LOOKBACK_FRAMES = 60;

/**
 * What frame `i`'s cell at place `k` is compared with: the same element in the nearest earlier frame that holds it, at most
 * {@link LOOKBACK_FRAMES} back, wherever it sat (`a` that frame, `ca` that cell, `ended`/`settled` everything that ended since).
 * A cell no earlier frame holds REPLACED the cell at its place in the nearest earlier frame with one there (same bound), if that one is gone from frame `i`; if it is
 * still drawn (pushed down a place), the new cell MOUNTED, and there is nothing to compare: null. A cell with no id is compared
 * with the cell at its place in the nearest earlier frame that has one.
 */
function stepOf(frames, i, k) {
    const b = frames[i], cb = b.cells[k];
    if (!cb) return null;
    const since = (j) => ({ ended: frames.slice(j + 1, i + 1).flatMap((f) => f.ended ?? []), settled: frames.slice(j + 1, i + 1).flatMap((f) => f.settled ?? []) });
    let held = -1;   // the nearest earlier frame with a cell at place k
    for (let j = i - 1; j >= Math.max(0, i - LOOKBACK_FRAMES); j--) {
        const ca = cb.id != null ? frames[j].cells.find((c) => c.id === cb.id) : frames[j].cells[k];
        if (ca) return { a: frames[j], ca, ...since(j) };
        if (held < 0 && frames[j].cells[k]) held = j;
    }
    const ca = held < 0 ? null : frames[held].cells[k];
    if (!ca || b.cells.some((c) => c.id === ca.id)) return null;
    // a replacement is judged by the cell's height alone (`unexplainedJump`): nothing that ended or settled is read for it
    return { a: frames[held], ca, ended: [], settled: [] };
}

/**
 * The first jump of one sampled cell that no size animation explains, judged by FRAMES, never by the clock: a loaded runner can
 * draw no frame for longer than a whole ease, so how long a change took says nothing about whether it was animated.
 *
 * Each frame is `{ t, cells, ended, settled }`. A cell carries its element's `id`, its height `h`, its children `ch` (`{ id, cls, h }`, `h` the
 * child's MARGIN box, so a card's margin leaves with the card) and its size animations `anims` (`{ run, fresh }`: each a list of
 * {@link SizeAnim}, those running in that frame and those started since the frame before). `ended` lists the size animations
 * that ran to their end since the frame before (`{ id, props }`, the id of the element they ran on); `settled` lists the eases to a px height that ended since the
 * frame before (`{ cell, kid, name, cls, end, h, again }`: the cell and child holding the eased box, where it was going, where it
 * is, and whether a new size animation already moves it).
 *
 * Between two frames, a child whose height moved is explained ({@link explainsChild}) by a size animation running in the earlier
 * frame or started since; one that mounts, by one running in the later frame or started since; one that unmounts, only by its
 * own animation of a layout size property having run to its end (a close cut short is a snap). An ease that ended short of its box (a stale target)
 * explains nothing: the difference between where it was going and where the box is was drawn in one frame. What no child
 * carries (the cell's padding, gap or border, or a margin that changed by itself: the cell's change less its children's) is
 * explained only by a size animation on the cell itself ({@link explainsCell}). When the cell is a different element in the two
 * frames (its `id`: the live call handed into the transcript), its children are new nodes with nothing to match them to the old
 * ones by, so that step has no child terms: the cell's whole change is one term, explained only by a layout size animation on
 * the new cell or inside it. A cell is compared with the same element in the frame before wherever it sat in the list; only a
 * cell that was not there is a replacement, of the cell at its place, if that one is gone; a cell inserted ahead of one that
 * stays is a mount, and not judged. A frame with no cell at the place does not break the chain ({@link LOOKBACK_FRAMES}). A swap that moves height between children while the cell's own height holds is therefore not seen. What nothing explains is summed while the cell
 * keeps changing the same way (a still frame or a turn starts the sum over); the change is a jump once the sum's SIZE reaches
 * `changePx`, whichever way it went.
 * @param {any[]} frames the sampled frames, in order
 * @param {number} k which cell
 * @returns {null | { total: number, stale: boolean, from: number, to: number, startT: number, lastT: number, why: string[] }} the first jump, or null
 */
export function unexplainedJump(frames, k, changePx = CHANGE_PX, keepPx = KEEP_PX) {
    let acc = 0, accFrom = 0, why = [];
    for (let i = 1; i < frames.length; i++) {
        const st = stepOf(frames, i, k);
        if (!st) continue;
        const b = frames[i], cb = b.cells[k], { a, ca, ended, settled } = st;
        const A = new Map(ca.ch.map((c) => [c.id, c])), B = new Map(cb.ch.map((c) => [c.id, c]));
        const ranA = ca.anims?.run ?? [], ranB = cb.anims?.run ?? [], fresh = cb.anims?.fresh ?? [];
        const dh = cb.h - ca.h;
        let open = 0; const here = [];
        if (ca.id !== cb.id) {
            // The cell was REPLACED (the live call handed into the transcript): its children are new nodes, so nothing matches them
            // to the old ones; the change is the cell's height alone, explained only by a layout size animation on the new cell or
            // inside it (the handoff eases the new body's height from the old one's).
            if (Math.abs(dh) > keepPx && ![...ranB, ...fresh].some((an) => resizes(an) && (an.self || an.kid != null))) { open += dh; here.push(`the cell was replaced and its height changed ${dh > 0 ? "+" : ""}${dh}px`); }
        } else {
            const stale = settled.filter((s) => s.cell === k && s.h != null && !s.again && Math.abs(s.h - s.end) > keepPx);
            let carried = 0;
            for (const id of new Set([...A.keys(), ...B.keys()])) {
                const x = A.get(id), y = B.get(id);
                const d = (y?.h ?? 0) - (x?.h ?? 0);
                carried += d;
                if (Math.abs(d) <= keepPx) continue;
                const cls = (x ?? y).cls;
                const s = stale.find((z) => z.kid === id);
                if (s) { open += s.h - s.end; here.push(`stale target: the ${s.name} on ${s.cls} was going to ${s.end}px and ended with the box at ${s.h}px`); continue; }
                const by = (list) => list.some((an) => explainsChild(an, id));
                const moved = !y ? ended.some((e) => e.id === id && resizes(e)) : !x ? (by(ranB) || by(fresh)) : (by(ranA) || by(fresh));
                if (!moved) { open += d; here.push(`${cls} ${!y ? "unmounted" : !x ? "mounted" : "moved"} ${d > 0 ? "+" : ""}${d}px with no size animation on it`); }
        }
        const rest = dh - carried;
        if (Math.abs(rest) > keepPx && !(ranA.some(explainsCell) || fresh.some(explainsCell))) { open += rest; here.push(`the cell's own box (padding, gap, border or a margin) ${rest > 0 ? "+" : ""}${rest}px with no size animation on the cell`); }
        }
        if (dh === 0 || (acc !== 0 && Math.sign(dh) !== Math.sign(acc))) { acc = 0; why = []; }
        if (open !== 0) { if (acc === 0) accFrom = a.t; acc += open; why.push(`${Math.round(b.t)}ms: ${here.join("; ")}`); }
        if (Math.abs(acc) >= changePx) return { total: Math.abs(acc), stale: why.some((w) => w.includes("stale target")), from: ca.h, to: cb.h, startT: accFrom, lastT: b.t, why };
    }
    return null;
}

/**
 * Each step at which sampled cell `k` was replaced by another element (see {@link unexplainedJump}), with how far its height
 * moved: what a passing run reports, so the size of a real swap is known.
 * @param {any[]} frames the sampled frames, in order
 * @param {number} k which cell
 * @returns {{ t: number, from: number, to: number, dh: number }[]}
 */
export function cellSwaps(frames, k) {
    const out = [];
    for (let i = 1; i < frames.length; i++) {
        const st = stepOf(frames, i, k), cb = frames[i].cells[k], ca = st?.ca;
        if (ca && ca.id !== cb.id) out.push({ t: Math.round(frames[i].t), from: ca.h, to: cb.h, dh: cb.h - ca.h });
    }
    return out;
}
