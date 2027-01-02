// cut-call.ts — a run's history after it was cut mid-step: the resume's result for the call in flight, and the projection
// that leaves a never-started call out of what the model is sent (docs/dev/architecture.md, "The cut call").

import type { NeutralMessage, ToolCall } from "../contract";

/** The result the resume writes for the call that was in flight when the run stopped. The model keeps its own arguments,
 *  so "check before repeating it" is something it can do. Model-facing: no tool name, no run detail. */
export const CUT_RESULT = "[no result: this call was in flight when the run stopped and may or may not have taken effect: check before repeating it]";

/** The call a run's snapshot names as in flight: written as the call starts to run (past its gate), or at a read-only try's
 *  first effect outside itself, and cleared once its result is in the history. */
export interface InFlightCall {
    /** The tool's name. Never its arguments. */
    tool: string;
    /** The step and seq its START was emitted under, as the session's events number them. */
    step: number;
    seq: number;
}

/** The step a read-only try is made in, and the mark to await before the try's first effect outside itself (a program it starts). */
export interface TryCall {
    seq: number;
    step: number;
    /** Writes the call as in flight to the run's snapshot, once however often it is called; resolves when the write is done. Absent for a
     *  call that is marked already: an approved exec, surveyed as it runs. */
    firstEffect?: () => Promise<unknown>;
}

/** Whether `v` is an {@link InFlightCall} as a snapshot stores it: a non-empty tool name and non-negative integer step and seq.
 *  A snapshot comes back from storage, so the resume reads its mark only through this. */
export const isInFlightCall = (v: unknown): v is InFlightCall => {
    const o = v as Partial<InFlightCall> | null;
    return !!o && typeof o === "object" && typeof o.tool === "string" && o.tool.length > 0
        && Number.isSafeInteger(o.step) && o.step! >= 0 && Number.isSafeInteger(o.seq) && o.seq! >= 0;
};

/** The ids of every tool call answered by a `tool` message at or after `from`. */
const answeredFrom = (messages: readonly NeutralMessage[], from: number): Set<string> => {
    const ids = new Set<string>();
    for (let i = from; i < messages.length; i++) {
        const m = messages[i];
        if (m.role === "tool" && typeof m.tool_call_id === "string") ids.add(m.tool_call_id);
    }
    return ids;
};

/**
 * What the model is sent of a history: every tool call with no result after it left out, and a reply left out when nothing
 * of it remains (its text empty and every call gone). A pure function of the history, so every later turn, resume and fork
 * sends the same thing; it builds new objects and never changes a message (the session store's immutability rule). Returns
 * `messages` itself when nothing is left out.
 */
export function sendable(messages: readonly NeutralMessage[]): NeutralMessage[] {
    let out: NeutralMessage[] | undefined;
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        const calls = m.role === "assistant" ? m.tool_calls : undefined;
        if (calls?.length) {
            const answered = answeredFrom(messages, i + 1);
            const kept = calls.filter((c) => answered.has(c.id));
            if (kept.length !== calls.length) {
                out ??= messages.slice(0, i);
                if (kept.length) out.push({ ...m, tool_calls: kept });
                else if (m.content) {
                    // No call left: the reply's text alone, and its thinking goes with the calls (it rides only a turn that called tools).
                    const { tool_calls: _c, reasoning: _r, ...rest } = m;
                    out.push(rest);
                }
                continue;
            }
        }
        out?.push(m);
    }
    return out ?? (messages as NeutralMessage[]);
}

/** The history a resume hands the model, and what it changed. */
export interface CutRepair {
    /** The history with the resume's result appended for the call in flight; `messages` itself when there was none. */
    messages: NeutralMessage[];
    /** The call given {@link CUT_RESULT}. */
    cut?: ToolCall;
    /** The calls of the last reply that never started: no result, and not the call in flight. The projection leaves them out. */
    neverStarted: ToolCall[];
}

/**
 * Repair a history cut mid-step, before a resume hands it to the model. The last reply's first unanswered call is the one the
 * run was on: when the snapshot names it in flight (`inFlight`, same tool), the resume APPENDS {@link CUT_RESULT} for it after
 * the results that exist. The calls after it never started; they stay in the history as written and {@link sendable} leaves
 * them out. A snapshot with no `inFlight` (a clean step boundary, a cut between two calls, or one written before the field
 * existed) gets no result written, and every unanswered call of the reply is left out the same way.
 */
export function repairCut(messages: NeutralMessage[], inFlight?: Pick<InFlightCall, "tool">): CutRepair {
    let at = -1;
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "assistant" && messages[i].tool_calls?.length) { at = i; break; }
    if (at < 0) return { messages, neverStarted: [] };
    const answered = answeredFrom(messages, at + 1);
    const open = messages[at].tool_calls!.filter((c) => !answered.has(c.id));
    if (!open.length) return { messages, neverStarted: [] };
    if (inFlight && open[0].name === inFlight.tool) {
        const cut = open[0];
        return { messages: [...messages, { role: "tool", tool_call_id: cut.id, content: CUT_RESULT }], cut, neverStarted: open.slice(1) };
    }
    return { messages, neverStarted: open };
}

/** What the model reads for a read-only survey Stop landed on: its interpreter was halted, so this one did end. */
export const STOPPED_SURVEY = "Error: the user cancelled the run while this survey was running, and it was stopped. Stop here and wait for their next instructions — do not retry this call.";
