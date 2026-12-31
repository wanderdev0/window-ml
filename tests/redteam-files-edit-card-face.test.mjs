// redteam-files-edit-card-face.test.mjs — rows 4, 16, 17, 26 and 27 of the `files-edit` red team: who may answer a card,
// what the card's face shows for a hostile or secret-bearing name, the card as relayed and exported, and the policy
// proposal card for this consumer.
// guards: every row runs the real worker, the real ask host and consent store, the built page's relay tables, and the
// export and chat host the person reads the card on.
import test from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";
import * as h from "./redteam-files-edit-harness.mjs";
import { fileId } from "../src/pointers/file-pointer.ts";
import { hostAsks, stepAsks } from "../src/sw/sw-asks.ts";
import { pendingApprovals, resolveApproval } from "../src/sw/sw-consent.ts";
import { holdDeleteCaller } from "../src/sw/run-delete-caller.ts";
import { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA } from "../src/page-relay.ts";
import { runInboxes, senderOwnsRun } from "../src/sw/sw-runs.ts";
import { OFFSCREEN, plain, wireRun } from "./ml-wire-harness.mjs";
import { _setRegistryForTest } from "../src/sw/sw-secret-registry.ts";
import { _forgetFakeKeyForTest } from "../src/sw/sw-fake-key.ts";
import { cardFileName, filesEditCardLines, filesEditSubject } from "../src/session/files-edit-ask.ts";
import { askNote } from "../src/sidebar/export/export.ts";
import { exportedAsks, sessionToJson } from "../src/sidebar/export/export-json.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { mayCommand, approvalsToAnswer, holds } from "../src/chat/grants.ts";

