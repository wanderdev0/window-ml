// sw-ml-wire.ts — `ml` over the wire: the clients the worker vouches for, and the ML_CALL handler that answers them.

// docs/spec/ML_WIRE.md. Code that cannot hold `window.ml` (a Pyodide cell, later CPython at the process host) calls it
// as a message. The worker OPENS a client when it starts that code, binding a fresh handle to the sender kind that will
// carry its calls, the run it is for and its realm; a call is answered only when both the handle and the browser-set
// sender match. The run id in the message is checked against the handle's, never read as authority: a hostile page
// knows every run id. `ML_CALL` is not in HANDLE_MAP, so no page can start one, and a tab's sender never matches.
//
// The members are the worker survey's own (`workerReadonlyMl` through `mlFacade` with realm "worker"), cut to
// ML_READONLY_METHODS: what reads the page is absent there, so it is absent here, and a member added to the list later
// arrives here without a second list to update.

import type { AskSite, MlWireAnswer, MlWireRequest } from "../contract";
import { askSiteOf } from "../ask-site";
import { sentSiteOf } from "../ask-values";
import { noteStoppedAt } from "./sw-asks";
import { ML_READONLY_METHODS, mlFacade } from "../readonly-exec/policy";
import { workerReadonlyMl, derefWhole, FORMS_UNREADABLE, type RunDeref } from "./worker-readonly-ml";
import { sessionFakeForms } from "./sw-fake-key";
import { fakeValue, FakedKeysClash, type FakedForm } from "../secret-fake";
import { pipeStages } from "../pointers/token-pipe";
import { FILE_PREFIX } from "../pointers/token-prefixes";
import type { PipeLimits } from "../pointers/text-pipe";
import { TASK_TAIL_STEPS } from "../readonly-exec/limits";
import { derefByRun, isWorkerRun, runBuiltWithFunctionSurface, runControllers, sessionTokens, turnByRun } from "./sw-runs";
import { shPut, shRead, shRun, type ShAnswer, type ShCallContext } from "./sw-shell-call";
import { forCodeError } from "./sw-scrub";
import { tableMemberFor } from "./sw-ml-table";
import { fetchMemberFor } from "./sw-ml-fetch";
import { viewMemberFor } from "./sw-ml-view";
import { dynamicMemberFor, DYNAMIC_MEMBER } from "./sw-ml-dynamic";
import { getConfig } from "./sw-llm";
import { isOffscreenSender } from "./sw-offscreen";
import { WIRE_UNKNOWN_CLIENT, WIRE_VALUE_CAP, WireError, argsMeterOf, deliverIfOpen, endWireTask, fakeKeyOf, meterOf, serveWireCall, wireClient, wirePointer, wireTable, type CallTask, type WireClient, type WireFrom, type WireMember } from "./ml-wire-serve";
import { onTaskEnd, taskCallEnded, taskEndedRefusal } from "./sw-tasks";
import { TASKS_CALLS, tasksCall, type TasksCall } from "./sw-ml-tasks";
import { TaskCallError, type CodeCell } from "./task-waits";
import { VARS_CALLS } from "../ml/ml-vars";
import { varsAnswer, varsSet, type VarsCall } from "./sw-ml-vars";
import { varsStore } from "./sw-values";
import { clientTurnStopped } from "./sw-call-dispatch";

export { WIRE_VALUE_CAP };

/**
 * Whether the browser-set sender is the one the client was opened for. Every fact must match, and an absent one does not.
 * @param from the client's sender kind
 * @param sender the message's sender
 * @returns true when it is
 */
function senderIs(from: WireFrom, sender: chrome.runtime.MessageSender): boolean {
    return from.kind === "offscreen" && isOffscreenSender(sender);
}

/**
 * The members a client's realm has. `full` adds `sh.run`/`sh.read`/`sh.put` for a client a running step of its run opened; the
 * other gated members (a live fetch, `chat`, `click`) come with the consent path, each with its own gate.
 * @param client the client
 * @param forms its forms with their fakes, for the members that answer what the worker holds (null: they answer nothing)
 * @param functionSurface the `functionSurface` setting as this call read it, and as the client's run was assembled with it
 *   (`runBuiltWithFunctionSurface`): off either way, `dynamicTools` is not a member at all,
 *   so every answer (an Absent's list of members included) is as it was before the member existed
 * @param task the detached task this call is from, when the client is marked: each member's ask is that task's
 * @param row the row of a DataFrame the call carried, from the offscreen document
 * @returns its members, by name
 */
