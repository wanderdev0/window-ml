// session-files.tsx — the summary page's FILES tab: what a session's files take, the folders on disk it is listed beside, and its largest files.
//
// docs/spec/SESSION_SUMMARY.md, "Files tab". It only reads, and only what the files panel shows: nothing is deleted or
// moved here. A figure no source answered is said to be unknown, never drawn as 0.

import { useEffect, useRef, useState } from "preact/hooks";
import type { RuntimeInfo, SessionKey } from "../session/session-host";
import { formatBytes } from "../resource/resource-model";
import { cursorTipPlain } from "../sidebar/ui-kit";
import { Name, VisibleText } from "../sidebar/visible-text";
import { visibleControlsLine } from "../agent/security";
import type { ChatStore } from "./chat-store";
import { IconFolder, mountLabel, truncated } from "./files-rows";
import { fileKindOf, KindIcon } from "./files-kinds";
import { fileCounts, largestFiles, nearlyFull, walkVirtual, type VirtualFile, type VirtualWalk } from "./files-usage";

/** What the tab has read: nothing yet, why it cannot, or the root's count and, once walked, the sums. */
export type FilesStats =
    | { state: "loading" }
    | { state: "offline" }
    | { state: "unsupported" }
    | { state: "error"; message: string }
    | { state: "ready"; count?: { attached: number; agent?: number }; walk: VirtualWalk | null };

/** The largest files once asked for: being read, or the rows and whether some folder was not read. */
export type LargestState = "loading" | { rows: readonly VirtualFile[]; partial: boolean };

const files = (n: number) => `${n.toLocaleString()} ${n === 1 ? "file" : "files"}`;

/** The count line: the total only where both halves are known. */
function countWords(c: { attached: number | null; agent: number | null }): string {
    if (c.attached != null && c.agent != null) return `${files(c.attached + c.agent)}: ${c.attached} attached, ${c.agent} made by runs`;
    if (c.attached != null) return `${files(c.attached)} attached. How many runs made is not known.`;
    if (c.agent != null) return `${files(c.agent)} made by runs. How many are attached is not known.`;
    return "How many files there are is not known.";
}

/** A sum in words: null where nothing was read, and `at least` where not all of it was. */
function sumWords(s: { bytes: number; partial: boolean } | null | undefined): string | null {
    if (!s || (s.partial && s.bytes === 0)) return null;
    return `${s.partial ? "at least " : ""}${formatBytes(s.bytes)}`;
}

/**
 * The Files tab as drawn: the virtual files against their limit, the largest of them once asked for, the folders on
 * disk by name, and the way to the files panel.
 * @group chat
 * @gallery filled {"stats": {"state": "ready", "count": {"attached": 3, "agent": 42}, "walk": {"attached": {"files": 3, "bytes": 2411724, "partial": false}, "agent": {"files": 42, "bytes": 658505728, "partial": false}}}, "quotaBytes": 1073741824, "mounts": ["work", "notes"], "largest": {"partial": false, "rows": [{"path": "agent/frames/all.parquet", "name": "all.parquet", "folder": "agent/frames", "size": 402653184}, {"path": "agent/tmp/dump.json", "name": "dump.json", "folder": "agent/tmp", "size": 120586240}, {"path": "attached/3fa91c2/report.pdf", "name": "report.pdf", "folder": "attached/3fa91c2", "size": 482113}]}}
 * @gallery unknown limit {"stats": {"state": "ready", "count": {"attached": 3, "agent": 42}, "walk": {"attached": {"files": 3, "bytes": 2411724, "partial": false}, "agent": {"files": 42, "bytes": 658505728, "partial": false}}}, "mounts": []}
 * @gallery over the limit {"stats": {"state": "ready", "count": {"attached": 0, "agent": 2}, "walk": {"attached": {"files": 0, "bytes": 0, "partial": false}, "agent": {"files": 2, "bytes": 1074790400, "partial": false}}}, "quotaBytes": 1073741824, "mounts": []}
 * @gallery not all read {"stats": {"state": "ready", "count": {"attached": 1}, "walk": {"attached": null, "agent": {"files": 9, "bytes": 4096, "partial": true}}}, "quotaBytes": 1073741824, "mounts": []}
 * @gallery no files {"stats": {"state": "ready", "count": {"attached": 0, "agent": 0}, "walk": null}, "mounts": []}
 * @gallery loading {"stats": {"state": "loading"}}
 * @gallery offline {"stats": {"state": "offline"}}
 * @gallery old runtime {"stats": {"state": "unsupported"}}
 */
