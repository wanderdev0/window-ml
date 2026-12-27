// file-preview.gallery.tsx — the chat page's real file overlay over a mock folder of four files, one a workbook, to step through.

import { h, render } from "preact";
import type { GalleryEntry, MountedEntry } from "./gallery-entry";
import { ChatStore } from "../chat/chat-store";
import { FakeHost } from "../chat/fake-host";
import { FilePreviewOverlay, closeFilePreview, filePreviewOpen, openFilePreview, previewListing, previewSteps } from "../chat/file-preview";
import { SESSION_CONTRACT_VERSION, type SessionKey, type SheetPreview } from "../session/session-host";

/** What the entry takes: the theme, which of the four files is open, the name of the second one, and the workbook's sheet. */
interface PreviewDemoProps { theme: "dark" | "light"; open: 1 | 2 | 3 | 4; middle: string; sheet: 0 | 1 | 2 | 3 }

const BASE: PreviewDemoProps = { theme: "dark", open: 2, middle: "results.csv", sheet: 0 };
const KEY: SessionKey = "demo:aaaa0001";
const LONG = "quarterly sales by region and product line, second draft with corrected totals (final) 2026.csv";

const SHEETS: SheetPreview["sheets"] = [{ name: "Sales by region" }, { name: "Notes" }, { name: "Blank" }, { name: "Scratch working figures", hidden: true }];
const day = (date: string, stored: string) => ({ date, stored });
const REGIONS = ["north", "south", "east", "west"];
const AUDIT = "The northern total was restated after the second audit, which found two invoices counted twice and one credit note left out of the quarter. ".repeat(3).trim();
/** The demo workbook: a wide sheet that met every bound, a small one that met none, one with no values and a hidden one. */
const BOOK: SheetPreview[] = [
    { sheets: SHEETS, sheet: 0, columns: 8, cut: ["rows", "columns", "cells", "sheets"], rows: [
        { n: 1, cells: ["region", "units", "total", "share", "closed", "forecast", "checked", "comment"] },
        ...Array.from({ length: 30 }, (_, i) => ({ n: i + 3, cells: [
            REGIONS[i % 4]!, String(12 + i), String(480 + i * 37), "0.15", day(`2026-12-${String(1 + (i % 28)).padStart(2, "0")}`, String(46357 + (i % 28))),
            i % 5 === 1 ? { formula: true as const } : String(500 + i), i % 2 ? "TRUE" : "#N/A", i === 0 ? AUDIT : i === 2 ? "two\nlines" : null,
        ] })),
    ] },
    { sheets: SHEETS, sheet: 1, columns: 2, cut: [], rows: [{ n: 1, cells: ["Source", "ledger export"] }, { n: 2, cells: ["Run", day("2026-12-24 09:30", "46380.3958333333")] }, { n: 5, cells: [null, "checked by hand"] }] },
    { sheets: SHEETS, sheet: 2, columns: 0, cut: [], rows: [] },
    { sheets: SHEETS, sheet: 3, columns: 2, cut: [], rows: [{ n: 1, cells: ["draft", "1"] }] },
];

/** A file of the demo folder: text, or a workbook. */
type DemoFile = { name: string; text?: string; table?: SheetPreview[] };

/** A store over a mock host that answers `files.preview` for the folder's files. */
function mockStore(files: DemoFile[]): ChatStore {
    const runtime = { id: "demo", name: "demo", kind: "browser" as const, online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true, readFiles: true, manageFiles: true }, grants: [{ scope: "view" as const }, { scope: "drive" as const }] };
    const summary = { id: { runtime: "demo", hash: "aaaa0001" }, kind: "agent" as const, status: "running" as const, task: "demo", createdTs: 0, lastTs: 0, pendingApprovals: 0, saved: true };
    const host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, [{ name: "agent", children: files.map((f) => ({ name: f.name, size: f.text?.length ?? 48_213, mtimeMs: 1795100000000, preview: f.table ? { table: f.table } : { text: f.text } })) }]);
    const store = new ChatStore(host);
    store.start();
    return store;
}

/** The gallery's interactive file-preview demo: the real overlay, held inside the tile. */
export const gallery: GalleryEntry[] = [{
    id: "file-preview-demo",
    title: "File preview overlay (interactive demo)",
    summary: "The chat page's file overlay over a folder of four files: previous and next, the arrow keys, the rendered/raw switch, the file's ⋮ menu, a workbook's sheets.",
    groups: ["chat", "custom"],
    props: BASE,
    variants: {
        "first file": { ...BASE, open: 1 },
        "middle file": BASE,
        "third file": { ...BASE, open: 3 },
        "workbook, every cut": { ...BASE, open: 4 },
        "workbook, every cut, light": { ...BASE, open: 4, theme: "light" },
        "workbook, nothing cut": { ...BASE, open: 4, sheet: 1 },
        "workbook, empty sheet": { ...BASE, open: 4, sheet: 2 },
        "long name": { ...BASE, middle: LONG },
        "middle file, light": { ...BASE, theme: "light" },
        "long name, light": { ...BASE, theme: "light", middle: LONG },
    },
    notes: "The real `FilePreviewOverlay` over the chat page's scripted `FakeHost`. The step list is written here as the files panel would supply it. The `⋮` menu is placed by the window, so inside a tile further down the page it opens away from its button. Close leaves the tile empty; change a prop to open it again.",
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
            const files: DemoFile[] = [
                { name: "notes.txt", text: "Run 1\nloss 0.42\nloss 0.17\n" },
                { name: p.middle, text: "region,units,total\nnorth,12,480\nsouth,9,361\neast,15,602\n" },
                { name: "summary.md", text: "# Summary\n\nThree regions, one outlier.\n" },
                { name: "sales.xlsx", table: BOOK },
            ];
            const mine = (store = mockStore(files));
            await new Promise((r) => setTimeout(r, 30));
            if (!live || store !== mine) return;
            render(h(FilePreviewOverlay, { store: mine }), host);
            previewSteps.value = { key: KEY, items: files.map((f) => ({ path: `agent/${f.name}`, name: f.name })) };
            const f = files[p.open - 1]!;
            openFilePreview(KEY, `agent/${f.name}`, f.name);
            const listed = await mine.listFiles(KEY, "agent");
            if (listed.ok) previewListing.value = { key: KEY, dirs: new Map([["agent", { entries: listed.data.entries, loading: false, stored: "agent", detail: listed.data.detail === true }]]) };
            for (let i = 0; i < 60; i++) {
                await new Promise((r) => setTimeout(r, 50));
                const body = host.querySelector(".chat-overlay-body");
                if (!body || /Loading…/.test(body.textContent ?? "")) continue;
                if (p.open === 4 && p.sheet && filePreviewOpen.value?.sheet === undefined) filePreviewOpen.value = { ...filePreviewOpen.value!, sheet: p.sheet };
                else return;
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