function membersFor(client: WireClient, forms: readonly FakedForm[] | null, functionSurface = false, task?: CallTask, row?: MlWireRequest["table"]): Record<string, WireMember> {
    const deref = client.run ? derefByRun.get(client.run) : undefined;
    // `ml.settings`: only for a client bound to a run the worker built. The run is the handle's, which the worker opened.
    const host = workerReadonlyMl(client.tabUrl(), deref, client.run ?? "", forms, !!client.run && isWorkerRun(client.run));
    const facade = mlFacade(host, undefined, undefined, undefined, "worker") ?? {};
    const out: Record<string, WireMember> = Object.create(null);
    for (const name of ML_READONLY_METHODS) {
        const fn = facade[name];
        if (typeof fn !== "function") continue;
        out[name] = { run: name === "dereference" && deref ? dereferenceOverWire(deref, client.run!, meterOf(client), forms) : fn as (...a: unknown[]) => unknown };
    }
    // ml.sh: an approved (full) client of a run, opened by one of its steps, and only while that run runs. Bound to the run
    // and step the HANDLE records, never to anything in the request; each call is judged or asked inside that step
    // (sw-shell-call.ts). A read-only client never has it.
    // ml.table: a run the worker built reads at call time; a page's cell reads what its page hoisted (sw-ml-table.ts).
    const table = tableMemberFor(client, task);
    if (table) out.table = table;
    // ml.fetch: a run the worker built; judged and performed here, its answer charged to the code's one budget (sw-ml-fetch.ts).
    const fetch = fetchMemberFor(client, meterOf(client).charge!, task);
    if (fetch) out.fetch = fetch;
    // ml.dynamicTools: with the function surface on, a full client of a run the worker built (sw-ml-dynamic.ts).
    const dynamic = functionSurface ? dynamicMemberFor(client, meterOf(client).charge!, task) : undefined;
    if (dynamic) out[DYNAMIC_MEMBER] = dynamic;
    // ml.view.compile: a cell whose step handed its client its views (sw-ml-view.ts), in either realm.
    const view = viewMemberFor(client, meterOf(client).steps!);
    if (view) out["view.compile"] = view;
    // ml.tasks: a run the worker built, for code whose opener settles what it read (`WireClient.cell`), or for the
    // read-only try of a cell, which only tails (`triedCell`).
    const cell = client.step && client.cell ? client.cell : triedCell(client);
    for (const name of cell && isWorkerRun(cell.runId) ? TASKS_CALLS : []) out[`tasks.${name}`] = { run: (...a: unknown[]) => tasksMember(client, cell!, name, a) };
    const vars = varsCallOf(client, forms);
    if (vars) for (const name of VARS_CALLS) out[`vars.${name}`] = { wireArgs: true, run: (...a: unknown[]) => (row && name === "set" ? varsSetTable(vars, a, row) : varsAnswer(vars, name, a)) };
    const sh = shContextFor(client, task);
    if (sh) {
        out["sh.run"] = { run: (...a: unknown[]) => shMember(shRun, sh, a), at: (site, ...a) => shMember(shRun, { ...sh, site: { ...site, call: "ml.sh.run" } }, a) };
        out["sh.read"] = { run: (...a: unknown[]) => shMember(shRead, sh, a), at: (site, ...a) => shMember(shRead, { ...sh, site: { ...site, call: "ml.sh.read" } }, a) };
        out["sh.put"] = { run: (...a: unknown[]) => shMember(shPut, sh, a), at: (site, ...a) => shMember(shPut, { ...sh, site: { ...site, call: "ml.sh.put" } }, a) };
    }
    return out;
}

/**
 * What an `ml.vars` call from this client acts on, or undefined when it has none: a run the worker built, and, for
 * read-only code, an opener that settles its buffer. The run is the handle's.
 * @param client the client
 * @param forms the forms with its fakes, read for this call
 */
