// redteam-files-edit-after.test.mjs — rows 24–29 of the `files-edit` grant red team: what a granted delete leaves. The
// same journal, record and readers as the person's delete, `by` naming the run; an entry still open at a restart is
// finished once and never judged anew; the slot, the model's answer and the run log say what happened, and a refusal
// mid-cell names no hidden file and counts only this call's deletes.
import test from "node:test";
import assert from "node:assert/strict";
import * as h from "./redteam-files-edit-harness.mjs";
import { deletedLine, slotDeleted } from "../src/session/deleted-slot.ts";
import { deletedSaid } from "../src/pointers/file-pointer.ts";

const T = { concurrency: false };
const OFFSCREEN = { url: "chrome-extension://x/offscreen.html" };

async function setup(name = "notes.txt") {
    const hash = h.H();
    const f = await h.attach(hash, 1, name);
    await h.hold(hash, [f]);
    return { hash, f, path: h.att(hash, f) };
}
const entryOf = (hash, f, by = "person", at = 1_700_000_000_000) => ({ session: hash, record: h.recOf(f, at, by), keys: [f.data, f.doc] });

// --- 24. Same journal, record and readers as the person's delete ---------------------------------

test("RED TEAM (files-edit R24): a granted delete writes the person's journal record with `by` the run, and no read by path or value returns a byte", T, async () => {
    const { hash, f, path } = await setup();
    h.grant(hash, "allow", "(c) => true", "all");
    assert.deepEqual(await h.del(hash, path), h.OK1);
    const entries = (h.local.ml_file_deletes ?? []).filter((e) => e.session === hash);
    assert.equal(entries.length, 1);
    const { record, keys } = entries[0];
    assert.equal(record.id, f.id);
    assert.equal(record.name, f.name);
    assert.equal(record.size, f.bytes);
    assert.equal(record.turn, f.turn);
    assert.equal(typeof record.at, "number");
    assert.equal(record.by, hash, "`by` names the run, not the person");
    assert.notEqual(record.by, "person");
    assert.deepEqual([...keys].sort(), [f.data, f.doc].sort(), "the entry names the value rows it releases");

    assert.deepEqual(await h.has(f), [false, false]);
    assert.ok(!(await h.listed(hash)).includes(f.id));
    await assert.rejects(() => h.values.get(f.data), "the value row is gone");
    const over = h.readerOver({ hash });
    const stat = await h.tryOp(over.ch, "stat", path);
    assert.equal(stat.ok, false);
    assert.equal(stat.code, "ENOENT", "a read by path finds nothing");
});

// --- 25. Worker stopped between the journal entry and the removal --------------------------------

test("RED TEAM (files-edit R25): an open journal entry is finished once at the next worker start, without any grant and without a new judgement", T, async () => {
    const { hash, f, path } = await setup();
    const before = await h.logOf(hash);
    assert.equal(typeof h.manage.finishOpenFileDeletes, "function");
    await h.journal.openFileDelete(entryOf(hash, f), () => {});
    assert.ok(h.openFor(hash).includes(f.id));
    assert.deepEqual(await h.has(f), [true, true], "the journal write alone leaves the bytes for the finisher to release");
    await h.manage.finishOpenFileDeletes();
    assert.deepEqual(await h.has(f), [false, false], "the bytes are released");
    assert.ok(!(await h.listed(hash)).includes(f.id), "the file is out of the list");
    assert.deepEqual(h.openFor(hash), [], "the entry is closed");
    const log = JSON.stringify(await h.runLog.forRun(hash));
    assert.ok(!log.includes("No grant allows delete"), "finishing is not a new judgement");
    assert.equal(await h.logOf(hash), before, "the run log is unchanged by the finisher");
    // A second start changes nothing more and is not a new judgement either.
    await h.manage.finishOpenFileDeletes();
    assert.deepEqual(await h.has(f), [false, false]);
    assert.deepEqual(h.openFor(hash), []);
    assert.ok(path);
});

// --- 26. A cited file: its citation says deleted, by the run ---------------------------------------

