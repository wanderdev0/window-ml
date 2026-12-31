// redteam-files-edit-gap.test.mjs — rows 9–14 of the `files-edit` red team: the second judgement at the commit,
// between the call's judgement and the journal entry. The journal's write is held open by the harness while the test
// moves time, removes the rule or changes a fact, then released so the committing task runs its own judgement.
import test from "node:test";
import assert from "node:assert/strict";
import * as h from "./redteam-files-edit-harness.mjs";

const T = { concurrency: false };
const T0 = Date.UTC(2026, 11, 27, 0, 0, 0);
const AFTER = Date.UTC(2027, 0, 2, 0, 0, 0);
const BEFORE = Date.UTC(2026, 11, 27, 12, 0, 0);
const PAST = Date.UTC(2026, 11, 27, 13, 0, 0);
const iso = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const BEFORE_ALL = "(c) => c.now < \"2026-12-27T12:00:00Z\"";
const FROM_AFTER = "(c) => c.now > \"2026-12-27T12:00:00Z\"";

/** Hold the journal's write queue with an unrelated entry, run body() so its write queues behind it, run between() before the release. */
async function inGap(between, body) {
    const gate = h.deferred();
    const seen = h.deferred();
    h.ctl.journalGates.push(gate.promise);
    h.ctl.setSeen = () => seen.resolve();
    const holder = h.journal.openFileDelete({
        session: "gap-holder", record: { id: "held-earlier", name: "elsewhere.txt", size: 1, turn: 1, at: 1, by: "person" }, keys: [],
    }, () => {});
    await seen.promise;
    h.ctl.setSeen = null;
    const p = Promise.resolve().then(body).then((v) => ({ v }), (e) => ({ threw: e }));
    await h.tick(60);
    await between();
    gate.resolve();
    await holder;
    return await p;
}

const OFFSCREEN = { url: "chrome-extension://x/offscreen.html" };

async function setup(name = "notes.txt") {
    const hash = h.H();
    const f = await h.attach(hash, 1, name);
    await h.hold(hash, [f]);
    return { hash, f, path: h.att(hash, f) };
}

// --- 9. Bound passes between the call and the journal entry --------------------------------------

test("RED TEAM (files-edit R9): a bound that passes between the call and the journal entry refuses the delete, leaves no entry and keeps the bytes", T, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
        const { hash, f, path } = await setup();
        h.grant(hash, "allow", BEFORE_ALL, "until noon");
        const gateRes = await inGap(async () => t.mock.timers.setTime(PAST), () => h.del(hash, path));
        assert.equal(gateRes.threw, undefined, `no throw: ${gateRes.threw}`);
        const r = h.refusal(gateRes.v, "refused at the commit");
        assert.equal(r.fail, "forbidden");
        assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
        assert.deepEqual(await h.has(f), [true, true]);
        assert.ok((await h.listed(hash)).includes(f.id));
        assert.deepEqual(h.openFor(hash), [], "no journal entry for this session");
    } finally { t.mock.timers.reset(); }
});

// --- 10. Rule removed in the same gap -------------------------------------------------------------

test("RED TEAM (files-edit R10): a rule removed between the call and the journal entry refuses the delete and keeps the bytes", T, async () => {
    const { hash, f, path } = await setup();
    const g = h.grant(hash, "allow", "(c) => true", "all");
    const gateRes = await inGap(async () => { assert.equal(h.P.removePolicy(g.id), true); }, () => h.del(hash, path));
    assert.equal(gateRes.threw, undefined, `no throw: ${gateRes.threw}`);
    const r = h.refusal(gateRes.v);
    assert.equal(r.fail, "forbidden");
    assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
    assert.deepEqual(await h.has(f), [true, true]);
    assert.ok((await h.listed(hash)).includes(f.id));
    assert.deepEqual(h.openFor(hash), []);
});

// --- 11. Fact changes in the gap: judged on the new fact ------------------------------------------

