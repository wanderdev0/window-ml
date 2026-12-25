// sw-on-ask.ts — the `on_ask` option of a call that can detach: its parameter, its one reading, and the detach text's sentence.

import { ASK_WAIT_MS, asksNobody } from "./sw-asks";

/** What the asks of a call's code do once the call detached: show the person a card, or be refused without one. */
export type OnAsk = "ask" | "refuse";

/** `on_ask`'s description, on `exec` and `python_exec`. The coordinator's text (docs/spec/ASYNC_CALLS.md, "The option: `on_ask`"). */
export const ON_ASK_PARAM = "Only matters if this call detaches. \"ask\" (the default): a call its code then makes that needs the person's approval shows a card and waits for the answer. \"refuse\": such a call is refused without asking, and so is one already waiting when this call detaches. A refused call fails the way a call the person denied does.";

/** The tools that run code of the model's own and can detach. `fetch_url` detaches too and runs none, so it raises no task ask. */
const RUNS_CODE: ReadonlySet<string> = new Set(["exec", "python_exec"]);

/**
 * The run's tools with `on_ask` offered: on `exec` and `python_exec`, where they offer `expect_ms` (so only while the
 * worker drives the run), and never in an unattended run, whose task asks are all refused.
 * @param tools the run's tools, with their leases already offered
 * @param unattended whether the run has nobody to ask
 */
export function withOnAsk<T extends { name: string; parameters?: unknown }>(tools: T[], unattended: boolean): T[] {
    if (unattended) return tools;
    return tools.map((t) => {
        const params = t.parameters as { properties?: Record<string, unknown> } | undefined;
        if (!RUNS_CODE.has(t.name) || !params?.properties || !("expect_ms" in params.properties) || "on_ask" in params.properties) return t;
        // Beside `expect_ms`, the other thing about a detach, whatever follows it.
        const properties = Object.fromEntries(Object.entries(params.properties).flatMap(([k, v]) => k === "expect_ms" ? [[k, v], ["on_ask", { type: "string", enum: ["ask", "refuse"], description: ON_ASK_PARAM }]] : [[k, v]]));
        return { ...t, parameters: { ...params, properties } };
    });
}

/**
 * The model's `on_ask`: only the exact string "refuse" refuses, and anything else asks, so a misspelt value shows a card.
 * The value is compared and never converted, so nothing of an object given in its place runs.
 * @param v the argument
 */
export const onAskOf = (v: unknown): OnAsk => (v === "refuse" ? "refuse" : "ask");

/**
 * The detach text's sentence on what a call that needs approval does from here on.
 * @param runId the run: one with nobody to ask refuses every ask, whatever the option says
 * @param onAsk the option
 */
export function onAskSentence(runId: string, onAsk: OnAsk): string {
    if (asksNobody(runId)) return "A call it makes that needs approval is refused: this run has nobody to ask.";
    return onAsk === "refuse"
        ? "A call it makes that needs approval is refused without asking (on_ask \"refuse\")."
        : `A call it makes that needs approval asks the person and waits up to ${ASK_WAIT_MS / 60_000} min for the answer.`;
}
