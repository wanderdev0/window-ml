// task-list.gallery.tsx — the background-task page (`#/tasks`) in the component gallery, over the typed fixture feed:
// empty, one session, a cell queued behind a running one, every status and stop cost, a gone session with a task that survives it, and a long list.
// Stop and Stop all are the fixture's stubs, and each call is written to the entry's log. The selected variants are
// made the way a person makes them: a Ctrl or Cmd click on the drawn rows.

import { h, render } from "preact";
import { signal } from "@preact/signals";
import type { GalleryEntry, MountedEntry } from "../gallery/gallery-entry";
import { installServices, services } from "../sidebar/services";
import { isMacPlatform } from "../sidebar/transcript/file-goto";
import type { SessionKey, SessionSummary } from "../session/session-host";
import { TasksPage } from "./task-list";
import { demoTaskRows, fixtureTaskService, manyTaskRows } from "./task-fixture";
import type { TaskRow } from "../contract/contract-debug";

const NOW = 1_795_100_000_000;
const KEYS = { waiting: "laptop:3f9a0c21", chat: "laptop:7b21d4e8", gone: "laptop:0ddba115" };
const TITLES: Record<string, string> = { [KEYS.waiting]: "Cheapest AMS → LIS fare", [KEYS.chat]: "Back up the photos" };

/** Which rows a variant draws. */
type Variant = "empty" | "one session" | "queued cell" | "every status" | "gone session" | "long list";

/** A variant that draws "every status" (or `rows`) and then acts on it: a filter chip pressed, rows selected, Stop all pressed. */
const ACTS: Record<string, { rows?: Variant; chip?: string; select: string[] | number; ask?: boolean }> = {
    "two selected": { select: ["t1", "t2"] },
    "one selected, filtered": { chip: "Running", select: ["t5"] },
    "two selected, confirm": { select: ["t1", "t2"], ask: true },
    "twelve selected": { rows: "long list", select: 12 },
};

/** Do a variant's {@link ACTS} once its rows are drawn; `live` says whether that drawing is still the one shown. */
async function act(el: Element, a: (typeof ACTS)[string], live: () => boolean): Promise<void> {
    const frame = () => new Promise((r) => setTimeout(r, 30));
    for (let i = 0; i < 100 && live() && !el.querySelector(".task-row[data-sel]"); i++) await frame();
    if (!live()) return;
    if (a.chip) [...el.querySelectorAll<HTMLElement>(".task-filter")].find((b) => b.textContent?.startsWith(a.chip!))?.click();
    await frame();
    const picked = typeof a.select === "number" ? [...el.querySelectorAll(".task-row[data-sel] .task-sum")].slice(0, a.select)
        : a.select.map((id) => el.querySelector(`.task-row[data-task="${id}"] .task-sum`));
    for (const sum of picked) sum?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }) }));
    await frame();
    if (a.ask) el.querySelector<HTMLElement>(".task-stop-all")?.click();
}

function rowsFor(v: Variant): TaskRow[] {
    const all = demoTaskRows(NOW, KEYS);
    switch (v) {
        case "empty": return [];
        case "one session": return all.filter((r) => r.owner.session === KEYS.waiting);
        case "queued cell": {
            const mine = all.filter((r) => r.owner.session === KEYS.waiting), holder = mine.find((r) => r.kind === "python")!;
            return [{ ...holder, id: "t9", summary: "score = evaluate(model, holdout)", queuedBehind: holder.id, startedMs: NOW - 40_000, owner: { ...holder.owner, step: 5 } }, ...mine];
        }
        case "every status": return all;
        case "gone session": return all.filter((r) => r.owner.gone);
        case "long list": return manyTaskRows(NOW, 200, 12);
    }
}

/** The index the page reads titles and the button's count from: the listed sessions, never the gone one. */
function indexFor(rows: TaskRow[]): ReadonlyMap<SessionKey, SessionSummary> {
    const m = new Map<SessionKey, SessionSummary>();
    for (const r of rows) {
        if (r.owner.gone || m.has(r.owner.session as SessionKey)) continue;
        const i = r.owner.session.lastIndexOf(":");
        m.set(r.owner.session as SessionKey, { id: { runtime: r.owner.session.slice(0, i), hash: r.owner.session.slice(i + 1) }, kind: "agent", status: "running",
            title: TITLES[r.owner.session] ?? `Session ${r.owner.session.slice(i + 1)}`, createdTs: NOW, lastTs: NOW, pendingApprovals: 0, saved: true } as SessionSummary);
    }
    return m;
}

/** The tasks page in the component gallery: one entry, a variant per fixture (empty, one session, a queued cell, every status, a gone session, a long list, rows selected). */
export const gallery: GalleryEntry[] = [{
    id: "tasks-page",
    title: "Background tasks page",
    summary: "The #/tasks page over a fixture feed: a header per session, status and text filters, Stop, Stop all and stopping only selected rows.",
    groups: ["chat"],
    props: { variant: "every status" },
    variants: Object.fromEntries([...["empty", "one session", "queued cell", "every status", "gone session", "long list"], ...Object.keys(ACTS)].map((v) => [v, { variant: v }])),
    notes: "The rows are `task-fixture.ts`. Stop and Stop all call the fixture's stub, which marks the row cancelled; each call is logged. A Stop on a Python task asks first.",
    mount(el, props, api): MountedEntry {
        const before = services();
        let drawing = 0;
        const draw = (p: unknown) => {
            const variant = (p as { variant?: string })?.variant ?? "every status";
            const acts = ACTS[variant], mine = ++drawing;
            const rows = rowsFor(acts ? acts.rows ?? "every status" : variant as Variant);
            const feed = fixtureTaskService("laptop", rows, () => NOW);
            const cancel = feed.cancel;
            installServices({ ...before, tasks: feed.list, tasksRuntime: "laptop",
                cancelTask: async (s, run, id, o) => { api.log(`cancelTask ${s} ${run} ${id}`); return cancel(s, run, id, o); } });
            render(null, el);
            render(h(TasksPage, { store: { index: signal(indexFor(rows)) } }), el);
            if (acts) void act(el, acts, () => mine === drawing);
        };
        draw(props);
        return { update: draw, destroy: () => { drawing++; render(null, el); installServices(before); } };
    },
}];