function varsCallOf(client: WireClient, forms: readonly FakedForm[] | null): VarsCall | undefined {
    if (!client.run || !isWorkerRun(client.run) || (client.realm !== "full" && !client.vars)) return undefined;
    const store = varsStore();
    return store ? { store, run: client.run, forms, limits: meterOf(client), ...(client.lang === "js" ? {} : { table: wireTable }), ...(client.realm !== "full" ? { buffer: client.vars } : {}) } : undefined;
}

/**
 * `ml.vars.set` of a DataFrame, whose bytes the offscreen document has stored.
 * @param c the call
 * @param args the cell's arguments: the name alone, since a value beside the table would be two values
 * @param table the stored row, from the offscreen document's own field of the message
 */
async function varsSetTable(c: VarsCall, args: unknown[], table: NonNullable<MlWireRequest["table"]>): Promise<void> {
    if (args.length === 1 && typeof table.key === "string" && Number.isSafeInteger(table.bytes) && table.bytes >= 0)
        return varsSet(c, args[0], { kind: "table", key: table.key, bytes: table.bytes });
    throw new WireError("BadRequest", "ml.vars.set takes a name and a value. Nothing was set.");
}

/** Why read-only code may not make the call: the cell goes to the person whole. `tail` only reads. */
const TASKS_ASK: Partial<Record<TasksCall, string>> = { wait: "it waits for a task, which needs the person's approval", cancel: "it ends a task, which needs the person's approval" };

/**
 * The caller a read-only Python cell is while it is tried with no approval: its run's, and it claims nothing, since the
 * one call it can make is a tail. The try is not leased and has no step, so no wait of its could be settled and no ask
 * of its could be shown.
 * @param client the client
 * @returns the caller, or undefined for approved code, for JavaScript, and for a client no turn of a run opened
 */
function triedCell(client: WireClient): CodeCell | undefined {
    return client.realm === "readonly" && client.lang !== "js" && client.run && client.turn
        ? { runId: client.run, key: `tried-${client.run}`, signal: client.turn } : undefined;
}

/**
 * One `ml.tasks` call as a wire member: its answer, or a WireError with the call's own code.
 * @param client the caller's client
 * @param cell the caller as a waiter on its run's tasks: the client's own, or `triedCell`'s
 * @param call which one
 * @param args the copied arguments
 */
async function tasksMember(client: WireClient, cell: CodeCell, call: TasksCall, args: unknown[]): Promise<unknown> {
    const asks = client.realm === "full" ? undefined : TASKS_ASK[call];
    if (asks) throw new WireError("Asks", asks);
    // Read-only code's tails are bounded in number, as a survey's are (readonly-exec/policy.ts): each may ask the process host.
    if (client.realm !== "full") meterOf(client).steps!(TASK_TAIL_STEPS);
    hearTaskEnds();
    try {
        // Only a wait files anything under the step, and a client without one never gets that far.
        const r = await tasksCall({ cell, step: { ...(client.step?.local ?? { step: 0, seq: 0 }) }, tokens: sessionTokens(cell.runId) }, call, args);
        // Only a tail's text is charged: a wait's result is already claimed, so refusing it here would lose it to the code.
        if (call === "tail" && typeof r.text === "string") meterOf(client).charge!(r.text.length);
        return r;
    } catch (e) { throw e instanceof TaskCallError ? new WireError(e.code, e.message, e.task) : e; }
}

let hearingEnds = false;   // state: plumbing — whether this module listens for task ends yet (from the first `ml.tasks` call)

/** A cancelled task's code stops waiting at once. Listened for from the first call, never at load: sw-tasks may still be loading then. */
function hearTaskEnds(): void {
    if (hearingEnds) return;
    hearingEnds = true;
    onTaskEnd(endWireTask);
}

/**
 * The task a call from this client is from: the one the worker marked the client with at the detach, read when the
 * call arrives, with the worker's clock then. Nothing in the request is read.
 * @param client the client
 * @param now the worker's clock at the call's arrival
 * @returns the task, or undefined for a client no detach marked
 */
function taskOfCall(client: Pick<WireClient, "task">, now: number): CallTask | undefined {
    return client.task !== undefined ? { id: client.task, arrivedAt: now } : undefined;
}

