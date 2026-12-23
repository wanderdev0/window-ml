// sh-answered-by.test.mjs — replacing an existing file is answered by the person, and a verdict names who answered
// (docs/dev/shell.md). Each row goes the product's way: a worker-built run's exec calls ml.sh over its channel, the ask
// waits on the step, a policy is saved through the policy page's own `POLICIES` message, and the host's `commit` is read.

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
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/** A fake host that also takes a file: `exists` says the target is on disk already. */
function putHost(exists) {
    const host = fakeNativeHost(), inner = host.onNative;
    host.onNative = (name, e) => {
        const recv = inner(name, { close: (why) => e.close(why), send: (m) => e.send(m?.value?.host === "window-ml-host" ? { ...m, value: { ...m.value, put: { max: 65536 } } } : m) });
        if (!recv) return null;
        const values = {
            put: (a) => ({ id: "p1", path: `/w/proj/${a.path}`, root: "/w/proj", rel: a.path, exists, existingSize: exists ? 7 : 0, size: a.size, tilde: [], expiresInMs: 600000 }),
            write: (a) => ({ id: a.id, received: a.offset + Buffer.from(a.bytes.$bytes, "base64").length }),
            commit: (a) => ({ id: a.id, path: "/w/proj/notes.txt", rel: "notes.txt", size: 13, sha256: "a".repeat(64) }),
        };
        return (m) => {
            if (!values[m.call]) return recv(m);
            host.calls.push(m);
            return e.send({ seq: m.seq, value: values[m.call](m.args ?? {}) });
        };
    };
    return host;
}
const commitsOf = (host) => host.calls.filter((c) => c.call === "commit").map((c) => c.args.replace);

/**
 * One exec that puts the attached file (or runs `argv`), with a policy saved before the call or while its card waits.
 * @param o `person`: the person's answer to a card still waiting after that
 * @returns the call's value, the asks raised, how many still waited after the policy, the commits by then, the shell's run-log records and the step's spans
 */
async function call({ host, argv, policy, when, person }) {
    let hash, started;
    const start = new Promise((r) => (started = r));
    const last = new Map();
    let spans = [];
    let waiting = null, committedBeforeAnswer = null, saved = null;
    const add = async (bg) => { saved = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", ...policy } }, EXT); };
    const js = () => `(async () => { try { return JSON.stringify(await ${argv ? `ml.sh.run(${JSON.stringify(argv)})` : `ml.sh.put(${JSON.stringify(`@file:${fileId(hash, 1)}`)}, "notes.txt")`}); } catch (e) { return JSON.stringify({ threw: e.message, code: e.code }); } })()`;
    const { results, bg } = await runOn("userScripts", [js], {
        fetches: [], onNative: host.onNative, configExtra: ON,
        onBg: (b) => {
            const run = b.context.__mlStartUserRunForTest;
            b.context.__mlStartUserRunForTest = async (tab, req) => { const r = await run(tab, { ...req, files: [FILE] }); hash = r.hash; started(); return r; };
        },
        between: async (_i, { bg: b }) => { await start; if (when === "before") await add(b); },
        onStep: async (b, ev) => {
            if (ev.shCalls) spans = JSON.parse(JSON.stringify(ev.shCalls));
            for (const a of ev.asks ?? []) last.set(a.id, JSON.parse(JSON.stringify(a)));
            const a = (ev.asks ?? []).find((x) => x.state === "pending");
            if (!a || waiting !== null) return;
            waiting = -1;
            void (async () => {
                if (when === "waiting") { await add(b); await flush(); }
                waiting = [...last.values()].filter((x) => x.state === "pending").length;
                committedBeforeAnswer = commitsOf(host);
                if (waiting) void b.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: person } });
            })();
        },
    });
    if (policy) assert.equal(saved?.error, undefined, "positive control: the policy was saved");
    const value = JSON.parse(returnedValue(results[0]) ?? /^value: (.*)$/m.exec(results[0])?.[1] ?? "null");
    const log = (await bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.subsystem === "shell");
    return { value, asks: [...last.values()], waiting: waiting ?? 0, committedBeforeAnswer, log, spans };
}
const reasonOf = (r, kind) => r.log.filter((x) => x.kind === kind).map((x) => x.reason);
const allow = (source) => ({ effect: "allow", source, label: "my rule" });

// --- an existing file: the person's answer alone replaces it ---

for (const [name, source] of [["every call", ANY], ["writes in the root", IN_ROOT]]) for (const when of ["before", "waiting"]) {
    test(`existing file, an allow for ${name} saved ${when === "before" ? "before the call" : "while the card waits"}: the card stays, and a no writes nothing`, T, async () => {
        const host = putHost(true);
        const r = await call({ host, policy: allow(source), when, person: false });
        assert.equal(r.asks.length, 1, "one card");
        assert.deepEqual(r.committedBeforeAnswer, [], "no commit, with or without replace, before the person answers");
        assert.equal(r.waiting, 1, "the card waits for the person");
        assert.deepEqual(commitsOf(host), [], "nothing was written");
        assert.equal(r.value.code, "Denied");
    });
}

