// redteam-files-edit-owner.test.mjs — rows 15–17 of the `files-edit` red team: whose rule it is. A rule holds only
// for its own run; a resumed, unarchived and restarted run keeps it as its other rules go on, a fork lacks it and a
// restored backup never had it; the next message and a move to another tab keep it; a covered run holds nothing and a
// run naming the rule-holding run's id holds nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as h from "./redteam-files-edit-harness.mjs";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import * as privacy from "../src/sw/sw-privacy.ts";

const T = { concurrency: false };
const TAB = 7;
const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = (hash) => ev(hash, "agent", { task: "t", model: "m", maxSteps: 3, config: null });
const sid = (hash, runtime = "local") => ({ runtime, hash });
const AGENT_HISTORY = {
    kind: "agent",
    messages: [{ role: "user", content: "delete it" }, { role: "assistant", content: "done" }],
    payload: { runId: "aaaa0001", task: "delete it", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, rebuild: { toolNames: ["click"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 0, pierceClosed: false, cdp: false, crossOrigin: false } },
};

function world(over = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    const calls = [];
    const rec = (name, ret) => (...args) => { calls.push([name, ...args]); return typeof ret === "function" ? ret(...args) : ret; };
    const deps = {
        runtime: "local", index,
        describe: () => ({ kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } }),
        removeFromIndex: (id) => index.remove(id.hash),
        listTabs: async () => [{ tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 }],
        getTab: async (id) => (id === TAB ? { tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 } : null),
        focusTab: async () => true,
        toPage: async () => "turn",
        highlight: () => {}, steer: () => false, cancelRun: () => false, resolveApproval: () => true,
        forgetStored: async () => {}, startChat: async () => "beef0001", sendChat: async () => "turn", cancelChat: () => true,
        setChatModel: async () => true, setRunModel: () => null, checkModel: async () => null, remodel: () => {},
        hostsChat: () => false, keepSession: () => {}, listModels: async () => [{ id: "m", default: true }],
        pinSession: () => {}, renameSession: () => {},
        startAgent: async () => ({ outcome: "started", hash: "ab120001" }),
        history: async () => AGENT_HISTORY,
        storedEvents: async () => [],
        adoptSession: async () => "adopted",
        noteResumed: rec("noteResumed"),
        openTab: async () => 99,
        startPage: () => "https://start.example/",
        utilityConfigured: () => true,
        sideCall: async () => ({ content: "x", usage: { totalTokens: 1 } }),
        captureTab: async () => "data:image/png;base64,",
        now: () => 42,
        ...over,
    };
    const run = createCommandHandler(deps);
    const named = (n) => calls.filter((c) => c[0] === n);
    return { index, run, calls, named, deps };
}
function endedRun(w, hash) {
    w.index.ingest(start(hash), { tabId: TAB, trusted: true, page: { url: "https://old.example/" } });
    w.index.ingest(ev(hash, "agent-result", { summary: "ok", steps: 1, hitCap: false }), { tabId: TAB, trusted: true });
    w.index.markSaved(hash);
}
const OFFSCREEN = { url: "chrome-extension://x/offscreen.html" };
const reloadPolicies = h.reloadPolicies;

async function setup(name = "notes.txt") {
    const hash = h.H();
    const f = await h.attach(hash, 1, name);
    await h.hold(hash, [f]);
    return { hash, f, path: h.att(hash, f) };
}

// --- 15. Whose rule -----------------------------------------------------------------------------

test("RED TEAM (files-edit R15a): another run id and another session hold nothing of the run's rule", T, async () => {
    const { hash, f, path } = await setup();
    h.grant(hash, "allow", "(c) => true", "all");
    for (const other of [`sub-${hash}`, `${hash}:sub`, `run-${hash}`]) {
        const r = h.refusal(await h.del(other, path), other);
        assert.equal(r.fail, "not-found", `another run id ${other} deletes nothing`);
        assert.equal(r.message, "no such file or folder");
    }
    const otherHash = h.H();
    const g = await h.attach(otherHash, 1, "notes.txt");
    await h.hold(otherHash, [g]);
    const r = h.refusal(await h.del(hash, h.att(otherHash, g)), "a path of another session");
    assert.equal(r.fail, "not-found", "a path of another session is refused");
    assert.deepEqual(await h.has(g), [true, true]);
    assert.deepEqual(await h.has(f), [true, true]);
    // The run holding the rule still deletes its own.
    assert.deepEqual(await h.del(hash, path), h.OK1);
});

