// stop-at-waits.mjs — stops a run at the nth wait of its worker, for rows that take each wait in turn.

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Count the worker's waits on something outside it, and stop the run at the nth: a storage call, a message to a tab or to
 * the offscreen document, a request, a call to the process host.
 * @param nth the wait to stop at; 0 stops nothing and only counts
 * @returns `on(bg)` wraps the worker's calls, `native(onNative)` a fake process host's, `arm()` starts the count, and what was seen:
 * `waits` before the first card, `cards` the step cards announced with their kind and whether the Stop came first, `events` all the page was sent, `stopped`
 * and when (`stoppedAt`), `drawn` how often the page was asked to draw a call after it, `asked` the
 * requests to the package index after it
 */
export function stopAtWait(nth) {
    let bg, armed = false;
    const seen = { waits: 0, cards: [], events: [], stopped: false, drawn: 0, asked: 0 };
    const held = async (what) => {
        if (!armed || seen.stopped || seen.cards.length) return;
        if (++seen.waits !== nth) return;
        const [runId] = bg.context.__mlRunStateForTest().controllers;
        seen.at = what;
        void bg.send({ type: "CANCEL_RUN", payload: { runId } }, { ...EXT });
        seen.stopped = true;
        seen.stoppedAt = Date.now();
        await sleep(5);
    };
    const wrap = (obj, op, name, note) => {
        const real = obj[op];
        obj[op] = async (...a) => { note?.(a); await held(name); return real.apply(obj, a); };
    };
    return {
        seen,
        arm: () => { armed = true; },
        native: (onNative) => (name, end) => {
            const receive = onNative(name, end);
            return receive && ((msg) => { if (armed) void held(`host.${msg.call}`).then(() => receive(msg)); else receive(msg); });
        },
        on(worker) {
            if (bg) return;
            bg = worker;
            const { chrome } = bg.context;
            for (const area of ["local", "session", "sync"]) for (const op of ["get", "set", "remove"]) if (chrome.storage[area]?.[op]) wrap(chrome.storage[area], op, `${area}.${op}`);
            wrap(chrome.tabs, "sendMessage", "tab", ([, msg]) => {
                if (seen.stopped && msg?.payload?.renderOnly) seen.drawn++;
                const ev = msg?.type === "ML_DEBUG_TO_PAGE" ? msg.event : undefined;
                if (ev) seen.events.push(JSON.parse(JSON.stringify(ev)));
                if (ev?.awaitingApproval) seen.cards.push({ id: ev.id, card: ev.renderIn?.type, seq: ev.seq, tool: ev.tool, late: seen.stopped, ...(ev.renderIn?.type === "packages" ? { files: JSON.stringify(ev.renderIn.verdict.files) } : {}) });
            });
            wrap(chrome.runtime, "sendMessage", "offscreen");
            wrap(bg.context, "fetch", "fetch", ([url]) => { if (seen.stopped && /^https:\/\/pypi\.org\//.test(String(url))) seen.asked++; });
        },
    };
}

/** Everything the worker keeps in the browser's storage, as one text, but its housekeeping log: that is saved on a timer of its own, whatever the run does. */
export async function storesOf(bg) {
    const { storage } = bg.context.chrome;
    const { ml_hk_log: _log, ml_hk_seen: _seen, ...session } = await storage.session.get(null);
    return JSON.stringify([await storage.local.get(null), session, await storage.sync.get(null)]);
}

/** Wait until the worker's stores have not changed for 100 ms, so a Stop's own writes have ended; fails after 5 s. */
export async function quietStores(bg) {
    let last = await storesOf(bg), since = Date.now();
    for (const t0 = since; Date.now() - since < 100;) {
        if (Date.now() - t0 > 5000) throw new Error("the worker's stores never went quiet");
        await sleep(10);
        const now = await storesOf(bg);
        if (now !== last) { last = now; since = Date.now(); }
    }
    return last;
}

/** Run `one(1)` to `one(count)`, eight at a time, and give their answers in order. */
export async function eachWait(count, one) {
    const out = [];
    for (let i = 0; i < count; i += 8) out.push(...await Promise.all(Array.from({ length: Math.min(8, count - i) }, (_, k) => one(i + k + 1))));
    return out;
}

/** A person's yes, with "remember", to the card of a step, as the panel sends it: the worker sends no answer to it. */
export const lateYes = (bg, card, extra = {}) => void bg.send({ type: "SET_APPROVAL", payload: { runId: card.id, seq: card.seq, decision: true, persist: true, ...extra } }, { ...EXT });