/**
 * The context an `ml.sh` call from this client runs in, or undefined when the client may not have `ml.sh`.
 * @param client the client
 * @param task the detached task the call is from, when the client is marked ({@link taskOfCall})
 */
export function shContextFor(client: WireClient, task?: CallTask): ShCallContext | undefined {
    if (client.realm !== "full" || !client.run || !client.step) return undefined;
    const ctl = runControllers.get(client.run);
    if (!ctl) return undefined;
    const run = client.run;
    return { runId: run, seq: client.step.seq, local: { ...client.step.local }, signal: ctl.signal, tokens: sessionTokens(run), origin: () => turnByRun.get(run)?.()?.origin, ...(client.deadline ? { deadline: client.deadline } : {}), ...(task ? { task } : {}), lateTask: () => client.task };
}

/**
 * One `ml.sh` call as a wire member: its value, or a WireError with the call's own code.
 * @param fn `shRun`, `shRead` or `shPut`
 * @param ctx the call's context
 * @param args the copied arguments
 */
async function shMember(fn: (c: ShCallContext, a: readonly unknown[]) => Promise<ShAnswer>, ctx: ShCallContext, args: unknown[]): Promise<unknown> {
    const r = await fn(ctx, args);
    if ("error" in r) throw new WireError(r.code, r.error, "task" in r ? r.task : undefined);
    return r.ok;
}

/**
 * `dereference` for the wire, read from the run's resolver rather than through the page's DerefText: its `DerefRead` is
 * already plain data. Answers `{ text, meta?, warning? }`, or the pointer when that is larger than {@link WIRE_VALUE_CAP}.
 * A text whose whole body is stored is read whole (`derefWhole`), so a pipe runs at the store and only its result crosses.
 * @param deref the run's pointer resolver
 * @param run the client's run, which must hold a stored value to read it
 * @param limits the client's budget, which the pipe charges
 * @returns the member's function
 */
function dereferenceOverWire(deref: RunDeref, run: string, limits: PipeLimits, forms: readonly FakedForm[] | null): (...a: unknown[]) => unknown {
    return async (ref: unknown, opts?: unknown) => {
        const o = opts && typeof opts === "object" ? opts as { pipe?: unknown } : {};
        const pipe = o.pipe ?? null;
        if (pipe !== null && typeof pipe !== "string" && !(Array.isArray(pipe) && pipe.every((x) => typeof x === "string")))
            throw new WireError("BadRequest", "dereference's pipe is a string or an array of strings");
        const read = await derefWhole(run, deref, String(ref ?? ""), pipeStages(pipe as string | string[] | null), limits, forms);
        const value = { text: read.value, ...(read.meta ? { meta: read.meta } : {}), ...(read.warning ? { warning: read.warning } : {}) };
        const size = JSON.stringify(value).length;
        if (size <= WIRE_VALUE_CAP) return value;
        const id = read.meta?.id;
        if (!id) throw new WireError("TooLarge", `the value is ${size} characters, past the wire's ${WIRE_VALUE_CAP}; read part of it with a pipe`);
        return wirePointer({ token: `${read.meta?.file ? FILE_PREFIX : "@tool:"}${id}`, label: read.meta?.file?.name ?? read.meta?.label ?? read.meta?.tool ?? id, size });
    };
}

/** Scrub an error's text: every client is a cell of the run, whose output reaches the model (sw-scrub.ts). */
const scrub = async (text: string, code?: string): Promise<string> => (await forCodeError({ error: text }, code)).error;

/**
 * Deliver the final answer to a call that answered `ask` first, if its client is still open.
 * @param handle the client
 * @param answer the answer
 */
function deliverLater(handle: string, answer: MlWireAnswer): void {
    deliverIfOpen(handle, answer, (m) => { void chrome.runtime.sendMessage(m).catch(() => { /* the document went: nothing waits */ }); });
}

/** Record where a client's code is stopped, and move the arrow of every ask of that code still waiting. */
function moveStop(client: WireClient, at: AskSite | null): void {
    client.stopped = at;
    if (client.run && client.step) noteStoppedAt(client.run, client.step.seq, client.task, at);
}

