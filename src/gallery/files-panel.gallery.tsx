// files-panel.gallery.tsx — the chat page's real files panel, mounted over a mock session tree you can click through.

import { h, render } from "preact";
import type { EntryApi, GalleryEntry, MountedEntry } from "./gallery-entry";
import { ChatStore } from "../chat/chat-store";
import { FakeHost, type FakeFsNode } from "../chat/fake-host";
import { FilesPanel, setFilesMode } from "../chat/files-panel";
import type { FilesMode } from "../chat/files-views";
import { SESSION_CONTRACT_VERSION, type SessionKey } from "../session/session-host";

/** What the entry takes: the surface theme, the view the panel starts in, the folder it starts in, and the page size. */
interface FilesDemoProps {
    theme: "dark" | "light";
    /** the view the panel opens in (the toggle in its header switches it afterwards) */
    mode: FilesMode;
    /** a shown path to start in, e.g. `agent/runs`; empty is the root */
    folder: string;
    /** how many entries one listing page holds, so the "More…" row shows in a long folder */
    pageSize: number;
}

const BASE: FilesDemoProps = { theme: "dark", mode: "tree", folder: "", pageSize: 12 };

const KEY: SessionKey = "demo:aaaa0001";
const T0 = Date.UTC(2026, 10, 20, 9, 30);
const MIN = 60_000;

/** A file node `age` minutes after the session started. */
const file = (name: string, size: number, age: number, over: Partial<FakeFsNode> = {}): FakeFsNode => ({ name, size, mtimeMs: T0 + age * MIN, ...over });
/** An upload, as `attached/<handle>/` keeps it: stored as `upload-N.<ext>`, shown to the person under its real name. */
const upload = (handle: string, stored: string, real: string | undefined, size: number, age: number, over: Partial<FakeFsNode> = {}): FakeFsNode =>
    ({ name: handle, readonly: true, children: [{ name: stored, ...(real ? { realName: real } : {}), size, mtimeMs: T0 + age * MIN, readonly: true, ...over }] });

/** The mock session's `/files/`, in the real layout: read-only `attached/` (one file per handle folder, a few handles with two),
 *  a writable `agent/` with nested folders and more files than a page, a hidden file, and a read-only `archive/`. */
export function mockTree(): FakeFsNode[] {
    const runs: FakeFsNode[] = Array.from({ length: 30 }, (_, i) => file(`run-${String(i + 1).padStart(2, "0")}.json`, 700 + i * 130, 40 + i * 3));
    return [
        { name: "attached", readonly: true, children: [
            upload("3fa91c2", "upload-1.pdf", "Q3 board deck.pdf", 482113, 0),
            upload("9b20e11", "upload-2.txt", "quarterly report.txt", 880, 1),
            upload("c41d7a0", "upload-3.env", ".env.production", 96, 2, { hidden: true }),
            upload("e77b0d4", "upload-4.csv", "sales by region 2026.csv", 52800, 3),
            upload("f10a8b3", "upload-5.png", "whiteboard photo.png", 1_840_220, 4),
            { name: "a2c5e90", readonly: true, children: [
                { name: "upload-6.pdf", realName: "contract draft v2.pdf", size: 2_310_400, mtimeMs: T0 + 5 * MIN, readonly: true },
                { name: "upload-7.txt", realName: "cover note.txt", size: 1204, mtimeMs: T0 + 5 * MIN, readonly: true },
            ] },
        ] },
        { name: "agent", children: [
            file("summary.md", 3400, 95),
            file("out.json", 700, 90),
            file("data.csv", 2048, 20),
            file("data.csv", 4096, 21),
            file("clean.py", 1380, 30),
            file("analysis.py", 5210, 55),
            file("notes.txt", 640, 60),
            file(".scratch", 120, 12, { hidden: true }),
            { name: "plots", children: [
                file("fig1.png", 20480, 70), file("fig2.png", 31200, 72), file("residuals.png", 18800, 75),
                { name: "2026", children: [file("q1.png", 15000, 80), file("q2.png", 16100, 81), file("q3.png", 17300, 82)] },
            ] },
            { name: "runs", children: runs },
            { name: "exports", children: [file("report.pdf", 482113, 92), file("tables.csv", 9900, 93), file("model.json", 140_000, 94)] },
            { name: "old", children: [] },
            { name: "old", children: [file("v0.py", 410, 5)] },
        ] },
        { name: "archive", readonly: true, children: [
            file("2026-10-session.json", 96_000, -4000, { readonly: true }),
            file("2026-09-session.json", 88_000, -9000, { readonly: true }),
            { name: "plots", readonly: true, children: [file("old-fig.png", 12000, -4000, { readonly: true })] },
        ] },
    ];
}

/** A runtime and a session for the mock host: the smallest world `files.list` and `policy.files` need. */
function mockHost(pageSize: number, api: EntryApi): FakeHost {
    const runtime = { id: "demo", name: "demo", kind: "browser" as const, online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, fileThumbnails: true, fileImages: true }, grants: [{ scope: "view" as const }, { scope: "drive" as const }, { scope: "approve" as const }] };
    const summary = { id: { runtime: "demo", hash: "aaaa0001" }, kind: "agent" as const, status: "running" as const, task: "Analyse the quarterly files", createdTs: T0, lastTs: T0, pendingApprovals: 0, saved: true };
    const host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.filesPageSize = pageSize;
    host.setFiles(KEY, mockTree());
    // The log shows what the panel asked the "runtime": each listing and each rule it wrote.
    const send = host.send.bind(host);
    host.send = ((c: Parameters<FakeHost["send"]>[0], ...rest: unknown[]) => {
        if (c.type === "files.list") api.log(`files.list /${c.path}${c.cursor ? ` (page from ${c.cursor})` : ""}`);
        else if (c.type === "policy.files") api.log(`policy.files ${c.op} ${"effect" in c ? `${c.effect} ${c.source}` : c.id}`);
        return (send as (...a: unknown[]) => unknown)(c, ...rest);
    }) as FakeHost["send"];
    return host;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Walk the tree to `folder` the way a person does, by double clicking each folder row, so the panel's own state lands there. */
