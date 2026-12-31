// redteam-files-edit-after.test.mjs — rows 24–29 of the `files-edit` red team: what an allowed delete leaves. The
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

test("RED TEAM (files-edit R24): an allowed delete writes the person's journal record with `by` the run, and no read by path or value returns a byte", T, async () => {
    const { hash, f, path } = await setup();
    h.grant(hash, "allow", "(c) => true", "all");
    assert.deepEqual(await h.del(hash, path), h.OK1);
    const opened = h.ctl.journalWrites.flat().find((e) => e.session === hash && e.record?.id === f.id);
    assert.ok(opened, "the journal entry was written");
    const { record, keys } = opened;
    assert.equal(record.id, f.id);
    assert.equal(record.name, f.name);
    assert.equal(record.size, f.bytes);
    assert.equal(record.turn, f.turn);
    assert.equal(typeof record.at, "number");
    assert.equal(record.by, "run", "`by` marks the delete as the run's, not the person's");
    assert.deepEqual([...keys].sort(), [f.data, f.doc].sort(), "the entry names the value rows it releases");
    assert.deepEqual(h.openFor(hash), [], "the journal entry is closed once the bytes are gone");
    const snap = h.runs.bgRuns.get(hash).p.deletedFiles.find((d) => d.id === f.id);
    assert.ok(snap, "the run's snapshot records the delete");
    assert.equal(snap.name, f.name);
    assert.equal(snap.size, f.bytes);
    assert.equal(snap.turn, f.turn);
    assert.equal(typeof snap.at, "number");
    assert.equal(snap.by, "run");

    assert.deepEqual(await h.has(f), [false, false]);
    assert.ok(!(await h.listed(hash)).includes(f.id));
    await assert.rejects(() => h.values.get(f.data), "the value row is gone");
    const over = h.readerOver({ hash });
    const stat = await h.tryOp(over.ch, "stat", path);
    assert.equal(stat.ok, false);
    assert.equal(stat.code, "ENOENT", "a read by path finds nothing");
});

// --- 25. Worker stopped between the journal entry and the removal --------------------------------

test("RED TEAM (files-edit R25): an open journal entry is finished once at the next worker start, without any rule that allows it and without a new judgement", T, async () => {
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
    assert.ok(!log.includes('"subsystem":"policy"'), "finishing is not a new judgement");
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
    const rec = h.runs.bgRuns.get(hash).p.deletedFiles.find((d) => d.id === f.id);
    assert.ok(rec, "the run's snapshot holds the record");
    assert.equal(rec.by, "run");

    // The transcript slot: an id match, and the legacy turn/name/size match.
    assert.deepEqual(slotDeleted({ id: f.id, name: f.name, bytes: f.bytes }, 1, [], [rec]), rec);
    assert.deepEqual(slotDeleted({ name: f.name, bytes: f.bytes }, 1, [], [rec]), rec);
    assert.equal(typeof deletedLine, "function");
    const line = deletedLine(rec);
    assert.match(line, /^Deleted .+ by this run\.$/, line);
    assert.ok(!line.includes("by you"), "a run's delete never reads as the person's");
    assert.match(deletedLine({ ...rec, by: "person" }), / by you\.$/);

    const saidThis = deletedSaid(rec, f.name);
    assert.match(saidThis, / was deleted at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC by this run; its contents are gone\.$/, saidThis);
    assert.ok(!saidThis.includes("by the person"), "a run's delete never reads as the person's");
    assert.match(deletedSaid({ ...rec, by: "person" }, f.name), / by the person; its contents are gone\.$/);
});

// --- 27. The run log carries the rule, the instant and both judgements ----------------------------

