// left-rows.ts — the offscreen document's book of Python cells whose work runs on after their return: what each printed, its cap, its cancel, and how it ended.

// docs/spec/ASYNC_CALLS.md "(b)", item 3. The Python worker says when a cell is over (cell-left.ts); everything that must hold
// when the worker cannot answer is here: the cap's clock, the cancel's steps up to ending the worker, and the end itself. A
// row is opened when its cell is posted, since what it left can print or end before its result is read.

import { KeptOutput } from "../agent/kept-output";
import { INT_AIM, INT_ENDED, INT_RUNNING, INT_SIGNAL, INT_SLOTS } from "./cell-left";
import { PY_INTERRUPT_KILL_MS, ringAppend } from "./py-lease";

/** How often a cancel looks again while another cell holds the thread, in ms. */
const LOOK_AGAIN_MS = 250;
/** How many looks in a row may find nobody's code running and the cell still not over, before its worker is ended. */
const IDLE_LOOKS_MAX = 20;

/** How what a cell left ended: by itself, by a cancel (this document's cap included), by the kill its own cancel needed, or with a worker that went for another reason. */
export type PyLeftHow = "done" | "cancelled" | "killed" | "lost";

/** The end of what a cell left, as the service worker reads it. */
export interface PyLeft {
    how: PyLeftHow;
    /** Python's own count of the cell's Tasks that wait for something only a later cell can give. It informs only. */
    waiting: number;
    /** The first error nobody awaited, or "". */
    error: string;
    /** What it printed after its return. */
    text: string;
    /** How many characters past the ceiling were not sent. */
    dropped: number;
}

/** What the service worker allows with a cell. */
export interface PyLeave {
    /** The longest the cell may live, in ms from its start. */
    capMs: number;
    /** When that service worker started: what an earlier one's cells left ends, for nobody can read or cancel it. */
    from: number;
}

/** What the document supplies. */
export interface LeftRowDeps {
    /** Send to a principal's worker. */
    post(principal: string, msg: unknown): void;
    /** A principal's interrupt channel. */
    flag(principal: string): Int32Array | undefined;
    /** End a principal's worker, which answers every row of it through {@link LeftRows.gone}. */
    kill(principal: string): void;
    /** Serve no more `ml` calls of this cell. */
    unbind(id: number, client: string): void;
    /** A row of this principal is over: its worker may be idle now. */
    idle(principal: string): void;
}

/** A cell's wire, as the document stamps it on the cell's calls. */
export interface LeftWire { client: string; run: string | null }

/** One cell that may leave, or left, work running. */
interface Row {
    id: number; principal: string; client: string; wire: LeftWire; leave: PyLeave; bornAt: number;
    ring: KeptOutput; text: string[];
    /** Its script returned and left work running. */
    returned?: true;
    asked?: Promise<void>; killed?: true; cap?: ReturnType<typeof setTimeout>; step?: ReturnType<typeof setTimeout>;
    end: Promise<PyLeft>; done: (left: PyLeft) => void; over?: true;
}

/** The document's rows. */
export class LeftRows {
    private readonly rows = new Map<number, Row>();        // state: plumbing — gone with this document, as the workers are
    private readonly unread = new Map<string, Row>();      // state: plumbing — by wire handle, until the service worker has read its end
    private newest = 0;

    constructor(private readonly deps: LeftRowDeps) {}

    /** A cell that may leave work running is about to be posted. What an older service worker's cells left ends first. */
    open(id: number, principal: string, wire: LeftWire, leave: PyLeave): void {
        if (leave.from > this.newest) {
            this.newest = leave.from;
            for (const [c, r] of [...this.unread]) if (r.leave.from < leave.from) this.unread.delete(c);
            for (const r of [...this.rows.values()]) if (r.returned && r.leave.from < leave.from) void this.stop(r);
        }
        let done!: (left: PyLeft) => void;
        const end = new Promise<PyLeft>((r) => { done = r; });
        this.rows.set(id, { id, principal, client: wire.client, wire, leave, bornAt: Date.now(), ring: new KeptOutput(ringAppend), text: [], end, done });
    }

    /** It was never posted. */
    unsent(id: number): void { this.rows.delete(id); }

    /** Its own code starts: the cap counts from here. */
    started(id: number, at: number): void {
        const r = this.rows.get(id);
        if (r) r.bornAt = at;
    }

    /**
     * Its script is over. Whether its work runs on, which is what the service worker is told.
     * @param id the cell
     * @param left whether the worker says it left work running
     * @param stopped whether the cell was being stopped: then what it left is stopped too
     */
    returned(id: number, left: boolean, stopped: boolean): boolean {
        const r = this.rows.get(id);
        if (!r) return false;
        if (!left) { this.rows.delete(id); return false; }
        r.returned = true;
        if (stopped) { if (r.over) this.close(r); else void this.stop(r); return false; }   // the service worker is told of nothing to hold
        this.unread.set(r.client, r);
        if (r.over) { this.close(r); return true; }   // it ended before its result was read
        r.cap = setTimeout(() => void this.stop(r), Math.max(0, r.leave.capMs - (Date.now() - r.bornAt)));
        if (r.leave.from < this.newest) void this.stop(r);
        return true;
    }