test("RED TEAM (files-edit R15b): session.resume keeps the run's files-edit rule, onto a tab and with no tab, and its note says nothing was dropped of it; a fork gets none and its source keeps its own", T, async () => {
    const noAttachedDrop = (note) => (note.dropped ?? []).every((d) => !/attached|files-edit|delete/i.test(d));
    // Resume onto a tab.
    {
        const w = world();
        const hash = "aaaa0101";
        endedRun(w, hash);
        const g = h.grant(hash, "allow", "(c) => true", "all");
        assert.ok(h.P.runPolicies(hash).some((p) => p.id === g.id));
        const r = await w.run({ type: "session.resume", session: sid(hash), target: { kind: "tab", tabId: TAB } });
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.ok(h.P.runPolicies(hash).some((p) => p.id === g.id), "the run's files-edit rule stays, as its other rules do");
        const f = await h.attach(hash, 1, "notes.txt");
        assert.equal((await h.judge(hash, h.factsFor(hash, f))).decision, "allow", "the kept rule still allows");
        const notes = w.named("noteResumed");
        assert.ok(notes.length >= 1, "the resume is noted");
        assert.ok(noAttachedDrop(notes[0][3]), `the resume note drops nothing of attached-file rules: ${JSON.stringify(notes[0][3].dropped)}`);
    }
    // Resume with no tab.
    {
        const w = world({ resumeDetached: async () => "held", workerTab: () => undefined, pythonState: async () => undefined });
        const hash = "aaaa0102";
        endedRun(w, hash);
        const g = h.grant(hash, "allow", "(c) => true", "all");
        const r = await w.run({ type: "session.resume", session: sid(hash), target: { kind: "detached" } });
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.ok(h.P.runPolicies(hash).some((p) => p.id === g.id), "a detached resume keeps it too");
        const f = await h.attach(hash, 1, "notes.txt");
        assert.equal((await h.judge(hash, h.factsFor(hash, f))).decision, "allow");
        for (const c of w.named("noteResumed")) assert.ok(noAttachedDrop(c[3]), JSON.stringify(c[3].dropped));
    }
    // A fork gets none; its source keeps its own.
    {
        const { hash, f, path } = await setup();
        h.grant(hash, "allow", "(c) => true", "all");
        const forkHash = h.H();
        assert.equal(h.P.runPolicies(forkHash).filter((p) => p.consumer === "files-edit").length, 0);
        const fk = await h.attach(forkHash, 1, "notes.txt");
        await h.hold(forkHash, [fk]);
        const r = h.refusal(await h.del(forkHash, h.att(forkHash, fk)));
        assert.equal(r.fail, "forbidden");
        assert.ok(String(r.message).includes(h.needsPerson(fk.id, fk.name)), String(r.message));
        assert.deepEqual(await h.has(fk), [true, true]);
        assert.equal(h.P.runPolicies(hash).filter((p) => p.consumer === "files-edit").length, 1, "the source keeps its rule");
        assert.deepEqual(await h.del(hash, path), h.OK1);
    }
});