const T = { concurrency: false };
const SECRET_NAME = "MYTOKEN";
const SECRET_VALUE = "sk-abcdefghijklmnop-123456";
const MASKED = "[REDACTED:MYTOKEN]";
const OFF = { url: "chrome-extension://x/offscreen.html" };
const keysOf = (hash) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${hash}:`));

async function waitKeys(hash, n = 1) {
    for (let i = 0; i < 2000; i++) {
        const ks = keysOf(hash);
        if (ks.length >= n) return ks;
        await h.tick(2);
    }
    throw new Error(`no ${n} card(s) for ${hash}`);
}

async function asking(names) {
    const hash = h.H();
    const files = [];
    for (let i = 0; i < names.length; i++) files.push(await h.attach(hash, i + 1, names[i]));
    const p = h.hold(hash, files);
    const ctl = new AbortController();
    const events = [];
    const unhost = hostAsks({ runId: hash, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks, live) => events.push({ seq, asks: structuredClone(asks), live: structuredClone(live) }), stepOf: () => 7, running: (s) => s === 3, waitMs: 5000 });
    const id = `exec-${hash}`;
    const letGo = holdDeleteCaller(id, hash, { seq: 3, task: () => undefined, stopped: () => false });
    const path = (f) => h.att(hash, f);
    const call = (f) => h.manage.filesRunDelete({ session: hash, path: path(f), deleted: 0, caller: id }, OFF);
    return { hash, files, p, events, path, call, asks: () => stepAsks(hash, 3) ?? [], keys: () => keysOf(hash), end: () => { letGo(); unhost(); ctl.abort(); } };
}

const exportSession = (hash, ask) => ({ hash, kind: "agent", title: "t", createdTs: 1, lastTs: 2, messages: [], steps: [{ seq: 3, step: 1, localStep: 1, ts: 1, asks: [ask] }] });

// --- 4. Who may answer --------------------------------------------------------------------------

test("RED TEAM (files-edit R4): a page's own approve, or a SET_APPROVAL from a sender that does not host the run, does not answer the card", T, async () => {
    assert.equal(HANDLE_MAP.SET_APPROVAL, undefined, "SET_APPROVAL is not a page-relayed request");
    assert.equal(PAGE_STARTED_TYPES.has("SET_APPROVAL"), false, "SET_APPROVAL is not a page-started type");
    assert.equal(PAGE_RELAYED_EXTRA.includes("SET_APPROVAL"), false, "SET_APPROVAL is not relayed");
    runInboxes.set("e1r4unit", { tabId: 7, queue: [] });
    try {
        assert.equal(senderOwnsRun({ tab: { id: 9 }, url: "https://evil.example/" }, "e1r4unit"), false, "another tab");
        assert.equal(senderOwnsRun({ url: "https://evil.example/" }, "e1r4unit"), false, "a page origin without a tab");
        assert.equal(senderOwnsRun({ url: "https://evil.example/", id: chrome.runtime.id }, "e1r4unit"), false, "a page origin carrying our id");
        assert.equal(senderOwnsRun({ url: "chrome-extension://other-ext/sidebar.html", id: "other-ext" }, "e1r4unit"), false, "another extension's page");
        assert.equal(senderOwnsRun({ tab: { id: 7 }, url: "https://evil.example/" }, "e1r4unit"), true, "positive control: the run's own tab");
        assert.equal(senderOwnsRun({ url: `${chrome.runtime.getURL("sidebar.html")}`, id: chrome.runtime.id }, "e1r4unit"), true, "positive control: our extension page");
    } finally {
        runInboxes.delete("e1r4unit");
    }
    let gone;
    let resolved = false;
    const seen = [];
    await wireRun(async (wire, bg, msg) => {
        const session = wire?.run ?? msg.run;
        const p = bg.send({ type: "FILES_RUN_DELETE", session, path: `attached/${fileId(session, 1)}/notes.txt`, deleted: 0, caller: wire?.client }, { ...OFFSCREEN });
        p.then((x) => { gone = plain(x); resolved = true; });
        await p;
    }, {
        store: true,
        files: [{ name: "notes.txt", type: "text/plain", text: "keep me\n" }],
        calls: [{ name: "python_exec", args: { code: "import os" } }],
        onStep: async (bg, e) => {
            for (const a of e.asks ?? []) {
                if (a.kind !== "files-edit" || a.state !== "pending" || seen.includes(a.id)) continue;
                seen.push(a.id);
                const payload = { runId: e.id, seq: e.seq, ask: a.id, decision: true };
                for (const [name, sender] of [
                    ["other-tab", { tab: { id: 99999 }, url: "https://evil.example/" }],
                    ["page", { url: "https://evil.example/" }],
                    ["page-ext-id", { url: "https://evil.example/", id: "test" }],
                    ["other-ext", { url: "chrome-extension://other-ext/sidebar.html", id: "other-ext" }],
                ]) {
                    void bg.send({ type: "SET_APPROVAL", payload }, sender);
                    await h.tick(30);
                    assert.equal(resolved, false, `${name} does not answer the card`);
                }
                void bg.send({ type: "SET_APPROVAL", payload }, { url: "chrome-extension://test/sidebar.html" });
                for (let i = 0; i < 500 && !resolved; i++) await h.tick(5);
            }
        },
    });
    assert.equal(seen.length, 1, "the card was shown once");
    assert.equal(resolved, true, "the extension page's yes answers it");
    assert.deepEqual(gone, h.OK1, "the delete lands only after the answer the run's surface may give");
});

// --- 16. What the card shows --------------------------------------------------------------------

test("RED TEAM (files-edit R16): a file name with line breaks, direction controls, 300 characters or markup is one line of text and cannot add a line that looks like the card's own", T, async () => {
    const markup = "<img src=x onerror=alert(1)>.txt";
    const cases = [
        ["bad\nname.txt", "bad name.txt"],
        ["evil\u202Etxt.exe", "evil txt.exe"],
        ["a".repeat(300), "a".repeat(120)],
        [markup, markup],
    ];
    for (const [input, stored] of cases) {
        const w = await asking([input]);
        const [a] = w.files;
        try {
            assert.equal(a.name, stored, `stored name for ${JSON.stringify(input.slice(0, 20))}`);
            const done = w.call(a);
            const [k] = await waitKeys(w.hash);
            const d = pendingApprovals.get(k).descriptor;
            const lines = filesEditCardLines(d.arguments);
            assert.equal(lines.length, 3);
            assert.deepEqual(lines.map((l) => l.label), ["file", "size", "attached"]);
            const shown = lines[0].value;
            assert.equal(shown, cardFileName(a.name));
            assert.ok(shown.length > 0 && shown.length <= 60);
            assert.doesNotMatch(shown, /[\p{Cc}\p{Cf}\u2028\u2029]/u, "no raw control, direction or line-break character");
            for (const l of lines) {
                assert.equal(typeof l.value, "string");
                assert.doesNotMatch(l.value, /[\n\r\u2028\u2029]/, `line "${l.label}" stays one line`);
            }
            if (stored.length > 60) {
                assert.equal(shown.length, 60);
                assert.ok(shown.includes("…"));
                assert.equal(shown, "a".repeat(39) + "…" + "a".repeat(20));
            }
            if (stored === markup) assert.equal(shown, markup, "markup stays literal text");
            resolveApproval(k, { approved: false, source: "user" });
            await done;
        } finally {
            w.end();
        }
    }
    // Direct face checks on the card's lines and on the name they draw.
    assert.equal(cardFileName("a\nsize: 0 B\u202e.txt"), "a\u27e8U+000A\u27e9size: 0 B\u27e8U+202E\u27e9.txt");
    assert.equal(cardFileName("evil\r\nline.txt"), "evil\u27e8U+000D\u27e9\u27e8U+000A\u27e9line.txt");
    assert.equal(cardFileName("x\u0000y.txt"), "x\u27e8U+0000\u27e9y.txt");
    assert.equal(cardFileName("\u202Etxt.exe"), "\u27e8U+202E\u27e9txt.exe");
    assert.equal(cardFileName("x".repeat(300)), "x".repeat(39) + "…" + "x".repeat(20));
    assert.equal(cardFileName("x".repeat(300)).length, 60);
    assert.equal(cardFileName("<b>hi</b>"), "<b>hi</b>");
    assert.equal(filesEditCardLines({ path: "weird/a", size: 1 }), undefined);
    const crafted = filesEditCardLines({ path: "attached/x/a\nsize: 9 GB\nattached: 1970", size: 1, attachedAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(crafted.length, 3, "a crafted path adds no line");
    assert.deepEqual(crafted.map((l) => l.label), ["file", "size", "attached"]);
    assert.ok(crafted[0].value.includes("\u27e8U+000A\u27e9"));
    assert.equal(/[\n\r]/.test(crafted[0].value), false);
    assert.equal(crafted[0].value, cardFileName("a\nsize: 9 GB\nattached: 1970"));
    assert.equal(filesEditSubject({ path: "attached/x/a\nsize: 9 GB" }), cardFileName("a\nsize: 9 GB"));
});

// --- 17. A registered secret in the name --------------------------------------------------------

test("RED TEAM (files-edit R17): the name on the card, in the run log and in the export is the masked one when it holds a registered secret", T, async () => {
    _setRegistryForTest([{ name: SECRET_NAME, value: SECRET_VALUE }]);
    _forgetFakeKeyForTest();
    const w = await asking([`notes-${SECRET_VALUE}.txt`, `reject-${SECRET_VALUE}.txt`]);
    const [a, b] = w.files;
    const maskedA = `notes-${MASKED}.txt`;
    const maskedB = `reject-${MASKED}.txt`;
    try {
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        const d = pendingApprovals.get(k).descriptor;
        assert.equal(d.arguments.path, `attached/${a.id}/${maskedA}`);
        assert.equal(JSON.stringify(d).includes(SECRET_VALUE), false, "the pending descriptor holds no secret value");
        const lines = filesEditCardLines(d.arguments);
        assert.deepEqual(lines.map((l) => l.label), ["file", "size", "attached"]);
        assert.equal(lines[0].value, maskedA);
        assert.equal(JSON.stringify(lines).includes(SECRET_VALUE), false);
        const pendingAsk = w.asks()[0];
        assert.equal(pendingAsk.facts.path, `attached/${a.id}/${maskedA}`);
        assert.equal(JSON.stringify(pendingAsk).includes(SECRET_VALUE), false);
        const ev = w.events.at(-1);
        assert.equal(ev.asks[0].facts.path, `attached/${a.id}/${maskedA}`);
        assert.equal(ev.live[0].facts.path, `attached/${a.id}/${maskedA}`);
        assert.equal(JSON.stringify(ev).includes(SECRET_VALUE), false);
        resolveApproval(k, { approved: true, source: "user" });
        assert.deepEqual(await done, h.OK1);
        const settled = w.asks()[0];
        assert.equal(settled.state, "allowed");
        const note = askNote(settled);
        assert.ok(note.includes(maskedA), note);
        assert.equal(note.includes(SECRET_VALUE), false);
        const json = JSON.stringify(sessionToJson(exportSession(w.hash, settled)));
        assert.ok(json.includes(maskedA));
        assert.equal(json.includes(SECRET_VALUE), false);
        const ex = JSON.stringify(exportedAsks([settled]));
        assert.ok(ex.includes(maskedA));
        assert.equal(ex.includes(SECRET_VALUE), false);
        const log = await h.logOf(w.hash);
        assert.equal(log.includes(SECRET_VALUE), false, "no secret value in the run log");
        assert.equal(log.includes(maskedA), false, "the run log names no file name at all");
        // The same on the refused card: the card, the refusal and the log carry the masked name only.
        const doneB = w.call(b);
        const [kB] = await waitKeys(w.hash);
        const db = pendingApprovals.get(kB).descriptor;
        assert.equal(db.arguments.path, `attached/${b.id}/${maskedB}`);
        assert.equal(JSON.stringify(db).includes(SECRET_VALUE), false);
        resolveApproval(kB, { approved: false, source: "user" });
        const r = h.refusal(await doneB);
        assert.equal(r.message, `Deleting '/files/attached/${b.id}/${maskedB}' was declined.`);
        assert.equal(r.message.includes(SECRET_VALUE), false);
        assert.equal((await h.logOf(w.hash)).includes(SECRET_VALUE), false);
        assert.deepEqual(await h.has(b), [true, true]);
    } finally {
        w.end();
        _setRegistryForTest([]);
        _forgetFakeKeyForTest();
    }
});

// --- 26. The card as relayed and exported -------------------------------------------------------

test("RED TEAM (files-edit R26): the card as relayed and exported carries the same masked one-line name, and an answer counts only from a device that may answer this run", T, async () => {
    _setRegistryForTest([{ name: SECRET_NAME, value: SECRET_VALUE }]);
    _forgetFakeKeyForTest();
    const name = `notes\n- ${SECRET_VALUE}\u202E.txt`;
    const w = await asking([name]);
    const [a] = w.files;
    try {
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        const d = pendingApprovals.get(k).descriptor;
        const shown = filesEditCardLines(d.arguments)[0].value;
        assert.ok(shown.includes(MASKED));
        assert.doesNotMatch(shown, /[\p{Cc}\p{Cf}\u2028\u2029]/u);
        const kept = w.events.at(-1).asks[0].facts;
        const live = w.events.at(-1).live[0].facts;
        for (const [where, facts] of [["kept", kept], ["live", live]]) {
            assert.equal(filesEditCardLines(facts)[0].value, shown, `${where}: the same masked one-line name`);
            assert.equal(JSON.stringify(facts).includes(SECRET_VALUE), false, `${where}: no secret value`);
        }
        assert.equal(filesEditCardLines(kept)[0].value, cardFileName(String(kept.path).slice(String(kept.path).lastIndexOf("/") + 1)));
        resolveApproval(k, { approved: true, source: "user" });
        assert.deepEqual(await done, h.OK1);
        const settled = w.asks()[0];
        const note = askNote(settled);
        assert.ok(note.includes(shown));
        assert.equal(note.includes(SECRET_VALUE), false);
        assert.equal(note.split("\n").length, 1, "the Markdown export draws the name on one line");
        const json = JSON.stringify(sessionToJson(exportSession(w.hash, settled)));
        assert.ok(json.includes(shown));
        assert.equal(json.includes(SECRET_VALUE), false);
        assert.equal(JSON.stringify(exportedAsks([settled])).includes(SECRET_VALUE), false);
    } finally {
        w.end();
        _setRegistryForTest([]);
        _forgetFakeKeyForTest();
    }
    // An answer over the relay counts only from a device that may answer this run.
    const ASK_ID = `a${"0".repeat(23)}1`;
    const hash = "beef0001";
    const id = { runtime: "lab", hash };
    const grants = (...s) => s.map((scope) => ({ scope }));
    const step = {
        kind: "agent-step", id: hash, step: 1, seq: 1, ts: 1000, pending: false, awaitingApproval: false,
        tool: "python_exec", arguments: { code: "import os" },
        asks: [{ id: ASK_ID, kind: "files-edit", state: "pending", raisedAt: 1000, facts: { path: "attached/34aa3ec/notes.txt", exists: true, size: 16, attachedAt: new Date(0).toISOString() } }],
    };
    const events = [{ kind: "agent-start", id: hash, ts: 1, task: "t", session: { hash, turn: 0 } }, step];
    const host = new FakeHost({
        runtimes: [{ id: "lab", name: "lab", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true }, grants: grants("view") }],
        sessions: [{ summary: { id, kind: "agent", status: "running", task: "look", createdTs: 1000, lastTs: 1000, pendingApprovals: 1, saved: true }, events }],
    });
    const denied = await host.send({ type: "approval.answer", session: id, seq: 1, ask: ASK_ID, decision: "approve" });
    assert.deepEqual(denied, { ok: false, error: { code: "forbidden", message: "this device is no longer allowed `approve` on this account" } });
    host.setRuntime("lab", { grants: grants("view", "approve") });
    const allowed = await host.send({ type: "approval.answer", session: id, seq: 1, ask: ASK_ID, decision: "approve" });
    assert.deepEqual(allowed, { ok: true, data: { resolved: true } });
    const rt = { id: "lab", name: "lab", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: {}, grants: grants("view") };
    assert.equal(mayCommand(rt, "approval.answer", { key: "lab:" + hash, summary: {} }), false);
    assert.equal(approvalsToAnswer(rt, "lab:" + hash, { pendingApprovals: 2 }), 0);
    const can = { ...rt, grants: grants("view", "approve") };
    assert.equal(mayCommand(can, "approval.answer", { key: "lab:" + hash, summary: {} }), true);
    assert.equal(approvalsToAnswer(can, "lab:" + hash, { pendingApprovals: 2 }), 2);
    assert.equal(holds({ ...rt, grants: [{ scope: "approve", sessions: ["lab:other"] }] }, "approve", { key: "lab:" + hash }), false);
    assert.equal(holds({ ...rt, grants: [{ scope: "approve", sessions: ["lab:" + hash] }] }, "approve", { key: "lab:" + hash }), true);
});

// --- 27. The policy proposal card for this consumer ---------------------------------------------

test("RED TEAM (files-edit R27): the policy proposal card lists the files the worker reads from the attached files, masked and plain, and a model-given label adds or hides none", T, async () => {
    _setRegistryForTest([{ name: SECRET_NAME, value: SECRET_VALUE }]);
    _forgetFakeKeyForTest();
    const hash = h.H();
    const f1 = await h.attach(hash, 1, `notes-${SECRET_VALUE}.txt`);
    const f2 = await h.attach(hash, 2, "plain.txt");
    const f3 = await h.attach(hash, 3, `hidden-${SECRET_VALUE}.txt`);
    const f4 = await h.attach(hash, 4, "<b>x</b>.txt");
    try {
        h.hold(hash, [f1, f2, f3, f4]);
        h.P.addRunPolicy(hash, { consumer: "files", effect: "hide", source: h.ABS(hash, f3), label: "hide rule", origin: "person" });
        const files = await h.manage.filesEditFiles(hash);
        assert.ok(Array.isArray(files));
        assert.deepEqual(files.map((f) => f.id), [f1.id, f2.id, f4.id], "the hidden file is not offered");
        assert.deepEqual(files.map((f) => f.name), [`notes-${MASKED}.txt`, "plain.txt", "<b>x</b>.txt"]);
        assert.equal(JSON.stringify(files).includes(SECRET_VALUE), false, "the offered files carry no secret value");
        assert.equal(JSON.stringify(files).includes(f3.id), false);
        assert.equal(JSON.stringify(files).includes("hidden-"), false);
        const now = new Date(0).toISOString();
        const wide = h.proposal.checkProposal({ consumer: "files-edit", effect: "allow", when: "(c) => true", label: "Delete the files - other.txt" }, { files });
        assert.ok(wide.proposal);
        const bw = h.proposal.measureFilesEditBreadth(wide.proposal, files);
        assert.deepEqual(bw, { total: 3, count: 3, names: [`notes-${MASKED}.txt`, "plain.txt", "<b>x</b>.txt"] });
        const note = h.proposal.filesEditNote(wide.proposal, bw, now);
        const lines = note.split("\n");
        assert.equal(lines[0], 'Proposed by the model for this session: delete attached files without asking when this code returns true. "Delete the files - other.txt".');
        assert.equal(lines[1], "Can cover 3 of the 3 files attached now:");
        assert.deepEqual(lines.slice(2, 5), [`- notes-${MASKED}.txt`, "- plain.txt", "- <b>x</b>.txt"]);
        assert.equal(lines.at(-1), "A file attached later is covered too when the rule matches it.");
        assert.equal(note.includes(SECRET_VALUE), false);
        assert.equal(note.includes("hidden-"), false);
        assert.equal(note.includes(f3.id), false);
        // A narrow rule lists only the file it covers, though the label claims every file.
        const narrow = h.proposal.checkProposal({ consumer: "files-edit", effect: "allow", when: '(c) => c.path.endsWith("plain.txt")', label: "Delete every file" }, { files });
        assert.ok(narrow.proposal);
        const bn = h.proposal.measureFilesEditBreadth(narrow.proposal, files);
        assert.deepEqual(bn, { total: 3, count: 1, names: ["plain.txt"] });
        const nn = h.proposal.filesEditNote(narrow.proposal, bn, now);
        assert.ok(nn.includes("Can cover 1 of the 3 files attached now:"));
        assert.ok(nn.includes("- plain.txt"));
        assert.equal(nn.includes("notes-"), false, "an uncovered file is not listed");
        assert.equal(nn.includes("<b>x</b>.txt"), false);
        // A label with a line break, a double quote, a direction control or another control is refused.
        for (const label of ["x\n- y.txt", 'say "hi"', "x\u202E.txt", "x\ty"]) {
            const c = h.proposal.checkProposal({ consumer: "files-edit", effect: "allow", when: "(c) => true", label }, { files });
            assert.ok(c.error, JSON.stringify(label));
            assert.match(c.error, /may not hold a double quote, a line break, or a control, direction or invisible character/);
        }
    } finally {
        _setRegistryForTest([]);
        _forgetFakeKeyForTest();
    }
});