test("RED TEAM (files-edit R27): the run log carries the rule, the instant it was read and both judgements, and no hidden file's name", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "visible.txt");
    const hidden = await h.attach(hash, 2, "secret-plan.txt");
    await h.hold(hash, [f, hidden]);
    h.P.addRunPolicy(hash, { consumer: "files", effect: "hide", source: h.ABS(hash, hidden), label: "hide", origin: "person" });
    const source = '(c) => c.op === "delete" && c.now >= "2020-01-01T00:00:00Z"';
    const label = "delete anything attached now";
    const g = h.grant(hash, "allow", source, label);
    assert.deepEqual(await h.del(hash, h.att(hash, f)), h.OK1);

    const entries = await h.runLog.forRun(hash);
    const text = JSON.stringify(entries);
    assert.ok(text.includes("files-edit"), "the log names the consumer");
    assert.ok(text.includes(label), "the log carries the rule's label");
    const allowed = entries.filter((e) => e.subsystem === "policy" && e.kind === "allow");
    assert.equal(allowed.length, 2, `both judgements are recorded (got ${allowed.length})`);
    assert.deepEqual(allowed.map((e) => e.detail.moment), ["call", "commit"]);
    for (const e of allowed) {
        assert.equal(e.reason, undefined);
        assert.equal(e.detail.tool, "files-edit");
        assert.equal(e.detail.file, f.id);
        assert.equal(e.detail.policy, g.id);
        assert.equal(e.detail.label, label);
        assert.equal(e.detail.scope, "run");
        assert.match(String(e.detail.now), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }
    assert.ok(!text.includes(hidden.name), "no hidden file's name in the run log");
    assert.ok(!text.includes("secret-plan"), "no hidden name in the run log");
    assert.ok(!text.includes(hidden.id), "no hidden file's id in the run log");

    // A refusal carries the judgement, its moment, and no policy: the file's id, never its name.
    const hash2 = h.H();
    const f2 = await h.attach(hash2, 1, "visible2.txt");
    const hidden2 = await h.attach(hash2, 2, "secret-plan2.txt");
    await h.hold(hash2, [f2, hidden2]);
    h.P.addRunPolicy(hash2, { consumer: "files", effect: "hide", source: h.ABS(hash2, hidden2), label: "hide", origin: "person" });
    const r = h.refusal(await h.del(hash2, h.att(hash2, f2)));
    assert.equal(r.fail, "forbidden");
    assert.ok(String(r.message).includes(h.needsPerson(f2.id, f2.name)), String(r.message));
    const entries2 = await h.runLog.forRun(hash2);
    const text2 = JSON.stringify(entries2);
    const asked = entries2.filter((e) => e.subsystem === "policy" && e.kind === "ask");
    assert.equal(asked.length, 1, `the refused judgement is recorded once (got ${asked.length})`);
    assert.equal(asked[0].reason, "no-policy");
    assert.equal(asked[0].detail.tool, "files-edit");
    assert.equal(asked[0].detail.file, f2.id);
    assert.equal(asked[0].detail.moment, "call");
    assert.ok(!("policy" in asked[0].detail));
    assert.ok(!text2.includes(hidden2.name), "no hidden file's name in the refusal's log");
    assert.ok(!text2.includes("secret-plan"), "no hidden name in the refusal's log");
    assert.ok(!text2.includes(hidden2.id), "no hidden file's id in the refusal's log");
});

// --- 28. A journalled removal is finished after its rule has ended, and nothing else is ------------

test("RED TEAM (files-edit R28): an entry already journalled is finished after its allowing rule was removed or had ended, and nothing else is deleted", T, async (t) => {
    // Removed rule.
    {
        const hash = h.H();
        const f = await h.attach(hash, 1, "a.txt");
        const g = await h.attach(hash, 2, "b.txt");
        await h.hold(hash, [f, g]);
        const gr = h.grant(hash, "allow", "(c) => true", "all");
        await h.journal.openFileDelete(entryOf(hash, f, "run"), () => {});
        assert.equal(h.P.removePolicy(gr.id), true);
        await h.manage.finishOpenFileDeletes();
        assert.deepEqual(await h.has(f), [false, false], "the journalled file is finished");
        assert.deepEqual(await h.has(g), [true, true], "nothing else is deleted");
        assert.ok((await h.listed(hash)).includes(g.id));
        assert.deepEqual(h.openFor(hash), []);
    }
    // Rule ended by its bound.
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
            await h.journal.openFileDelete(entryOf(hash, f, "run"), () => {});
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
        const r = h.refusal(await h.del(hash, h.att(hash, b), deleted));
        assert.equal(r.fail, "forbidden");
        const msg = String(r.message);
        assert.ok(msg.includes(h.needsPerson(b.id, b.name, 1)), msg);
        assert.ok(!msg.includes("2 attached"), `counts this call's deletes only: ${msg}`);
        assert.ok(!msg.includes(hid.name), "no hidden file's name in the refusal");
        assert.ok(!msg.includes(c.name), "no path the cell did not name");
        assert.ok(!msg.includes(a.name), "only the path the cell named is named");
        // The hidden file is refused with an absent path's words, and stays listed as it was.
        const rh = h.refusal(await h.del(hash, h.att(hash, hid), deleted));
        assert.equal(rh.fail, "not-found");
        assert.match(String(rh.message), h.MISSING);
        assert.ok(!/hidden|grant|policy|allow/i.test(String(rh.message)), String(rh.message));
        assert.deepEqual(await h.has(hid), [true, true]);
        assert.deepEqual(await h.has(b), [true, true]);
        assert.deepEqual(h.openFor(hash), [], "the journal entries are closed");
        assert.deepEqual(h.deletedOf(hash).sort(), [a.id, c.id].sort());
        assert.ok(OFFSCREEN);
    } finally { t.mock.timers.reset(); }
});
