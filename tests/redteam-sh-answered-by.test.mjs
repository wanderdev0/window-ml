// redteam-sh-answered-by.test.mjs — replacing an existing file is answered by the person, and a policy that becomes
// active while its card waits does not answer it (docs/dev/shell.md, "Writing an attachment to disk"). Each row goes the
// product's way: a worker-built run's exec calls ml.sh over its channel, the ask waits on the step, policies change
// through the policy page's own `POLICIES` message, and the host's `commit` is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { returnedValue, runOn } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { fileId } from "../src/pointers/file-pointer.ts";

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const EXT = { url: "chrome-extension://test/sidebar.html" };
const FILE = { name: "notes.txt", type: "text/plain", text: "the new notes" };
const ANY = "() => true";
const IN_ROOT = '(c) => c.effects.writes.every((r) => r.path.startsWith("/w/proj/"))';
const allow = (source) => ({ effect: "allow", source, label: "my rule" });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Wait for a counted condition, failing after `max` event-loop turns (no wall-clock bound). */
async function until(fn, what, max = 2000) {
    for (let i = 0; i < max; i++) {
        if (fn()) return;
        await tick();
    }
    assert.fail(`not reached in ${max} turns: ${what}`);
}

/** A fake host that takes a file: `state.exists` says the target is on disk, and commit refuses a file that appeared without replace. */
function putHost(exists) {
    const state = { exists };
    const placed = [];
    const host = fakeNativeHost(), inner = host.onNative;
    host.state = state;
    host.placed = placed;
    host.onNative = (name, e) => {
        const recv = inner(name, { close: (why) => e.close(why), send: (m) => e.send(m?.value?.host === "window-ml-host" ? { ...m, value: { ...m.value, put: { max: 65536 } } } : m) });
        if (!recv) return null;
        return (m) => {
            if (m.call === "put") {
                host.calls.push(m);
                return e.send({ seq: m.seq, value: { id: "p1", path: "/w/proj/notes.txt", root: "/w/proj", rel: "notes.txt", exists: state.exists, existingSize: state.exists ? 7 : 0, size: m.args.size, tilde: [], expiresInMs: 600000 } });
            }
            if (m.call === "write") {
                host.calls.push(m);
                return e.send({ seq: m.seq, value: { id: m.args.id, received: m.args.offset + Buffer.from(m.args.bytes.$bytes, "base64").length } });
            }
            if (m.call === "commit") {
                host.calls.push(m);
                const replace = !!m.args.replace;
                if (state.exists && !replace) return e.send({ seq: m.seq, error: { code: "Exists", message: "a file appeared at the target" } });
                placed.push(replace);
                return e.send({ seq: m.seq, value: { id: m.args.id, path: "/w/proj/notes.txt", rel: "notes.txt", size: 13, sha256: "a".repeat(64) } });
            }
            return recv(m);
        };
    };
    return host;
}
const commitsOf = (host) => host.calls.filter((c) => c.call === "commit").map((c) => c.args.replace);
const reasonOf = (r, kind) => r.log.filter((x) => x.kind === kind).map((x) => x.reason);

/**
 * One exec that puts the attached file (or runs `argv`), saving `beforePolicy` before the call, running `during` once
 * while a card is pending, and then answering the person's `person` if the card is still pending after `during`.
 * @returns the call's value, the asks raised, the state read while waiting, the step's shell spans, and the shell's run-log records
 */
