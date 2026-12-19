// task-ask-deck.tsx — the deck at the bottom of a run where its detached cells' waiting asks are answered: one card per task, one shown at a time, that never changes under the person's pointer.

// A detached cell's ask (docs/spec/ASYNC_CALLS.md, "The card") arrives after the step that started the cell returned,
// often after its turn ended, so it is answered where the run is going on: at the bottom. Several tasks can wait at
// once (at most MAX_WAITING_TASK_ASKS), so they share ONE container and the person moves through them. The order is
// `deckOrder` (task-ask-deck.ts): the shown card keeps its place while it waits, an arrival goes to the back, and only
// when the shown card leaves does the least time left pick the next. A change the person did not make holds the
// answers for DECK_INPUT_HOLD_MS, and a press answers only the card it began on. Answers key on `task.seq`. No product
// caller raises a task ask until the wiring PR.

import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { rev, sessionMap } from "../store";
import { ASK_ID } from "../../approval-key";
import { decidedSteps, sendApproval, askKey, cursorTipPlain, cursorTipOn } from "../ui-kit";
import { ApprovalRow } from "./approval-row";
import { FactList, askLines } from "./ask-card";
import { IconWarn, IconChevron } from "../icons";
import { scrollToStepSeq } from "./step-scroll";
import {
    TASK_ASK_HEADER, TASK_ASK_LOST, TASK_ASK_TIPS, taskAskExpiryLine, taskAskLine, taskAskSubline, taskCardLook, taskSeqOf,
    type HeldTaskAsk,
} from "../../task-asks";
import { DECK_INPUT_HOLD_MS, deckAccepts, deckOrder, deckTimeLeft, type DeckFront } from "../../task-ask-deck";

/** A horizontal wheel moves one card once its |deltaX| reaches this, and only when it outweighs deltaY. */
const WHEEL_STEP = 40;
/** Wheel events this soon after a wheel move are the same gesture and move nothing more. */
const WHEEL_GESTURE_MS = 300;

/** One run's deck, as the panel last drew it. Nothing here outlives a reload that the worker's events cannot rebuild:
 *  with no entry, the deck starts from `deckOrder(asks, undefined)`, and its first card is not held. */
interface DeckState {
    /** The task `deckOrder` keeps at the head of the order. */
    anchor?: string;
    /** The task whose card is shown, and its ask. */
    shown?: string;
    shownAsk?: string;
    /** When the shown card last changed, and whether the person changed it. */
    changedAt: number;
    byPerson: boolean;
    /** The ask the last pointerdown on an answer button began on. */
    pressed?: string;
    /** The ask the person's last move went to, until the redraw that shows it. */
    movedTo?: string;
    /** The asks waiting when the deck last drew, with the step each came from: what tells an arrival and a departure. */
    waiting: Map<string, number>;
    /** One line per card that left without an answer from this surface, while the deck existed. */
    foot: { id: string; text: string }[];
    /** What the live region last announced. */
    live: string;
    lastWheel: number;
}
const decks = new Map<string, DeckState>();   // state: ui — per run: the shown card, the hold's clock, the foot lines; rebuilt from events when absent

/** Whether this surface can answer the ask: a seq to answer under, a well-formed id, not external, not answered here. */
function answerable(a: HeldTaskAsk, hash: string): boolean {
    const seq = taskSeqOf(a);
    return seq !== undefined && !a.external && typeof a.id === "string" && ASK_ID.test(a.id) && !decidedSteps.has(askKey(hash, seq, a.id));
}

const lcFirst = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);

/** The deck's front as the hold reads it, from the CURRENT state: a click handler drawn for an earlier card reads it too. */
const frontOf = (st: DeckState): DeckFront => ({ askId: st.shownAsk ?? "", changedAt: st.changedAt, byPerson: st.byPerson });

/**
 * A run's waiting task asks as one deck at the bottom of the run: "{i} of {m}", previous and next, and the shown card
 * with its time left and its answers.
 * @gallery one task waiting {"hash":"g1","live":true,"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":1766137260000,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":1766137200000},"facts":{"argv":["git","--no-pager","status"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":[],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}}]}
 * @gallery three tasks waiting {"hash":"g3","live":true,"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":1766137260000,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":1766137200000},"facts":{"argv":["git","--no-pager","status"]}},{"id":"a1123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":1766137270000,"task":{"id":"t2","step":5,"localStep":4,"seq":9,"detachedAt":1766137210000},"facts":{"argv":["ls","-la"]}},{"id":"a2123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":1766137280000,"task":{"id":"t3","step":6,"localStep":5,"seq":11,"detachedAt":1766137220000},"facts":{"argv":["make","test"]}}]}
 * @group approval
 * @param asks the run's held task asks
 * @param hash the run
 * @param live whether the run is live on this surface
 */
