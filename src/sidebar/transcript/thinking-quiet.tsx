// thinking-quiet.tsx — which thinking blocks the reading view leaves out of a finished transcript, and how one that was on screen live goes.
//
// The chat page's Calm view draws thinking while it is being written (it is the sign that something is happening) and
// not in the finished conversation, unless this device's setting says to (`showThinking`, src/chat/view-mode.tsx).
// Only the drawing changes: the session keeps every word, and the detailed view, the DevTools panel, the overlay and
// the exports never ask.

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentTurnGroup } from "../debug-reducer";
import { focusMode, showThinking } from "../store";
import { afterOwnAnimations } from "../after-animations";

/** Is finished thinking left out here? Only in the reading view, and only while the setting is off. Read it in a render. */
export const thinkingQuiet = (): boolean => focusMode.value && !showThinking.value;

/** A turn whose thinking is all it has: no prose, no call, nothing that never started. */
const onlyThinking = (t: AgentTurnGroup): boolean =>
    !!t.reasoning?.trim() && !t.thought && !t.tools.length && !t.neverStarted?.length;

/**
 * A run's turns without their thinking, as the reading view draws them when the setting is off. A turn left with
 * nothing is dropped, so no group, count or gap stands for something that is not there.
 *
 * ONE EXCEPTION: a stretch that ENDED on thinking with no reply to read (stopped or failed mid-thought, at the step cap,
 * an empty answer, or a run that is over and never answered) keeps the thinking it ended on, or the person is left
 * with a blank reply.
 *
 * @param groups the run's turns, in order (`groupTurns`)
 * @param ends where each answer sits, in order, and whether it is something to read
 * @param live is the run still going? then nothing after the last answer has ended
 * @returns `drawn`, the turns to draw, and `hidden`, the turns (as they were) whose thinking was left out
 */
export function quietThinking(groups: AgentTurnGroup[], { ends, live }: { ends: readonly { atStep: number; read: boolean }[]; live: boolean }): { drawn: AgentTurnGroup[]; hidden: AgentTurnGroup[] } {
    const keep = new Set<AgentTurnGroup>();
    const keepEnding = (from: number, to: number): void => {
        const stretch = groups.filter(g => g.step > from && g.step <= to);
        for (let i = stretch.length - 1; i >= 0 && onlyThinking(stretch[i]); i--) keep.add(stretch[i]);
    };
    ends.forEach((e, i) => { if (!e.read) keepEnding(i ? ends[i - 1].atStep : -Infinity, e.atStep); });
    if (!live) keepEnding(ends.length ? ends[ends.length - 1].atStep : -Infinity, Infinity);
    const drawn: AgentTurnGroup[] = [], hidden: AgentTurnGroup[] = [];
    for (const t of groups) {
        if (!t.reasoning || keep.has(t)) { drawn.push(t); continue; }
        hidden.push(t);
        const bare = { ...t, reasoning: undefined };
        if (bare.thought || bare.tools.length || bare.neverStarted?.length) drawn.push(bare);
    }
    return { drawn, hidden };
}

/** How long, in ms, after a live thinking line leaves the screen its finished block may still be seen out. */
export const THOUGHT_HANDOFF_MS = 1000;

/** The live thinking lines, by `session:step`: Infinity while on screen, else when it left. */
// state: ui — which thinking lines this page has had on screen; lost on a reload, when there is nothing to see out
const onScreen = new Map<string, number>();

/** Draws the live thinking line of turn `step` and remembers that it was on screen, for {@link thoughtJustLeft}.
 *  @group sidebar/transcript
 *  @gallery none draws only its child; the live block is ThoughtBlock's picture */
export function LiveThought({ session, step, children }: { session: string; step: number; children: ComponentChildren }) {
    const key = `${session}:${step}`;
    onScreen.set(key, Infinity);
    // A layout effect: an ordinary one not yet run when the step lands leaves no cleanup, and the line "on screen" for ever.
    useLayoutEffect(() => () => {
        const now = Date.now();
        onScreen.set(key, now);
        for (const [k, at] of onScreen) if (now - at > THOUGHT_HANDOFF_MS) onScreen.delete(k);
    }, [key]);
    return <>{children}</>;
}

/** Was turn `step`'s thinking on screen live until just now? */
export const thoughtJustLeft = (session: string, step: number, now = Date.now()): boolean => {
    const at = onScreen.get(`${session}:${step}`);
    return at != null && now - at < THOUGHT_HANDOFF_MS;
};

/** A finished thinking block on its way out: drawn once, folded away by the surface's own animation, then gone. A surface
 *  that animates nothing (reduced motion) drops it before the first paint.
 *  @group sidebar/transcript
 *  @gallery none leaves as soon as it is drawn; tests/e2e/chat-thinking.spec.mjs is its picture */
export function ThoughtAway({ joined = false, onGone, children }: {
    /** the rest of its turn is drawn under it, so it takes no turn's gap */
    joined?: boolean;
    /** the block has folded away, or was taken down before it had: its owner must not draw it again. May be called twice */
    onGone?: () => void;
    children: ComponentChildren;
}) {
    const node = useRef<HTMLDivElement>(null);
    const [gone, setGone] = useState(false);
    useLayoutEffect(() => {
        const stop = afterOwnAnimations(node.current, () => { setGone(true); onGone?.(); });
        return () => { stop(); onGone?.(); };
    }, []);
    return gone ? null : <div class={`thought-leaving${joined ? " joined" : ""}`} ref={node} aria-hidden="true">{children}</div>;
}