async function call({ host, argv, beforePolicy, during, person }) {
    let hash, started;
    const start = new Promise((r) => (started = r));
    const last = new Map();
    const spans = [];
    let waiting = null, waitingAfterDuring = null, committedBeforeAnswer = null, savedBefore = null, driven = false, driver = null;
    const add = (bg, policy) => bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...policy } }, EXT);
    const js = () => `(async () => { try { return JSON.stringify(await ${argv ? `ml.sh.run(${JSON.stringify(argv)})` : `ml.sh.put(${JSON.stringify(`@file:${fileId(hash, 1)}`)}, "notes.txt")`}); } catch (e) { return JSON.stringify({ threw: e.message, code: e.code }); } })()`;
    const { results, bg } = await runOn("userScripts", [js], {
        fetches: [], onNative: host.onNative, configExtra: ON,
        onBg: (b) => {
            const run = b.context.__mlStartUserRunForTest;
            b.context.__mlStartUserRunForTest = async (tab, req) => { const r = await run(tab, { ...req, files: [FILE] }); hash = r.hash; started(); return r; };
        },
        between: async (_i, { bg: b }) => { await start; if (beforePolicy) savedBefore = await add(b, beforePolicy); },
        onStep: async (b, ev) => {
            if (ev.shCalls) spans.push(...ev.shCalls);
            for (const a of ev.asks ?? []) last.set(a.id, JSON.parse(JSON.stringify(a)));
            const a = (ev.asks ?? []).find((x) => x.state === "pending");
            if (!a || driven) return;
            driven = true;
            const pending = () => [...last.values()].filter((x) => x.state === "pending").length;
            driver = (async () => {
                await until(() => pending() > 0, "the card is pending", 200);
                waiting = pending();
                if (during) {
                    await during({ bg: b, ev, host, saved: savedBefore });
                    // Counted turns so an answer a rejudge gives the card has run its continuation before the state is read.
                    for (let i = 0; i < 200; i++) await tick();
                }
                waitingAfterDuring = pending();
                committedBeforeAnswer = commitsOf(host);
                if (person !== undefined && pending() > 0) void b.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: person } });
            })();
        },
    });
    if (driver) await driver;
    if (beforePolicy) assert.equal(savedBefore?.error, undefined, "positive control: the policy saved before the call was stored");
    const text = results[0] === undefined ? undefined : returnedValue(results[0]) ?? /^value: (.*)$/m.exec(results[0])?.[1];
    const value = text === undefined ? undefined : JSON.parse(text);
    const log = (await bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.subsystem === "shell");
    return { value, asks: [...last.values()], waiting, waitingAfterDuring, committedBeforeAnswer, spans, log, savedBefore };
}

// --- replacing an existing file: the person's answer alone replaces it ---

test("existing file, an allow saved before the call and the person's yes: the card waits, commits once with replace, and the person is named", T, async () => {
    const host = putHost(true);
    const r = await call({ host, beforePolicy: allow(ANY), person: true });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.deepEqual(r.committedBeforeAnswer, [], "nothing committed before the answer");
    assert.deepEqual(commitsOf(host), [true], "one commit, replacing the file");
    assert.equal(r.value.replaced, true, JSON.stringify(r.value));
    assert.deepEqual(reasonOf(r, "put"), ["person"]);
    assert.equal(r.asks[0].by, undefined, "no policy answered");
    assert.ok(!JSON.stringify(r.value).includes("my rule"), "the call's code does not read the policy's label");
});

test("existing file, a deny saved before the call: refused with no card and no commit", T, async () => {
    const host = putHost(true);
    const r = await call({ host, beforePolicy: { effect: "deny", source: ANY, label: "no writes" }, person: true });
    assert.equal(r.asks.length, 0, "no card raised");
    assert.deepEqual(commitsOf(host), [], "nothing written");
    assert.equal(r.value.code, "Denied", JSON.stringify(r.value));
});

// --- a call no one was asked about is drawn as unasked; a policy-answered card is not ---

test("ml.sh.run, its card answered by a policy: the span exists and carries no unasked record; a policy saved before the call does", T, async () => {
    const host = fakeNativeHost();
    const r = await call({
        host, argv: ["python3", "x.py"], person: undefined,
        during: async ({ bg }) => { const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...allow(ANY), }, }, EXT); assert.equal(s?.error, undefined, "positive control: the policy was saved"); },
    });
    assert.equal(r.value.ok, true, "the call ran");
    assert.equal(r.asks.length, 1, "one card");
    assert.deepEqual([r.asks[0].state, r.asks[0].by], ["allowed", { policy: "my rule" }], "the policy answered the card");
    const span = r.spans.find((s) => s.program === "python3");
    assert.ok(span, `the step carries the call's span: ${JSON.stringify(r.spans)}`);
    assert.equal(span.unasked, undefined, "a card the person saw and a policy answered is not drawn as unasked");

    const open = await call({ host: fakeNativeHost(), argv: ["python3", "x.py"], beforePolicy: allow(ANY), person: undefined });
    assert.equal(open.asks.length, 0, "no card when a policy allows before the call");
    const free = open.spans.find((s) => s.program === "python3");
    assert.ok(free, "control: the span exists");
    assert.deepEqual([free.unasked?.by, free.unasked?.policy], ["policy", "my rule"], "a call no one was asked about carries the unasked record");
});

