// helpers-popup-fixture.mjs — the toolbar popup (dist/popup.html + dist/popup.js) in jsdom over a scriptable mock `chrome`.
//
// The worker's answers are a map from message `type` to a function of the payload returning `{ data }`, `{ error }` or
// `{ lastError: "text" }` (the callback runs with `chrome.runtime.lastError` set), each optionally with `delay` (ms before the
// callback runs, to look at the busy state); a type with no function answers
// `{ error: "not in this test" }`, which is what the popup met before this fixture existed. Named presets (`presets`)
// are whole states: `fresh` (nothing configured), `connected` (a chat URL, models listed, one model loaded) and `noOllama`
// (connected, but OLLAMA_PS errors). Every message and every other `chrome.*` call is recorded.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const GIB = 1024 ** 3;

/** The chat URL the presets save. */
export const CHAT_URL = "http://localhost:3000/api/chat/completions";

/** A loaded model as OLLAMA_PS answers one (the `LoadedModel` shape, exact bytes), with `over` applied. */
export const loadedModel = (over = {}) => ({
    model: "qwen3:14b", vramGB: 11, sizeGB: 11, vramBytes: 11 * GIB, sizeBytes: 11 * GIB,
    contextLength: 8192, expiresAt: null, ...over,
});
/** A second loaded model, for the two-model readout. */
export const loadedModel2 = () => loadedModel({ model: "llama3.2:3b", vramGB: 3.5, sizeGB: 3.5, vramBytes: 3.5 * GIB, sizeBytes: 3.5 * GIB, contextLength: 4096 });

/** The site's SITE_ACCESS answer for an origin that may not use window.ml (the popup's default tab). */
const siteAnswer = (site) => (p) => ({ data: { lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, origin: p?.origin, decision: "unknown", ...site } });

/**
 * A mutable "server" the connected presets answer from, so Free VRAM can really unload.
 * @param {object[]} loaded the models resident to begin with
 * @param {{ staleReads?: number }} o how many OLLAMA_PS reads after an unload still list the model (async eviction)
 * @returns the world, and the answers reading and changing it
 */
export function ollamaWorld(loaded = [loadedModel()], { staleReads = 0 } = {}) {
    const world = { loaded: [...loaded], stale: [], staleLeft: 0, unloads: 0 };
    return {
        world,
        answers: {
            OLLAMA_PS: () => {
                if (world.staleLeft > 0) { world.staleLeft--; return { data: world.stale }; }
                return { data: world.loaded };
            },
            OLLAMA_UNLOAD: () => {
                world.unloads++;
                const names = world.loaded.map((m) => m.model);
                world.stale = world.loaded; world.loaded = []; world.staleLeft = names.length ? staleReads : 0;
                return { data: names };
            },
        },
    };
}

/** Nothing configured: an empty chat URL, nothing listed, no Ollama. */
const fresh = () => ({ sync: { chatUrl: "" }, answers: { OLLAMA_PS: () => ({ error: "no ollama" }) } });
/** A chat URL saved, models listed (one an embedding model), one model loaded, and a working test reply. */
const connected = (o = {}) => {
    const { answers, world } = ollamaWorld(o.loaded ?? [loadedModel()], o);
    return {
        sync: { chatUrl: CHAT_URL, model: "qwen3:14b" }, world,
        answers: {
            ...answers,
            LIST_MODELS: () => ({ data: ["qwen3:14b", "llama3.2:3b", "nomic-embed-text"], kinds: { "qwen3:14b": ["completion", "tools"], "llama3.2:3b": ["completion"], "nomic-embed-text": ["embedding"] } }),
            FETCH_LLM: () => ({ data: "OK" }),
            CANCEL_ALL_RUNS: () => ({ data: { cancelled: 0 } }),
        },
    };
};
/** Connected, but the server is not Ollama: OLLAMA_PS errors, so the VRAM section is hidden. */
const noOllama = () => { const c = connected({ loaded: [] }); c.answers.OLLAMA_PS = () => ({ error: "not an ollama server" }); return c; };
/** The named states. Each is a function: it returns a fresh object, so no state is shared between tests. */
export const presets = { fresh, connected, noOllama };

