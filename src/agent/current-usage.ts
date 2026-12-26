// current-usage.ts — `ml.current.usage`: what a run's model calls cost, as data, from the counters the loop keeps.
//
// The same loop state `chat_metadata` prints. The one rule on top: every figure is true or null, so a call that
// reported nothing makes the sum it belongs to null, where a sum of the others would read as the whole.

import { runStats, usageTokens, type TokenUsage } from "../contract/contract-chat";
import type { SubcallUsage } from "../contract/contract-debug";
import type { CurrentUsage } from "./current-context";

/** One model call of a turn as `usageOf` reads it: its usage, or null when the call reported none. */
export type UsageSample = TokenUsage | null;

/** A call's usage as it is kept and stored with the run: the counts and times only, never the provider's raw reply. */
export function usageSample(u: unknown): UsageSample {
    if (!u) return null;
    const { prompt, completion } = usageTokens(u), { evalMs, genMs } = u as TokenUsage;
    return { promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion, ...(evalMs != null ? { evalMs } : {}), ...(genMs != null ? { genMs } : {}) };
}

/**
 * The samples a turn cut by a worker restart goes on from: the ones stored with it. A run stored without them has one
 * unreported call per reply since the last user message, so its sums read null.
 */
export function carriedUsages(stored: { usages?: readonly UsageSample[]; messages: readonly { role?: string }[] }): UsageSample[] {
    if (Array.isArray(stored.usages)) return [...stored.usages];
    const from = stored.messages.map((m) => m.role).lastIndexOf("user");
    return stored.messages.slice(from + 1).filter((m) => m.role === "assistant").map(() => null);
}

/** The estimated size of what every request carries besides the conversation (chat-meta.ts `overheadTokens`). */
export interface OverheadTokens { systemTokens: number; toolTokens: number }

/** Two token counts, both true or both null. */
interface InOut { inTokens: number | null; outTokens: number | null }

/** The sums, when every call reported both counts; else null. A reported 0 reads as unreported: no call has an empty
 *  prompt or generates nothing, and a missing count is stored as 0. */
function sumsOf(calls: readonly { prompt: number; completion: number }[], expected: number): InOut {
    if (!calls.length || calls.length !== expected || calls.some((c) => !c.prompt || !c.completion)) return { inTokens: null, outTokens: null };
    return { inTokens: calls.reduce((n, c) => n + c.prompt, 0), outTokens: calls.reduce((n, c) => n + c.completion, 0) };
}

/** The tools' own model calls, from the session's tally: a sum only where each single call behind it is held and reported. */
function subcallsOf(sub: SubcallUsage): NonNullable<CurrentUsage["subcalls"]> {
    const each = sub.calls_ ?? [];
    return {
        calls: sub.calls, ...sumsOf(each, sub.calls),
        byModel: (sub.byModel ?? []).map((m) => ({ model: m.model, calls: m.calls, ...sumsOf(each.filter((c) => c.model === m.model), m.calls) })),
    };
}

/**
 * The usage of a turn so far.
 * @param samples one entry per model call this turn, in order: its usage, or null/undefined when it reported none
 * @param sub the session's sub-call tally, when the host keeps one
 * @param overhead the host's estimate of the fixed part of each request
 */
export function usageOf(samples: readonly (TokenUsage | null | undefined)[], sub?: SubcallUsage, overhead?: OverheadTokens): CurrentUsage {
    const counts = samples.map(usageTokens);
    const rate = runStats(samples.filter((_, i) => counts[i].completion));   // a call with a time and no count would only lower it
    return {
        calls: samples.length,
        contextTokens: counts.at(-1)?.prompt || null,
        ...sumsOf(counts, samples.length),
        tokensPerSec: rate.tokPerSec ? Math.round(rate.tokPerSec * 10) / 10 : null,
        rateBasis: rate.tokPerSec ? rate.genBasis : null,
        estimatedSystemTokens: overhead?.systemTokens ?? null,
        estimatedToolTokens: overhead?.toolTokens ?? null,
        ...(sub?.calls ? { subcalls: subcallsOf(sub) } : {}),
    };
}