/**
 * ML_STOPPED: where a cell is stopped while a call of it waits. Display only, and it answers nothing: a client that is not
 * open, a sender that is not its own, or another run changes nothing and says nothing. The run, the step and the task are
 * the worker's own record of the client.
 * @param message `client`, `run` and `at` (a span, or null)
 * @param sender the browser-set sender
 */
export function onMlStopped(message: { client?: unknown; run?: unknown; at?: unknown }, sender: chrome.runtime.MessageSender): void {
    const client = typeof message?.client === "string" ? wireClient(message.client) : undefined;
    if (!client || !senderIs(client.from, sender) || (message.run ?? null) !== client.run) return;
    moveStop(client, askSiteOf(message.at) ?? null);
}

/**
 * ML_CALL: answer one wire request, from a client the worker opened and a sender that matches it.
 * @param message the request
 * @param sender the browser-set sender
 * @param sendResponse where the first answer goes
 * @returns true: the answer is asynchronous
 */
export function onMlCall(message: Partial<MlWireRequest>, sender: chrome.runtime.MessageSender, sendResponse: (a: MlWireAnswer) => void): boolean {
    const seq = typeof message?.seq === "number" ? message.seq : 0;
    const handle = typeof message?.client === "string" ? message.client : "";
    const client = wireClient(handle);
    // When the call reached the worker, from which a detached task's ask counts its wait (ASYNC_CALLS.md).
    const task = client ? taskOfCall(client, Date.now()) : undefined;
    // An unknown handle and a wrong sender read the same, so neither tells a caller which handles exist.
    if (!client || !senderIs(client.from, sender)) {
        sendResponse({ seq, error: { code: "Refused", message: WIRE_UNKNOWN_CLIENT } });
        return true;
    }
    // A task that is not running, or whose end is decided, has every call refused, a policy's allow included (ASYNC_CALLS.md).
    // So has the code of a stopped turn that has not detached: it is being interrupted.
    if ((task && (!client.run || taskCallEnded(client.run, task.id))) || clientTurnStopped(client)) {
        sendResponse({ seq, error: { code: "Denied", message: taskEndedRefusal("this call") } });
        return true;
    }
    // The newest position goes with the client, before any ask this call raises reads it.
    const stop = sentSiteOf(message.site)?.at;
    if (stop !== undefined) moveStop(client, stop);
    // WHAT CODE IS SERVED IS FAKED (ruling 133): the members that answer what the worker holds, and every answer as it
    // leaves, with the fakes of the client's run's session, or of the client itself when it has no run (a cell a page
    // started), whose key no session hash can equal. Forms that cannot be read fail every answer.
    // The function surface as the settings say now AND as the run was assembled: turning it on never adds the member to a
    // run already built; turning it off ends it at once. A setting that cannot be read is off.
    Promise.all([sessionFakeForms(fakeKeyOf(client, handle)).catch(() => null), getConfig().then((c) => c.functionSurface === true && !!client.run && runBuiltWithFunctionSurface(client.run), () => false)])
        .then(([forms, fnSurface]) => serveWireCall(message, { run: client.run, members: membersFor(client, forms, fnSurface, task, message.table), argsMeter: argsMeterOf(client), later: (a) => deliverLater(handle, a), isOpen: () => wireClient(handle) !== undefined, scrub, fake: wireFake(forms), onCall: (n) => client.calls.set(n, (client.calls.get(n) ?? 0) + 1) }))
        .then(sendResponse, async (e) => sendResponse({ seq, error: { code: "Failed", message: await scrub(String((e as Error)?.message || e)) } }));
    return true;
}

/**
 * The wire's catch-all mask (ruling 133, "Where the mask sits", 5): every string of an answer in wire form, values and
 * keys, faked; or, with no forms, a refusal of every answer.
 * @param forms the client's forms with their fakes, or null when they could not be read
 * @returns the mask `serveWireCall` applies
 */
export function wireFake(forms: readonly FakedForm[] | null): (v: unknown) => unknown {
    return (v) => {
        if (!forms) throw new WireError("Failed", FORMS_UNREADABLE);
        try { return fakeValue(v, forms, true); }
        catch (e) { throw e instanceof FakedKeysClash ? new WireError("Failed", e.message) : e; }
    };
}