/**
 * The popup in jsdom.
 * @param {object} opts
 * @param {string} [opts.tabUrl] the active tab's URL
 * @param {object} [opts.site] fields merged over the worker's SITE_ACCESS answer for the tab's origin
 * @param {(payload: object) => object} [opts.startAsks] START_ASKS `data` for a payload (default: nothing waits)
 * @param {(payload: object) => object} [opts.accessRequests] ACCESS_REQUESTS `data` for a payload
 * @param {object} [opts.preset] a `presets.*()` state: `sync` (the stored config), `answers`
 * @param {Record<string, (payload: any, msg: any) => object>} [opts.answers] the worker's answers by message type, over the preset's
 * @param {object} [opts.sync] stored sync values, over the preset's
 * @param {string[]} [opts.origins] host permissions already granted (what `permissions.getAll` lists; Sheets' included)
 * @param {boolean|((o: object) => boolean)} [opts.grant] what `permissions.request` answers (default false)
 * @param {"missing"} [opts.permissions] "missing" removes the permissions API
 * @param {boolean|"missing"|"throws"} [opts.incognito] what isAllowedIncognitoAccess answers; "missing" removes the API
 * @param {Array<{ tabId: number, origin: string, waiting: number }>} [opts.panelWaits] PANEL_WAITS' tabs
 * @param {{ open?: (o: object) => Promise<void> } | null} [opts.sidePanel] the side-panel API (null: absent)
 * @param {boolean} [opts.dark] the system's colour scheme as the popup opens (`prefers-color-scheme: dark`; default light);
 *   change it later with the returned `setSystemDark(on)`, which fires the media query's `change` listeners
 * @param {boolean} [opts.fastTimers] divide every delay of 100 ms or more by 100 (the 500 ms VRAM poll, the 1 s self-approval hold); the original delays are recorded in `timers`
 * @returns the window, the document, the sync store, what the popup sent, what else it called (`calls.tabsQueried` is each
 *   `tabs.query` filter), whether it closed, and helpers
 */