test("RED TEAM (files-edit R26): a cited file's slot says deleted and by the run, and the model's answer names the run, not the person", T, async () => {
    const { hash, f, path } = await setup();
    h.grant(hash, "allow", "(c) => true", "all");
    assert.deepEqual(await h.del(hash, path), h.OK1);
    const rec = h.local.ml_file_deletes.filter((e) => e.session === hash).at(-1).record;
    assert.equal(rec.by, hash);

    // The transcript slot: an id match, and the legacy turn/name/size match.
    assert.deepEqual(slotDeleted({ id: f.id, name: f.name, bytes: f.bytes }, 1, [], [rec]), rec);
    assert.deepEqual(slotDeleted({ name: f.name, bytes: f.bytes }, 1, [], [rec]), rec);
    // Seam S6: deletedLine(d, runName?) says `by <runName>.` for a run's record and `by you.` for the person's.
    assert.equal(typeof deletedLine, "function");
    const line = deletedLine(rec, "fixer");
    assert.match(line, /^Deleted .+ by fixer\.$/, line);
    assert.ok(!line.includes("by you"), "a run's delete never reads as the person's");
    assert.match(deletedLine({ ...rec, by: "person" }), / by you\.$/);

    // Seam S6: deletedSaid(d, shown, { thisRun } | { runName }) says who deleted it.
    const saidThis = deletedSaid(rec, f.name, { thisRun: true });
    assert.match(saidThis, / was deleted at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC by this run; its contents are gone\.$/, saidThis);
    const saidRun = deletedSaid(rec, f.name, { runName: "fixer" });
    assert.match(saidRun, / by the run fixer; its contents are gone\.$/, saidRun);
    assert.ok(!saidRun.includes("by the person"), "a run's delete never reads as the person's");
    assert.match(deletedSaid({ ...rec, by: "person" }, f.name, {}), / by the person; its contents are gone\.$/);
});

// --- 27. The run log carries the rule, the instant and both judgements ----------------------------

test("RED TEAM (files-edit R27): the run log carries the grant's rule, the instant it was read and both judgements, and no hidden file's name", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "visible.txt");
    const hidden = await h.attach(hash, 2, "secret-plan.txt");
    await h.hold(hash, [f, hidden]);
    h.P.addRunPolicy(hash, { consumer: "files", effect: "hide", source: h.ABS(hash, hidden), label: "hide", origin: "person" });
    const rule = "(c) => c.op === \"delete\" && c.name !== 'never'";
    const source = "(c) => c.op === \"delete\"";
    const label = "delete anything attached now";
    const g = h.grant(hash, "allow", source, label);
    assert.deepEqual(await h.del(hash, h.att(hash, f)), h.OK1);

    const entries = await h.runLog.forRun(hash);
    const text = JSON.stringify(entries);
    assert.ok(text.includes("files-edit"), "the log names the consumer");
    assert.ok(text.includes(label) || text.includes(source), "the log carries the rule");
    const judged = entries.filter((e) => JSON.stringify(e).includes(label) || JSON.stringify(e).includes(source));
    assert.ok(judged.length >= 2, `both judgements are recorded (got ${judged.length})`);
    assert.ok(!text.includes(hidden.name), "no hidden file's name in the run log");
    assert.ok(!text.includes("secret-plan"), "no hidden name in the run log");
    // The instant read: each judgement carries an ISO instant.
    const stamps = judged.map((e) => JSON.stringify(e).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/g) ?? []).flat();
    assert.ok(stamps.length >= 2, "the instants read are in the judgements");
    assert.ok(g.id);
    assert.ok(rule);
});

// --- 28. A journalled removal is finished after its grant has ended, and nothing else is ----------

