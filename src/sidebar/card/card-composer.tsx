// The off-mode card's Spotlight composer: the model-picker chip (ComposerModelBar) and the task-input
// card (ComposerCard) that starts/steers a run from the HUD. Extracted from hud-card.tsx; reads the shared
// composer signals from ./card-state and the shared attach/thumb bits from ./composer.
import { useState, useEffect, useRef } from "preact/hooks";
import { models, modelKinds, config, ollamaIds, rev, sessionMap, backendError, notTaken } from "../store";
import { generatesText, producesEmbeddings } from "../../contract/contract-server";
import { IconChevron, IconEye, IconEyeOff } from "../icons";
import { useImageAttach, ThumbStrip, FileStrip } from "../transcript/composer";
import { services } from "../services";
import { ElementPill } from "../transcript/user-text";
import {
    composerModel, composerModelOpen, setComposerVision, COMMANDER_SCOPE, composerStream, composerMaxSteps, composerResolvedModel,
    composerOpen, composerElement, composerTarget, composerStarting, composerDraft, setDefaultModel,
    isOllamaModel, awaitStart, cardMessageSent,
} from "./card-state";
import { joinDraft, loadDraft, loadDraftFiles, loadDraftImages, onDraftRestored, saveDraft, saveDraftFiles, saveDraftImages, sendHeld } from "../drafts";
import { isCloudModel } from "../model";
import { visionChoices } from "../store";
import { visionFor, visionTip } from "../../vision-choice";
import { STEP_BUDGETS } from "../../agent/step-budget";
import { toHost } from "../parent-channel";
import { imagesRefusal, promptLine } from "../../contract/contract-run";
import { BringHereList, type Bringable } from "./card-bring";
import { MOVE_SESSION_LABEL } from "./move-label";
import { TurnChips, useTurnScan } from "../transcript/turn-scan-ui";
import { made, withMade } from "../made";
import { showWorking } from "../ui-kit";

