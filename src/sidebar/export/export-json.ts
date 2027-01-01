/**
 * @file JSON export — the machine-readable run format.
 *
 * Unlike the markdown and PDF exports, this does NOT walk the session through a `Sink`.
 * The sink vocabulary is presentational, so a sink-shaped JSON would encode our layout
 * decisions rather than the run. This serializes the `Session` directly.
 *
 * The shape is specified in `../../export-schema.ts` (root, beside contract.ts); the reasoning is in
 * `docs/spec/PROGRAMMATIC_EXPORT.md`.
 */

import { pythonResumeText } from "../../python/ns-reset";
import type { Session, Turn, AgentStep } from "../store";
import { turnsRun } from "../store";
import { citedCalls, citedNames } from "../../pointers/answer-tokens";
import type { TokenUsage } from "../../contract/contract-chat";
import type {
    ExportDocument, ExportDeletedFile, ExportSession, ExportBuild, ExportPage, ExportResume, ExportNote, ExportStep, ExportMessage,
    ExportOutcome, ExportTotals, ExportModelUsage, ExportStatus, IsoTimestamp,
    ExportEvent, ExportEventCost,
} from "../../export-schema";
import { EXPORT_SCHEMA_VERSION, schemaUrl } from "../../export-schema";
import type { StepAsk } from "../../contract";
import type { DebugOfferedTool, DebugPageTools } from "../../contract/contract-debug";
import type { ExportedAsk } from "../../export-schema";

/** What an export writes for the facts of an ask still waiting for the person. */
export const ASK_FACTS_WAITING = { withheld: "the ask is waiting for the person; its facts are exported once it is answered" };

/**
 * A step's nested asks as both exports write them. A waiting ask is the one place the sidebar holds an ask's raw facts
 * (the card the person answers from, sw-asks.ts); every other ask carries the copy the worker scrubbed. So a waiting
 * one's facts are left out, and an export taken mid-ask holds no registered value.
 * @param asks the step's asks
 * @returns the asks, each waiting one without its facts
 */
export function exportedAsks(asks: readonly StepAsk[]): ExportedAsk[] {
    // `site` is for the step card alone (AskSite): in neither export, whatever the ask's state.
    return asks.map(({ site: _site, ...a }) => (a.state === "pending" ? { ...a, facts: { ...ASK_FACTS_WAITING } } : a));
}
import { eventsFrom } from "../resource/model-stats";
import type { ResourceEvent } from "../../resource/resource-timeline";
import { isTurn } from "../../session/deleted-slot";
import { pageWordsOf, WORKER_CARD_TOOLS } from "../transcript/call-statement";

/** Epoch ms → ISO 8601. Invalid/absent stamps are dropped rather than exported as an
 *  epoch-zero date, which would read as a real 1970 timestamp to a consumer. */
function iso(ts: number | undefined | null): IsoTimestamp | undefined {
    if (!ts || !Number.isFinite(ts)) return undefined;
    return new Date(ts).toISOString();
}

/** Drop keys whose value is undefined, so an absent field is absent rather than `null`
 *  or `undefined` (which `JSON.stringify` would omit anyway — this keeps the object
 *  itself honest for tests and for anything that inspects it before stringifying).
 *  Insertion order is preserved, which is what makes two exports of one session diff
 *  cleanly. */
function compact<T extends object>(obj: T): T {
    const out = {} as T;
    for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined) (out as Record<string, unknown>)[k] = v;
    }
    return out;
}

/**
 * A session's offered tools as both exports write them: each field named, so nothing else a stored session holds travels.
 * @param offered what the session holds
 * @returns the tools
 */
export function offeredToolsOf(offered: DebugPageTools): DebugOfferedTool[] {
    return offered.tools.map((t) => compact<DebugOfferedTool>({ name: t.name, description: t.description, summary: t.summary, parameters: t.parameters, capabilities: t.capabilities }));
}