    /** The principal whose cell `id` is, while its row is open. */
    principalOf(id: unknown): string | undefined { return typeof id === "number" ? this.rows.get(id)?.principal : undefined; }

    /** The wire of a cell whose work runs on. */
    wireOf(id: number | undefined): LeftWire | undefined { const r = id === undefined ? undefined : this.rows.get(id); return r?.returned ? r.wire : undefined; }

    /** Whether a principal's worker holds work that runs on. */
    busy(principal: string): boolean { return [...this.rows.values()].some((r) => r.principal === principal && r.returned); }

    /** It printed after its return. */
    said(id: number, chunk: string, ts: unknown): void {
        const r = this.rows.get(id);
        if (!r || r.over) return;
        r.ring.push(chunk, ts);
        r.text.push(chunk);
    }

    /** The worker says it is over. */
    ended(id: number, end: { waiting?: unknown; error?: unknown; cancelled?: unknown; dropped?: unknown } | undefined): void {
        const r = this.rows.get(id);
        if (!r) return;
        // An interrupt may have ended its last Task before the worker read the cancel: what was asked for here is what happened.
        this.finish(r, r.asked || end?.cancelled === true ? "cancelled" : "done", Number(end?.waiting) || 0, typeof end?.error === "string" ? end.error : "", Number(end?.dropped) || 0);
    }

    /** A principal's worker is gone, and every row of it. */
    gone(principal: string): void {
        for (const r of [...this.rows.values()]) if (r.principal === principal) { if (r.returned) this.finish(r, r.killed ? "killed" : "lost", 0, "", 0); else this.rows.delete(r.id); }
    }

    /** The end of what a cell left, read once by its wire handle; null when there is none. */
    take(client: string): Promise<PyLeft> | null {
        const r = this.unread.get(client);
        this.unread.delete(client);
        return r?.end ?? null;
    }

    /** Cancel what a cell left. Resolves once none of it runs. */
    async cancel(client: string): Promise<void> {
        const r = this.byClient(client);
        if (r) await this.stop(r);
    }

    /** Cancel everything a principal's cells left: its run is being dropped. */
    cancelAll(principal: string): void { for (const r of [...this.rows.values()]) if (r.principal === principal && r.returned) void this.stop(r); }

    /** What a cell printed since its return, the last of it; null when it does not run. */
    output(client: string): ReturnType<KeptOutput["read"]> | null { return this.byClient(client)?.ring.read() ?? null; }

    private byClient(client: string): Row | undefined { return [...this.rows.values()].find((r) => r.returned && r.client === client); }

    /** Its calls are refused, the worker is asked to end it, and {@link look} sees that it did. */
    private stop(r: Row): Promise<void> {
        if (r.asked) return r.asked;
        r.asked = r.end.then(() => undefined);
        this.deps.unbind(r.id, r.client);
        this.deps.post(r.principal, { cancelLeft: r.id });
        r.step = setTimeout(() => this.look(r, false, 0), PY_INTERRUPT_KILL_MS);
        return r.asked;
    }

    /**
     * It should be over by now. When its own code holds the thread it is interrupted once, then its worker is ended; while
     * another cell holds the thread there is nothing to interrupt, and that cell has its own cap.
     */
    private look(r: Row, interrupted: boolean, idle: number): void {
        if (r.over) return;
        const flag = this.deps.flag(r.principal);
        const again = (ms: number, was: boolean, n: number): void => { r.step = setTimeout(() => this.look(r, was, n), ms); };
        const at = flag && flag.length >= INT_SLOTS ? Atomics.load(flag, INT_RUNNING) : r.id;
        if (at === r.id) {
            if (interrupted || !flag || flag.length < INT_SLOTS) { this.kill(r); return; }
            interrupt(flag, r.id);
            again(PY_INTERRUPT_KILL_MS, true, 0);
        } else if (at) again(LOOK_AGAIN_MS, interrupted, 0);
        else if (idle >= IDLE_LOOKS_MAX) this.kill(r);
        else again(LOOK_AGAIN_MS, interrupted, idle + 1);
    }

    private kill(r: Row): void { r.killed = true; this.deps.kill(r.principal); }

    private finish(r: Row, how: PyLeftHow, waiting: number, error: string, dropped: number): void {
        if (r.over) return;
        r.over = true;
        r.done({ how, waiting, error, text: r.text.join(""), dropped });
        if (r.returned) this.close(r);
    }

    /** Returned and over: nothing of it is held any more but its end. */
    private close(r: Row): void {
        clearTimeout(r.cap);
        clearTimeout(r.step);
        this.rows.delete(r.id);
        this.deps.unbind(r.id, r.client);
        this.deps.idle(r.principal);
    }
}

/**
 * Write an interrupt meant for one cell: Python raises it only in that cell's code.
 * @param flag the worker's channel
 * @param id the cell
 */
export function interrupt(flag: Int32Array, id: number): void {
    // The note of a cell that ended without taking its interrupt speaks for the stop before this one.
    if (flag.length > INT_ENDED) Atomics.store(flag, INT_ENDED, 0);
    if (flag.length > INT_AIM) Atomics.store(flag, INT_AIM, id);
    Atomics.store(flag, INT_SIGNAL, 2);   // SIGINT: read at the next bytecode
}