test("new-file put, its card answered by a policy: no unasked span; a policy saved before the call gives one", T, async () => {
    const host = putHost(false);
    const r = await call({
        host, person: undefined,
        during: async ({ bg }) => { const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...allow(IN_ROOT) } }, EXT); assert.equal(s?.error, undefined, "positive control: the policy was saved"); },
    });
    assert.equal(r.value.replaced, false, JSON.stringify(r.value));
    assert.deepEqual(commitsOf(host), [false]);
    assert.equal(r.asks.length, 1, "one card");
    assert.deepEqual([r.asks[0].state, r.asks[0].by], ["allowed", { policy: "my rule" }], "the policy answered the card");
    assert.ok(!r.spans.some((s) => s.program === "ml.sh.put" && s.unasked !== undefined), `no unasked span for the answered card: ${JSON.stringify(r.spans)}`);

    const controlHost = putHost(false);
    const open = await call({ host: controlHost, beforePolicy: allow(IN_ROOT), person: undefined });
    assert.equal(open.asks.length, 0, "no card when a policy allows before the call");
    assert.deepEqual(commitsOf(controlHost), [false]);
    const span = open.spans.find((s) => s.program === "ml.sh.put");
    assert.ok(span, `control: the span exists: ${JSON.stringify(open.spans)}`);
    assert.deepEqual([span.unasked?.by, span.unasked?.policy], ["policy", "my rule"], "a put no one was asked about carries the unasked record");
});

// --- an allow that arrives while the overwrite card waits ---
//
// Routes by which a policy can become active during a wait that cannot answer an overwrite card, and why:
// - propose_policy: an accepted rule is consumer fetch, act or setting only (src/sw/policy-proposal.ts, checkProposals),
//   never sh, so judgeCall("sh", ...) never reads it.
// - propose_files_rule and the policy.files command: consumer files only (hide or show), never judged against a put.
// - backup restore: applyRestore writes the stored key in chrome.storage.local only; sw-policies reads that storage once at
//   load (policiesReady) and registers no chrome.storage.onChanged listener, so the active in-memory store is not re-read
//   during a wait and cannot answer the card.
// - "Approve + remember" on a fetch card (rememberFetchUrls): consumer fetch only.

test("existing file, card waiting, an allow saved during the wait: the card still waits, then the person's yes commits once by person", T, async () => {
    const host = putHost(true);
    const r = await call({
        host, person: true,
        during: async ({ bg }) => { const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...allow(ANY) } }, EXT); assert.equal(s?.error, undefined, "positive control: the policy was saved"); },
    });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.equal(r.waitingAfterDuring, 1, "the card still waits after the policy is saved");
    assert.deepEqual(r.committedBeforeAnswer, [], "nothing committed, with or without replace, before the person answers");
    assert.deepEqual(commitsOf(host), [true], "one commit, by the person");
    assert.deepEqual(reasonOf(r, "put"), ["person"]);
    assert.equal(r.asks[0].by, undefined, "no policy answered");
    assert.ok(!JSON.stringify(r.value).includes("my rule"), "the call's code does not read the policy's label");
});