// The composer's model control: a chip showing the run's model (the per-call pick, else the default) that
// opens a dropdown of the allowed models. Picking a row overrides the model FOR THIS RUN; the ★ persists it
// as the new default (SET_MODEL) — a testing shortcut so you rarely open Settings. A non-Ollama pick also
// gets an eye toggle for per-call native vision. Mirrors the Settings vision lock: Ollama auto-detects, so
// no toggle there.
export function ComposerModelBar() {
    const open = composerModelOpen.value;
    const sel = composerResolvedModel();
    const def = config.value.model || "";
    // The allowed set (LIST_MODELS already applied modelFilter) — but ALWAYS include the configured default:
    // a cloud default often isn't in the server's model list, and it'd be absurd to omit the model you're on.
    // Sorted A→Z so a long local list is scannable.
    //
    // EMBEDDING MODELS ARE NOT CHAT MODELS. This picker chooses who ANSWERS a task, and an embedding model
    // cannot answer anything — picking `embeddinggemma:300m` here spends a round trip to be told so, in a
    // list where it sits between two models that would have worked. The same predicate the Settings pickers
    // and the popup use, so the three cannot disagree about what a chat model is.
    //
    // `generatesText` fails OPEN and `producesEmbeddings` fails CLOSED, deliberately: a model we cannot
    // classify (a cloud id, an old server with no /api/show) stays offered, because dropping a model that
    // works is worse than listing one that does not. Only an AFFIRMATIVE "this embeds" removes a row.
    const chatOnly = (m: string) => {
        const caps = modelKinds.value[m] ?? null;
        return generatesText(caps) && !producesEmbeddings(caps);
    };
    const list = [...new Set(def ? [def, ...models.value.filter(chatOnly)] : models.value.filter(chatOnly))]
        .sort((a, b) => a.localeCompare(b));
    // Offer the native-vision toggle ONLY for an AFFIRMATIVELY non-Ollama model — provenance is unknown until
    // LIST_MODELS lands, and treating unknown as cloud made the eye flash in then out once the list loaded,
    // shoving the chip sideways (the "snap" on open). Unknown → no eye, no flash.
    const cloud = !!sel && isCloudModel(sel);
    const wrapRef = useRef<HTMLDivElement>(null);
    // Type-to-filter (contains-anywhere, case-insensitive) — a long local model list is a pain to scan.
    const [filter, setFilter] = useState("");
    const filterRef = useRef<HTMLInputElement>(null);
    const q = filter.trim().toLowerCase();
    const shown = q ? list.filter(m => m.toLowerCase().includes(q)) : list;
    // Close on any pointer-down outside the control (the iframe's own document — the menu floats over the body).
    useEffect(() => {
        if (!open) return;
        const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) composerModelOpen.value = false; };
        document.addEventListener("pointerdown", onDown, true);
        return () => document.removeEventListener("pointerdown", onDown, true);
    }, [open]);
    // Reset the filter + focus the box each time the menu opens, so you can just type.
    useEffect(() => { if (open) { setFilter(""); const id = requestAnimationFrame(() => filterRef.current?.focus()); return () => cancelAnimationFrame(id); } }, [open]);
    const pick = (m: string) => { composerModel.value = m === def ? "" : m; composerModelOpen.value = false; };
    return (
        <div class="cmp-model" ref={wrapRef}>
            <button class="cmp-model-btn" type="button" aria-haspopup="listbox" aria-expanded={open}
                title="Model for this run — click to switch (★ sets your default)"
                onClick={() => (composerModelOpen.value = !open)}>
                <span class="cmp-model-name">{sel || "no model"}</span>
                <IconChevron />
            </button>
            {cloud ? (() => {
                const { on, chosen } = visionFor(visionChoices.value, COMMANDER_SCOPE, sel);
                return (
                    <button class={`cmp-vis${on ? " on" : ""}${chosen ? "" : " assumed"}`} type="button" aria-pressed={on}
                        aria-label={on ? "Native vision on for this model" : "Native vision off for this model"}
                        title={visionTip(on, chosen)}
                        onClick={() => setComposerVision(sel, !on)}>{on ? <IconEye /> : <IconEyeOff />}</button>
                );
            })() : null}
            {open ? (
                <div class="cmp-model-menu" role="listbox">
                    <input ref={filterRef} class="cmp-model-filter" type="text" value={filter} placeholder="Filter models…"
                        aria-label="Filter models"
                        onInput={e => setFilter((e.target as HTMLInputElement).value)}
                        onKeyDown={e => {
                            if (e.key === "Enter" && shown.length) { e.preventDefault(); pick(shown[0]); }
                            else if (e.key === "Escape") { e.preventDefault(); composerModelOpen.value = false; }
                        }} />
                    {list.length === 0
                        ? <div class="cmp-model-empty">No models loaded — check the server URL / API key in Settings.</div>
                        : shown.length === 0
                            ? <div class="cmp-model-empty">No models match "{filter.trim()}".</div>
                            : shown.map(m => {
                                const isSel = m === sel, isDef = m === def, tag = isOllamaModel(m) ? "ollama" : (ollamaIds.value ? "cloud" : "");
                                return (
                                    <div key={m} class={`cmp-model-row${isSel ? " sel" : ""}`} role="option" aria-selected={isSel}
                                        onClick={() => pick(m)}>
                                        <span class="cmp-model-row-name">{m}</span>
                                        {tag ? <span class={`cmp-model-tag ${tag}`}>{tag}</span> : null}
                                        <button class={`cmp-model-star${isDef ? " on" : ""}`} type="button"
                                            title={isDef ? "Your default model" : "Set as default model"}
                                            onClick={e => { e.stopPropagation(); setDefaultModel(m); }}>{isDef ? "★" : "☆"}</button>
                                    </div>
                                );
                            })}
                </div>
            ) : null}
        </div>
    );
}

