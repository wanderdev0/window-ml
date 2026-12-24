// file-preview.gallery.tsx — the chat page's real file overlay over a mock folder of three files, to step through.

import { h, render } from "preact";
import type { GalleryEntry, MountedEntry } from "./gallery-entry";
import { ChatStore } from "../chat/chat-store";
import { FakeHost } from "../chat/fake-host";
import { FilePreviewOverlay, closeFilePreview, openFilePreview, previewSteps } from "../chat/file-preview";
import { SESSION_CONTRACT_VERSION, type SessionKey } from "../session/session-host";

/** What the entry takes: the theme, which of the three files is open, and the name of the middle one. */
interface PreviewDemoProps { theme: "dark" | "light"; open: 1 | 2 | 3; middle: string }

const BASE: PreviewDemoProps = { theme: "dark", open: 2, middle: "results.csv" };
const KEY: SessionKey = "demo:aaaa0001";
const LONG = "quarterly sales by region and product line, second draft with corrected totals (final) 2026.csv";

/** A store over a mock host that answers `files.preview` for the three files. */
function mockStore(files: { name: string; text: string }[]): ChatStore {
    const runtime = { id: "demo", name: "demo", kind: "browser" as const, online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true }, grants: [{ scope: "view" as const }, { scope: "drive" as const }] };
    const summary = { id: { runtime: "demo", hash: "aaaa0001" }, kind: "agent" as const, status: "running" as const, task: "demo", createdTs: 0, lastTs: 0, pendingApprovals: 0, saved: true };
    const host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, files.map((f) => ({ name: f.name, size: f.text.length, mtimeMs: 1795100000000, preview: { text: f.text } })));
    const store = new ChatStore(host);
    store.start();
    return store;
}

/** The gallery's interactive file-preview demo: the real overlay, held inside the tile. */
export const gallery: GalleryEntry[] = [{
    id: "file-preview-demo",
    title: "File preview overlay (interactive demo)",
    summary: "The chat page's file overlay over a folder of three files: previous and next, the arrow keys, the rendered/raw switch.",
    groups: ["chat", "custom"],
    props: BASE,
    variants: {
        "first file": { ...BASE, open: 1 },
        "middle file": BASE,
        "last file": { ...BASE, open: 3 },
        "long name": { ...BASE, middle: LONG },
        "middle file, light": { ...BASE, theme: "light" },
        "long name, light": { ...BASE, theme: "light", middle: LONG },
    },
    notes: "The real `FilePreviewOverlay` over the chat page's scripted `FakeHost`. The step list is written here as the files panel would supply it. Close leaves the tile empty; change a prop to open it again.",
    mount(el: HTMLElement, props: unknown): MountedEntry {
        const host = document.createElement("div");
        host.className = "chat";
        // a transform makes this box what the overlay's `position: fixed` is measured against
        host.style.cssText = "position:relative;transform:translateZ(0);height:420px;width:100%;overflow:hidden;background:var(--bg)";
        el.append(host);
        let live = true;
        let store: ChatStore | null = null;
        const start = async (raw: unknown): Promise<void> => {
            const p: PreviewDemoProps = { ...BASE, ...(raw as Partial<PreviewDemoProps>) };
            document.documentElement.setAttribute("data-theme", p.theme);
            closeFilePreview();
            render(null, host);
            store?.dispose();
            const files = [
                { name: "notes.txt", text: "Run 1\nloss 0.42\nloss 0.17\n" },
                { name: p.middle, text: "region,units,total\nnorth,12,480\nsouth,9,361\neast,15,602\n" },
                { name: "summary.md", text: "# Summary\n\nThree regions, one outlier.\n" },
            ];
            const mine = (store = mockStore(files));
            await new Promise((r) => setTimeout(r, 30));
            if (!live || store !== mine) return;
            render(h(FilePreviewOverlay, { store: mine }), host);
            previewSteps.value = { key: KEY, items: files.map((f) => ({ path: f.name, name: f.name })) };
            const f = files[p.open - 1]!;
            openFilePreview(KEY, f.name, f.name);
            for (let i = 0; i < 60; i++) {
                await new Promise((r) => setTimeout(r, 50));
                const body = host.querySelector(".chat-overlay-body");
                if (body && !/Loading/.test(body.textContent ?? "")) return;
            }
            throw new Error("file-preview-demo: the file was never drawn");
        };
        let last = JSON.stringify(props);
        const ready = start(props);
        return {
            ready,
            update(next) {
                const s = JSON.stringify(next);
                if (s === last) return;
                last = s;
                void start(next);
            },
            destroy() { live = false; closeFilePreview(); render(null, host); store?.dispose(); host.remove(); },
        };
    },
}];