test("RED TEAM (files-edit R11): a fact that changes between the call and the journal entry — the file read, a message now naming it — is judged again on the new fact", T, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
        // (a) The file is read in the gap: lastRead moves past the rule's literal, and the rule no longer holds.
        {
            const { hash, f, path } = await setup();
            const rule = '(c) => c.lastRead !== null && c.lastRead < "2027-01-01T00:00:00Z"';
            h.grant(hash, "allow", rule, "unread since before 2027");
            const touch = new (await import("../src/pointers/value-store.ts")).ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb: globalThis.indexedDB, now: () => AFTER });
            const gateRes = await inGap(async () => { assert.ok(await touch.get(f.data), "the read moves lastReadAt"); }, () => h.del(hash, path));
            assert.equal(gateRes.threw, undefined, `no throw: ${gateRes.threw}`);
            const r = h.refusal(gateRes.v, "refused on the new lastRead");
            assert.equal(r.fail, "forbidden");
            assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
        }
        // (b) A message in the gap now names the file: a rule allowing only unreferenced files no longer matches.
        {
            const { hash, f, path } = await setup();
            h.grant(hash, "allow", "(c) => c.referenced === false", "unreferenced only");
            const gateRes = await inGap(async () => {
                const live = h.runs.bgRuns.get(hash);
                live.messages.push({ role: "user", content: `look at ${h.ABS(hash, f)} (@file:${f.id})` });
                const p = h.local[`ml_bgrun_${hash}`];
                if (p) p.messages = structuredClone(live.messages);
            }, () => h.del(hash, path));
            assert.equal(gateRes.threw, undefined, `no throw: ${gateRes.threw}`);
            const r = h.refusal(gateRes.v, "refused on the new referenced");
            assert.equal(r.fail, "forbidden");
            assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
        }
    } finally { t.mock.timers.reset(); }
});

// --- 12. One cell removing several files, the bound passing in the middle -------------------------

test("RED TEAM (files-edit R12): a cell that deletes several files gets both judgements for each; once the bound passes the rest refuse, and the refusal counts this call's deletes", T, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
        const hash = h.H();
        const a = await h.attach(hash, 1, "a.txt");
        const b = await h.attach(hash, 2, "b.txt");
        const c = await h.attach(hash, 3, "c.txt");
        await h.hold(hash, [a, b, c]);
        h.grant(hash, "allow", BEFORE_ALL, "until noon");
        // One cell: its deletes commit one at a time, and it counts its own.
        const over = h.readerOver({ hash, runDelete: async (s, p, call) => h.del(s, p, call?.deleted ?? 0) });
        over.ch.callStart();
        assert.deepEqual(await h.tryUnlink(over.ch, h.att(hash, a)), { ok: true });
        assert.deepEqual(await h.has(a), [false, false]);
        assert.deepEqual(await h.has(b), [true, true]);
        assert.deepEqual(await h.has(c), [true, true]);
        assert.deepEqual(h.openFor(hash), [], "the journal entry is closed");
        assert.ok(h.deletedOf(hash).includes(a.id));
        t.mock.timers.setTime(PAST);
        const second = await h.tryUnlink(over.ch, h.att(hash, b));
        assert.equal(second.ok, false);
        assert.equal(second.code, "EROFS");
        assert.ok(String(second.message).includes(h.needsPerson(b.id, b.name, 1)), String(second.message));
        assert.deepEqual(await h.has(b), [true, true]);
        assert.deepEqual(await h.has(c), [true, true]);
        // A new call's refusal counts none of the previous call's deletes.
        over.ch.callStart();
        const fresh = await h.tryUnlink(over.ch, h.att(hash, c));
        assert.equal(fresh.ok, false);
        assert.equal(fresh.code, "EROFS");
        assert.ok(String(fresh.message).includes(h.needsPerson(c.id, c.name)), String(fresh.message));
        assert.ok(!String(fresh.message).includes("had already deleted"), "a new call starts at zero");
    } finally { t.mock.timers.reset(); }
});

// --- 13. Each caller reaches the second judgement -------------------------------------------------

