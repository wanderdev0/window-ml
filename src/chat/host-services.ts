// The services seam (src/sidebar/services.ts) as the CHAT CORE implements it: every call the shared session views make
// becomes a contract `Command` to the session's runtime, through the store (which turns a failure into a notice), and
// what belongs to the device instead of the runtime (the lightbox, prefs) goes to the `ClientPlatform`.
//
// A session identifier here is always a key, `runtime:hash`, which is how the command finds its runtime.
import type { JsonSchema } from "../contract";
import type { NeutralMessage } from "../contract/contract-chat";
import type { Command, CommandError, RuntimeId, SessionKey } from "../session/session-host";
import { parseSessionKey } from "../session/session-host";
import type { SidebarServices } from "../sidebar/services";
import { view } from "../sidebar/store";
import { answerNotTaken } from "../sidebar/ui-kit";
import { taskHost } from "../sidebar/step-tasks";
import { WAIT_SILENT_MS, failureText, type ChatStore } from "./chat-store";
import { mayCommand, resumesOnSend } from "./grants";
import { claimsVision } from "./sees-images";
import { fileViewers } from "./file-preview";
import { openAttached } from "./open-attached";
import type { ClientPlatform } from "./platform";
import { CRASH_NOT_RELOADED, crashOffer } from "./crash-offer";
import { summaryFor, summaryTab } from "./session-summary";

/** The failures that say a command was NOT taken: refused by the runtime, or by this page before sending. */
const NOT_TAKEN: ReadonlySet<CommandError["code"]> = new Set(["forbidden", "invalid", "not-found", "unsupported", "conflict"]);

/**
 * What the ENTRY knows about a runtime's box that the chat core cannot ask for itself. `modelResident` answers for
 * the runtimes whose `/api/ps` the entry can read (the extension's chat page: this browser's own runtime), and
 * `undefined` — not known — for every other one.
 */
export interface HostReadings {
    modelResident?(runtime: RuntimeId, model?: string | null): boolean | undefined;
    /** Price model calls against the snapshots THIS browser's worker holds (the extension's own chat page). A call
     *  from another runtime is priced only when this browser fetched the same snapshot; otherwise it says why. */
    priceCalls?: SidebarServices["priceCalls"];
    /** Scan a draft for registered values, for a runtime that is THIS browser's worker (the extension's own chat page); a
     *  runtime that is not answers null. Absent where nothing here holds the registry (the web build, the phone): no chip. */
    scanTurn?(runtime: RuntimeId, texts: string[]): Promise<unknown>;
    /** Open this page's Settings filtered to a field. */
    findSetting?: SidebarServices["findSetting"];
    /** Open the extension's settings view a `window-ml:` link names (sidebar/links.ts). */
    openAddress?: SidebarServices["openAddress"];
    /** The background-task feed of one runtime, where the entry has one (CHAT_PAGE.md, "Background tasks"): the web
     *  build's demo answers from a typed fixture (task-fixture.ts) until the worker's feed lands. */
    tasks?: { runtime: RuntimeId; list: NonNullable<SidebarServices["tasks"]>; cancel: NonNullable<SidebarServices["cancelTask"]>; tail?: NonNullable<SidebarServices["taskTail"]> };
    /** One of THIS browser's sessions' policies by bare hash, and the signal that any changed: the extension's own chat
     *  page only. A session on another runtime, and every other build, has none: the Access tab says it is not known. */
    policies?: { read: (hash: string) => ReturnType<NonNullable<SidebarServices["sessionPolicies"]>>; onChange: NonNullable<SidebarServices["onPoliciesChanged"]>;
        /** Open the session's Access tab on one policy (`openSessionPolicy`): what a click on a policy's name does. */
        open?: (session: SessionKey, id: string) => void };
    /** The crash line's Reload, on the extension's own chat page: `here` says whether a runtime is THIS browser's worker,
     *  the only one holding the tab, and `send` asks it to reload a session's crashed tab (`RELOAD_CRASHED`). Absent where
     *  no tab here can be reloaded (the web build, the phone): the line, no Reload. */
    crashReload?: { here(runtime: RuntimeId): boolean; send(hash: string): Promise<{ ok: true } | { error: string }> };
    /** The `detachedTaskMaxMin` setting of THIS browser, where the entry can read it (the extension's own chat page). */
    detachCapMin?(): number | undefined;
}

/** Resolves true once the page of earlier events now loading for a session has landed, failed, or been discarded, and
 *  false after WAIT_SILENT_MS of none of them (a reset while it loaded leaves it marked loading). */