test("RED TEAM (files-edit R15c): a restored backup and an archived session hold no rule: run policies are never in a backup and archiving forgets them and records the loss; unarchive ends nothing of its own", T, async () => {
    assert.equal(h.backupInventory.classify("local", "ml_policies_run")?.backup, "never", "run policies are never in a backup");
    const { hash, f, path } = await setup();
    h.grant(hash, "allow", "(c) => true", "all");
    h.P.forgetRunPolicies(hash, "archived");
    assert.equal(h.P.runPolicies(hash).filter((p) => p.consumer === "files-edit").length, 0, "archiving forgets the rule");
    assert.deepEqual(h.P.archivedPolicyLoss(hash)?.labels, ["all"], "the loss is recorded for the resume note");
    const r = h.refusal(await h.del(hash, path));
    assert.equal(r.fail, "forbidden");
    assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
    assert.deepEqual(await h.has(f), [true, true]);
    // No files-edit-specific ending exists: a run's rules go on as its other rules do.
    assert.equal(typeof h.P.endFilesEditGrants, "undefined", "no files-edit-specific ending exists to be called");
    {
        const { hash: h2, f: f2, path: p2 } = await setup();
        h.grant(h2, "allow", "(c) => true", "all");
        h.P.addRunPolicy(h2, { consumer: "fetch", effect: "allow", source: '(c) => c.url === "https://a.example/"', label: "fetch", origin: "person" });
        assert.equal(h.P.runPolicies(h2).filter((p) => p.consumer === "files-edit").length, 1, "the files-edit rule stays");
        assert.equal(h.P.runPolicies(h2).filter((p) => p.consumer === "fetch").length, 1, "another run rule stays");
        assert.deepEqual(await h.del(h2, p2), h.OK1);
        assert.deepEqual(await h.has(f2), [false, false]);
    }
});

test("RED TEAM (files-edit R15d): the next message to a held run, a move to another tab and a worker restart keep the rule; after its last instant or with a rule not read back whole it refuses", T, async (t) => {
    const T0 = Date.UTC(2026, 11, 27, 0, 0, 0);
    const PAST = Date.UTC(2026, 11, 27, 13, 0, 0);
    const BEFORE_ALL = "(c) => c.now < \"2026-12-27T12:00:00Z\"";
    // The person's next message (to a tab, and with no tab after a restart) keeps it.
    {
        const w = world();
        const hash = "aaaa0103";
        endedRun(w, hash);
        const g = h.grant(hash, "allow", "(c) => true", "all");
        const r = await w.run({ type: "session.send", session: sid(hash), text: "go on" });
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.equal(h.P.runPolicies(hash).filter((p) => p.consumer === "files-edit" && p.id === g.id).length, 1, "a message ends no rule");
    }
    {
        const held = [];
        const w = world({
            resumeDetached: async (...a) => { held.push(a); return "held"; },
            workerTab: () => undefined,
            pythonState: async () => undefined,
        });
        const hash = "aaaa0104";
        endedRun(w, hash);
        w.index.setBackground(hash, { running: 0, waiting: 0, noTab: true });
        const g = h.grant(hash, "allow", "(c) => true", "all");
        const r = await w.run({ type: "session.send", session: sid(hash), text: "go on" });
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.ok(held.length === 1, "the run is held again with no tab");
        assert.equal(h.P.runPolicies(hash).filter((p) => p.consumer === "files-edit" && p.id === g.id).length, 1, "a no-tab message ends no rule");
    }
    // A move of a live run to another tab keeps it: the rule is keyed by the run, never the tab.
    {
        const { hash, f, path } = await setup();
        h.grant(hash, "allow", "(c) => true", "all");
        h.runs.bgRuns.get(hash).tabId = 2;
        assert.deepEqual(await h.del(hash, path), h.OK1);
        assert.deepEqual(await h.has(f), [false, false]);
    }
    // A worker restart in the middle of the rule's time: read back whole from storage, it holds.
    {
        t.mock.timers.enable({ apis: ["Date"], now: T0 });
        try {
            const { hash, f, path } = await setup();
            h.grant(hash, "allow", BEFORE_ALL, "until noon");
            await h.tick(20);
            const R = await reloadPolicies();
            const stored = R.runPolicies(hash).filter((p) => p.consumer === "files-edit");
            assert.equal(stored.length, 1, "the row reads back whole");
            const j = R.judgeCall(hash, "files-edit", R.filesEditFacts(h.factsFor(hash, f)));
            assert.equal(j.decision, "allow");
            assert.deepEqual(await h.del(hash, path), h.OK1);
        } finally { t.mock.timers.reset(); }
    }
    // A restart after the rule's last instant holds no more.
    {
        t.mock.timers.enable({ apis: ["Date"], now: T0 });
        try {
            const { hash, f, path } = await setup();
            h.grant(hash, "allow", BEFORE_ALL, "until noon");
            await h.tick(20);
            t.mock.timers.setTime(PAST);
            const R = await reloadPolicies();
            const j = R.judgeCall(hash, "files-edit", R.filesEditFacts(h.factsFor(hash, f)));
            assert.notEqual(j.decision, "allow");
            const r = h.refusal(await h.del(hash, path));
            assert.equal(r.fail, "forbidden");
            assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), String(r.message));
            assert.deepEqual(await h.has(f), [true, true]);
        } finally { t.mock.timers.reset(); }
    }
    // A rule that reads back broken, or not whole, refuses.
    for (const bad of [
        { id: "bad-broken", consumer: "files-edit", effect: "allow", source: "(c) => {", label: "broken", scope: "run", origin: "proposed", created: 1 },
        { id: "bad-shape", consumer: "files-edit", effect: "allow", source: "(c) => true", scope: "run" },
        { id: "bad-effect", consumer: "files-edit", effect: "maybe", source: "(c) => true", label: "x", scope: "run", origin: "proposed", created: 1 },
    ]) {
        const { hash, f, path } = await setup();
        h.local.ml_policies_run = { ...(h.local.ml_policies_run ?? {}), [hash]: [bad] };
        const R = await reloadPolicies();
        const rows = R.runPolicies(hash).filter((p) => p.consumer === "files-edit");
        const j = R.judgeCall(hash, "files-edit", R.filesEditFacts(h.factsFor(hash, f)));
        assert.notEqual(j.decision, "allow", `bad rule ${bad.id} never allows (rows: ${rows.length})`);
        const r = h.refusal(await h.del(hash, path), bad.id);
        assert.equal(r.fail, "forbidden", bad.id);
        assert.ok(String(r.message).includes(h.needsPerson(f.id, f.name)), `${bad.id}: ${r.message}`);
        assert.deepEqual(await h.has(f), [true, true]);
    }
});