test("existing file, an allow saved while the card waits, then the person's yes: replaced, and the person is named", T, async () => {
    const host = putHost(true);
    const r = await call({ host, policy: allow(ANY), when: "waiting", person: true });
    assert.deepEqual(r.committedBeforeAnswer, [], "nothing before the answer");
    assert.deepEqual(commitsOf(host), [true]);
    assert.deepEqual(reasonOf(r, "put"), ["person"]);
    assert.equal(r.asks[0].by, undefined);
});

test("existing file, a deny saved while the card waits: it answers the card, and nothing is written", T, async () => {
    const host = putHost(true);
    const r = await call({ host, policy: { effect: "deny", source: ANY, label: "no writes" }, when: "waiting", person: true });
    assert.equal(r.waiting, 0);
    assert.deepEqual(r.asks.map((a) => [a.state, a.by]), [["denied", { policy: "no writes" }]]);
    assert.deepEqual(commitsOf(host), []);
    assert.equal(r.value.code, "Denied");
});

// --- a new file: a policy may answer, and is named ---

test("new file, an allow saved before the call: no card, no replace, and the policy is named", T, async () => {
    const host = putHost(false);
    const r = await call({ host, policy: allow(IN_ROOT), when: "before", person: false });
    assert.equal(r.asks.length, 0);
    assert.deepEqual(commitsOf(host), [false]);
    assert.deepEqual(reasonOf(r, "put"), ["policy"]);
});

test("new file, an allow saved while the card waits: it answers the card, no replace, and the policy is named", T, async () => {
    const host = putHost(false);
    const r = await call({ host, policy: allow(IN_ROOT), when: "waiting", person: false });
    assert.deepEqual(r.asks.map((a) => [a.state, a.by]), [["allowed", { policy: "my rule" }]]);
    assert.deepEqual(commitsOf(host), [false]);
    assert.deepEqual(reasonOf(r, "put"), ["policy"]);
    assert.equal(r.value.replaced, false, JSON.stringify(r.value));
    assert.ok(!JSON.stringify(r.value).includes("my rule"), "the call's code does not read the policy's label");
});

// --- ml.sh.run: the verdict names who answered the card ---

for (const [who, policy, person] of [["policy", allow(ANY), false], ["person", undefined, true]]) {
    test(`ml.sh.run, its card answered by the ${who}: approvedBy and the run log say so`, T, async () => {
        const host = fakeNativeHost();
        const r = await call({ host, argv: ["python3", "x.py"], policy, when: policy ? "waiting" : undefined, person });
        assert.equal(r.asks.length, 1, "one card");
        assert.equal(r.value.ok, true, JSON.stringify(r.value));
        assert.equal(r.value.approvedBy, who);
        assert.deepEqual(reasonOf(r, "run"), [who]);
        assert.ok(!JSON.stringify(r.value).includes("my rule"), "the call's code does not read the policy's label");
    });
}

test("ml.sh.run whose card a policy answered, and whose script changed before the start: refused, not judged again", T, async () => {
    const host = fakeNativeHost({ startError: () => "PinChanged" });
    const r = await call({ host, argv: ["python3", "x.py"], policy: allow(ANY), when: "waiting", person: false });
    assert.equal(r.asks.length, 1, "one card, none to re-approve");
    assert.equal(r.value.code, "Denied", JSON.stringify(r.value));
    assert.equal(host.calls.filter((c) => c.call === "start").length, 1, "nothing started after the change");
    assert.deepEqual(reasonOf(r, "pin-changed"), ["policy"]);
});

// --- the step's record of a call nobody was asked about: only a call that raised no card has one ---

for (const [name, argv] of [["ml.sh.run", ["python3", "x.py"]], ["ml.sh.put, a new file", undefined]]) {
    test(`${name}: a card a policy answered is no unasked call, and the same policy saved before the call makes it one`, T, async () => {
        const of = (when) => call({ host: argv ? fakeNativeHost() : putHost(false), argv, policy: allow(argv ? ANY : IN_ROOT), when, person: false });
        const carded = await of("waiting"), free = await of("before");
        assert.deepEqual([carded.asks.map((a) => a.by), free.asks.length], [[{ policy: "my rule" }], 0], "control: one card, answered by the policy, and none");
        for (const r of [carded, free]) assert.equal(r.value.threw, undefined, "control: the call ran");
        // A run always leaves a span, for its measurements; a put leaves one only when nobody was asked.
        assert.deepEqual(carded.spans.map((s) => s.unasked), argv ? [undefined] : []);
        assert.equal(free.spans.length, 1);
        assert.deepEqual([free.spans[0].unasked?.by, free.spans[0].unasked?.policy], ["policy", "my rule"]);
    });
}
