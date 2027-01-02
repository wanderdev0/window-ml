// snapshot-host.ts — the saved Python states on disk, as the offscreen document writes, checks, reads and deletes them.
//
// A state is one file, `system/python-state` in its session's tree (agent-files.ts), signed under a key only this
// document uses (snapshot-key.ts). Nothing of a file is believed before its tag is checked, and nothing here talks to a
// worker: when to save and when to restore is offscreen.ts. docs/spec/PYTHON_SNAPSHOT.md.

import { PYTHON_STATE, type AgentFiles, type SystemNode } from "../session/agent-files";
import type { LoadEntry } from "./load-record";
import { joinSnapshot, openSnapshot, signedBytes, tagName } from "./snapshot-file";
import { dropMark, readMark, signSnapshot, verifySnapshot, writeMark } from "./snapshot-key";
import type { NotSaved, WorkerImage } from "./snapshot-worker";

/** What of the extension an image is bound to: text that differs whenever the core, its packages or our worker's own code does. */
export type BuildRow = Readonly<Record<string, string>>;
/** What of the browser and the machine it is bound to. */
export type BrowserRow = Readonly<Record<"version" | "os" | "arch", string>>;

/** Everything the tag covers beside the memory. */
export interface SnapshotRecord {
    v: 1;
    session: string;
    takenAt: number;
    build: BuildRow;
    browser: BrowserRow;
    /** Whether a cell ran outside the dialect in the worker (py-mark.ts), and whether one had the JavaScript bridge. */
    outside: boolean; bridged: boolean;
    image: WorkerImage;
}

/** Why an image that existed was not restored. */
export type Refused = "mac" | "build" | "browser" | "loads" | "layout" | "restore-unfinished" | "setting-off";
/** Why none was taken. `given-up`: the run went away, or its file was deleted, while it was being written. */
export type Skipped = Exclude<NotSaved, "stopped"> | "browser" | "given-up";

/** A housekeeping record of something done to an image that nobody asked for. */
export type SnapshotNote = { kind: "snapshot-skip"; reason: Skipped } | { kind: "snapshot-refused"; reason: Refused; bytes: number; library?: string } | { kind: "snapshot-evict"; reason: "budget"; session: string; bytes: number };

/** The most all images in the profile may take. */
export const ALL_IMAGES_MAX = 2 ** 30;

/** What the store is given. */
export interface SnapshotDeps {
    files: Pick<AgentFiles, "system" | "systemPut" | "systemDelete" | "blob">;
    build(): Promise<BuildRow>;
    /** Null when the browser left any of it out. */
    browser(): Promise<BrowserRow | null>;
    note(session: string, n: SnapshotNote): void;
    now?(): number;
    max?: number;
}

/** An image that passed every check that needs no worker. */
export interface OpenedSnapshot { record: SnapshotRecord; packed: Uint8Array<ArrayBuffer>; tag: string; clean: boolean; bytes: number }

const sameRow = (a: unknown, b: Readonly<Record<string, string>>): boolean => {
    if (!a || typeof a !== "object") return false;
    const r = a as Record<string, unknown>, keys = Object.keys(b);
    return keys.length > 0 && Object.keys(r).length === keys.length && keys.every((k) => typeof b[k] === "string" && b[k] !== "" && r[k] === b[k]);
};

/**
 * Whether a library the image holds is one the person still approves, exactly as it was loaded: its module, its source's
 * hash and its set of names.
 * @returns the first library that is not, or null
 */
export function libraryGone(loads: readonly LoadEntry[], store: readonly { name: string; sha256: string; names: string[] }[]): string | null {
    const names = (n: readonly string[] | undefined) => JSON.stringify([...new Set(n ?? [])].sort());
    return loads.find((e) => e.kind === "library" && !store.some((l) => l.name === e.name && l.sha256 === e.sha256 && names(l.names) === names(e.names)))?.name ?? null;
}

/** The saved states of the profile. */
export class SnapshotStore {
    private readonly deps: SnapshotDeps;
    constructor(deps: SnapshotDeps) { this.deps = deps; }

    private async node(session: string): Promise<SystemNode | null> {
        return (await this.deps.files.system(session)).find((n) => n.path === PYTHON_STATE) ?? null;
    }

    /** Delete a session's image and its mark. */
    async remove(session: string, version?: string): Promise<SystemNode | null> {
        const went = await this.deps.files.systemDelete(session, PYTHON_STATE, version);
        if (went) await dropMark(session).catch(() => { /* a mark alone names no image */ });
        return went;
    }

    /** Delete an image that failed a check, with its record. `library`: the module that is gone or differs, when that is why. */
    async refuse(session: string, reason: Refused, library?: string): Promise<void> {
        const went = await this.remove(session);
        if (went) this.deps.note(session, { kind: "snapshot-refused", reason, bytes: went.size, ...(library ? { library } : {}) });
    }