test("RED TEAM (files-edit R13): ml.fs, the reader channel, a Python-side and a worker-side delete each reach the second judgement, and the refusal reaches the script's world and its exec", T, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
        // ml.fs: the call is allowed at T0; the commit judges at the later clock and refuses, with the sentence on the relay.
        {
            const { hash, f, path } = await setup();
            h.grant(hash, "allow", BEFORE_ALL, "until noon");
            const fo = h.fsOver({ hash, runDelete: async (s, p, call) => h.del(s, p, call?.deleted ?? 0) });
            const gateRes = await inGap(async () => t.mock.timers.setTime(PAST), () => fo.fs.rm(h.ABS(hash, f)));
            assert.equal(gateRes.threw?.code, "EROFS", "ml.fs throws EROFS, no text in the script's world");
            assert.equal(typeof fo.relay.refusalSaid, "function", "seam S4: fsCallFor's return exports refusalSaid()");
            const mod = await import("../src/sw/sw-fs-call.ts");
            assert.equal(typeof mod.withRefusalSaid, "function", "seam S4: src/sw/sw-fs-call.ts exports withRefusalSaid(result, said)");
            const said = fo.relay.refusalSaid();
            assert.ok(String(said).includes(h.needsPerson(f.id, f.name)), String(said));
            const line = `The exec threw: Error: EROFS: read-only file system, rm '${h.ABS(hash, f)}'`;
            const once = mod.withRefusalSaid(line, said);
            assert.ok(once.includes(said), "the exec's result carries the refusal");
            assert.equal(mod.withRefusalSaid(once, said), once, "said once");
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
        }
        // The reader channel itself (the Python mount's and a detached cell's path to the file).
        {
            const { hash, f, path } = await setup();
            h.grant(hash, "allow", BEFORE_ALL, "until noon");
            const over = h.readerOver({ hash, runDelete: async (s, p, call) => h.del(s, p, call?.deleted ?? 0) });
            const gateRes = await inGap(async () => t.mock.timers.setTime(PAST), () => h.tryUnlink(over.ch, path));
            assert.equal(gateRes.threw, undefined);
            assert.equal(gateRes.v?.ok, false);
            assert.equal(gateRes.v?.code, "EROFS");
            assert.ok(String(gateRes.v?.message).includes(h.needsPerson(f.id, f.name)), String(gateRes.v?.message));
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
        }
        // A background task, a detached cell and a call resumed after a worker restart: one worker-side message, refused.
        for (const who of ["background", "detached", "restarted"]) {
            const { hash, f, path } = await setup();
            h.grant(hash, "allow", BEFORE_ALL, "until noon");
            assert.equal(typeof h.manage.filesRunDelete, "function", "seam S2: filesRunDelete(message, sender)");
            const gateRes = await inGap(async () => t.mock.timers.setTime(PAST), () => h.manage.filesRunDelete({ type: "FILES_RUN_DELETE", runId: hash, session: hash, path, deleted: 0 }, OFFSCREEN));
            assert.equal(gateRes.threw, undefined, who);
            const r = h.refusal(gateRes.v, who);
            assert.equal(r.fail, "forbidden", who);
            assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), `${who}: ${r.message}`);
            assert.deepEqual(await h.has(f), [true, true], who);
            assert.deepEqual(h.openFor(hash), [], who);
        }
    } finally { t.mock.timers.reset(); }
});

// --- 14. Clock set back between the two judgements ------------------------------------------------

test("RED TEAM (files-edit R14): the second judgement reads the clock itself: a clock set back between the call and the journal entry refuses a rule that had begun", T, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: PAST });
    try {
        const { hash, f, path } = await setup();
        h.grant(hash, "allow", FROM_AFTER, "from noon");
        assert.equal(iso(Date.now()), iso(PAST));
        const gateRes = await inGap(async () => t.mock.timers.setTime(BEFORE), () => h.del(hash, path));
        assert.equal(gateRes.threw, undefined, `no throw: ${gateRes.threw}`);
        const r = h.refusal(gateRes.v, "refused on the second reading, not the first");
        assert.equal(r.fail, "forbidden");
        assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
        assert.deepEqual(await h.has(f), [true, true]);
        assert.deepEqual(h.openFor(hash), []);
    } finally { t.mock.timers.reset(); }
});