// The Spotlight composer — the HUD morphed into a task input. Reuses the card's head/body/foot anatomy
// (same 🤖 in the same top-left spot as every other state) so it reads as the SAME blob reshaping, not a
// new panel. On send it posts `startRun` to the shell → the page runs a real ml.agent() (hash, resumable).
/**
 * The HUD composer card: the task input, or (after "Bring a session here") the list of sessions to move to this tab.
 * @gallery bring list {"bring": {"now": 1800000000000, "rows": [
 *   {"hash": "a1", "title": "Summarise the pricing table", "url": "https://shop.example.com/pricing", "lastTs": 1799999400000, "held": true},
 *   {"hash": "b2", "title": "Find the cheapest flight to Lisbon in March and compare the layovers across every airline listed on the results page", "url": "https://flights.example.org/search?q=lis", "lastTs": 1799996400000, "held": false},
 *   {"hash": "c3", "title": "Extract the changelog entries", "url": "https://docs.example.net/changelog", "lastTs": 1799900000000, "held": false},
 *   {"hash": "d4", "title": "Fill in the expense form", "url": "https://shop.example.com/expenses", "lastTs": 1799500000000, "held": false},
 *   {"hash": "e5", "title": "Watch the build log", "url": "https://ci.example.com/builds/42", "lastTs": 1799999900000, "held": true, "running": true}]}}
 * @group card
 * @param props.bring for the gallery: open on the bring list with these rows (read against `now`, searched for `query`) instead of the task input
 */
