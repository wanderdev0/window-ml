// cell-vars.ts — a cell's `ml.vars` as the offscreen document relays it: a table's bytes in and out of the store, and what is said
// when the service worker restarts under the cell (docs/spec/ONE_EXECUTOR.md, section 4).

// The worker keeps the names and, for a read-only cell, the changes until the cell ends. This document has what the worker
// cannot: a DataFrame's Arrow bytes, too large for a message, and a life longer than the worker's. The run a table is stored
// for is the one this document is executing the cell for; nothing the cell sends names a run or a row.

import type { MlWireAnswer } from "../contract";
import { VARS_RUN_BYTES, type VarsStore } from "../pointers/vars-store";
import type { FakedForm } from "../secret-fake";
import { WIRE_UNKNOWN_CLIENT } from "../sw/ml-wire-serve";
import { changesSaid } from "../pointers/vars-said";
import { fakeStoredTable, TableNotFaked } from "./table-fake";

type Fail = { seq: number; error: { code: "Failed" | "TooLarge" | "Absent"; message: string } };

/** What a cell's relay needs of the offscreen document. `forms` answers null when they cannot be read. */
export interface CellVarsDeps {
    store: () => VarsStore;
    forms: () => Promise<readonly FakedForm[] | null>;
}

/** One cell's `ml.vars` calls, as this document saw them. */
export class CellVars {
    /** What the cell changed and the worker holds back until it ends: for the sentence when the worker is gone. */
    private readonly changes = new Map<string, { op: "set"; key?: string } | { op: "delete" }>();
    private last: Promise<unknown> = Promise.resolve();

    /**
     * @param deps the store and the forms
     * @param run the run this document is executing the cell for
     * @param commit the id the worker commits the cell's changes under: its wire client's handle
     * @param waits whether the cell's changes wait for its end (a cell inside the dialect)
     */
    constructor(private readonly deps: CellVarsDeps, private readonly run: string, private readonly commit: string, private readonly waits: boolean) {}

    /**
     * Relay a `set` of a table: store its bytes, name the row to the worker, and delete it again when the call is refused.
     * One at a time, so a cell that starts many at once has one row stored that the worker has not counted.
     * @param seq the call's seq
     * @param bytes the Arrow bytes
     * @param send the call, with the stored row's key
     * @returns the worker's answer
     */
    setTable(seq: number, bytes: ArrayBuffer, send: (table: { key: string; bytes: number }) => Promise<MlWireAnswer | undefined>): Promise<MlWireAnswer | undefined> {
        const one = async (): Promise<MlWireAnswer | undefined> => {
            // The cell's own check comes first, with the sentence; this one is for bytes that did not come from it.
            if (bytes.byteLength > VARS_RUN_BYTES) return { seq, error: { code: "TooLarge", message: "ml.vars.set: the table is past the size one session's ml.vars may hold. Nothing was set." } } satisfies Fail;
            let key: string;
            try { key = await this.deps.store().stage(this.run, new Blob([bytes]), "table"); }
            catch { return { seq, error: { code: "Failed", message: "ml.vars.set: the table could not be stored. Nothing was set." } } satisfies Fail; }
            let answer: MlWireAnswer | undefined;
            try { answer = await send({ key, bytes: bytes.byteLength }); return answer; }
            // A row a name holds is left alone, so an answer that was lost after the set landed deletes nothing.
            finally { if (!answer || !("value" in answer)) await this.deps.store().drop(this.run, [key]).catch(() => {}); }
        };
        const p = this.last.then(one);
        this.last = p.catch(() => {});
        return p;
    }

    /**
     * Note what a call changed, once it is answered.
     * @param call the member
     * @param name its first argument
     * @param answer its answer
     */
    heard(call: string, name: unknown, answer: MlWireAnswer | undefined): void {
        if (!this.waits || typeof name !== "string" || !answer || !("value" in answer)) return;
        if (call === "vars.set") this.changes.set(name, { op: "set" });
        if (call === "vars.delete") this.changes.set(name, { op: "delete" });
    }

    /**
     * What was lost with a worker that restarted, for the cell or its result; asked once, then forgotten.
     * @returns the sentence, or "" when the cell had changed nothing or its changes were kept before the worker went
     */
    async lost(): Promise<string> {
        if (!this.changes.size) return "";
        const buffer = { changes: new Map(this.changes) };
        this.changes.clear();
        if (await this.deps.store().applied(this.run, this.commit).catch(() => false)) return "";
        return `The extension's worker restarted while this cell ran, so these changes to ml.vars were not kept: ${changesSaid(buffer, await this.deps.forms())}. Run them again.`;
    }

    /** Whether an answer says the worker no longer knows this cell: it restarted since the cell began. */
    static forgotten(answer: MlWireAnswer | undefined): boolean {
        return !!answer && "error" in answer && answer.error.code === "Refused" && answer.error.message === WIRE_UNKNOWN_CLIENT;
    }

    /**
     * A stored table's answer made ready for the cell: its bytes, faked, and no key.
     * @param answer the worker's `table` answer
     * @returns the answer to post and the bytes to transfer beside it
     */
    async getTable(answer: { seq: number; table: { key: string; name: string } }): Promise<{ answer: unknown; buffer?: ArrayBuffer }> {
        const { seq, table: { key, name } } = answer;
        const fail = (message: string) => ({ answer: { seq, error: { code: "Failed", message } } satisfies Fail });
        const forms = await this.deps.forms();
        if (!forms) return fail("ml.vars.get: the registered secrets could not be read, so this read is withheld.");
        let buffer: ArrayBuffer;
        try { buffer = await (await this.deps.store().read({ key })).arrayBuffer(); }
        catch { return fail(`${name} was set in this session, but its value is no longer stored. Set it again.`); }
        try { return { answer: { seq, table: { name } }, buffer: (await fakeStoredTable("arrow-stream", buffer, forms)).buffer }; }
        catch (e) { return fail(e instanceof TableNotFaked ? `${name}: ${e.message}` : `${name} cannot be read: what was stored under it is not a valid Arrow table. Set it again.`); }
    }
}