export function TaskAskDeck({ asks, hash, live }: { asks: readonly HeldTaskAsk[]; hash: string; live: boolean }) {
    void rev.value;   // an answer here (`decidedSteps`), a move, a timer: all redraw through `rev`
    const now = Date.now();
    const waiting = live ? asks.filter((a) => a.state === "pending" && !a.refused && answerable(a, hash)) : [];
    let st = decks.get(hash);

    // Departures: asks that waited at the last draw and do not now. One answered here leaves no foot line.
    if (st) {
        const nowIds = new Set(waiting.map((a) => a.id));
        for (const [id, localStep] of st.waiting) {
            if (nowIds.has(id)) continue;
            const a = asks.find((x) => x.id === id);
            const seq = a ? taskSeqOf(a) : undefined;
            if (!a || (seq !== undefined && decidedSteps.has(askKey(hash, seq, id)))) continue;
            const look = taskCardLook(a, { live, now, expired: false });
            const line = look === "lost" ? TASK_ASK_LOST : look === "waiting" || look === "expired" ? null : taskAskLine(a, look);
            if (line) st.foot.push({ id, text: `Step ${localStep}'s cell stopped waiting: ${lcFirst(line)}` });
        }
    }
    if (!waiting.length) { decks.delete(hash); return null; }
    if (!st) st = { changedAt: -Infinity, byPerson: false, waiting: new Map(), foot: [], live: "", lastWheel: -Infinity };
    decks.set(hash, st);

    // Arrivals: announced, focus untouched. The deck's very first cards are not an arrival.
    const arrived = st.waiting.size > 0 && waiting.some((a) => !st!.waiting.has(a.id));
    st.waiting = new Map(waiting.map((a) => [a.id, a.task.localStep]));
    if (arrived) st.live = `Another call is waiting for you: ${new Set(waiting.map((a) => a.task.id)).size} in all.`;

    // The order, and the shown card. The shown task stays shown while it waits; when it leaves, the least time left.
    let order = deckOrder(waiting, st.anchor);
    if (st.shown === undefined || !order.some((a) => a.task.id === st!.shown)) {
        order = deckOrder(waiting, undefined);
        st.shown = order[0]!.task.id;
    }
    st.anchor = order[0]!.task.id;
    const i = order.findIndex((a) => a.task.id === st!.shown);
    const shown = order[i]!;
    if (shown.id !== st.shownAsk) {
        // A first card is not held; a card the person moved to is not; any other change is.
        const first = st.shownAsk === undefined;
        st.byPerson = st.movedTo === shown.id;
        st.changedAt = first ? -Infinity : now;
        st.shownAsk = shown.id;
    }
    st.movedTo = undefined;
    const held = !st.byPerson && now - st.changedAt < DECK_INPUT_HOLD_MS;

    const move = (to: number): void => {
        const s = decks.get(hash);
        const target = order[to];
        if (!s || !target) return;
        s.shown = target.task.id;
        s.movedTo = target.id;
        rev.value++;
    };
    const onKey = (e: KeyboardEvent): void => {
        if (e.key === "ArrowRight") { e.preventDefault(); move(i + 1); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); move(i - 1); }
    };
    const onWheel = (e: WheelEvent): void => {
        const s = decks.get(hash);
        if (!s || Math.abs(e.deltaX) < WHEEL_STEP || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
        const t = Date.now();
        if (t - s.lastWheel < WHEEL_GESTURE_MS) return;
        s.lastWheel = t;
        move(e.deltaX > 0 ? i + 1 : i - 1);
    };

    return (
        <div class="task-ask-deck" role="region" aria-label="Calls from earlier cells waiting for you" tabIndex={0} onKeyDown={onKey} onWheel={onWheel}>
            <DeckCard key={shown.id} a={shown} hash={hash} now={now} held={held}
                nav={order.length > 1 ? <DeckNav i={i} m={order.length} move={move} /> : null} />
            {st.foot.length ? <div class="task-ask-deck-foot">{st.foot.map((f) => <div key={f.id}>{f.text}</div>)}</div> : null}
            <span class="task-ask-deck-live" aria-live="polite">{st.live}</span>
            <DeckClock hash={hash} shown={shown} held={held} changedAt={st.changedAt} />
        </div>
    );
}

/** The deck's place in its order, "i of m" between previous and next: drawn only at two or more cards, on the shown
 *  card's header line and out of its flow (sidebar.css), so the card does not move when the second card arrives. */
