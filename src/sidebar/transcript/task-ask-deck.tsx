// task-ask-deck.tsx — the deck at the bottom of a run where its detached cells' waiting asks are answered: one card per task, one shown at a time, that never changes under the person's pointer.

// A detached cell's ask (docs/spec/ASYNC_CALLS.md, "The card") arrives after the step that started the cell returned,
// often after its turn ended, so it is answered where the run is going on: at the bottom. Several tasks can wait at
// once (at most MAX_WAITING_TASK_ASKS), so they share ONE container and the person moves through them. The order is
// `deckOrder` (task-ask-deck.ts): the shown card keeps its place while it waits, an arrival goes to the back, and only
// when the shown card leaves does the least time left pick the next. A change the person did not make holds the
// answers for DECK_INPUT_HOLD_MS, and a press answers only the card it began on. Answers key on `task.seq`. No product
// caller raises a task ask until the wiring PR.

import { useEffect, useRef, useState } from "preact/hooks";
import { focusMode, rev, sessionMap } from "../store";
import { ASK_ID } from "../../approval-key";
import { decidedSteps, sendApproval, askKey, cursorTipPlain, CardDeck, Code } from "../ui-kit";
import { ApprovalRow } from "./approval-row";
import { services } from "../services";
import { FactList, askLines } from "./ask-card";
import { IconWarn } from "../icons";
import { scrollToStepSeq } from "./step-scroll";
import {
    TASK_ASK_HEADER, TASK_ASK_LOST, TASK_ASK_TIPS, taskAskCellCode, taskAskExcerpt, taskAskExpiryLine, taskAskLine, taskAskSubline, taskCardLook, taskSeqOf,
    type HeldTaskAsk,
} from "../../task-asks";
import { DECK_INPUT_HOLD_MS, deckAccepts, deckDue, deckOpen, deckOrder, deckTimeLeft, deckWake, type DeckFront } from "../../task-ask-deck";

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
    /** The ask whose card replaced another in a deck that stayed: it fades in rather than opening from nothing, so the deck never collapses. */
    swapAsk?: string;
    /** The ask the person's last move went to, until the redraw that shows it. */
    movedTo?: string;
    /** The asks waiting when the deck last drew, with the step each came from: what tells an arrival and a departure. */
    waiting: Map<string, number>;
    /** One line per card that left without an answer from this surface, while the deck existed. */
    foot: { id: string; text: string }[];
    /** What the live region last announced. */
    live: string;
}
const decks = new Map<string, DeckState>();   // state: ui — per run: the shown card, the hold's clock, the foot lines; rebuilt from events when absent

/** Whether this surface can answer the ask: a seq to answer under, a well-formed id, not external, not answered here. */
function answerable(a: HeldTaskAsk, hash: string): boolean {
    const seq = taskSeqOf(a);
    return seq !== undefined && !a.external && typeof a.id === "string" && ASK_ID.test(a.id) && !decidedSteps.has(askKey(hash, seq, a.id));
}

/** What one draw of the deck shows, kept so the deck can be drawn once more, as it was, on its way out. */
interface DeckFrame { hash: string; shown: HeldTaskAsk; i: number; count: number; foot: DeckState["foot"]; live: string; now: number; held: boolean; changedAt: number; swap: boolean }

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
    // The deck's last draw, and (in the calm view) that draw held on screen while the deck folds away after its last card goes.
    const last = useRef<DeckFrame | null>(null);   // state: ui — the last frame drawn, for the exit
    const exit = useRef<DeckFrame | null>(null);   // state: ui — the frame on its way out; CardDeck calls `gone` when its animation is over
    const [, bump] = useState(0);
    const gone = (): void => { if (exit.current) { exit.current = null; bump((n) => n + 1); } };
    const calm = focusMode.value;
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
    if (!waiting.length) {
        decks.delete(hash);
        const prev = last.current;
        last.current = null;
        if (calm && prev && prev.hash === hash && !exit.current) exit.current = prev;
        const f = exit.current;
        return f ? <DeckView f={f} move={() => {}} leaving onGone={gone} /> : null;
    }
    exit.current = null;
    if (!st) st = { changedAt: -Infinity, byPerson: false, waiting: new Map(), foot: [], live: "" };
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
        if (!first) st.swapAsk = shown.id;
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

    const f: DeckFrame = { hash, shown, i, count: order.length, foot: [...st.foot], live: st.live, now, held, changedAt: st.changedAt, swap: st.swapAsk === shown.id };
    last.current = f;
    return <DeckView f={f} move={move} />;
}