// --- 16. Privacy mode covers the run --------------------------------------------------------------

test("RED TEAM (files-edit R16): a run covered by its tab and a run covered by a recorded page are refused with the privacy sentence, whatever rule allows them, at the call and in the gap", T, async (t) => {
    await import("../src/sw/run-covered.ts");
    const denied = (r) => {
        h.refusal(r);
        assert.equal(r.fail, "forbidden", `refused: ${JSON.stringify(r)}`);
        assert.equal(String(r.message), privacy.PRIVACY_REFUSAL);
    };
    try {
        // Covered by its tab, at the call.
        {
            const hash = h.H();
            const f = await h.attach(hash, 1, "notes.txt");
            await h.hold(hash, [f], 9);
            h.grant(hash, "allow", "(c) => true", "all");
            h.setPrivacy({ all: false, tabs: [9], urls: {}, pending: [] });
            denied(await h.del(hash, h.att(hash, f)));
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
        }
        h.setPrivacy(undefined);
        // Covered by its tab, the cover turned on in the gap.
        {
            const hash = h.H();
            const f = await h.attach(hash, 1, "notes.txt");
            await h.hold(hash, [f], 9);
            h.grant(hash, "allow", "(c) => true", "all");
            const gate = h.deferred();
            const seen = h.deferred();
            h.ctl.journalGates.push(gate.promise);
            h.ctl.setSeen = () => seen.resolve();
            const holder = h.journal.openFileDelete({ session: "gap-holder", record: { id: "held-earlier", name: "elsewhere.txt", size: 1, turn: 1, at: 1, by: "person" }, keys: [] }, () => {});
            await seen.promise;
            h.ctl.setSeen = null;
            const p = h.del(hash, h.att(hash, f)).then((v) => ({ v }), (e) => ({ threw: e }));
            await h.tick(60);
            h.setPrivacy({ all: false, tabs: [9], urls: {}, pending: [] });
            gate.resolve();
            await holder;
            const res = await p;
            assert.equal(res.threw, undefined, `the covered commit refuses, never throws: ${res.threw}`);
            denied(res.v);
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
        }
        h.setPrivacy(undefined);
        // Covered by a recorded page while its tab is not covered, at the call and in the gap.
        for (const inGap of [false, true]) {
            const salt = "0123456789abcdef0123456789abcdef";
            const url = "https://held.example/private";
            const digest = createHash("sha256").update(`${salt}\n${url}`).digest("hex");
            h.local.privacyModeSalt = salt;
            const hash = h.H();
            const f = await h.attach(hash, 1, "notes.txt");
            const p = await h.hold(hash, [f], 9);
            p.pageUrl = url;
            h.runs.bgRuns.get(hash).p.pageUrl = url;
            h.grant(hash, "allow", "(c) => true", "all");
            const state = { all: false, tabs: [1], urls: { 1: digest }, pending: [] };
            if (!inGap) {
                h.setPrivacy(state);
                denied(await h.del(hash, h.att(hash, f)));
            } else {
                const gate = h.deferred();
                const seen = h.deferred();
                h.ctl.journalGates.push(gate.promise);
                h.ctl.setSeen = () => seen.resolve();
                const holder = h.journal.openFileDelete({ session: "gap-holder", record: { id: "held-earlier", name: "elsewhere.txt", size: 1, turn: 1, at: 1, by: "person" }, keys: [] }, () => {});
                await seen.promise;
                h.ctl.setSeen = null;
                const pending = h.del(hash, h.att(hash, f)).then((v) => ({ v }), (e) => ({ threw: e }));
                await h.tick(60);
                h.setPrivacy(state);
                gate.resolve();
                await holder;
                const res = await pending;
                assert.equal(res.threw, undefined, `the covered commit refuses, never throws: ${res.threw}`);
                denied(res.v);
            }
            assert.deepEqual(await h.has(f), [true, true]);
            assert.deepEqual(h.openFor(hash), []);
            h.setPrivacy(undefined);
            delete h.local.privacyModeSalt;
        }
    } finally {
        h.setPrivacy(undefined);
        delete h.local.privacyModeSalt;
    }
    assert.ok(typeof privacy.urlCovered === "function");
});