function pageLanded(store: ChatStore, key: SessionKey): Promise<boolean> {
    return new Promise((done) => {
        let over = false;
        let off: (() => void) | undefined;
        const end = (landed: boolean) => {
            if (over) return;
            over = true;
            clearTimeout(limit);
            done(landed);
            // Released a tick later: `subscribe` calls back once before it has returned the way to stop.
            queueMicrotask(() => off?.());
        };
        const limit = setTimeout(() => end(false), WAIT_SILENT_MS);
        off = store.earlier.subscribe((all) => { if (!all.get(key)?.loading) end(true); });
    });
}

/** The services for a chat page over `store`'s host. `readings` is what the entry can tell about a runtime's box. */
export function hostServices(store: ChatStore, platform: ClientPlatform, readings: HostReadings = {}): SidebarServices {
    const idOf = (key: SessionKey) => parseSessionKey(key);
    const summaryOf = (key: SessionKey) => store.index.value.get(key);
    /** The runtime a session is on, when this client may send it a command of `type`. */
    const allowed = (key: SessionKey, type: Parameters<typeof mayCommand>[1]) => {
        const id = idOf(key);
        if (!id) return null;
        const rt = store.runtime(id.runtime);
        return rt && rt.online && mayCommand(rt, type, { key, summary: summaryOf(key) }, store.host.self) ? { id, rt } : null;
    };
    /** Whether this device may answer the session's approvals. Only a MISSING GRANT says no: an offline runtime where it is
     *  held, and a runtime not listed, read true. Reads the runtimes and index signals, so a render that asks stays subscribed. */
    const answers = (key: SessionKey): true | { runtime: string } => {
        const id = idOf(key);
        const rt = id ? store.runtime(id.runtime) : undefined;
        return !rt || mayCommand(rt, "approval.answer", { key, summary: summaryOf(key) }, store.host.self) ? true : { runtime: rt.name };
    };
    /**
     * Send one approval answer. A REFUSED one ({@link NOT_TAKEN}) is said on its card, which comes back with its answers,
     * and raises no notice; every other failure is the page's notice, as any command's.
     *
     * The limit: `unavailable`, `failed` and `aborted` may mean the answer ARRIVED, so none brings the card back, also
     * where nothing left this page. Such a card returns only when the history is sent again still waiting
     * (`forgetUntakenAnswers`).
     */
    const answerGate = async (key: SessionKey, seq: number, decision: boolean, persist: boolean, feedback?: string, ask?: string): Promise<void> => {
        const id = idOf(key);
        if (!id || answers(key) !== true) return;
        const r = await store.send({ type: "approval.answer", session: id, seq, decision: decision ? "approve" : "deny", ...(persist ? { persist } : {}), ...(feedback ? { feedback } : {}), ...(ask !== undefined ? { ask } : {}) }, { quiet: true });
        if (r.ok) return;
        if (NOT_TAKEN.has(r.error.code)) answerNotTaken({ hash: key, seq, ask: ask ?? null, text: failureText(r.error)! });
        else store.notifyFailure(r.error);
    };
    // A step's status dot opens the Tasks tab of the page's session information dialog (step-tasks.ts). Only where the
    // entry has a task feed: without one no dot says anything of a task.
    taskHost.value = readings.tasks ? {
        session: (hash) => {
            const s = summaryOf(hash as SessionKey);
            return s ? { background: s.background, open: () => { summaryTab.value = "tasks"; summaryFor.value = hash as SessionKey; } } : null;
        },
    } : null;
    return {
        // The store keeps it from the same root answer as the files count, and re-asks on `files-changed`.
        sessionAttachments: (key) => store.attachments.value.get(key as SessionKey),
        fileOpener: (key) => {
            const id = idOf(key as SessionKey);
            // Both are signals, so a chip drawn before the viewer mounted or the capability appeared draws again.
            const viewer = fileViewers.value > 0 && !!id && !!store.runtimes.value.find((r) => r.id === id.runtime)?.capabilities.filePreview;
            return viewer ? (file, from) => void openAttached(store, key as SessionKey, file, from) : null;
        },
        sideCalls: (key) => {
            const id = idOf(key);
            // Reads the runtimes signal, so a render that asks stays subscribed to the answer changing.
            const rt = id ? store.runtimes.value.find((r) => r.id === id.runtime) : undefined;
            return !!rt?.capabilities.sideCalls && !!allowed(key, "side.call");
        },
        sideCall: async (req) => {
            const id = idOf(req.session);
            if (!id) return { ok: false, error: "not a session key" };
            // Quiet: a gloss that could not be fetched shows as its own "retry" state, not as a notice.
            const cmd: Extract<Command, { type: "side.call" }> = {
                type: "side.call", runtime: id.runtime, purpose: req.purpose, session: id,
                // The views build these from literals; the runtime validates what arrives either way.
                messages: req.messages as NeutralMessage[], ...(req.schema ? { schema: req.schema as JsonSchema } : {}), maxTokens: req.maxTokens,
            };
            const r = await store.send(cmd, { quiet: true });
            return r.ok ? { ok: true, content: r.data.content } : { ok: false, error: r.error.message || r.error.code };
        },
        answersApprovals: (key) => answers(key as SessionKey),
        answerApproval: (key, seq, decision, persist, feedback, ask) => { void answerGate(key as SessionKey, seq, decision, persist, feedback, ask); },
        // Reads the runtimes signal, so a render that asks stays subscribed to the capability appearing.
        acceptsFiles: (key) => {
            const id = idOf(key as SessionKey);
            return !!id && !!store.runtimes.value.find((r) => r.id === id.runtime)?.capabilities.attachFiles;
        },
        acceptsPdf: (key) => {
            const id = idOf(key as SessionKey);
            return !!id && !!store.runtimes.value.find((r) => r.id === id.runtime)?.capabilities.attachPdf;
        },
        sendToSession: async (key, text, images, files, progress, asIs) => {
            const id = idOf(key);
            if (!id) return { ok: false, error: "no such session here" };
            // A RUN WHOSE TAB IS GONE, on a runtime that holds one with no tab, is resumed so first: the message is its next turn,
            // with no page (TABLESS_RUN.md, "Resuming with no page"). A refused resume sends nothing, so the composer keeps the text.
            const rt = store.runtimes.value.find((x) => x.id === id.runtime);
            if (resumesOnSend(rt, key as SessionKey, summaryOf(key as SessionKey), store.host.self)) {
                const back = await store.send({ type: "session.resume", session: id, target: { kind: "detached" } });
                if (!back.ok) return { ok: false, error: back.error.message || back.error.code };
            }
            const vision = !!images?.length && claimsVision(id.runtime, store.index.value.get(key as SessionKey)?.model);
            const r = await store.send({ type: "session.send", session: id, text, ...(images?.length ? { images } : {}), ...(files?.length ? { files } : {}), ...(asIs?.length ? { asIs } : {}), ...(vision ? { vision: true as const } : {}) }, progress ? { progress } : undefined);
            return r.ok ? { ok: true } : { ok: false, error: r.error.message || r.error.code };
        },
        // A PAGE CRASH ENDED THE LAST TURN: the row says so (`crashed`). Reads the index signal, so the line goes when the row clears.
        crashOffer: (key) => {
            const row = summaryOf(key as SessionKey), id = idOf(key as SessionKey);
            return row && id ? crashOffer(row, !readings.crashReload?.here(id.runtime)) : null;
        },
        ...(readings.crashReload ? {
            reloadCrashed: (key: string) => {
                const id = idOf(key as SessionKey);
                return id && readings.crashReload!.here(id.runtime) ? readings.crashReload!.send(id.hash) : Promise.resolve({ error: CRASH_NOT_RELOADED });
            },
        } : {}),
        // A scope is a session's key, or a runtime's id on the start page. Only the entry that holds the registry has it.
        ...(readings.scanTurn ? { scanTurn: (texts: string[], scope: string) => readings.scanTurn!(parseSessionKey(scope)?.runtime ?? scope, texts) } : {}),
        cancelSession: (key) => {
            const id = idOf(key);
            if (id) void store.send({ type: "session.cancel", session: id });
        },
        continueSession: (key, maxSteps) => {
            const id = idOf(key);
            if (id) void store.send({ type: "session.continue", session: id, ...(maxSteps ? { maxSteps } : {}) });
        },
        // TWO CONDITIONS, AND BOTH ARE THE RUNTIME'S ANSWER rather than ours. The page has to STILL HOLD the run,
        // because `session.continue` is delivered through it — without a tab the answer is "the page no longer holds
        // this run", so the button would be a press that does nothing, and the run's own bar is already offering the
        // thing that does work. And the runtime has to agree the run STOPPED AT ITS CAP, because that is the exact
        // precondition `session.continue` refuses on ("only a run that stopped at its step limit can be continued").
        //
        // That second one is here rather than left to the caller because the caller reads a DIFFERENT store. The
        // step pill is drawn from this client's own reduction of the event stream and the command is judged by the
        // runtime's index, and the two are separate reducers that can disagree — they did, on a run whose delegated
        // tool hung, which left the index saying "pending" while the last `agent-result` still said `hitCap`. The
        // button appeared and then refused when pressed. Asking the summary is asking the same store the worker will.
        canContinue: (key) => {
            const s = summaryOf(key as SessionKey);
            return !!s?.page?.tabId && s.status === "capped";
        },
        // The runtime's OWN reading, which is what `session.cancel` checks. Its precondition is exactly these two
        // statuses, so asking anything else here would be inventing a second rule. A session with no summary yet is
        // allowed: the caller has already decided it looks live, and the first paint of a real run must not be the
        // one with no way to stop it or answer it.
        // Resident WHERE. The reading belongs to the RUNTIME that holds the session, so it is asked of the entry
        // with that runtime named, and an entry that cannot read that runtime's box says NOT KNOWN — which
        // orbStatus renders as "Waiting for the model…", never as "Awakening…". A reading from some other box
        // would describe the wrong machine confidently.
        modelResident: (key, model) => {
            const id = idOf(key as SessionKey);
            return id && readings.modelResident ? readings.modelResident(id.runtime, model) : undefined;
        },
        stillLive: (key) => {
            const st = summaryOf(key as SessionKey)?.status;
            return st === undefined || st === "running" || st === "waiting";
        },
        tasksRun: (key) => (summaryOf(key as SessionKey)?.background?.running ?? 0) > 0,
        highlight: (ref) => {
            // The shared views outline things on "the session's page" without naming it, because in a panel there is
            // only one. Here that is the session being read.
            const v = view.value;
            if (v.name !== "detail") return;
            const ok = allowed(v.hash, "page.highlight");
            if (!ok?.rt.capabilities.highlight) return;
            const target = ref == null ? null : ref.selector ? { selector: ref.selector } : ref.token ? { token: ref.token } : undefined;
            if (target === undefined) return;
            // Quiet: hovering is not an action worth an error message, and it fires on every pointer move.
            void store.send({ type: "page.highlight", session: ok.id, ref: target }, { quiet: true });
        },
        openLightbox: (src) => platform.openImage(src),
        openLink: (url) => platform.openLink(url),
        hostAccess: null,
        sheetTitle: async () => null,
        // The snapshots a call ran under live in a runtime's worker: only the extension's own page can ask one.
        priceCalls: readings.priceCalls ?? null,
        // The page holds its own ChatStore over its host, so a view here never opens a second one.
        connectSessions: null,
        findSetting: readings.findSetting ?? null,
        openAddress: readings.openAddress ?? null,
        tasks: readings.tasks?.list ?? null,
        cancelTask: readings.tasks?.cancel ?? null,
        taskTail: readings.tasks?.tail ?? null,
        tasksRuntime: readings.tasks?.runtime ?? null,
        sessionPolicies: async (key) => {
            const id = idOf(key as SessionKey);
            return id && readings.policies && store.isLocal?.(id.runtime) ? readings.policies.read(id.hash) : null;
        },
        onPoliciesChanged: readings.policies?.onChange ?? null,
        policyOpener: (key) => {
            const id = idOf(key as SessionKey), open = readings.policies?.open;
            return id && open && store.isLocal?.(id.runtime)
                ? { where: "access", open: (policy) => open(key as SessionKey, policy) }
                : null;
        },
        // Only a runtime that is this page's own browser runs this bundle's limits.
        detachClock: (key) => {
            const id = idOf(key as SessionKey);
            if (!id || !store.isLocal?.(id.runtime)) return null;
            const capMin = readings.detachCapMin?.();
            return capMin === undefined ? {} : { capMin };
        },
        savePref: (key, value) => platform.prefs.set(key, value),
        saveFile: (name, data) => platform.saveFile(name, data),
        printDoc: platform.printDoc ?? null,
        // This page is served from a build, not installed as a versioned thing: its commit (BUILD_INFO) is the
        // identity an export carries.
        appVersion: null,
        assetUrl: (path) => { try { return new URL(path, location.href).href; } catch { return path; } },
        // A reference into a part of the session this page has not loaded: the store pages back through the runtime.
        loadEarlier: async (session) => {
            // A page already on its way (the edge above the transcript asked) is waited for: the store would answer a second
            // call at once, and a reference asking page after page would run out of tries and call the step gone.
            if (store.earlier.peek().get(session as SessionKey)?.loading) {
                // One that never lands ends the asking: more calls would each wait the whole limit again.
                if (!await pageLanded(store, session as SessionKey)) return { more: false };
            } else await store.loadEarlier(session as SessionKey);
            return { more: !!store.earlier.value.get(session as SessionKey)?.more };
        },
        earlierMore: (session) => !!store.earlier.peek().get(session as SessionKey)?.more,
        bench: false,
        // The values live in the runtime's own browser, which this page does not share.
        storedTable: null,
    };
}
