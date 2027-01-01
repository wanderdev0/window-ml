// sw-js-idle.ts — drops a run's JavaScript names once no exec has used them for the time Python's names wait.

// docs/spec/ONE_EXECUTOR.md section 9, "Idle release". One alarm per run, named by it, so an evicted worker still drops
// them. Every exec and each end of a turn sets it again; what it finds when it fires decides, never what was true when it
// was set: a run whose exec still runs, attached or detached, waits its time once more.

import { DEFAULT_CONFIG } from "../contract";
import { idleMinutes, REAP_LIVE_MS } from "../python/py-reap";
import { clearNamesCode } from "./js-scope";
import { loseIdle, type NamesRecord } from "./js-names-plan";
import { changeJsNames, dropJsNames, jsNames } from "./sw-js-names";
import { runCovered } from "./run-covered";
import { onSessionRelease, runControllers } from "./sw-runs";
import { turnTasksRunning } from "./sw-tasks";

const PREFIX = "js-names-idle:";
const attached = new Map<string, number>();   // state: plumbing — how many isolated execs of a run are attached now

/** How long a run's names wait: 30 minutes while a turn runs, else the `pythonIdleMinutes` setting; null is never. */
async function idleMs(runId: string): Promise<number | null> {
    if (runControllers.has(runId)) return REAP_LIVE_MS;
    let v: unknown;
    try { v = (await chrome.storage.sync.get({ pythonIdleMinutes: DEFAULT_CONFIG.pythonIdleMinutes }))?.pythonIdleMinutes; } catch { /* the default */ }
    const ms = Math.round(idleMinutes(v ?? DEFAULT_CONFIG.pythonIdleMinutes, DEFAULT_CONFIG.pythonIdleMinutes) * 60_000);
    return ms > 0 ? ms : null;
}

/**
 * Start a run's idle time again: an exec used its names, or its turn began or ended. A run with none gets no alarm.
 * @param runId the run
 */
export async function touchJsNames(runId: string): Promise<void> {
    try {
        if (!chrome.alarms) return;
        const ms = Object.keys((await jsNames(runId)).names).length ? await idleMs(runId) : null;
        if (ms === null) await chrome.alarms.clear(PREFIX + runId);
        else await chrome.alarms.create(PREFIX + runId, { when: Date.now() + ms });
    } catch { /* no alarm: the names stay until the page or the session goes */ }
}

/**
 * Run an isolated exec with its run counted as in use for as long as it is attached (a detached one is a task).
 * @param runId the run
 * @param f the exec
 */
export async function usingJsNames<T>(runId: string, f: () => Promise<T>): Promise<T> {
    attached.set(runId, (attached.get(runId) ?? 0) + 1);
    try { return await f(); } finally {
        const n = attached.get(runId)! - 1;
        if (n) attached.set(runId, n); else attached.delete(runId);
        void touchJsNames(runId);
    }
}

const inUse = (runId: string): boolean => attached.has(runId) || turnTasksRunning(runId);

/** Empty the scope in the run's world, so its values can be collected. In a user-script world only: a debugger's is
 *  emptied by the next exec, since attaching for this would show the person the debugging bar. */
function emptyWorld(runId: string, { world, key }: NamesRecord): void {
    if (!key || world?.how !== "userScripts" || world.tabId === undefined) return;
    try {
        void chrome.userScripts.execute({ target: { tabId: world.tabId, documentIds: [world.documentId] }, worldId: `wml-${runId}`, injectImmediately: true, js: [{ code: clearNamesCode(key) }] }).catch(() => {});
    } catch { /* user scripts were turned off: the world cannot be reached, nor its names used */ }
}

/** A run's alarm fired: drop its names, unless an exec still runs or the setting now says never. */
async function idleOver(runId: string): Promise<void> {
    if (inUse(runId)) return void await touchJsNames(runId);
    const ms = await idleMs(runId);
    if (ms === null) return;
    const world = (await jsNames(runId)).world;
    const covered = !world || world.tabId === undefined || await runCovered(runId, world.tabId);
    await changeJsNames(runId, (r) => {
        if (inUse(runId) || !Object.keys(r.names).length) return r;
        // Sent as the record changes: an exec that starts after reads the new record, so its own names come after this.
        if (!covered) emptyWorld(runId, r);
        return loseIdle(r, ms / 60_000);
    });
}

try { chrome.alarms?.onAlarm.addListener((a) => { if (a.name.startsWith(PREFIX)) void idleOver(a.name.slice(PREFIX.length)); }); } catch { /* no alarms (a test harness) */ }

/** A run is over (released, deleted, or moved to the archive): its names go, and the alarm that would have dropped them. */
export function endJsNames(runId: string): void {
    try { void chrome.alarms?.clear(PREFIX + runId); } catch { /* none was set */ }
    void dropJsNames(runId);
}
onSessionRelease((runId) => endJsNames(runId));