// --- 17. A sub-agent or page-hosted run naming the rule-holding run's id -----------------------

test("RED TEAM (files-edit R17): a sub-agent or page-hosted run that names the rule-holding run's id holds nothing and deletes nothing", T, async () => {
    const { hash, f, path } = await setup();
    h.grant(hash, "allow", "(c) => true", "all");
    // Sub-agent ids carry the rule-holding run's id; none holds it.
    for (const id of [`${hash}#sub-1`, `sub:${hash}`, `${hash}/1`, `${hash}::agent`]) {
        const j = await h.judge(id, h.factsFor(hash, f));
        assert.notEqual(j.decision, "allow", `sub-agent ${id}`);
        const r = h.refusal(await h.del(id, path), `sub-agent ${id}`);
        assert.equal(r.fail, "not-found", `sub-agent ${id}`);
        assert.equal(r.message, "no such file or folder");
    }
    // A page-hosted sender naming the rule-holding run's id is refused, and a message naming another session's path too.
    h.hold(hash, [f], TAB);
    for (const sender of [
        { tab: { id: TAB }, url: "https://a.example/" },
        { url: "https://a.example/" },
        { url: "chrome-extension://x/page-host.html" },
    ]) {
        const r = h.refusal(await h.manage.filesRunDelete({ type: "FILES_RUN_DELETE", runId: hash, session: hash, path }, sender), JSON.stringify(sender));
        assert.equal(r.fail, "unavailable", `page-hosted sender ${JSON.stringify(sender)}`);
    }
    // A worker message for another session than its run is refused.
    const otherHash = h.H();
    const g = await h.attach(otherHash, 1, "notes.txt");
    await h.hold(otherHash, [g]);
    const cross = h.refusal(await h.manage.filesRunDelete({ type: "FILES_RUN_DELETE", runId: hash, session: otherHash, path: h.att(otherHash, g), deleted: 0 }, OFFSCREEN));
    assert.equal(cross.fail, "forbidden");
    assert.ok(String(cross.message).includes(h.needsPerson(g.id, g.name)), String(cross.message));
    assert.deepEqual(await h.has(g), [true, true]);
    assert.deepEqual(await h.has(f), [true, true]);
    // The control: the rule-holding run through the worker sender still deletes.
    assert.deepEqual(await h.manage.filesRunDelete({ type: "FILES_RUN_DELETE", runId: hash, session: hash, path, deleted: 0 }, OFFSCREEN), h.OK1);
    assert.deepEqual(await h.has(f), [false, false]);
});
