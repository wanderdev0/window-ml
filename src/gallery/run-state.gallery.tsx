// run-state.gallery.tsx — the chat page's real Run state panel, over a scripted DUMP_RUN_STATE answer.

import { h, render } from "preact";
import type { EntryApi, GalleryEntry, MountedEntry } from "./gallery-entry";
import { RunStateView, consoleEntries, watches } from "../sidebar/run-state-view";

/** What the entry takes: the surface theme, which tab to show, and whether the console has been used. */
interface RunStateDemoProps { theme: "dark" | "light"; tab: "entries" | "state"; used: boolean }

const BASE: RunStateDemoProps = { theme: "dark", tab: "state", used: true };

const m = (id: string, over: Record<string, unknown> = {}) => ({ id, realm: "worker", scope: "run", audience: "model", lostOn: ["worker-eviction"], describe: `${id} holds things`, ...over });
const MEMBERS = [m("chat.title"), m("debug.userWatches"), m("grants.turn"), m("grants.site"), m("llm.config"), m("policies.rules"), m("privacy.cover"),
    m("run.init", { exposedAs: "ml.current.init" }), m("run.messages", { exposedAs: "ml.current.messages" }), m("secrets.registry", { audience: "human" }), m("session.title", { lostOn: ["browser-restart"] }), m("site.origin")];
const ENTRIES = [
    { ...MEMBERS[7], value: { task: "survey the page for broken links", tools: ["exec", "look", "click"], maxSteps: 12 } },
    { ...MEMBERS[8], value: [{ role: "user", content: "survey the page" }, { role: "assistant", content: "Reading the DOM." }] },
    { ...MEMBERS[11], value: "https://example.com" },
];
const SHAPE = { t: "object", keys: { inspector: { t: "object", keys: { run: { t: "object", keys: {} } } } } };
const CONSOLE = [
    { run: "demo", code: "inspector.run.init.tools.length", r: { expr: "inspector.run.init.tools.length", value: 3 } },
    { run: "demo", code: "for (const t of ml.current.init.tools) console.log(t)", r: { expr: "x", logs: ["exec", "look", "click"] } },
    { run: "demo", code: "ml.current.init", r: { expr: "ml.current.init", value: ENTRIES[0].value, at: "ml.current.init" } },
];

let themed = false;   // state: plumbing (the theme style is installed once per gallery page)

/** The Run state panel with the chrome messaging it reads through answered from a fixed snapshot. */
export const gallery: GalleryEntry[] = [{
    id: "run-state-panel",
    title: "Run state panel (the console, its entries and the state)",
    summary: "The chat page's real Run state panel, laid out as the Python bench is: the console's editor on top, the divider, then the tabs entries and state.",
    groups: ["chat", "custom"],
    props: BASE,
    variants: {
        "state, dark": BASE,
        "entries, dark": { ...BASE, tab: "entries" },
        "state, light": { ...BASE, theme: "light" },
        "entries, light": { ...BASE, theme: "light", tab: "entries" },
    },
    notes: "The real `RunStateView` over a fixed DUMP_RUN_STATE answer; nothing talks to a worker, so a console entry typed here answers undefined.",
    mount(el: HTMLElement, props: unknown, _api: EntryApi): MountedEntry {
        const host = document.createElement("div");
        host.style.cssText = "height:560px;max-width:560px;display:flex;flex-direction:column;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg)";
        el.append(host);
        const w = window as unknown as { chrome?: { runtime?: Record<string, unknown> } };
        w.chrome ??= {};
        w.chrome.runtime ??= {};
        const was = w.chrome.runtime.sendMessage;
        w.chrome.runtime.sendMessage = (msg: { payload: { console?: string } }, cb: (a: unknown) => void) => {
            const c = msg.payload.console;
            cb({ data: { ts: Date.UTC(2026, 11, 15, 20, 51, 4), members: MEMBERS, entries: ENTRIES, shape: SHAPE, watches: [], ...(c !== undefined ? { console: { expr: c, value: undefined } } : {}) } });
        };
        const start = async (raw: unknown): Promise<void> => {
            // The bench's editor bundle, which sets `window.__mlCodeEditor`: imported here, not at the top, so listing this
            // module from the CLI touches no `window`.
            await import("../sidebar/cm-editor");
            // The code theme's surface (`--code-bg`), which the extension sets for every theme and the editor paints with.
            const prefs = await import("../sidebar/prefs");
            if (!themed) { prefs.initThemeStyle(); themed = true; }
            const p = { ...BASE, ...(raw as Partial<RunStateDemoProps>) };
            document.documentElement.setAttribute("data-theme", p.theme);
            prefs.applyCodeTheme(p.theme);
            watches.value = [];
            consoleEntries.value = p.used ? CONSOLE : [];
            render(null, host);
            render(h(RunStateView, { run: "demo" }), host);
            return new Promise<void>((done) => setTimeout(() => {
                // The old layout has no tabs: it is only asked for them where it has them.
                for (const t of host.querySelectorAll<HTMLButtonElement>(".bench-tab")) if (t.textContent === p.tab) t.click();
                setTimeout(done, 250);
            }, 300));
        };
        let last = JSON.stringify(props);
        const ready = start(props);
        return {
            ready,
            update(next) { const s = JSON.stringify(next); if (s !== last) { last = s; void start(next); } },
            destroy() { render(null, host); host.remove(); if (w.chrome?.runtime) w.chrome.runtime.sendMessage = was; },
        };
    },
}];