function DeckNav({ i, m, move }: { i: number; m: number; move: (to: number) => void }) {
    return (
        <span class="task-ask-deck-nav">
            <button class="task-ask-deck-prev" aria-label="Previous call waiting" {...cursorTipOn("Previous call waiting")} disabled={i <= 0} onClick={() => move(i - 1)}><IconChevron /></button>
            <span class="task-ask-deck-count">{i + 1} of {m}</span>
            <button class="task-ask-deck-next" aria-label="Next call waiting" {...cursorTipOn("Next call waiting")} disabled={i >= m - 1} onClick={() => move(i + 1)}><IconChevron /></button>
        </span>
    );
}

/** The shown card: header (with the deck's {@link DeckNav} at two or more cards), the subline with its link to the
 *  detaching step, the facts, time left, expiry, answers. */
function DeckCard({ a, hash, now, held, nav }: { a: HeldTaskAsk; hash: string; now: number; held: boolean; nav: ComponentChildren }) {
    const seq = taskSeqOf(a)!;
    const due = typeof a.expiresAt === "number" && Number.isFinite(a.expiresAt) ? a.expiresAt : undefined;
    const open = due === undefined || now < due;
    const left = deckTimeLeft(a.expiresAt, now);
    const expiry = taskAskExpiryLine(a, now);
    const sub = taskAskSubline(a, now);
    const stepText = `step ${a.task.localStep}`;
    const at = sub.indexOf(stepText);
    const reveal = (e: MouseEvent): void => {
        e.preventDefault();
        const st = sessionMap.get(hash)?.steps?.find((s) => s.step === a.task.step);
        scrollToStepSeq(st?.seq ?? a.task.step, hash);
    };
    const answer = (ok: boolean, feedback?: string, rest?: true): void => {
        decidedSteps.add(askKey(hash, seq, a.id));
        rev.value++;
        sendApproval(hash, seq, ok, false, feedback, a.id, undefined, rest);
    };
    const guard = {
        down: (): void => { const s = decks.get(hash); if (s) s.pressed = a.id; },
        ok: (e: MouseEvent): boolean => {
            const s = decks.get(hash);
            if (!s) return false;
            const begun = e.detail === 0 ? a.id : s.pressed;   // a keyboard press is on the card it belongs to
            s.pressed = undefined;
            return deckAccepts({ askId: begun, at: Date.now() }, frontOf(s));
        },
    };
    return (
        <div class="astep-approve ask task-ask-card" data-ask-id={a.id}>
            <span class="appr-ask">{TASK_ASK_HEADER}</span>
            {nav}
            <span class="task-ask-sub">
                {at < 0 ? sub : <>{sub.slice(0, at)}<a href="#" class="task-ask-step-link" onClick={reveal}>{stepText}</a>{sub.slice(at + stepText.length)}</>}
            </span>
            {a.why ? <div class="appr-note" {...cursorTipPlain(a.why.detail)}><IconWarn /><span>{a.why.line}</span></div> : null}
            <FactList lines={askLines(a)} />
            {open && left ? <span class="task-ask-left">{left}</span> : null}
            {expiry ? <span class="task-ask-expiry">{expiry}</span> : null}
            {open
                ? <ApprovalRow grants={false} tips={TASK_ASK_TIPS} held={held} guard={guard}
                    decide={(ok, _persist, feedback) => answer(ok, feedback)}
                    rest={{ label: `Deny the rest of step ${a.task.localStep}'s cell`, answer: () => answer(false, undefined, true) }} />
                : null}
        </div>
    );
}

/** The deck's ONE timer: it wakes the deck at the next thing that changes what it draws (the hold's end, the shown
 *  card's expiry, the next change of its time left) and is replaced on every draw. */
function DeckClock({ hash, shown, held, changedAt }: { hash: string; shown: HeldTaskAsk; held: boolean; changedAt: number }) {
    useEffect(() => {
        const now = Date.now();
        const due = typeof shown.expiresAt === "number" && Number.isFinite(shown.expiresAt) ? shown.expiresAt : undefined;
        const waits: number[] = [];
        if (held) waits.push(changedAt + DECK_INPUT_HOLD_MS - now);
        if (due !== undefined && due > now) {
            const ms = due - now;
            waits.push(ms >= 60_000 ? (ms % 60_000 || 60_000) : (ms % 1000 || 1000));
            waits.push(ms);
        }
        if (!waits.length) return;
        const wait = Math.min(Math.max(0, Math.min(...waits)), 2 ** 31 - 1);
        const t = setTimeout(() => { if (decks.has(hash)) rev.value++; }, wait);
        return () => clearTimeout(t);
    });
    return null;
}
