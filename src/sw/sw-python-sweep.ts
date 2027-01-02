// sw-python-sweep.ts — at each worker start, delete the saved Python states this build or this browser can no longer use (docs/spec/PYTHON_SNAPSHOT.md, "The sweep").

// An extension or browser update always starts a new worker, so the start is the one trigger. What the sweep has not
// reached yet is refused at its restore.

import { AgentFiles, PYTHON_STATE } from "../session/agent-files";
import { splitSnapshot } from "../python/snapshot-file";
import { PYTHON_BUILD_FILE, readBrowserRow, readBuildRow, staleState, type AgentData } from "../python/snapshot-build";
import type { BrowserRow, BuildRow } from "../python/snapshot-host";
import type { HousekeepingReport } from "../log/housekeeping";
import { recordHousekeeping } from "./sw-housekeeping";
import { defineJob } from "../job-registry";

/** What one pass asks; injected so the rules run without a worker. */
export interface StateSweepDeps {
    files: Pick<AgentFiles, "system" | "blob" | "systemDelete">;
    build: () => Promise<BuildRow>;
    browser: () => Promise<BrowserRow | null>;
    record: (e: HousekeepingReport) => void;
}

/**
 * One pass: every image whose record fails the cheap check is deleted, each with its record. With no image nothing else is
 * read. A build list that cannot be read deletes nothing, and a file that cannot be read from the store stays: only a
 * record that was read and makes no sense is `unreadable`.
 */
export async function sweepPythonStates(d: StateSweepDeps): Promise<void> {
    const images = (await d.files.system()).filter((n) => n.path === PYTHON_STATE);
    if (!images.length) return;
    const build = await d.build(), browser = await d.browser();
    for (const n of images) {
        try {
            const parts = await splitSnapshot(await d.files.blob(n.blob));
            const reason = staleState(parts && parts.record, build, browser);
            // By its version: an image saved meanwhile is this build's own, and stays.
            if (reason && await d.files.systemDelete(n.session, PYTHON_STATE, n.version)) d.record({ subsystem: "pyodide", kind: "snapshot-sweep", reason, key: n.session, bytes: n.size });
        } catch { /* left for its restore, which checks it again */ }
    }
}

/** Declare the sweep and run it, once in this worker's life. */
export function startPythonStateSweep(): void {
    let running = true;
    defineJob({
        id: "python.state-sweep",
        title: "Saved Python state sweep",
        trigger: "when the worker starts",
        log: { subsystem: "pyodide", done: ["snapshot-sweep"] },
        live: () => ({ running }),
    });
    void sweepPythonStates({
        files: new AgentFiles(),
        build: () => readBuildRow(async () => (await fetch(chrome.runtime.getURL(PYTHON_BUILD_FILE))).json()),
        browser: () => readBrowserRow((navigator as { userAgentData?: AgentData }).userAgentData),
        record: recordHousekeeping,
    }).catch(() => undefined).finally(() => { running = false; });
}