test("RED TEAM (files-edit R28): an entry already journalled is finished after its grant was removed or had ended, and nothing else is deleted", T, async (t) => {
    // Removed grant.
    {
        const hash = h.H();
        const f = await h.attach(hash, 1, "a.txt");
        const g = await h.attach(hash, 2, "b.txt");
        await h.hold(hash, [f, g]);
        const gr = h.grant(hash, "allow", "(c) => true", "all");
        await h.journal.openFileDelete(entryOf(hash, f, hash), () => {});
        assert.equal(h.P.removePolicy(gr.id), true);
        await h.manage.finishOpenFileDeletes();
        assert.deepEqual(await h.has(f), [false, false], "the journalled file is finished");
        assert.deepEqual(await h.has(g), [true, true], "nothing else is deleted");
        assert.ok((await h.listed(hash)).includes(g.id));
        assert.deepEqual(h.openFor(hash), []);
    }
    // Grant ended by its bound.
    {
        const T0 = Date.UTC(2026, 11, 27, 0, 0, 0);
        const PAST = Date.UTC(2026, 11, 27, 13, 0, 0);
        t.mock.timers.enable({ apis: ["Date"], now: T0 });
        try {
            const hash = h.H();
            const f = await h.attach(hash, 1, "a.txt");
            const g = await h.attach(hash, 2, "b.txt");
            await h.hold(hash, [f, g]);
            h.grant(hash, "deny", "(c) => true", "deny all");
            h.grant(hash, "allow", "(c) => c.now < \"2026-12-27T12:00:00Z\"", "until noon");
            await h.journal.openFileDelete(entryOf(hash, f, hash), () => {});
            t.mock.timers.setTime(PAST);
            await h.manage.finishOpenFileDeletes();
            assert.deepEqual(await h.has(f), [false, false], "finished after the bound");
            assert.deepEqual(await h.has(g), [true, true], "nothing else is deleted");
            assert.deepEqual(h.openFor(hash), []);
        } finally { t.mock.timers.reset(); }
    }
});

// --- 29. The mid-cell refusal's text --------------------------------------------------------------

test("RED TEAM (files-edit R29): a mid-cell refusal names no hidden file and no path the cell did not name, and its count is this call's own deletes only", T, async (t) => {
    const T0 = Date.UTC(2026, 11, 27, 0, 0, 0);
    const PAST = Date.UTC(2026, 11, 27, 13, 0, 0);
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
        const hash = h.H();
        const a = await h.attach(hash, 1, "one.txt");
        const b = await h.attach(hash, 2, "two.txt");
        const c = await h.attach(hash, 3, "three.txt");
        const hid = await h.attach(hash, 4, "secret-plan.txt");
        await h.hold(hash, [a, b, c, hid]);
        h.P.addRunPolicy(hash, { consumer: "files", effect: "hide", source: h.ABS(hash, hid), label: "hide", origin: "person" });
        h.grant(hash, "allow", "(c) => c.now < \"2026-12-27T12:00:00Z\"", "until noon");
        // An earlier call deleted one file; its count is not this call's.
        assert.deepEqual(await h.del(hash, h.att(hash, c), 0), h.OK1);
        // This call: one delete, then the bound passes.
        let deleted = 0;
        assert.deepEqual(await h.del(hash, h.att(hash, a), deleted), h.OK1);
        deleted += 1;
        t.mock.timers.setTime(PAST);
        const r = await h.del(hash, h.att(hash, b), deleted);
        assert.notEqual(r?.ok, true);
        const msg = String(r.message);
        assert.match(msg, h.NO_GRANT(b.id, b.name, `now; attached/ is otherwise read-only.${h.withCount(1)}`));
        assert.ok(!msg.includes("2 attached"), `counts this call's deletes only: ${msg}`);
        assert.ok(!msg.includes(hid.name), "no hidden file's name in the refusal");
        assert.ok(!msg.includes(c.name), "no path the cell did not name");
        assert.ok(!msg.includes(a.name), "only the path the cell named is named");
        // The hidden file is refused with an absent path's words, and stays listed as it was.
        const rh = await h.del(hash, h.att(hash, hid), deleted);
        assert.notEqual(rh?.ok, true);
        assert.match(String(rh.message), h.MISSING);
        assert.ok(!/hidden|grant|policy|allow/i.test(String(rh.message)), String(rh.message));
        assert.deepEqual(await h.has(hid), [true, true]);
        assert.deepEqual(await h.has(b), [true, true]);
        assert.deepEqual(h.openFor(hash).sort(), [a.id, c.id].sort());
        assert.ok(OFFSCREEN);
    } finally { t.mock.timers.reset(); }
});