export async function loadPopup(opts = {}) {
    const { tabUrl = "https://site.example/page", site = {}, startAsks = () => ({ asks: [] }), accessRequests = () => ({ requests: [] }), preset = {}, origins = [], grant = false, incognito = false, panelWaits, fastTimers = false, dark = false } = opts;
    const answers = {
        SITE_ACCESS: siteAnswer(site),
        START_ASKS: startAsks,
        ACCESS_REQUESTS: accessRequests,
        ...(panelWaits ? { PANEL_WAITS: () => ({ tabs: panelWaits }) } : {}),
        ...preset.answers,
        ...opts.answers,
    };
    // SITE_ACCESS replies `{ data }` as before; a plain object from START_ASKS/ACCESS_REQUESTS/PANEL_WAITS is wrapped the same way.
    const wrap = (r) => (r && ("data" in r || "error" in r || "lastError" in r) ? r : { data: r });
    const html = fs.readFileSync(path.join(DIST, "popup.html"), "utf8").replace(/<script[^>]*src=[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { runScripts: "outside-only", url: "chrome-extension://test/popup.html" });
    const win = dom.window;
    const syncStore = { ...preset.sync, ...opts.sync };
    const sent = [];
    let shown = tabUrl;   // `goTo` changes it: the tab under the open popup went elsewhere
    const calls = { tabsQueried: [], tabsCreated: [], tabsUpdated: [], sidePanelOpened: [], permRequested: [], permRemoved: [], windowsUpdated: [] };
    const timers = [];
    const granted = new Set(origins);
    const listeners = [];
    let systemDark = dark;
    const schemeListeners = new Set();
    const scheme = {
        get matches() { return systemDark; },
        addEventListener: (type, f) => { if (type === "change") schemeListeners.add(f); },
        removeEventListener: (type, f) => { if (type === "change") schemeListeners.delete(f); },
    };
    win.matchMedia = (q) => (q === "(prefers-color-scheme: dark)" ? scheme : { matches: false, addEventListener() {}, removeEventListener() {} });
    if (fastTimers) {
        const real = win.setTimeout.bind(win);
        win.setTimeout = (fn, ms, ...a) => { timers.push(ms); return real(fn, ms >= 100 ? ms / 100 : ms, ...a); };
    }
    const runtime = {
        id: "test", lastError: undefined, getURL: (f) => `chrome-extension://test/${f}`, ContextType: { TAB: "TAB" },
        getContexts: async () => [],
        sendMessage: (msg, cb) => {
            sent.push(structuredClone(msg));
            const fn = answers[msg?.type];
            const reply = wrap(fn ? fn(msg.payload, msg) : { error: "not in this test" });
            const deliver = () => {
                if (reply.lastError) runtime.lastError = { message: reply.lastError };
                try { cb(reply.lastError ? undefined : reply); } finally { runtime.lastError = undefined; }
            };
            if (typeof cb === "function") { setTimeout(deliver, reply.delay ?? 0); return undefined; }
            return Promise.resolve(reply);
        },
    };
    const toGrant = (o) => (typeof grant === "function" ? grant(o) : grant);
    win.chrome = {
        runtime,
        storage: {
            sync: {
                get: async (d) => ({ ...(typeof d === "object" && d ? d : {}), ...structuredClone(syncStore) }),
                set: async (o) => { Object.assign(syncStore, structuredClone(o)); },
            },
            local: { get: async (d) => ({ ...(d || {}) }), set: async () => {} },
            onChanged: { addListener: (f) => listeners.push(f), removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } },
        },
        permissions: {
            contains: async (o) => (o.origins || []).every((x) => granted.has(x)),
            getAll: async () => ({ origins: [...granted] }),
            request: async (o) => { calls.permRequested.push(structuredClone(o)); const ok = toGrant(o); if (ok) for (const x of o.origins || []) granted.add(x); return ok; },
            remove: async (o) => { calls.permRemoved.push(structuredClone(o)); for (const x of o.origins || []) granted.delete(x); return true; },
        },
        tabs: {
            query: async (q) => { calls.tabsQueried.push(structuredClone(q)); return [{ id: 1, url: shown }]; },
            create: async (o) => { calls.tabsCreated.push(structuredClone(o)); return {}; },
            update: async (id, o) => { calls.tabsUpdated.push({ id, ...structuredClone(o) }); return {}; },
        },
        windows: { update: async (id, o) => { calls.windowsUpdated.push({ id, ...structuredClone(o) }); return {}; } },
        extension: incognito === "missing" ? {} : { isAllowedIncognitoAccess: (cb) => { if (incognito === "throws") throw new Error("boom"); cb(incognito); } },
    };
    if (opts.sidePanel !== null) win.chrome.sidePanel = { open: async (o) => { calls.sidePanelOpened.push(structuredClone(o)); if (opts.sidePanel?.open) await opts.sidePanel.open(o); } };
    if (opts.permissions === "missing") delete win.chrome.permissions;
    const closed = { value: false };
    win.close = () => { closed.value = true; };
    win.eval(fs.readFileSync(path.join(DIST, "popup.js"), "utf8"));
    const flush = async (rounds = 5) => { for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 10)); };
    await flush();
    /** Change sync storage as another surface would: store the new values and fire `onChanged` with old/new pairs. */
    const changeSync = (values, area = "sync") => {
        const changes = {};
        for (const [k, v] of Object.entries(values)) { changes[k] = { oldValue: syncStore[k], newValue: v }; if (area === "sync") syncStore[k] = v; }
        for (const f of [...listeners]) f(changes, area);
    };
    /** Report a sync-storage change made elsewhere with exactly these `{ key: { oldValue?, newValue } }` pairs, storing nothing. */
    const changed = (changes) => { for (const f of [...listeners]) f(changes, "sync"); };
    /** Switch the system between light and dark and fire the colour-scheme `change` listeners, as the OS doing it would. */
    const setSystemDark = (on) => { systemDark = on; for (const f of [...schemeListeners]) f({ matches: on }); };
    /** The messages sent with this `type`, payloads only. */
    const payloads = (type) => sent.filter((m) => m.type === type).map((m) => m.payload);
    const goTo = (url) => { shown = url; };
    return { win, goTo, doc: win.document, syncStore, sent, calls, timers, closed, flush, changed, changeSync, setSystemDark, payloads, granted, world: preset.world };
}