/** A step that never completed (still pending, or waiting at an approval gate) is live
 *  UI state, not a record of what happened. */
function isRecorded(st: AgentStep): boolean {
    return !st.pending && !st.awaitingApproval;
}

/** Whether a step's `renderIn` holds a page's words in the fields stored before `page`, where nothing else says whose they are. */
function renderInFromPage(st: AgentStep): boolean {
    const d = st.renderIn, tool = st.tool || "";
    return tool !== "exec" && !WORKER_CARD_TOOLS.has(tool) && d?.type === "action" && !(d.page && typeof d.page === "object") && !!pageWordsOf(st);
}

function stepToJson(st: AgentStep): ExportStep {
    return compact<ExportStep>({
        step: st.step,
        localStep: st.localStep,
        seq: st.seq ?? st.step,
        turn: st.turn,
        at: iso(st.ts),
        durationMs: st.toolMs,
        thought: st.thought,
        reasoning: st.reasoning ?? undefined,

        tool: st.tool,
        arguments: st.arguments,
        argIssues: st.argIssues?.length ? st.argIssues : undefined,

        result: st.result,
        // Only when it differs: identical copies would double an export's size for no
        // information. The raw-view rule is satisfied either way — when this is absent,
        // `result` IS what the model saw.
        modelResult: st.modelResult && st.modelResult !== st.result ? st.modelResult : undefined,
        streamOutput: st.streamOutput,
        streamMarks: st.streamMarks,
        stoppedMidCall: st.stoppedMidCall,
        redactions: st.redactions?.length ? st.redactions : undefined,
        strippedInside: st.strippedInside && Object.keys(st.strippedInside).length ? st.strippedInside : undefined,
        edits: st.edits?.files.length ? st.edits : undefined,
        views: st.views?.length ? st.views : undefined,
        token: st.token,

        approval: st.approval,
        grants: st.grants?.length ? st.grants : undefined,
        askWhy: st.askWhy,
        usesNames: st.usesNames,
        reused: st.reused?.length ? st.reused : undefined,
        resumeResult: st.resumeResult ? true : undefined,
        neverStarted: st.neverStarted?.length ? st.neverStarted : undefined,
        asks: st.asks?.length ? exportedAsks(st.asks) : undefined,
        shCalls: st.shCalls?.length ? st.shCalls : undefined,
        shRefused: st.shRefused?.length ? st.shRefused : undefined,
        shRefusedMore: st.shRefusedMore || undefined,
        cell: st.cell,
        names: st.names,

        elements: st.elements,
        renderIn: st.renderIn,
        renderInFrom: renderInFromPage(st) ? "page" : undefined,
        renderOut: st.renderOut,
        feedback: st.feedback,
        imageRefused: st.imageRefused,

        usage: st.usage ?? undefined,
        subUsage: st.subUsage,
    });
}

/**
 * The panel's own timeline event, published.
 *
 * Two deliberate translations. Absolute stamps become ISO like everything else in the document, and the
 * DURATION rides along beside them — it is what a timeline is read for, and computing it from two ISO
 * strings is work every consumer would repeat. Phases become durations rather than absolute ends for the
 * same reason: they are contiguous from the event's start, so nothing is lost.
 *
 * The `ref.hash` is dropped: an export is one session, so every event in it belongs to that session and
 * repeating the hash on each one is noise. The step it points at survives, as `seq`.
 */