export function FilesStatsView({ stats, quotaBytes, mounts = [], largest, onLargest, onOpenFile, onOpenFiles }: {
    stats: FilesStats;
    /** the limit on what runs may keep; absent or null, it is not known */
    quotaBytes?: number | null;
    /** the folders on disk by name, as the files panel lists them */
    mounts?: readonly string[];
    /** absent until asked for */
    largest?: LargestState;
    onLargest?: () => void;
    /** shows a file in the files panel; absent, a row is not a button */
    onOpenFile?: (path: string) => void;
    /** opens the files panel; absent, no button */
    onOpenFiles?: () => void;
}) {
    if (stats.state !== "ready") {
        return <p class="sum-empty" role={stats.state === "error" ? "alert" : undefined}>
            {stats.state === "loading" ? "Reading the files…"
                : stats.state === "offline" ? "This runtime is offline, so what its files take is not known."
                    : stats.state === "unsupported" ? "This runtime does not list files, so what they take is not known."
                        : <>What the files take is not known: <VisibleText text={stats.message} line /></>}
        </p>;
    }
    const counts = fileCounts(stats.count, stats.walk);
    const none = counts.attached === 0 && counts.agent === 0;
    const agent = stats.walk?.agent, attached = stats.walk?.attached;
    const used = sumWords(agent), sent = sumWords(attached);
    const quota = quotaBytes != null && quotaBytes > 0 ? quotaBytes : null;
    const frac = quota != null && used != null ? agent!.bytes / quota : null;
    const walking = stats.walk === null;
    return (
        <div class="sum-files">
            <section class="sum-files-part" data-part="virtual" aria-label="Virtual files">
                <h3 class="sum-files-h">Virtual files <span>/files, stored in the browser</span></h3>
                {none ? <p class="sum-empty">No files yet.</p> : <>
                    <p data-field="count">{countWords(counts)}</p>
                    <p data-field="used">
                        {walking ? "Adding up sizes…"
                            : used == null ? <>What files made by runs use is not known{quota != null ? ` (limit ${formatBytes(quota)})` : ""}.</>
                                : <>Files made by runs use {used}{quota != null ? ` of ${formatBytes(quota)}` : "; the limit is not known"}</>}
                    </p>
                    {frac != null ? <span class={`usage-track sum-files-bar${frac >= 1 ? " over" : nearlyFull(agent!.bytes, quota!) ? " near" : ""}`} aria-hidden="true"><span class="usage-fill" style={{ width: `${Math.min(100, frac * 100).toFixed(1)}%` }} /></span> : null}
                    {frac != null && frac >= 1 ? <p class="sum-files-over" data-field="over">Runs can't write files until you delete some.</p> : null}
                    {walking ? null : <p class="sum-files-note" data-field="attached">{sent == null ? "What attached files use is not known." : `Attached files use ${sent}, not counted in the limit.`}</p>}
                    {onLargest && !largest ? <button type="button" class="btn sum-files-btn" onClick={onLargest}>Largest files</button> : null}
                    {largest === "loading" ? <p class="sum-files-note">Looking for the largest files…</p>
                        : largest ? <>
                            <h4 class="sum-files-h">Largest files{largest.partial ? <span>not every folder was read</span> : null}</h4>
                            {largest.rows.length ? <ol class="sum-files-list">{largest.rows.map((f, i) => {
                                const body = <>
                                    <span class="sum-files-kind" aria-hidden="true"><KindIcon kind={fileKindOf({ name: f.name, kind: "file" })} /></span>
                                    <span class="sum-files-name" {...cursorTipPlain(visibleControlsLine(f.name), { delayMs: 500, onlyIf: truncated })}><Name text={f.name} /></span>
                                    <span class="sum-files-where" {...cursorTipPlain(visibleControlsLine(f.folder), { delayMs: 500, onlyIf: truncated })}><Name text={f.folder} /></span>
                                    <span class="sum-files-size">{formatBytes(f.size)}</span>
                                </>;
                                // By position: two files may share a shown path.
                                return <li key={i}>{onOpenFile
                                    ? <button type="button" class="sum-files-row file" onClick={() => onOpenFile(f.path)}>{body}</button>
                                    : <div class="sum-files-row file">{body}</div>}</li>;
                            })}</ol> : <p class="sum-files-note">{largest.partial ? "No files were read." : "No files."}</p>}
                        </> : null}
                </>}
            </section>
            <section class="sum-files-part" data-part="disk" aria-label="Folders on disk">
                <h3 class="sum-files-h">Folders on disk <span>not counted in the limit</span></h3>
                {mounts.length ? <ul class="sum-files-list">{mounts.map((m) => (
                    <li key={m}><div class="sum-files-row">
                        <span class="sum-files-kind" aria-hidden="true"><IconFolder /></span>
                        <span class="sum-files-name" {...cursorTipPlain(visibleControlsLine(mountLabel(m)), { delayMs: 500, onlyIf: truncated })}><Name text={mountLabel(m)} /></span>
                    </div></li>
                ))}</ul> : <p class="sum-files-note">None mounted.</p>}
            </section>
            {onOpenFiles ? <button type="button" class="btn sum-files-btn" data-field="open" onClick={onOpenFiles}>Open in Files</button> : null}
        </div>
    );
}

/**
 * The Files tab of one session: the root listing for the count and the folders on disk, then a walk of its own files for
 * the sizes, read again when the runtime says files changed. The largest files are walked for only once asked.
 * @group chat
 * @gallery none needs a ChatStore over a host that lists files; drawn as FilesStatsView
 */
export function SessionFiles({ store, sessionKey, rt, quotaBytes, onOpenFile, onOpenFiles }: {
    store: ChatStore; sessionKey: SessionKey; rt: RuntimeInfo; quotaBytes?: number | null;
    onOpenFile?: (path: string) => void; onOpenFiles?: () => void;
}) {
    const [got, setGot] = useState<{ key: SessionKey; stats: FilesStats; largest?: LargestState } | null>(null);   // state: ui (what was read, with the session it was read for)
    const [asked, setAsked] = useState<SessionKey | null>(null);   // state: ui (the session whose largest files were asked for)
    const reread = useRef<() => void>(() => {});   // state: plumbing (the current read, for the button)
    const wanted = useRef(asked);   // state: plumbing (what the read in flight looks at, between renders)
    wanted.current = asked;
    const online = rt.online;
    useEffect(() => {
        if (!online) return;
        let alive = true, busy = false, again = false;
        const live = () => alive;
        const list = (path: string, cursor?: string) => store.listFiles(sessionKey, path, cursor);
        const once = async (): Promise<void> => {
            const root = await list("");
            if (!alive) return;
            if (!root.ok) {
                setGot({ key: sessionKey, stats: root.error.code === "unsupported" ? { state: "unsupported" } : { state: "error", message: root.error.message || "the listing failed" } });
                return;
            }
            const count = root.data.count;
            setGot((was) => (was?.key === sessionKey && was.stats.state === "ready" ? was : { key: sessionKey, stats: { state: "ready", ...(count ? { count } : {}), walk: null } }));
            const want = wanted.current === sessionKey;
            if (want) setGot((was) => (was && !was.largest ? { ...was, largest: "loading" } : was));
            const found: VirtualFile[] = [];
            const walk = await walkVirtual(list, want ? (f) => found.push(f) : undefined, live);
            if (!alive) return;
            const partial = [walk.agent, walk.attached].some((s) => !s || s.partial);
            setGot({ key: sessionKey, stats: { state: "ready", ...(count ? { count } : {}), walk }, ...(want ? { largest: { rows: largestFiles(found), partial } } : {}) });
        };
        // One read at a time: a run writing files would otherwise start a walk for each change.
        const read = async (): Promise<void> => {
            if (busy) { again = true; return; }
            busy = true;
            try { do { again = false; await once(); } while (again && alive); }
            finally { busy = false; }
        };
        reread.current = () => void read();
        void read();
        const off = store.onFilesChanged((k) => { if (k === sessionKey) void read(); });
        return () => { alive = false; off(); };
    }, [store, sessionKey, online]);
    const mine = got?.key === sessionKey ? got : null;
    return <FilesStatsView
        stats={!online ? { state: "offline" } : mine?.stats ?? { state: "loading" }}
        quotaBytes={quotaBytes} mounts={store.filesRoots.value.get(sessionKey)}
        largest={asked === sessionKey ? mine?.largest ?? "loading" : undefined}
        onLargest={() => { wanted.current = sessionKey; setAsked(sessionKey); reread.current(); }}
        onOpenFile={onOpenFile} onOpenFiles={onOpenFiles} />;
}
