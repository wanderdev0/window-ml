// page-chip.tsx — THE PAGE A RUN IS WORKING ON, as a chip: its host, and a click that brings that tab forward.
//
// Its own module because both halves of the page draw it — a row in the session list and the header of the session
// itself — and having it live in one of them made the other import from its sibling, which is how the list and the
// pane came to depend on each other in a circle.

import type { RuntimeInfo, SessionSummary } from "../session/session-host";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import type { ChatStore } from "./chat-store";
import { mayCommand } from "./grants";
import { hostOf } from "./page-pick";

/**
 * THE TAB A RUN IS DRIVING, said wherever that run is listed or opened.
 *
 * A session on this page can be one of several the agent owns at once, and until now nothing said which: the header
 * read `Work laptop · qwen3:32b`, which names the machine and the model and not the document being acted on. The
 * host is the part that identifies it; the title and the full URL ride the tip, because a URL is long and this sits
 * in a row that already ellipsizes.
 *
 * It is NOT a link. Opening the URL would make a second tab showing the same document, which is precisely not the
 * tab the run holds; `onShow` brings the run's own tab to the front instead (`tabFocus`, the contract's `tab.focus`).
 */
export function PageChip({ page, onShow }: { page: NonNullable<SessionSummary["page"]>; onShow?: () => void }) {
    const tip = <span><b>{page.title || "the page this run is on"}</b><br />{page.url}{onShow ? <><br /><i>Click to bring that tab to the front.</i></> : null}</span>;
    // WHERE THIS DEVICE CAN ACT ON IT, the chip is the way to the tab. Where it cannot — a runtime on somebody
    // else's machine — it stays what it was: the name of the document, and nothing that pretends to reach it.
    return onShow
        ? <button class="chat-page chat-page-go" data-inline-target {...cursorTipOn(tip)} onClick={onShow}>{hostOf(page.url)}</button>
        : <span class="chat-page" {...cursorTipOn(tip)}>{hostOf(page.url)}</span>;
}

/**
 * The busy chip: `page: <title> · after this turn` at EVERY width, the title ellipsized under the chip's cap while the
 * suffix stays whole. The full sentence is its accessible name and its tip. The title is outside text (a web page's), so
 * it is a text child here and the tip goes through `cursorTipPlain`, never markdown.
 */
function WaitNote({ what }: { what: string }) {
    const full = `page: ${what} · picking a tab waits for the turn to end`;
    // `data-tip-ok`: the tip says the same as the name, with the words the short form leaves out (`touch-probe.mjs`).
    return <span class="chat-pagepick chat-pagepick-wait" role="status" aria-label={full} data-tip-ok {...cursorTipPlain(full)}><span class="chat-pagepick-title">page: {what}</span><span class="chat-pagepick-after">{" · after this turn"}</span></span>;
}

/**
 * THE PAGE A SESSION'S NEXT TURN WORKS ON, beside send (TABLESS_RUN.md, "Resuming with no page"). On a run with a tab it
 * is that tab's title, read-only: the header's {@link PageChip} is the way to it. On a run with none it reads
 * `page: none ▾` and opens the form that attaches the run to a tab (`onPick`); without that the next message runs with
 * no page. Between turns only: a run that is going says it waits for the turn to end, because the move is made between
 * turns. A device that may not resume the session gets the words and no picker.
 * @param page the session's page, if the runtime said one
 * @param busy the run's turn is going (running, or waiting on an approval)
 * @param onPick open the attach form; absent where this device may not resume the session
 * @param detachTab the runtime can detach a run from its tab (`capabilities.detachTab`): a run WITH a tab opens the form too, whose "No tab" row detaches it
 * @gallery {"page":{"url":"https://fares.example/search","title":"Fare search","tabId":7},"busy":false}
 * @gallery {"busy":true,"onPick":"fn"}
 * @gallery {"page":{"url":"https://fares.example/search","title":"Fare search","tabId":7},"busy":false,"detachTab":true}
 * @gallery {"page":{"url":"https://fares.example/search","title":"Cheap flights from Amsterdam to Lisbon, compare fares across two hundred airlines","tabId":7},"busy":true,"detachTab":true,"onPick":"fn"}
 */
export function PagePick({ page, busy, onPick, detachTab }: { page?: SessionSummary["page"]; busy: boolean; onPick?: () => void; detachTab?: boolean }) {
    if (page?.tabId != null && detachTab && onPick) {
        // A run on a tab, on a runtime that can detach it: the chip opens the picker, whose "No tab" row detaches it. Between turns only.
        const label = page.title || hostOf(page.url);
        if (busy) return <WaitNote what={label} />;
        return <button class="chat-pagepick chat-pagepick-go" aria-label="Pick a tab for this session, or no tab" {...cursorTipOn("Pick another tab for the next turn, or none.")} onClick={onPick}>{label} ▾</button>;
    }
    if (page?.tabId != null) {
        // No tip: the session head's `PageChip` names this page and carries its URL, and a span whose only extra words
        // ride a tip says nothing on a phone (tests/e2e/touch-probe.mjs).
        return <span class="chat-pagepick">{page.title || hostOf(page.url)}</span>;
    }
    // The tip only restates "page: none" (`data-tip-ok`, touch-probe.mjs).
    if (!onPick) return <span class="chat-pagepick" data-tip-ok {...cursorTipOn("This run has no page. Its next turn runs with none.")}>page: none</span>;
    // Said, not only tipped: a disabled button gets no pointer events, so its tip would never show.
    if (busy) return <WaitNote what="none" />;
    return <button class="chat-pagepick chat-pagepick-go" aria-label="Pick a tab for this session" {...cursorTipOn("The next turn runs with no page. Pick a tab for it.")} onClick={onPick}>page: none ▾</button>;
}

/** The page chip's click: ask the RUNTIME to bring the run's tab (and its window) forward with `tab.focus`, so the chip
 *  works the same over a hub as on this browser. Undefined where there is no open tab or this client may not ask. */
export function tabFocus(store: ChatStore, rt: RuntimeInfo | undefined, summary: SessionSummary | undefined): (() => void) | undefined {
    const tabId = summary?.page?.tabId;
    if (!rt || tabId == null || !rt.capabilities.tabs || !mayCommand(rt, "tab.focus")) return undefined;
    return () => { void store.send({ type: "tab.focus", runtime: rt.id, tabId }); };
}