export function ComposerCard({ bring }: { bring?: { rows: Bringable[]; now?: number; query?: string } } = {}) {
    // A refused start comes back with what it took (`startRefused`): the text, the files and the reason, read once.
    const [back] = useState(() => { const d = composerDraft.peek(); composerDraft.value = null; return d?.refusal !== undefined ? d : null; });
    const [text, setText] = useState(back?.text ?? "");
    const [err, setErr] = useState(back?.refusal ?? "");   // pre-flight complaint (e.g. no model configured) — blocks the send
    const target = composerTarget.value;   // NEW run (default) vs APPEND to the open run
    // Files ride along as in the session composer. A NEW run is the worker's (`startUserRun` checks them as an "agent"
    // run, PDFs included); a follow-up asks the runtime that holds the run, as the session composer does.
    const appendTo = target.mode === "append" ? target.hash : "";
    const att = useImageAttach(() => back?.imgs ?? [], {
        files: { target: () => "agent", accepts: () => !appendTo || services().acceptsFiles(appendTo), acceptsPdf: () => !appendTo || services().acceptsPdf(appendTo), initial: () => back?.files ?? [] },
    });
    // WHERE THE DRAFT IS KEPT, asked of the WORKER every time, never remembered here: an opaque key for the page this tab
    // shows now (a hash of its origin and path), or null while privacy mode covers the tab. The box opens with what was kept
    // under the key it is given then (`loaded`), and from then on a save, a send or a re-read happens only when a fresh
    // answer is that SAME key: covered meanwhile, or a navigation to another page, and nothing is written or read. A box
    // that opened with no key keeps nothing for as long as it is open, so it can never overwrite a draft it never showed.
    // A follow-up to a run is kept by the run's hash, still only while the tab is not covered.
    const ask = (): Promise<string | null> => (services().draftKey?.() ?? Promise.resolve(null))
        .then((k) => (k ? (appendTo ? `hud:run:${appendTo}` : `hud:new:${k}`) : null), () => null);
    const loaded = useRef<string | null>(null);
    const [ready, setReady] = useState(false);
    const cur = useRef({ text, draftImgs: att.draftImgs, docs: att.docs });
    cur.current = { text, draftImgs: att.draftImgs, docs: att.docs };
    /** Run `fn` with the key the box was loaded under, if the worker still answers that key now. */
    const underKey = (fn: (key: string) => void): Promise<boolean> =>
        ask().then((k) => { if (!k || k !== loaded.current || sent.current) return false; fn(k); return true; });
    /** Empty what was kept under `k`: a removal, never text, so it needs no fresh answer. */
    const drop = (k: string) => { saveDraft(k, ""); saveDraftImages(k, []); saveDraftFiles(k, []); };
    // Once the box has sent, a save still waiting on its answer must not write the sent text back as a draft.
    const sent = useRef(false);
    // The first answer: what was kept comes back. Text typed before it goes after the kept text; a refused send's text is
    // already in the store (`held`), so it is read from there instead of being shown twice.
    useEffect(() => {
        let live = true;
        void ask().then((k) => {
            if (!live || !k) return;
            const typed = cur.current;
            const t = back?.held ? loadDraft(k) : joinDraft(loadDraft(k), typed.text);
            setText(t);
            if (back?.held || !typed.draftImgs.length) att.restore(loadDraftImages(k));
            // A left-out picture's pill is no file the person attached: it stays, after the kept files.
            if (back?.held || typed.docs.every(d => d.picture)) att.setDocs(now => [...loadDraftFiles(k), ...now.filter(d => d.picture)]);
            loaded.current = k;
            setReady(true);
        });
        return () => { live = false; };
    }, []);
    // Saved as typed and as attached, each time under a fresh answer.
    useEffect(() => {
        if (!ready) return;
        void underKey((k) => {
            const { text: t, draftImgs, docs } = cur.current;
            saveDraft(k, t);
            saveDraftImages(k, draftImgs);
            saveDraftFiles(k, docs.filter(d => d.text !== undefined).map(d => ({ name: d.name, type: d.type, text: d.text! })));
        });
    }, [ready, text, att.draftImgs, att.docs]);
    // A send that failed or a store restored after the box was drawn: show what came back, if the key still holds.
    useEffect(() => ready ? onDraftRestored((r) => {
        if (r === loaded.current) void underKey((k) => { setText(loadDraft(k)); att.restore(loadDraftImages(k)); att.setDocs(loadDraftFiles(k)); });
    }) : undefined, [ready]);
    // Registered values in the draft (SECRET_HANDLES.md): chips with "send as is"; a detection never blocks the send.
    const scan = useTurnScan(text, att.docs, appendTo);
    const budget = composerMaxSteps.value;   // the step budget (persists across opens)
    // "Move session" (MOVE_RUN.md, "bring a session here"): the body lists this browser's sessions instead of the
    // task input, chosen by the header's second tab. A new task only, and only where the surface sits in a tab (the HUD).
    const [bringing, setBringing] = useState(!!bring);
    const canBring = target.mode === "new" && !!services().bringHere;
    const ref = useRef<HTMLTextAreaElement>(null);
    // Focus after a frame so the container's morph (and the shell's frame.focus) has landed.
    useEffect(() => { const id = requestAnimationFrame(() => ref.current?.focus()); return () => cancelAnimationFrame(id); }, []);
    const el = composerElement.value;   // right-click "ask about this" context, if any
    const appendRun = target.mode === "append" ? sessionMap.get(target.hash) : undefined;
    const close = () => { composerOpen.value = false; composerElement.value = null; composerTarget.value = { mode: "new" }; };
    const send = () => {
        const by = made();   // a new run goes after the draft key is asked for again
        const t = text.trim();
        const files = att.sendable, asIs = scan.asIs();
        if (!t && !att.imgs.length && !files.length && !el) return;   // allow an image-only, file-only OR element-only task
        if (imagesRefusal(att.imgs.length)) return;   // the strip says why
        // APPEND mode ("add to current run"): route to the open session — the page steers a running loop
        // (say) or starts a follow-up turn (run), and folds any element context into the message. No model
        // pre-flight (the run already resolved one). Optimistically flip it to working so the card morphs now.
        if (target.mode === "append") {
            notTaken.delete(target.hash);
            toHost(withMade({ __mlSidebarApp: "sessionSend", hash: target.hash, sent: cardMessageSent(target.hash, { text, imgs: att.imgs, files, element: el }), text: t, images: att.imgs, ...(files.length ? { files } : {}), ...(asIs ? { asIs } : {}), elementContext: el || undefined }, by));
            // No answer comes back for a follow-up, so the kept draft is simply emptied with the box, under the key it was
            // loaded under even when the tab is covered or has moved on since: the text has gone, so it must not come back.
            sent.current = true;
            if (loaded.current) drop(loaded.current);
            const s = sessionMap.get(target.hash);
            if (s) { showWorking(s); s.ended = false; rev.value++; }
            close();
            return;
        }
        // Pre-flight: a HUD run with no model at all would flash the orb, then fail at the background's
        // prepareRequest with "No model configured". Catch it HERE instead — an inline nudge, so a fresh
        // install that hasn't picked a model gets an actionable message, not a cryptic failure. A per-call
        // pick counts, so this only fires when there's neither an override nor a configured default.
        // Backend down: block a NEW run — it would only fail (or retry fruitlessly). The health probe clears
        // `backendError` the instant the box answers again, re-enabling submission. (Steering/appending an
        // EXISTING run above is allowed — its next model call rides out the outage via the background's
        // network retry, so an ongoing run recovers.)
        if (backendError.value) { setErr("Backend unreachable — can't start a new run until the server is back (it re-enables automatically)."); return; }
        const model = composerModel.value.trim();   // "" = follow the configured default
        const resolved = composerResolvedModel();
        if (!resolved) { setErr("No model set. Pick one from the model menu above, or set a default in the extension settings."); return; }
        // Native-vision override only rides along for a non-Ollama pick with the eye toggled on (Ollama
        // vision is auto-detected, so we never send it there — the background resolves it). undefined ⇒
        // omitted ⇒ ml.agent's default routing (delegate to the reader model if one sees).
        const vision = (isCloudModel(resolved) && visionFor(visionChoices.value, COMMANDER_SCOPE, resolved).on) ? true : undefined;
        // Bridge the round-trip: show a "Starting…" pill until the run's first event arrives (the composer
        // flies back to the corner and is instantly working). Safety-cleared if the run never surfaces.
        const t0 = Date.now();
        composerStarting.value = t0;
        setTimeout(() => { if (composerStarting.value === t0) composerStarting.value = 0; }, 10000);
        const imgs = att.imgs;
        const run = { __mlSidebarApp: "startRun", task: t, maxSteps: composerMaxSteps.value, model: model || undefined, vision, stream: composerStream.value || undefined, images: imgs, ...(files.length ? { files } : {}), ...(asIs ? { asIs } : {}), elementContext: el || undefined };
        close();
        sent.current = true;
        // The key is asked again first, so the run goes once it is known whether the store holds the send. Kept until the
        // worker takes the run: a refusal (`__mlStartRefused`) reopens the composer with all of it. Held in the store too
        // when the key still holds: taken when the run surfaces, put back when it is refused, and put back by the next page
        // load if this one dies first (drafts.ts).
        void (ready ? ask() : Promise.resolve(null)).then((k) => {
            const keep = k && k === loaded.current ? k : null;
            composerDraft.value = { text, imgs, files, element: el, ...(keep ? { held: true as const } : {}) };
            // Every start waits in line, held or not, so a refusal settles the send it answers.
            const outcome = awaitStart(t0);
            if (keep) void sendHeld(keep, text, imgs, () => outcome, files);
            // Covered or navigated since the box loaded: nothing is held, and what was saved before is emptied, so the
            // sent text does not reappear the next time the box opens on that page.
            else if (loaded.current) drop(loaded.current);
            toHost(withMade(run, by));
        });
    };
    return (
        <div class="card-app" data-rev={rev.value}>
            <div class="card-head">
                <span class="card-bot" aria-hidden="true">🤖</span>
                {canBring || bringing ? (
                    // What the card is for, as two tabs: the header names the mode it is in, and is where it is switched.
                    <div class="card-mode" role="tablist" aria-label="What to do on this page">
                        <button type="button" role="tab" class={`card-mode-tab${bringing ? "" : " on"}`} aria-selected={!bringing}
                            onClick={() => setBringing(false)}>New task</button>
                        <button type="button" role="tab" class={`card-mode-tab card-mode-bring${bringing ? " on" : ""}`} aria-selected={bringing}
                            onClick={() => setBringing(true)}>{MOVE_SESSION_LABEL}</button>
                    </div>
                ) : (
                    <span class="card-head-txt" title={appendRun ? (appendRun.title || promptLine(appendRun.task || "", appendRun.taskDisplay)) : undefined}>
                        {target.mode === "append" ? (appendRun?.status === "pending" ? "Steer this run" : "Add to run") : "New task"}
                    </span>
                )}
                <span class="sp" />
                {target.mode === "append" || bringing ? null : <ComposerModelBar />}
                <button class="card-x" aria-label="Cancel" title="Cancel" onClick={close}>✕</button>
            </div>
            {bringing ? <div class="card-body card-body-bring"><BringHereList onDone={close} rows={bring?.rows} now={bring?.now} query={bring?.query} /></div> : <>
            <div class="card-body">
                {el ? <ElementPill ctx={el} onRemove={() => (composerElement.value = null)} /> : null}
                <ThumbStrip imgs={att.imgs} loading={att.loading} onRemove={att.remove} />
                <FileStrip docs={att.docs} reasons={att.reasons} onRemove={att.removeDoc} scans={att.docs.map((_, i) => scan.file(i))} />
                <TurnChips chips={scan.chips} onToggle={scan.toggle} unreadable={scan.unreadable} />
                <textarea ref={ref} class="card-cmp-input" rows={3}
                    placeholder={el ? "Ask about the selected element…" : "Ask window.ml to do something on this page…"}
                    value={text}
                    onInput={e => { setText((e.target as HTMLTextAreaElement).value); if (err) setErr(""); }}
                    onPaste={att.onPaste} onDragOver={att.onDragOver} onDrop={att.onDrop}
                    onKeyDown={e => {
                        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
                        else if (e.key === "Escape") { e.preventDefault(); close(); }
                    }} />
                {err ? <div class="card-cmp-err">{err}</div>
                    : (backendError.value && target.mode !== "append") ? <div class="card-cmp-err">⚠ Backend unreachable — new runs are paused until the server is back.</div>
                        : null}
            </div>
            <div class="card-foot card-cmp-foot">
                <input ref={att.fileRef} type="file" accept={att.fileAccept} multiple style="display:none"
                    onChange={e => { att.addFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ""; }} />
                <button class="tt cbtn" onClick={() => att.fileRef.current?.click()} aria-label={att.canFiles ? "Attach a file" : "Attach an image"}>＋<span class="tt-pop left above" role="tooltip">{att.canFiles ? "Attach an image or a text file (or paste or drop one)" : "Attach an image (or paste one)"}</span></button>
                <span class="card-cmp-hint"><kbd class="kb">↵</kbd> send · <kbd class="kb">esc</kbd> cancel</span>
                <span class="sp" />
                {/* No `live` toggle. Streaming is what the Commander IS — a run you watch — so it was a
                    control whose only useful setting was the one it already had, sitting in a bar that has
                    too many. The signal stays (it is what the run is started with, and it is the seam a
                    control would return through); the button is gone. */}
                {/* Step budget — a pretty segmented control (not a bare <select>); caps the agent loop. */}
                <div class="card-cmp-budget" title="How many tool steps the agent may take">
                    <span class="card-cmp-budget-label">Steps</span>
                    <div class="seg" role="group" aria-label="Step budget">
                        {STEP_BUDGETS.map(n => (
                            <button key={n} class={`seg-opt${budget === n ? " on" : ""}`}
                                aria-pressed={budget === n} onClick={() => (composerMaxSteps.value = n)}>{n}</button>
                        ))}
                    </div>
                </div>
                <button class="appr-btn yes" onClick={send} disabled={(!text.trim() && !att.imgs.length && !att.sendable.length && !el) || !!imagesRefusal(att.imgs.length)}>Send</button>
            </div>
            </>}
        </div>
    );
}