function eventToJson(e: ResourceEvent): ExportEvent {
    const end = e.until;
    let prev = e.t;
    // An OPEN event reports how long it has been going, not how long it took, and gets no `endedAt` at all —
    // it has not ended, and writing the snapshot moment there would hand a consumer a measurement.
    const elapsed = end != null ? Math.max(0, end - e.t) : undefined;
    return compact<ExportEvent>({
        kind: e.kind,
        label: e.label,
        at: iso(e.t) || new Date(0).toISOString(),
        endedAt: e.open ? undefined : iso(end),
        durationMs: e.open ? undefined : elapsed,
        open: e.open,
        elapsedMs: e.open ? elapsed : undefined,
        model: e.model,
        id: e.id,
        parent: e.parent,
        seq: e.ref?.seq,
        tool: e.tool,
        phases: e.phases?.map((ph) => {
            const ms = Math.max(0, ph.until - prev);
            prev = ph.until;
            return { kind: ph.kind, ms };
        }),
        cost: e.cost && compact<ExportEventCost>({
            inTokens: e.cost.inTokens,
            outTokens: e.cost.outTokens,
            // Omitted rather than null when nothing timed the call, per the format's own convention —
            // `"tokPerSec" in cost` then means the rate is real.
            tokPerSec: e.cost.tokPerSec ?? undefined,
            genBasis: e.cost.genBasis ?? undefined,
            evalMs: e.cost.evalMs,
            wallMs: e.cost.wallMs,
            promptEvalMs: e.cost.promptEvalMs,
        }),
    });
}

/**
 * The session's timeline, derived exactly as the resource panel's event lane derives it — same function,
 * so the export and the panel cannot disagree about when something ran.
 *
 * Both session kinds get one: a chat has no steps, but its turns still carry generation spans and the
 * model loads they waited through, which is most of what a timeline is for.
 */
function timeline(s: Session, inFlight?: boolean): ExportEvent[] | undefined {
    const events = eventsFrom([s as never], inFlight ? Date.now() : undefined).map(eventToJson);
    return events.length ? events : undefined;
}

/** A chat turn becomes two messages, so `messages` reads uniformly for both kinds. */
function turnToMessages(t: Turn): ExportMessage[] {
    const out: ExportMessage[] = [compact<ExportMessage>({
        role: "user",
        text: t.user,
        at: iso(t.ts) || new Date(0).toISOString(),
        images: t.images?.length ? t.images : undefined,
        display: t.display,
        omitted: t.omitted,
    })];

    // A turn with no reply yet (in flight, or it errored before answering) contributes
    // only the user half — an empty assistant message would read as "it said nothing".
    if (t.assistant !== undefined || t.error) {
        out.push(compact<ExportMessage>({
            role: "assistant",
            text: t.assistant ?? "",
            at: iso(t.ts) || new Date(0).toISOString(),
            model: t.model ?? undefined,
            extend: t.extend ?? undefined,
            reasoning: t.reasoning ?? undefined,
            sources: t.sources?.length ? t.sources : undefined,
            usage: t.usage ?? undefined,
            error: t.error,
            status: t.status as ExportStatus,
        }));
    }
    return out;
}

/** An answer's `cites`: the call each tool name in it means, by the rule the panel draws it with. Undefined when it cites no name. */
function citesOf(text: string, s: Session, atStep?: number): ExportMessage["cites"] {
    const cites = citedNames(text || "", citedCalls<AgentStep>(s.steps || [], atStep));
    return cites.length ? cites : undefined;
}

/**
 * An agent session's conversation: the initial task, follow-up `say`s, and each turn's
 * answer, in the order they happened.
 *
 * Ordering mirrors the markdown walker: by step position, then timestamp. At the same
 * step (a turn that ran no tools keeps the prior count) time is authoritative, and only
 * an exact tie falls back to answer-before-say.
 */