/** One frame of the deck: the head, the shown card, the foot, the announcement and the clock. Drawn again with `leaving` once its last card is gone, so the exit starts from the pixels the person last saw. */
function DeckView({ f, move, leaving, onGone }: { f: DeckFrame; move: (to: number) => void; leaving?: boolean; onGone?: () => void }) {
    return (
        <CardDeck cls="task-ask-deck" index={f.i} count={f.count} onMove={move} label="Calls from earlier cells waiting for you"
            prevLabel="Previous call waiting" nextLabel="Next call waiting" leaving={leaving} onGone={onGone}>
            <DeckCard key={f.shown.id} a={f.shown} hash={f.hash} now={f.now} held={f.held} swap={f.swap} />
            {f.foot.length ? <div class="task-ask-deck-foot">{f.foot.map((x) => <div key={x.id}>{x.text}</div>)}</div> : null}
            <span class="task-ask-deck-live" aria-live="polite">{f.live}</span>
            {leaving ? null : <DeckClock hash={f.hash} shown={f.shown} held={f.held} changedAt={f.changedAt} drawnAt={f.now} />}
        </CardDeck>
    );
}

/** The shown card: header, the subline with its link to the detaching step, the facts, time left, expiry, answers. */
function DeckCard({ a, hash, now, held, swap }: { a: HeldTaskAsk; hash: string; now: number; held: boolean; swap: boolean }) {
    const seq = taskSeqOf(a)!;
    const open = deckOpen(deckDue(a.expiresAt), now);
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
        <div class={`astep-approve ask task-ask-card${swap ? " swap" : ""}`} data-ask-id={a.id}>
            <span class="appr-ask">{TASK_ASK_HEADER}</span>
            <span class="task-ask-sub">
                {at < 0 ? sub : <>{sub.slice(0, at)}<a href="#" class="task-ask-step-link" onClick={reveal}>{stepText}</a>{sub.slice(at + stepText.length)}</>}
            </span>
            {a.why ? <div class="appr-note" {...cursorTipPlain(a.why.detail)}><IconWarn /><span>{a.why.line}</span></div> : null}
            <FactList lines={askLines(a)} />
            <CellExcerpt key={a.id} a={a} hash={hash} />
            {open && left ? <span class="task-ask-left">{left}</span> : null}
            {expiry ? <span class="task-ask-expiry">{expiry}</span> : null}
            {open
                ? <ApprovalRow grants={false} tips={TASK_ASK_TIPS} held={held} guard={guard}
                    decide={(ok, _persist, feedback) => answer(ok, feedback)}
                    rest={services().answersRest?.(hash) === true
                        ? { label: `Deny the rest of step ${a.task.localStep}'s cell`, answer: () => answer(false, undefined, true) }
                        : undefined} />
                : null}
        </div>
    );
}

/** The cell's code around the call a task card waits at, through the code block the step's In block uses, with the call boxed
 *  and a button for the whole cell. Nothing when the ask has no site that holds to the step's code. DISPLAY ONLY. */
function CellExcerpt({ a, hash }: { a: HeldTaskAsk; hash: string }) {
    const [whole, setWhole] = useState(false);
    const code = taskAskCellCode(sessionMap.get(hash)?.steps?.find((s) => s.step === a.task.step && s.tool === "python_exec"));
    const ex = taskAskExcerpt(code, a.site, whole);
    if (!ex) return null;
    // The WHOLE cell is highlighted and each kept row cut to its window (`slice`), so the excerpt is coloured as the cell is.
    const mark = { line: ex.mark.line, col: ex.mark.col, endLine: ex.mark.endLine, endCol: ex.mark.endCol };
    return (
        <div class="task-ask-excerpt">
            <Code text={code!} lang="python" slice={whole ? undefined : { first: ex.first, cuts: ex.cuts }} pause={mark} />
            <button type="button" class="task-ask-excerpt-toggle" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? "Hide the whole cell" : "Show the whole cell"}</button>
        </div>
    );
}

/** The deck's ONE timer: it wakes the deck at the next thing that changes what it draws (the hold's end, the shown
 *  card's expiry, the next change of its time left) and is replaced on every draw. */
function DeckClock({ hash, shown, held, changedAt, drawnAt }: { hash: string; shown: HeldTaskAsk; held: boolean; changedAt: number; drawnAt: number }) {
    useEffect(() => {
        const wait = deckWake({ now: Date.now(), drawnAt, due: deckDue(shown.expiresAt), held, changedAt });
        if (wait === undefined) return;
        const t = setTimeout(() => { if (decks.has(hash)) rev.value++; }, wait);
        return () => clearTimeout(t);
    });
    return null;
}