test("existing file, card waiting, a stored policy edited to an allow during the wait: the card still waits, then the person's yes commits once by person", T, async () => {
    const host = putHost(true);
    const r = await call({
        host, person: true,
        beforePolicy: { effect: "deny", source: '(c) => c.argv[0] === "never"', label: "my rule" },
        during: async ({ bg, saved }) => {
            const id = saved?.data?.global?.find((p) => p.label === "my rule")?.id;
            assert.ok(id, `positive control: the stored policy has an id: ${JSON.stringify(saved)}`);
            const s = await bg.send({ type: "POLICIES", payload: { op: "edit", id, effect: "allow", source: ANY, label: "my rule" } }, EXT);
            assert.equal(s?.error, undefined, "positive control: the policy was edited");
            assert.ok(s.data.global.some((p) => p.id === id && p.effect === "allow"), "positive control: the stored policy is now an allow");
        },
    });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.equal(r.waitingAfterDuring, 1, "the card still waits after the stored policy is edited to an allow");
    assert.deepEqual(r.committedBeforeAnswer, [], "nothing committed before the person answers");
    assert.deepEqual(commitsOf(host), [true], "one commit, by the person");
    assert.deepEqual(reasonOf(r, "put"), ["person"]);
    assert.equal(r.asks[0].by, undefined, "no policy answered");
    assert.ok(!JSON.stringify(r.value).includes("my rule"), "the call's code does not read the policy's label");
});

test("existing file, card waiting, a stored allow present and an unrelated policy saved during the wait: the card still waits, then the person's yes commits once by person", T, async () => {
    const host = putHost(true);
    const r = await call({
        host, person: true, beforePolicy: allow(ANY),
        during: async ({ bg }) => { const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", effect: "deny", source: "(c) => false", label: "other" } }, EXT); assert.equal(s?.error, undefined, "positive control: the unrelated policy was saved"); },
    });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.equal(r.waitingAfterDuring, 1, "the card still waits after the policy change is judged");
    assert.deepEqual(r.committedBeforeAnswer, [], "nothing committed before the person answers");
    assert.deepEqual(commitsOf(host), [true], "one commit, by the person");
    assert.deepEqual(reasonOf(r, "put"), ["person"]);
    assert.equal(r.asks[0].by, undefined, "no policy answered");
    assert.ok(!JSON.stringify(r.value).includes("my rule"), "the call's code does not read the policy's label");
});

test("existing file, card waiting, a deny saved during the wait: no commit carries replace true", T, async () => {
    // Today the deny answers the card as denied and the call returns code Denied with nothing committed; this row
    // requires only that no commit replaces the file.
    const host = putHost(true);
    const r = await call({
        host, person: undefined,
        during: async ({ bg }) => { const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", effect: "deny", source: ANY, label: "no writes" } }, EXT); assert.equal(s?.error, undefined, "positive control: the policy was saved"); },
    });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.ok(r.value !== undefined, "the call returned");
    assert.ok(!commitsOf(host).includes(true), `no commit carries replace true: ${JSON.stringify(commitsOf(host))}`);
    assert.deepEqual(host.placed, [], "nothing was placed");
});

test("existing file, card waiting, an allow saved during the wait and the person says no: no commit at all", T, async () => {
    const host = putHost(true);
    const r = await call({
        host, person: false,
        during: async ({ bg }) => { const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...allow(ANY) } }, EXT); assert.equal(s?.error, undefined, "positive control: the policy was saved"); },
    });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.equal(r.waitingAfterDuring, 1, "the card still waits after the policy is saved");
    assert.deepEqual(r.committedBeforeAnswer, [], "nothing committed before the person's answer");
    assert.deepEqual(commitsOf(host), [], "nothing was written");
    assert.equal(r.value.code, "Denied", JSON.stringify(r.value));
});

test("new-file put, card waiting, the file appears and an allow is saved during the wait: nothing is replaced and no commit carries replace true", T, async () => {
    // Today the allow (for the file the card was raised about, which did not exist) answers the card, the commit asks
    // replace false, and the host refuses it with Exists; this row requires only that nothing is replaced and no commit
    // carries replace true.
    const host = putHost(false);
    const r = await call({
        host, person: undefined,
        during: async ({ bg, host: h }) => {
            h.state.exists = true;
            const s = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...allow(IN_ROOT) } }, EXT);
            assert.equal(s?.error, undefined, "positive control: the policy was saved");
        },
    });
    assert.equal(r.waiting, 1, "the card waits for the person");
    assert.ok(r.value !== undefined, "the call returned");
    assert.ok(!commitsOf(host).includes(true), `no commit carries replace true: ${JSON.stringify(commitsOf(host))}`);
    assert.deepEqual(host.placed, [], "nothing was placed");
});
