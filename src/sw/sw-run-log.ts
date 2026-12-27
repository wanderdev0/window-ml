// sw-run-log.ts — the service worker's one execution log (run-log.ts) and its message, DUMP_RUN_LOG: the
// mechanics under a run, read by the chat page's Execution log panel. Kept out of background.ts, which routes.
//
// EXTENSION PAGES ONLY. A page may report into the housekeeping log and read it back, because nothing there
// identifies anyone but the reporter; this ring holds every run's records, and a record's `key` can be another
// tab's URL. The MODEL reads its own run's records through `ml.current.log` instead (docs/dev/run-log.md): filtered to
// that run in the worker, and without `key`, `tab` or `origin`.
import { RunLog, eventsForRun, runsInLog, type RunLogBody, type RunLogEmit, type SaidLabel, type RunLogEvent } from "../log/run-log";
import { sessionArea, senderOrigin } from "./sw-housekeeping";
import { defineState } from "../state-registry";
import { currentLogRecords, type ModelRunLog } from "../agent/current-context";
import { forPerson } from "./sw-scrub";
import { registryIsReady, registrySubsNow } from "./sw-secret-registry";
import { heldCut } from "../secret-registry";
import { MAX_DETAIL_STRING } from "../log/housekeeping";

/** This worker's one execution log: every run's mechanics in one ring, in storage.session so an evicted worker
 *  does not take a run's history with it (the eviction is itself one of the things worth knowing about). */
export const runLog = new RunLog(sessionArea());
defineState({
    // THE MODEL READS IT (Shane, 2026-10-08): `ml.current.log` became reachable with #410, and the records are structured,
    // with the free-text `key` withheld. Shown here as the model reads it; the Execution log panel is the person's full view.
    id: "run.log", scope: "run", realm: "worker", audience: "model", lostOn: ["browser-restart"], exposedAs: "ml.current.log",
    describe: "What the machinery did under the run: a discarded tab reloaded, a debugger attached, a fetch refused. As the model reads it; the Execution log panel has the full records.",
    read: async ({ runId }) => { const r = runId ? await runLogForModel(runId) : undefined; return r?.length ? currentLogRecords(r) : undefined; },
});

/**
 * ECHO EVERY RECORD TO THE CONSOLE as well. OFF for anyone using the extension — this log exists precisely
 * because a `console.log` in a service worker is a thing nobody will ever see, and turning that around by
 * default would just put the noise back.
 *
 * ON is for whoever is DRIVING the browser: a Playwright spec, a demo, `observe`. There the records are what you
 * are watching for, and waiting for the panel to flush them to `storage.session` to read them back is the long
 * way round. Flipped from the worker (`globalThis.__mlRunLog.echo()`), never from a page.
 */
let echo = false;

/** The worker-console surface for a harness or anyone poking at the service worker: turn the echo on, or read
 *  the ring without going through a message. Deliberately on `globalThis` rather than in the message contract —
 *  it is a developer's handle on a running worker, the same shape `__mlApprovals` has. */
try {
    (globalThis as Record<string, unknown>).__mlRunLog = {
        echo: (on = true): boolean => (echo = on),
        all: () => runLog.all(),
    };
} catch { /* no globalThis to decorate (a bundled test): the echo simply stays off */ }

/** A record's `reason` for a text that is not a fixed word: masked, and dropped by the record unless it is a slug. */
export const maskedReason = (text: string): SaidLabel => forPerson(text) as SaidLabel;

/** How deep a record's detail is read; nothing recorded is nested deeper, and what is deeper is left out. */
const DETAIL_DEPTH = 8;

/** Every string in a detail value through `f`, at any depth. Keys, numbers and flags stay. */
function mapText<T>(value: T, f: (s: string) => string, depth = DETAIL_DEPTH): T {
    if (typeof value === "string") return f(value) as T;
    if (value == null || typeof value !== "object") return value;
    if (depth <= 0) return undefined as T;
    if (Array.isArray(value)) return value.map((v) => mapText(v, f, depth - 1)) as T;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapText(v, f, depth - 1)])) as T;
}

/**
 * Records something the machinery did on one run's behalf, where the caller knows whose run it is. The text of `detail`
 * and `reason` is masked here, before the one cut a record makes (`MAX_DETAIL_STRING`): a caller that quotes, rewrites
 * or cuts a text of its own masks it first, and leaves the cut to this. `reason` is a fixed word of ours or a masked
 * label by its type ({@link RunLogEmit}), so it is kept while the registry is not read yet. `key` is for extension pages and is the caller's.
 */
export const recordRunLog = <const R extends string = never>(run: string, body: RunLogEmit<R>): void => {
    const report: RunLogBody = { ...body, ...(typeof body.reason === "string" && registryIsReady() ? { reason: forPerson(body.reason) } : {}), ...(body.detail ? { detail: mapText(body.detail, forPerson) } : {}) };
    runLog.record(run, report);
    // The record as ONE line, in the order the panel prints it, so a run's console and its panel read alike.
    if (echo) (report.level === "error" ? console.warn : console.debug)(`[run-log] ${run}${report.level ? ` ${report.level.toUpperCase()}` : ""} ${report.subsystem} ${report.kind}${report.reason ? ` (${report.reason})` : ""}`,
        ...(report.ms != null ? [`${report.ms}ms`] : []), ...(report.detail ? [report.detail] : []));
};

/**
 * A stored string as a run reads it: masked by what is registered now. A cut never divides a registered secret's value: a
 * string at the cap may end inside one, so its ending is read on the stored string (`heldCut`), before the mask.
 */
function readText(stored: string): string {
    return forPerson(stored.length === MAX_DETAIL_STRING ? stored.slice(0, heldCut(stored, [], registrySubsNow())) : stored);
}

/**
 * One run's records as the model may read them, oldest first: the text of `detail` and `reason` masked again, by what is
 * registered at the read. Every model-facing view of the log is built from this (`currentLogRecords`, `snapshotCurrent`);
 * the Execution log panel and its download show the records as they are stored.
 * @param run the run
 * @returns the masked records, copies
 */
export async function runLogForModel(run: string): Promise<ModelRunLog> {
    return (await runLog.forRun(run)).map((e) => ({ ...e, ...(e.reason !== undefined ? { reason: readText(e.reason) } : {}), ...(e.detail ? { detail: mapText(e.detail, readText) } : {}) })) as unknown as ModelRunLog;
}

/** What a DUMP_RUN_LOG answers with: one run's records when a run was named, and what else the ring holds — so
 *  a panel opened on a session with no mechanics of its own can say which runs do. */
export interface RunLogDump {
    events: RunLogEvent[];
    runs: { run: string; count: number; last: number }[];
}

/** DUMP_RUN_LOG: one run's mechanics (or every run's, with no `run`), oldest first. `clear` empties that run's
 *  records, or the whole ring when it is `true` with no run named. */
export async function handleRunLogDump(payload: unknown, sender: chrome.runtime.MessageSender): Promise<{ data?: RunLogDump; error?: string }> {
    if (senderOrigin(sender) === "page") return { error: "Refused: the execution log is for extension pages." };
    const p = (payload || {}) as { run?: unknown; clear?: unknown };
    const run = typeof p.run === "string" && p.run ? p.run : null;
    if (p.clear) await runLog.clear(run ?? undefined);
    const all = await runLog.all();
    return { data: { events: run ? eventsForRun(all, run) : all, runs: runsInLog(all) } };
}
