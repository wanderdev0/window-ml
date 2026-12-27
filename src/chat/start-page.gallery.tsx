// start-page.gallery.tsx — the chat page's START PAGE in the component gallery: the real `StartPage` over the fake
// host, one variant per state (a page picked, no tab, chat, long names, a restored draft). The drafts and the
// remembered pick a variant sets are put back when it is unmounted.

import { h, render } from "preact";
import type { GalleryEntry, MountedEntry } from "../gallery/gallery-entry";
import type { RuntimeInfo } from "../session/session-host";
import { loadDraft, saveDraft } from "../sidebar/drafts";
import { ChatStore } from "./chat-store";
import { FakeHost } from "./fake-host";
import { StartPage } from "./start-page";
import { lastTargets, rememberTarget } from "./view-mode";

/** What one variant of the start page is given. */
interface StartVariant {
    kind: "agent" | "chat";
    pick: "page" | "none";
    devices: number;
    long?: boolean;
    draft?: string;
}

const LONG_DEVICE = "The very long named workstation in the back office";
const LONG_PAGE = "Quarterly invoice reconciliation dashboard - Acme Finance Portal";
const LONG_MODEL = "litellm.example/very-long-model-name-instruct-70b-q4_K_M";

const VARIANTS: Record<string, StartVariant> = {
    "agent with a page": { kind: "agent", pick: "page", devices: 2 },
    "agent, no tab": { kind: "agent", pick: "none", devices: 2 },
    "chat": { kind: "chat", pick: "page", devices: 2 },
    "chat, one device": { kind: "chat", pick: "page", devices: 1 },
    "long names": { kind: "agent", pick: "page", devices: 2, long: true },
    "restored draft": { kind: "agent", pick: "page", devices: 2, draft: "Summarise the invoice thread and draft a polite reminder" },
};

/** A runtime of the fixture that runs agents and chats, with or without a tab. */
const runtime = (id: string, name: string): RuntimeInfo => ({
    id, name, kind: "browser", online: true, contractVersion: 1,
    capabilities: { chat: true, agent: true, tabs: true, detached: true, attachFiles: true },
    grants: [{ scope: "view" }, { scope: "drive" }, { scope: "approve" }, { scope: "screen" }],
});

/** The start page in the component gallery: one entry, a variant per state. */
export const gallery: GalleryEntry[] = [{
    id: "start-page",
    title: "Start page",
    summary: "The chat page with nothing open: the Agent | Chat switch, the box with the model beside send, and the tray saying where it runs.",
    groups: ["chat page"],
    props: VARIANTS["agent with a page"],
    variants: VARIANTS,
    notes: "The real StartPage over the fake host. Sending starts nothing that is drawn here.",
    mount(el, props, api): MountedEntry {
        const draft = loadDraft("start"), targets = lastTargets.peek();
        let n = 0, live: ChatStore | undefined;
        const draw = (p: unknown) => {
            const v = (p ?? VARIANTS["agent with a page"]) as StartVariant;
            // A new id per draw: the page keeps each runtime's model list for its life.
            const id = `gallery-${++n}-${v.long ? "long" : "short"}`;
            const host = new FakeHost({ runtimes: [runtime(id, v.long ? LONG_DEVICE : "Work laptop"), ...(v.devices > 1 ? [runtime(`${id}-b`, "Home desktop")] : [])] });
            if (v.long) {
                host.tabs = host.tabs.map((t) => (t.tabId === 11 ? { ...t, title: LONG_PAGE } : t));
                host.models = [{ id: LONG_MODEL, default: true, kinds: ["completion", "vision"], where: "local" }];
            }
            live?.dispose();
            const store = live = new ChatStore(host);
            store.start();
            saveDraft("start", v.draft ?? "");
            rememberTarget(id, v.pick === "none" ? { none: true } : { tabId: 11, url: host.tabs.find((t) => t.tabId === 11)!.url });
            render(null, el);
            render(h("div", { class: "chat calm", style: "display:flex;flex-direction:column;height:520px" },
                h(StartPage, { store, narrow: true, initialKind: v.kind, onStarted: (k: string) => api.log(`started ${k}`) })), el);
        };
        draw(props);
        return { update: draw, destroy: () => { render(null, el); live?.dispose(); saveDraft("start", draft); lastTargets.value = targets; } };
    },
}];