    /** What a save must still find in place when it ends: asked before the worker is, so a delete in between wins. */
    async begin(session: string): Promise<string | null> { return (await this.node(session))?.version ?? null; }

    /**
     * Write a worker's image: whole or not at all, and the one before it stays until this one is there.
     * @param session the session
     * @param was what {@link begin} gave
     * @param given the worker's answer, and the marks this document and the service worker hold for it
     * @param goneNow asked last: true when the run went away meanwhile
     * @returns whether it is there, clean
     */
    async save(session: string, was: string | null, given: { image: WorkerImage; packed: Blob; outside: boolean; bridged: boolean }, goneNow: () => boolean): Promise<boolean> {
        const browser = await this.deps.browser();
        if (!browser) return this.skip(session, "browser");
        const record: SnapshotRecord = { v: 1, session, takenAt: (this.deps.now ?? Date.now)(), build: await this.deps.build(), browser, outside: given.outside, bridged: given.bridged, image: given.image };
        const head = new TextEncoder().encode(JSON.stringify(record)), packed = new Uint8Array(await given.packed.arrayBuffer());
        const tag = await signSnapshot(await signedBytes(head, packed)), file = joinSnapshot(head, tag, packed);
        if (goneNow()) return this.skip(session, "given-up");
        await this.makeRoom(session, file.size);
        if (!await this.deps.files.systemPut(session, PYTHON_STATE, file, was)) return this.skip(session, "given-up");
        // After the file: a mark that names an image not there says nothing, and one missing reads as the older wording.
        await writeMark(session, { state: "clean", tag: tagName(tag) }).catch(() => {});
        return true;
    }

    /** Record that no image was taken, and answer false. */
    skip(session: string, reason: Skipped): false { this.deps.note(session, { kind: "snapshot-skip", reason }); return false; }

    /** Delete the oldest images of other sessions until one of `size` fits. */
    private async makeRoom(session: string, size: number): Promise<void> {
        const others = (await this.deps.files.system()).filter((n) => n.path === PYTHON_STATE && n.session !== session).sort((a, b) => a.mtimeMs - b.mtimeMs);
        let total = size + others.reduce((n, o) => n + o.size, 0);
        for (const o of others) {
            if (total <= (this.deps.max ?? ALL_IMAGES_MAX)) return;
            const went = await this.remove(o.session, o.version);
            total -= o.size;
            if (went) this.deps.note(o.session, { kind: "snapshot-evict", reason: "budget", session: o.session, bytes: went.size });
        }
    }

    /**
     * Read a session's image and check all that needs no worker: a restore that never finished, the tag, the build, the
     * browser, the libraries. One that fails is deleted, with its record.
     * @param libraries the person's approved libraries now
     * @returns the image, or null when there is none to restore
     */
    async openFor(session: string, libraries: readonly { name: string; sha256: string; names: string[] }[]): Promise<OpenedSnapshot | null> {
        const node = await this.node(session);
        if (!node) return null;
        const no = async (why: Refused, library?: string): Promise<null> => { await this.refuse(session, why, library); return null; };
        const mark = await readMark(session).catch(() => undefined);
        const opened = await this.deps.files.blob(node.blob).then((b) => openSnapshot(b, verifySnapshot)).catch(() => null);
        if (!opened) return no("mac");
        const tag = tagName(opened.tag);
        if (mark?.restoring && mark.tag === tag) return no("restore-unfinished");
        let record: SnapshotRecord;
        try { record = JSON.parse(new TextDecoder().decode(opened.record)) as SnapshotRecord; } catch { return no("mac"); }
        if (record.v !== 1 || record.session !== session || typeof record.outside !== "boolean" || typeof record.bridged !== "boolean") return no("mac");
        if (!sameRow(record.build, await this.deps.build())) return no("build");
        const browser = await this.deps.browser();
        if (!browser || !sameRow(record.browser, browser)) return no("browser");
        const gone = libraryGone(record.image.loads, libraries);
        if (gone !== null) return no("loads", gone);
        return { record, packed: opened.image, tag, clean: mark?.state === "clean" && mark.tag === tag, bytes: node.size };
    }

    /**
     * Note on disk that a worker is becoming the image, then that it has. A document that closes in between leaves the
     * first note, and the next one refuses the image.
     */
    async restoring(session: string, o: OpenedSnapshot, now: boolean): Promise<void> {
        await writeMark(session, { state: o.clean ? "clean" : "cells-after", tag: o.tag, ...(now ? { restoring: true as const } : {}) });
    }

    /**
     * Before a cell of the run is posted: its image, if there is one, is older than the run from here on. When that cannot
     * be written the image is deleted, so that an old one never reads as the newest.
     */
    async cellComes(session: string): Promise<void> {
        try {
            const mark = await readMark(session);
            if (mark?.state === "clean") await writeMark(session, { state: "cells-after", tag: mark.tag });
        } catch { await this.remove(session).catch(() => {}); }
    }
}