function agentMessages(s: Session): ExportMessage[] {
    const says = (s.says || []).map(x => ({
        pos: x.atStep || 0, ts: x.ts, isSay: true,
        msg: compact<ExportMessage>({
            role: "user" as const, text: x.text, at: iso(x.ts) || new Date(0).toISOString(),
            atStep: x.atStep, images: x.images?.length ? x.images : undefined, display: x.display, task: x.task, imageRefused: x.imageRefused, notice: x.notice,
        }),
    }));
    const answers = (s.answers || []).map(a => ({
        pos: a.atStep || 0, ts: a.ts, isSay: false,
        msg: compact<ExportMessage>({
            role: "assistant" as const, text: a.text, at: iso(a.ts) || new Date(0).toISOString(),
            atStep: a.atStep, cites: citesOf(a.text, s, a.atStep), status: a.status as ExportStatus, error: a.error,
        }),
    }));

    const inter = [...says, ...answers].sort((a, b) =>
        (a.pos - b.pos) || (a.ts - b.ts) || ((a.isSay ? 1 : 0) - (b.isSay ? 1 : 0)));

    // An older session (or one still in flight) recorded no per-turn answers; the task
    // and final summary are then the whole conversation.
    if (!says.length && s.task) {
        inter.unshift({
            pos: 0, ts: s.createdTs, isSay: true,
            msg: compact<ExportMessage>({
                role: "user", text: s.task, at: iso(s.createdTs) || new Date(0).toISOString(),
                atStep: 0, images: s.taskImages?.length ? s.taskImages : undefined, display: s.taskDisplay,
            }),
        });
    }
    const msgs = inter.map(x => x.msg);
    if (!answers.length && (s.summary || s.answer)) {
        msgs.push(compact<ExportMessage>({
            role: "assistant", text: s.answer || s.summary || "", cites: citesOf(s.answer || s.summary || "", s),
            at: iso(s.lastTs) || new Date(0).toISOString(),
            status: s.status as ExportStatus, error: s.error,
        }));
    }
    return msgs;
}

/** A count read from stored data: a finite number >= 0, capped at MAX_SAFE_INTEGER, and 0 for anything else (never a string
 *  concatenated in). */
const count = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.min(x, Number.MAX_SAFE_INTEGER) : 0);

type SubTally = NonNullable<ExportStep["subUsage"]>;

/** Whether `b` is the tally `a` gone on, and not one that started again: no count fell, and both list the same first call. */
function goesOn(a: SubTally, b: SubTally): boolean {
    if (count(b.prompt) < count(a.prompt) || count(b.completion) < count(a.completion) || count(b.calls) < count(a.calls)) return false;
    const first = (u: SubTally): unknown => (Array.isArray(u.calls_) ? u.calls_[0]?.ts : undefined);
    const x = first(a), y = first(b);
    return x == null || y == null || x === y;
}

/**
 * The delegated spend a session's steps record, as the tallies to add up. Each step carries the run's tally SO FAR, so
 * the latest one is the total and adding the steps counts a call once for every step after it. The tally goes on across
 * turns, resumes and worker restarts; where it did start again (the stored run had none), the last tally of each stretch
 * is one entry. Latest is by time: of two calls that overlapped, the row with the lower number can be the later record.
 */
function subTallies(steps: ExportStep[]): SubTally[] {
    const at = (st: ExportStep): number => { const t = Date.parse(st.at ?? ""); return Number.isFinite(t) ? t : 0; };
    const out: SubTally[] = [];
    const had = steps.filter((st) => st.subUsage && (count(st.subUsage.calls) || count(st.subUsage.prompt) || count(st.subUsage.completion)));
    for (const { subUsage } of had.sort((a, b) => at(a) - at(b) || count(a.subUsage!.calls) - count(b.subUsage!.calls))) {
        if (out.length && goesOn(out[out.length - 1], subUsage!)) out[out.length - 1] = subUsage!;
        else out.push(subUsage!);
    }
    return out;
}

/** Sum a run's own model calls and its delegated sub-calls, keeping a per-model breakdown of both so a sweep can
 *  attribute cost when a run used several (a driver plus a utility reader). */
