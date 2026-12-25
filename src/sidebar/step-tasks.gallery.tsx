// step-tasks.gallery.tsx — a tool step whose call moved to the background, in the component gallery: its status dot while the
// task runs or waits, and after each end, over the typed fixture feed and the chat page's own services.

import { h, render } from "preact";
import { signal } from "@preact/signals";
import type { GalleryEntry, MountedEntry } from "../gallery/gallery-entry";
import { installServices, services } from "./services";
import { hostServices } from "../chat/host-services";
import { webPlatform } from "../chat/platform";
import { fixtureTaskService } from "../chat/task-fixture";
import { ToolStep } from "./transcript/agent-detail";
import { StepStreak } from "./transcript/step-streak";
import { sessionMap } from "./store";
import { taskHost } from "./step-tasks";
import type { TaskRow } from "../contract/contract-debug";

const NOW = 1_795_100_000_000;
const KEY = "laptop:6a110001";

type Variant = "running with a limit" | "running" | "queued" | "finished" | "failed" | "cancelled" | "two tasks" | "beside an ordinary step" | "folded run";
const VARIANTS: Variant[] = ["running with a limit", "running", "queued", "finished", "failed", "cancelled", "two tasks", "beside an ordinary step", "folded run"];

const row = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
    id, kind: "python", lifetime: "overran", summary: "train the fare model", status: "running", startedMs: NOW - 95_000,
    owner: { session: KEY, run: "6a110001", step: 1, gone: false, title: null }, waiting: false, stopCost: "may-reset-python", ...over,
});
const end = (status: TaskRow["status"], id = "t1") => row(id, { status, end: { ms: NOW - 5_000, code: null } });

function rowsFor(v: Variant): TaskRow[] {
    switch (v) {
        case "running with a limit": return [];
        case "running": case "folded run": return [row("t1")];
        case "queued": return [row("t2", { queuedBehind: "t1" })];
        case "finished": case "beside an ordinary step": return [end("done")];
        case "failed": return [end("failed")];
        case "cancelled": return [end("cancelled")];
        case "two tasks": return [end("failed"), end("done", "t2")];
    }
}

const step = (seq: number, code: string) => ({ step: seq, seq, ts: NOW - 95_000, tool: "python_exec", arguments: { code }, result: "ok", toolMs: 15_000 });

/** The step's dot for each state of its background task: one entry, a variant per state. */
export const gallery: GalleryEntry[] = [{
    id: "step-background-dot",
    title: "A step whose call moved to the background",
    summary: "The tool step's status dot while its task runs or waits, and after it ends; a click opens the Tasks tab.",
    groups: ["sidebar/transcript"],
    props: { variant: "running" },
    variants: Object.fromEntries(VARIANTS.map((v) => [v, { variant: v }])),
    notes: "The rows are a fixture feed; 'folded run' is the reading view's row over two calls. Hover or focus the dot for its tooltip.",
    mount(el, props): MountedEntry {
        const before = services(), host = taskHost.value;
        const draw = (p: unknown) => {
            const v = (p as { variant?: Variant })?.variant ?? "running";
            render(null, el);
            const rows = rowsFor(v), feed = fixtureTaskService("laptop", rows, () => NOW);
            const summary = { id: { runtime: "laptop", hash: "6a110001" }, kind: "agent", status: "done", background: { running: rows.filter((r) => r.status === "running").length, waiting: 0 } };
            const store = { index: signal(new Map([[KEY, summary]])), isLocal: () => true };
            installServices(hostServices(store as never, webPlatform, { tasks: { runtime: "laptop", list: feed.list, cancel: feed.cancel } }));
            const running = { ...step(1, "model = train(fares)"), ts: Date.now() - 12_000, pending: true, result: undefined, toolMs: undefined, arguments: { code: "model = train(fares)", expect_ms: 30_000 } };
            const steps = v === "running with a limit" ? [running] : [step(1, "model = train(fares)"), step(2, "len(fares)")];
            sessionMap.set(KEY, { hash: KEY, kind: "agent", status: "ok", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {} as never, turns: [], steps,
                agentConfig: { tools: [{ name: "python_exec", parameters: { type: "object", properties: { expect_ms: {} } } }] } as never });
            const shown = v === "beside an ordinary step" ? steps : steps.slice(0, 1);
            if (v === "folded run") {
                const streak = { kind: "streak" as const, tool: "python_exec", tools: ["python_exec"], step: 1, turns: steps.map((st) => ({ step: st.step, localStep: st.step, tools: [st] })) };
                // Inset, as the panel's transcript is: the dot hangs left of the row.
                render(<div style="padding-left: 22px"><StepStreak s={streak} hash={KEY} render={(t) => <ToolStep key={t.step} st={t.tools[0]} hash={KEY} />} /></div>, el);
                return;
            }
            render(<div>{shown.map((st) => <ToolStep key={`${v}${st.seq}`} st={st} hash={KEY} />)}</div>, el);
        };
        draw(props);
        return { update: draw, destroy: () => { render(null, el); sessionMap.delete(KEY); installServices(before); taskHost.value = host; } };
    },
}];