// --- where things are in the popup's DOM ---

/** The element with this id. */
export const byId = (p, id) => p.doc.getElementById(id);
/** The radio of a segmented choice (`data-seg`) for one value; null when the choice is not drawn. */
export const radio = (p, name, value) => p.doc.querySelector(`[data-seg="${name}"] [data-v="${value}"]`);
/** The value a segmented choice shows as chosen; null when it is not drawn. */
export const chosen = (p, name) => p.doc.querySelector(`[data-seg="${name}"] [aria-checked="true"]`)?.dataset.v ?? null;
/** Click an element and wait for what it redraws. */
export const click = async (p, el, rounds = 2) => { el.click(); await p.flush(rounds); };
/** Put text in a text box as typing would. */
export const type = (p, el, value) => { el.value = value; el.dispatchEvent(new p.win.Event("input", { bubbles: true })); };
/** The one status line: its words and its kind (`ok`, `err`, `warn`, `busy`); two empty strings when nothing was said. */
export const statusLine = (p) => {
    const el = p.doc.querySelector("[data-status][data-kind]");
    return el ? [(el.querySelector(".pm-msg") ?? el).textContent, el.dataset.kind] : ["", ""];
};
/** The status card's title, note and address, each null when the line has none. */
export const statusCard = (p) => {
    const el = p.doc.querySelector("[data-status][data-kind]");
    const of = (q) => el?.querySelector(q)?.textContent ?? null;
    return { title: of(".warn-title"), note: of(".warn-note"), address: of(".pm-addr code") };
};
/** The tooltip an element raises under the pointer, or null. */
export const tipOf = async (p, el) => {
    el.dispatchEvent(new p.win.MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
    await p.flush(1);
    const text = p.doc.querySelector(".cursor-tip")?.textContent ?? null;
    el.dispatchEvent(new p.win.MouseEvent("pointerleave"));
    await p.flush(1);
    return text;
};
/** What "This site" shows: the pill's word, the access chosen (null for a denied site), its note or fixed sentence, and the agents line (null while it is shut). */
export const siteShows = (p) => {
    const card = byId(p, "siteAccess");
    if (!card) return null;
    const agents = byId(p, "siteAgents");
    return {
        pill: byId(p, "siteState").textContent,
        access: chosen(p, "access"),
        note: (card.querySelector('[data-note="access"]') ?? card.querySelector(".st-line .st-fixed")).textContent,
        agents: agents.classList.contains("shut") ? null : { chosen: chosen(p, "agents"), says: (agents.querySelector('[data-note="agents"]') ?? agents.querySelector(".st-fixed")).textContent },
    };
};
/** Open the model list, and return its filter box. */
const openModels = async (p) => { await click(p, byId(p, "model").querySelector(".tp-pill")); return p.doc.querySelector(".tp-filter"); };
/** The model ids the list offers, the Default row aside; the list is closed again. */
export const listedModels = async (p) => {
    await openModels(p);
    const names = [...p.doc.querySelectorAll(".tp-rowwrap .tp-title")].map((el) => el.textContent);
    await click(p, byId(p, "model").querySelector(".tp-pill"));
    return names;
};
/** The Default model field's value. */
export const modelValue = (p) => byId(p, "model").dataset.value;
/** Choose a model: its row where the list holds it, else the typed text's own row. */
export const pickModel = async (p, id) => {
    const filter = await openModels(p);
    const row = [...p.doc.querySelectorAll(".tp-rowwrap .tp-row")].find((el) => el.querySelector(".tp-title").textContent === id);
    if (row) { await click(p, row); return; }
    type(p, filter, id);
    await p.flush(1);
    await click(p, p.doc.querySelector(".tp-row[data-custom]"));
};