function totals(s: Session, steps: ExportStep[], msgs: ExportMessage[]): ExportTotals {
    const byModel = new Map<string, ExportModelUsage>();
    let tokensIn = 0, tokensOut = 0, subcallTokens = 0;

    // Every figure here is read from stored data (a restore, the archive), so it is read defensively (`count`), and every
    // sum is clamped at MAX_SAFE_INTEGER too (`plus`), so no total is Infinity (which serialises as null) or an inexact integer. A model that is
    // not a non-empty string is "(unknown)" (the sort's localeCompare needs strings), and a row whose calls and tokens
    // would all be zero is not made.
    const plus = (a: number, b: number): number => Math.min(a + b, Number.MAX_SAFE_INTEGER);
    const tally = (model: unknown, calls: number, inTok: number, outTok: number) => {
        const key = typeof model === "string" && model ? model : "(unknown)";
        const e = byModel.get(key);
        if (!e && !calls && !inTok && !outTok) return;
        const row = e || { model: key, calls: 0, tokensIn: 0, tokensOut: 0 };
        row.calls = plus(row.calls, calls);
        row.tokensIn = plus(row.tokensIn, inTok);
        row.tokensOut = plus(row.tokensOut, outTok);
        byModel.set(key, row);
    };
    const add = (model: unknown, u: TokenUsage | undefined) => {
        if (!u) return;
        const p = count(u.promptTokens), c = count(u.completionTokens);
        tokensIn = plus(tokensIn, p);
        tokensOut = plus(tokensOut, c);
        tally(model, 1, p, c);
    };
    // A tally's sub-calls by the model each went to; what its byModel does not name (a record from before it
    // existed) goes to "(unknown)", so the rows still sum to tokensIn + tokensOut + subcallTokens. A byModel that is
    // not an array is absent, an entry that is not an object with a string model is skipped, and entries that name
    // more than the aggregate are not believed: the whole sub-call goes to "(unknown)".
    const addSub = (sub: NonNullable<ExportStep["subUsage"]>) => {
        const p = count(sub.prompt), c = count(sub.completion), n = count(sub.calls);
        subcallTokens = plus(subcallTokens, plus(p, c));
        const named = (Array.isArray(sub.byModel) ? (sub.byModel as unknown[]) : [])
            .filter((m): m is { model: string; prompt?: unknown; completion?: unknown; calls?: unknown } =>
                !!m && typeof m === "object" && typeof (m as { model?: unknown }).model === "string")
            .map((m) => ({ model: m.model, p: count(m.prompt), c: count(m.completion), n: count(m.calls) }));
        // Plain `+`, not `plus`: the comparison with the aggregate must see the true sum, which past 2^53 is a float
        // that still compares greater, never one clamped back to the aggregate and believed.
        const sumP = named.reduce((t, m) => t + m.p, 0), sumC = named.reduce((t, m) => t + m.c, 0), sumN = named.reduce((t, m) => t + m.n, 0);
        if (sumP > p || sumC > c || sumN > n) { tally(undefined, n, p, c); return; }
        for (const m of named) tally(m.model, m.n, m.p, m.c);
        if (p - sumP > 0 || c - sumC > 0) tally(undefined, n - sumN, p - sumP, c - sumC);
    };

    for (const st of steps) add(s.model ?? undefined, st.usage);
    for (const sub of subTallies(steps)) addSub(sub);
    // A chat session has no steps; its usage rides the assistant messages.
    if (!steps.length) for (const m of msgs) if (m.role === "assistant") add(m.model, m.usage);

    return {
        steps: steps.length,
        tokensIn,
        tokensOut,
        subcallTokens,
        wallMs: Math.max(0, (s.lastTs || 0) - (s.createdTs || 0)),
        byModel: [...byModel.values()].sort((a, b) => a.model.localeCompare(b.model)),
    };
}

function outcome(s: Session, isAgent: boolean): ExportOutcome {
    return compact<ExportOutcome>({
        status: s.status as ExportStatus,
        hitCap: !!s.hitCap,
        cancelled: !!s.cancelled,
        resumed: !!s.resumed,
        error: s.error ?? null,
        turnsRun: isAgent ? turnsRun(s.steps) : undefined,
        maxSteps: isAgent ? s.maxSteps : undefined,
    });
}