async function openFolder(host: HTMLElement, folder: string, alive: () => boolean): Promise<void> {
    const parts = folder.split("/").filter(Boolean);
    let at = "";
    for (const part of parts) {
        at = at ? `${at}/${part}` : part;
        let row: HTMLElement | undefined;
        for (let i = 0; i < 40 && alive() && !row; i++) {
            row = [...host.querySelectorAll<HTMLElement>(".fp [data-path]")].find((x) => x.dataset.path === at);
            if (!row) await wait(50);
        }
        if (!row || !alive()) return;
        row.querySelector<HTMLElement>(".fp-row")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
        await wait(80);
    }
}

/**
 * Wait until the panel shows what `p` asks for, then past the folder chevron's turn (`.fp-row .tri`, 0.15 s): the body
 * drawn in `p.mode` (`.fp-body[data-mode]`), the path bar's crumbs at `p.folder`, and no folder still loading. Throws
 * when it does not get there, so a variant whose drawing differs from its name fails `gallery.mjs check` instead of
 * shooting the wrong view.
 */
async function drawn(host: HTMLElement, p: FilesDemoProps): Promise<void> {
    const mode = () => host.querySelector<HTMLElement>(".fp-body")?.dataset.mode ?? "none";
    const at = () => [...host.querySelectorAll(".fp-crumbs .fp-crumb")].slice(1).map((x) => x.textContent?.trim()).join("/");
    const want = p.folder.split("/").filter(Boolean).join("/");
    const ok = () => mode() === p.mode && at() === want && !host.querySelector(".fp-status:not(.fp-error)");
    for (let i = 0; i < 60 && !ok(); i++) await wait(50);
    if (!ok()) throw new Error(`files-panel-demo: asked for the ${p.mode} view of /${want}, but the panel draws the ${mode()} view of /${at()}`);
    await wait(250);
}

/** The gallery's interactive files-panel demo: the real panel over a mock session tree, for clicking through. */
export const gallery: GalleryEntry[] = [{
    id: "files-panel-demo",
    title: "Files panel (interactive demo)",
    summary: "The chat page's real files panel over a mock session tree: open folders, switch tree, list and grid, type a path, hide a file from the model and show it again.",
    groups: ["chat", "custom"],
    props: BASE,
    variants: {
        "tree, dark": BASE,
        "list, agent/runs": { ...BASE, mode: "list", folder: "agent/runs" },
        "grid, agent/plots": { ...BASE, mode: "grid", folder: "agent/plots" },
        "grid, light": { ...BASE, theme: "light", mode: "grid", folder: "agent/plots" },
        "list, light": { ...BASE, theme: "light", mode: "list", folder: "agent" },
    },
    notes: [
        "The real `FilesPanel` (src/chat/files-panel.tsx), not a copy, over a `ChatStore` and the chat page's scripted `FakeHost`, whose `files.list` and `policy.files` answer from a mock session tree held in memory. Nothing talks to a worker, and the tree is made up: `attached/` (read-only uploads shown under their real names, one hidden), `agent/` with nested folders, a 30-file `runs/` and a name two entries share, and a read-only `archive/`.",
        "",
        "Interactive: open and close folders, the tree, list and grid toggle, Up, the path bar (type, complete, go), \"More…\" paging (12 entries a page here), and the row menu. \"Hide from the model\" writes a session rule into the mock and the row re-lists hidden; \"Show to the model…\" goes through the real confirmation and removes it. Hidden files keep the host's own default rule (`.env`), which a Show overrides.",
        "",
        "Mock, so not shown: opening a file (the panel has no viewer yet), real thumbnails, uploads, and files the agent writes while you watch. Changing the props remounts the panel with a fresh tree, so earlier hides are forgotten. The `theme` prop sets the page's theme, the same switch as the toolbar's.",
    ].join("\n"),
    mount(el: HTMLElement, props: unknown, api: EntryApi): MountedEntry {
        const host = document.createElement("div");
        host.style.cssText = "height:520px;max-width:520px;display:flex;flex-direction:column;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg)";
        el.append(host);
        let live = true;
        let store: ChatStore | null = null;
        const start = (raw: unknown): Promise<void> => {
            const p: FilesDemoProps = { ...BASE, ...(raw as Partial<FilesDemoProps>) };
            document.documentElement.setAttribute("data-theme", p.theme);
            render(null, host);
            store?.dispose();
            store = new ChatStore(mockHost(p.pageSize, api));
            store.start();
            const mine = store;
            return (async () => {
                await wait(30);
                if (!live || store !== mine) return;
                mine.open(KEY);
                await wait(30);
                // Walk to the folder in the tree, then switch to the starting view: the panel keeps its folder across views.
                setFilesMode("tree");
                render(h(FilesPanel, { store: mine, sessionKey: KEY }), host);
                await openFolder(host, p.folder, () => live && store === mine);
                if (p.mode !== "tree") setFilesMode(p.mode);
                if (!live || store !== mine) return;
                await drawn(host, p);
            })();
        };
        let last = JSON.stringify(props);
        const ready = start(props);
        return {
            ready,
            update(next) {
                const s = JSON.stringify(next);
                if (s === last) return;
                last = s;
                start(next);
            },
            destroy() { live = false; render(null, host); store?.dispose(); host.remove(); },
        };
    },
}];
