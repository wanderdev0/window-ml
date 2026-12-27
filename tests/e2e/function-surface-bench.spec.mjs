// function-surface-bench.spec.mjs — the function-surface bench's two arms in the real extension, with a scripted model: the
// switch takes exactly the eight tools away, the fixture page loads, and the run's own token count can be read in both arms.
import { test, expect } from "./fake-log-fixture.mjs";
import { runOnce } from "./run-once.mjs";
import { generatedSoFar } from "./bench/function-surface-score.mjs";

test.describe.configure({ mode: "default" });

const HIDDEN = ["ancestors", "chat_metadata", "countMatches", "describeElement", "findByText", "interactives", "pageInfo", "sampleText"];

/** One scripted run of an arm: what it was offered, what its exec read, its asks and the true token counts. */
async function arm(functionSurface) {
    const run = await runOnce({
        task: "How many tokens?", start: "/function-surface", surface: "hud", focusSidebar: false, timeoutMs: 60000,
        config: { functionSurface, autoApproveReadonly: true, selfIntrospection: true, pierceClosedShadow: true },
        // Two calls: one script that names both `ml.current` and the page always asks (sw-run-host.ts `readonlyTry`).
        script: [{ tool: "exec", args: { js: "return document.title" } }, { tool: "exec", args: { js: "return ml.current.usage.outTokens" } }, { content: "done" }],
    });
    expect(run.error, String(run.error)).toBeFalsy();
    const config = run.events.find((e) => e.kind === "agent")?.config ?? {};
    const [title, out] = run.events.filter((e) => e.kind === "agent-step" && e.tool === "exec" && !e.pending).map((e) => String(e.result));
    return { offered: (config.tools ?? []).map((t) => t.name ?? t), title, out: Number(out), asks: run.approvals.length, counts: generatedSoFar(run.events) };
}

test("the switch hides the eight tools and nothing else, and ml.current.usage reads free in both arms", async () => {
    const off = await arm(false), on = await arm(true);
    expect(off.offered.filter((n) => !on.offered.includes(n)).sort()).toEqual(HIDDEN);
    expect(on.offered.filter((n) => !off.offered.includes(n))).toEqual([]);
    for (const a of [off, on]) {
        expect(a.asks, "neither read raised an ask").toBe(0);
        expect(a.title).toContain("Stock room");
        expect(a.counts, `the figure read (${a.out}) is one the scorer accepts`).toContain(a.out);
    }
});