/**
 * What the exporter knows about itself. Passed in rather than read here, because this module runs in the
 * sidebar (where `chrome.runtime` has the manifest) and in Node (where the harness has the build stamp).
 */
export interface ExportProvenance {
    /** Extension version, from the manifest. */
    version?: string;
    /** The extension's own `BUILD_INFO`. Its `dirtyDiff` is dropped unless `includeDirtyDiff`.
     *  Readonly-tolerant: BUILD_INFO is declared `as const`, so its arrays arrive readonly. */
    build?: { readonly [K in keyof ExportBuild]?: K extends "dirtyFiles" ? readonly string[] : ExportBuild[K] };
    /**
     * Include the uncommitted diff in {@link ExportBuild.dirtyDiff}. Off by default: it is often larger
     * than the run it describes, and it puts unpublished source into a file people share. Turn it on for
     * a local artifact where reproducing the exact build is the point (a benchmark cell, a kept report).
     */
    includeDirtyDiff?: boolean;
    /**
     * Include work that had not FINISHED when the document was written, as open events (see
     * `ExportEvent.open`). Off by default: a downloaded run is a record of what happened, and a span reaching
     * "now" is not part of that. Turn it on where the document IS a live snapshot — a workbench or dashboard
     * rendering the timeline of a session while it runs, which otherwise sees nothing at all during the
     * longest span there is and then a finished block appearing back-dated.
     */
    includeInFlight?: boolean;
}

/** Normalise a `BUILD_INFO` into the published shape, dropping the diff unless it was asked for. */
function buildOf(p?: ExportProvenance): ExportBuild | undefined {
    const b = p?.build;
    if (!b) return undefined;
    return compact<ExportBuild>({
        commit: b.commit || undefined,
        shortCommit: b.shortCommit || undefined,
        dirty: typeof b.dirty === "boolean" ? b.dirty : undefined,
        dirtyFiles: b.dirtyFiles?.length ? [...b.dirtyFiles] : undefined,
        dirtyDiff: p?.includeDirtyDiff && b.dirtyDiff ? b.dirtyDiff : undefined,
        commitDate: b.commitDate || undefined,
        repoUrl: b.repoUrl || undefined,
        commitUrl: b.commitUrl || undefined,
        buildTime: b.buildTime || undefined,
    });
}

/** The page a run started on, when the run recorded one. */
function pageOf(s: Session): ExportPage | undefined {
    const url = s.pageUrl;
    if (!url && !s.pageTitle) return undefined;
    let origin: string | undefined;
    try { origin = url ? new URL(url).origin : undefined; } catch { origin = undefined; }
    return compact<ExportPage>({ url: url || undefined, origin, title: s.pageTitle || undefined });
}

/** The deleted files' records an export writes: each rebuilt from the published fields, and one that does not fit
 *  {@link ExportDeletedFile} left out whole, never repaired. Undefined when none is left. */
function exportedDeletedFiles(deleted: readonly unknown[] | undefined): ExportDeletedFile[] | undefined {
    const out = (deleted ?? []).flatMap((x): ExportDeletedFile[] => {
        const d = x as Partial<ExportDeletedFile> | null | undefined;
        if (!d || typeof d.id !== "string" || !d.id || typeof d.name !== "string" || d.by !== "person") return [];
        if (!Number.isSafeInteger(d.size) || d.size! < 0 || !isTurn(d.turn) || !Number.isFinite(d.at) || Math.abs(d.at!) > 8.64e15) return [];
        return [{ id: d.id, name: d.name, size: d.size!, turn: d.turn, at: d.at!, by: "person" }];
    });
    return out.length ? out : undefined;
}

/** A session as the PUBLISHED machine-readable document — the one to DIFF two runs with, and the one a
 *  Python or Go consumer generates models from (docs/spec/export.schema.json is normative). Carries
 *  `session.events`: the resource panel's whole timeline, derived by the same `eventsFrom` the panel
 *  uses, so a consumer never redoes arithmetic that is wrong in the same three places every time.
 *
 *  `prov` is build provenance, and a bare STRING is read as the version — the short form most callers pass.
 *  `deleted` is the session's deleted attached files, where the caller knows them. */
export function sessionToJson(s: Session, prov?: ExportProvenance | string, deleted?: readonly ExportDeletedFile[]): ExportDocument {
    const p: ExportProvenance = typeof prov === "string" ? { version: prov } : (prov || {});
    const isAgent = s.kind === "agent";

    // Array.prototype.sort is stable, which matters: `seq` ties (a turn's thought and its
    // tool call share one), and the input order within a tie is the real order.
    const steps = (s.steps || []).filter(isRecorded).map(stepToJson)
        .sort((a, b) => a.seq - b.seq);
    const messages = isAgent
        ? agentMessages(s)
        : (s.turns || []).flatMap(turnToMessages);

    const session: ExportSession = compact<ExportSession>({
        hash: s.hash,
        kind: isAgent ? "agent" : "chat",
        title: s.title,
        createdAt: iso(s.createdTs) || new Date(0).toISOString(),
        lastAt: iso(s.lastTs) || new Date(0).toISOString(),
        model: s.model ?? undefined,
        config: isAgent ? s.agentConfig : s.config,
        pageTools: s.pageTools ? { origin: s.pageTools.origin, tools: offeredToolsOf(s.pageTools) } : undefined,
        task: s.task,
        taskDisplay: s.taskDisplay,
        page: isAgent ? pageOf(s) : undefined,
        taskImages: s.taskImages?.length ? s.taskImages : undefined,
        outcome: outcome(s, isAgent),
        totals: totals(s, steps, messages),
        messages,
        // A chat's steps are its turns' tool calls (`read_pages`, each with its `turn`); a chat that made none has no key.
        steps: isAgent || steps.length ? steps : undefined,
        events: timeline(s, p.includeInFlight),
        // A resume is not a step and not a message: it is a fact about the session, and a differ that does not
        // know the session moved page reads the divergence that follows as the model behaving differently.
        resumes: s.resumes?.length
            ? s.resumes.map((r) => compact<ExportResume>({
                url: r.url || undefined, fromUrl: r.fromUrl || undefined,
                at: iso(r.ts) || new Date(0).toISOString(), afterMs: r.afterMs, dropped: [...r.dropped],
                kept: r.kept?.length ? [...r.kept] : undefined,
                python: r.python ? pythonResumeText(r.python) : undefined,
            }))
            : undefined,
        notes: s.notes?.length
            ? s.notes.map((n) => compact<ExportNote>({ text: n.text, at: iso(n.ts) || new Date(0).toISOString(), atStep: isAgent ? n.atStep : undefined }))
            : undefined,
        // A detached task's asks: on the session, as held (one per id, the latest), the mark at the detach step left to the reader.
        taskAsks: s.taskAsks?.length ? exportedAsks(s.taskAsks) : undefined,
        deletedFiles: exportedDeletedFiles(deleted),
    });

    const build = buildOf(p);
    return {
        // First, by convention: an editor looks at the head of the file for it.
        ...(schemaUrl(build) ? { $schema: schemaUrl(build) } : {}),
        schema: EXPORT_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        generator: compact({ name: "window.ml", version: p.version, build }),
        session,
    };
}

/** The document as a `.json` file body: 2-space indent, so a human can read a diff. */
export function serializeSessionJson(s: Session, prov?: ExportProvenance | string, deleted?: readonly ExportDeletedFile[]): string {
    return JSON.stringify(sessionToJson(s, prov, deleted), null, 2) + "\n";
}
