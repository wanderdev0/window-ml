// redteam-secret-forms.test.mjs — a hostile caller or stored list against the rule that a registered value is stored
// only when every form of it can be built (docs/spec/SECRET_HANDLES.md, "The scrub as built", #2777): what an add
// refuses, what a stored half-character entry does to the entries beside it, what a page or a model can read of it,
// and that no restore, backup or config path can carry the list in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";

const KEY = "ml_secret_registry";
const NAME = "ACME_TOKEN", VALUE = "Zq9SecretValue7731", MARK = `[REDACTED:${NAME}]`;
const GOOD = [{ name: NAME, value: VALUE }];
const LATER = { name: "LATER_KEY", value: "later-Secret-4417" };
const HALVES = {
    "a high half": "abcdefgh\ud83dijkl",
    "a low half": "abcdefgh\ude00ijkl",
    "at the start": "\ude00abcdefgh",
    "at the end": "abcdefgh\ud83d",
    "two halves the wrong way round": "abcd\ude00\ud83defgh",
    "only halves": "\ud83d".repeat(8),
    "a half beside a whole emoji": "abcd\ud83d🔑efgh",
};
const HALF_ENTRY = { name: "HALF", value: HALVES["a high half"] };
const OLD_STORE = [...GOOD, HALF_ENTRY, LATER];
const PLAIN = "Error: the tool failed (its message could not be checked).";
const REPAIR = "The registered secrets could not be read. The person can repair them in Settings, Secrets.";

/** The store the worker reads: `data` is what it holds, `gateGet` and `gateSet` hold a read or a write until released. */
const store = { data: {}, listeners: [], gateGet: null, gateSet: null, gets: 0 };
globalThis.indexedDB = new IDBFactory();
globalThis.chrome = {
    storage: {
        local: {
            get: async (d) => { store.gets++; const seen = structuredClone(store.data); if (store.gateGet) await store.gateGet(); return { ...(d ?? {}), ...seen }; },
            set: async (o) => { if (store.gateSet) await store.gateSet(); store.data = { ...store.data, ...structuredClone(o) }; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "", model: "m" }) },
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: (f) => store.listeners.push(f) },
    },
    runtime: { id: "x", getURL: (p) => `chrome-extension://x/${p}` },
};
const R = await import("../src/sw/sw-secret-registry.ts");
const { openRegistry, readableEntries } = await import("../src/sw/registry-store.ts");
const P = await import("../src/secret-registry.ts");
const S = await import("../src/sw/sw-scrub.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");
const { collectSettings, planRestore, applyRestore, upgradeSettings } = await import("../src/backup/backup-settings.ts");
const { classify } = await import("../src/backup/backup-inventory.ts");
const { DEFAULT_CONFIG, publicConfig } = await import("../src/contract/contract-config.ts");
const { settingDecl, modelWritable } = await import("../src/setting-class.ts");
const { world, plain, sender, EXT_SENDER, until, hudOn } = await import("./offer-tools-harness.mjs");

/** The bytes of what is stored. */
const stored = () => JSON.stringify(store.data[KEY]);
/** Start as a cold worker over `v` (undefined: the key is absent). */
function cold(v) {
    store.data = v === undefined ? {} : { [KEY]: structuredClone(v) };
    store.gateGet = store.gateSet = null;
    globalThis.indexedDB = new IDBFactory();
    R._coldRegistryForTest();
}
/** The store changes under the worker, and Chrome says so. */
function change(v) {
    store.data = v === undefined ? {} : { [KEY]: structuredClone(v) };
    for (const f of store.listeners) f({ [KEY]: { newValue: structuredClone(v) } }, "local");
}
/** Yields until `done()`, at most `cap` turns: macrotasks first, then 5 ms timers, since real AES runs off the event loop; throws `what` when it never holds. */
async function untilTrue(done, what, cap = 2500) {
    for (let i = 0; i < cap; i++) { if (done()) return; await new Promise((r) => i < 500 ? setImmediate(r) : setTimeout(r, 5)); }
    throw new Error(`never reached: ${what}`);
}
/** A gate: `at` counts who waits, `open()` lets them on. */
function gate() {
    let open; const p = new Promise((r) => { open = r; });
    const g = { at: 0, open: () => open(), wait: () => { g.at++; return p; } };
    return g;
}
const ID = (s) => s;
/** No stored text of any value in a string. */
function assertNoSecretText(s, what) {
    for (const part of [VALUE, LATER.value, "abcdefgh", "ijkl", "\ud83d", "\ude00"]) assert.ok(!String(s).includes(part), `${what}: carried ${JSON.stringify(part)}: ${String(s).slice(0, 200)}`);
}
/** Whether any stored entry holds half of a surrogate pair. */
const holdsHalf = (v) => Array.isArray(v) && v.some((e) => e && typeof e.value === "string" && /\p{Cs}/u.test(e.value));
/** The stored entries, in whichever form the store holds them. */
const storedEntries = () => { const v = store.data[KEY]; return Array.isArray(v) ? v : v && Array.isArray(v.entries) ? v.entries : []; };
const storedNames = () => storedEntries().map((e) => e && e.name);

// --- every way a half-character value could reach the store ---

test("RED TEAM secret forms: the worker refuses an add whose value holds half a surrogate pair at any position or of any type, before anything is written", async () => {
    for (const [what, value] of Object.entries(HALVES)) {
        cold(GOOD);
        await R.registryReady();
        const before = stored(), subs = R.registrySubsNow();
        const r = await R.secretRegistryOp({ op: "add", name: "HALF", value });
        assert.match(r.error, /half of a character/, what);
        assert.equal(stored(), before, `${what}: the store changed`);
        assert.equal(R.registryIsReady(), true, what);
        assert.deepEqual(R.registrySubsNow(), subs, `${what}: the substitutions changed`);
        assert.equal((await S.forModel(`before ${VALUE} after`)).text, `before ${MARK} after`, what);
    }
    for (const value of [["a half as an array", ["abcdefgh\ud83dijkl"]], ["a half in an object", { value: "abcdefgh\ud83dijkl" }], ["a half boxed", Object("abcdefgh\ud83dijkl")], ["a number", 7], ["missing", undefined], ["null", null]]) {
        cold(GOOD);
        const before = stored();
        const r = await R.secretRegistryOp({ op: "add", name: "HALF", value: value[1] });
        assert.deepEqual(r, { error: "a secret's value is a string" }, value[0]);
        assert.equal(stored(), before, value[0]);
    }
    for (const name of ["HALF\ud83d", "\ude00HALF", "half-name", "HALF NAME", "A".repeat(41), ""]) {
        cold(GOOD);
        const before = stored();
        const r = await R.secretRegistryOp({ op: "add", name, value: "abcdefghijkl" });
        assert.match(r.error, /name must be 1 to 40 characters/, JSON.stringify(name));
        assert.equal(stored(), before, JSON.stringify(name));
    }
});

test("RED TEAM secret forms: a whole surrogate pair at the length bounds and beside text is accepted, and every form of the value is scrubbed", async () => {
    cold([]);
    await R.registryReady();
    const pairs = [
        ["beside text", "pass-🔑🔑🔑-word"],
        ["the shortest whole emoji value", "🔑".repeat(8)],
        ["the longest value of whole emoji", "🔑".repeat(512)],
    ];
    for (const [what, value] of pairs) {
        const r = await R.secretRegistryOp({ op: "add", name: "PAIR", value });
        assert.ok("data" in r, `${what}: ${JSON.stringify(r)}`);
        assert.equal(R.registryIsReady(), true, what);
        const encoded = encodeURIComponent(value);
        const out = (await S.forModel(`a ${value} b ${encoded} c`)).text;
        assert.ok(!out.includes(value) && !out.includes(encoded), `${what}: a form passed: ${out.slice(0, 80)}`);
        assert.equal(out, "a [REDACTED:PAIR] b [REDACTED:PAIR] c", what);
        await R.secretRegistryOp({ op: "remove", name: "PAIR" });
    }
    for (const [what, value, refused] of [
        ["one character short", "🔑".repeat(7), /must be 8 to 512 characters/],
        ["one character long", "🔑".repeat(513), /must be 8 to 512 characters/],
    ]) {
        cold(GOOD);
        const before = stored();
        const r = await R.secretRegistryOp({ op: "add", name: "PAIR", value });
        assert.match(r.error, refused, what);
        assert.equal(stored(), before, what);
    }
});

test("RED TEAM secret forms: two changes sent together where one carries half a pair never leave a half value or lose the good change", async () => {
    cold(GOOD);
    await R.registryReady();
    const both = await Promise.all([
        R.secretRegistryOp({ op: "add", name: "B_KEY", value: "second-secret-value" }),
        R.secretRegistryOp({ op: "add", name: "HALF", value: HALVES["a high half"] }),
    ]);
    assert.ok("data" in both[0] && /half of a character/.test(both[1].error));
    assert.equal(holdsHalf(store.data[KEY]), false);
    assert.deepEqual(storedNames(), [NAME, "B_KEY"]);
    assert.equal(R.registryIsReady(), true);
    assert.equal((await S.forModel(`x ${VALUE} y second-secret-value z`)).text, "x [REDACTED:ACME_TOKEN] y [REDACTED:B_KEY] z");

    for (const [what, first, second] of [
        ["the half first", { op: "add", name: NAME, value: HALVES["a low half"] }, { op: "add", name: NAME, value: "replacement-value-1" }],
        ["the whole first", { op: "add", name: NAME, value: "replacement-value-1" }, { op: "add", name: NAME, value: HALVES["a low half"] }],
    ]) {
        cold(GOOD);
        await R.registryReady();
        const rs = await Promise.all([R.secretRegistryOp(first), R.secretRegistryOp(second)]);
        assert.equal(holdsHalf(store.data[KEY]), false, what);
        assert.deepEqual(storedNames(), [NAME], what);
        assert.ok(!stored().includes("replacement-value-1"), `${what}: the value is stored in the clear`);
        assert.equal(rs.filter((r) => "data" in r).length, 1, what);
        assert.equal(R.registryIsReady(), true, what);
        assert.equal((await S.forModel("x replacement-value-1 y")).text, "x [REDACTED:ACME_TOKEN] y", what);
    }

    // A write held open: the second change waits for the first, and the half one is refused on what the first stored.
    cold(GOOD);
    await R.registryReady();
    const g = gate();
    store.gateSet = g.wait;
    const firstAdd = R.secretRegistryOp({ op: "add", name: "C_KEY", value: "third-secret-value" });
    await untilTrue(() => g.at === 1, "the first add's write");
    const secondAdd = R.secretRegistryOp({ op: "add", name: "D_KEY", value: HALVES["at the end"] });
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(g.at, 1, "the second change waits for the first write");
    store.gateSet = null;
    g.open();
    const [, second] = await Promise.all([firstAdd, secondAdd]);
    assert.match(second.error, /half of a character/);
    assert.equal(holdsHalf(store.data[KEY]), false);
    assert.deepEqual(storedNames(), [NAME, "C_KEY"]);
    assert.equal(R.registryIsReady(), true);
});

test("RED TEAM secret forms: a storage change event carrying half a pair closes the store at once and rewrites nothing", async () => {
    cold(GOOD);
    await R.registryReady();
    const evil = [...GOOD, { name: "HALF", value: HALVES["a high half"] }];
    change(evil);
    assert.equal(R.registryIsReady(), false);
    assert.equal(R.registryNeedsRepair(), true);
    assert.equal(stored(), JSON.stringify(evil), "the worker rewrote the stored list");
    // An add of another name is still stored, keeps the unreadable entry as it was, and cannot introduce a half value.
    assert.match((await R.secretRegistryOp({ op: "add", name: "OTHER", value: HALVES["a low half"] })).error, /half of a character/);
    assert.equal(stored(), JSON.stringify(evil));
    const other = await R.secretRegistryOp({ op: "add", name: "OTHER", value: "other-secret-value" });
    assert.match(other.error, /First enter again or remove/, "a new name over an old list holding a half entry was not refused");
    assert.equal(stored(), JSON.stringify(evil), "a new value was written over an old list holding a half entry");
    assert.equal(holdsHalf(store.data[KEY]), true, "the stored unreadable entry stays as it was");
    assert.ok(!stored().includes("other-secret-value"), "the refused value was stored");
    assert.equal(R.registryIsReady(), false, "the store stays closed while the half entry is there");
    assert.ok(!(await S.forModel("x other-secret-value y")).text.includes("other-secret-value"), "a checked crossing stays closed");
});

// --- a stored half entry beside readable ones ---

test("RED TEAM secret forms: a stored half entry is unreadable, and every readable entry beside it is still matched by a caller that does not check", async () => {
    for (const [what, v, present, expected] of [
        ["half first", [HALF_ENTRY, GOOD[0], LATER], [VALUE, LATER.value], "a [REDACTED:ACME_TOKEN] b [REDACTED:LATER_KEY] c"],
        ["half in the middle", OLD_STORE, [VALUE, LATER.value], "a [REDACTED:ACME_TOKEN] b [REDACTED:LATER_KEY] c"],
        ["half last", [GOOD[0], LATER, HALF_ENTRY], [VALUE, LATER.value], "a [REDACTED:ACME_TOKEN] b [REDACTED:LATER_KEY] c"],
        ["half beside only one readable", [HALF_ENTRY, LATER], [LATER.value], `a ${VALUE} b [REDACTED:LATER_KEY] c`],
    ]) {
        cold(v);
        await assert.rejects(R.registryReady(), { name: "RegistryUnreadable" }, what);
        assert.equal(R.registryIsReady(), false, what);
        assert.equal(R.registryNeedsRepair(), true, what);
        // maskThenCut is the caller that does not ask (a page error, a geometry line, a verify line). A cold worker
        // holds only the readable entries of this list, so the one list without ACME_TOKEN leaves its value as it is.
        const masked = R.maskThenCut(`a ${VALUE} b ${LATER.value} c`, ID, 1000);
        assert.equal(masked, expected, what);
        for (const val of present) assert.ok(R.registrySubsNow().some((s) => s.find === val), `${what}: ${val.slice(0, 4)} not in subs`);
        if (!present.includes(VALUE)) assert.ok(!R.registrySubsNow().some((s) => s.find === VALUE), `${what}: a value not in the list is not in a cold worker's subs`);
        assert.ok(R.maskThenCut(`x ${HALVES["a high half"]} y`, ID, 1000).length > 0, `${what}: maskThenCut ran`);
    }
});

test("RED TEAM secret forms: while a half entry sits beside readable ones no checked crossing lets the text through", async () => {
    cold(OLD_STORE);
    const T = `before ${VALUE} ${LATER.value} ${HALF_ENTRY.value} after`;
    assert.deepEqual(await S.forModel(T), { text: PLAIN, changed: true, counts: {}, cuts: [], failed: true });
    assert.equal((await S.maskSource(T)).text, PLAIN);
    assert.equal((await S.clipForModel(T, 1000, "head")).text, PLAIN);
    const storedOut = JSON.stringify(await S.forStored({ text: T }));
    assertNoSecretText(storedOut, "forStored");
    assert.ok(storedOut.includes("withheld"), storedOut);
    assert.deepEqual(await S.forPage({ error: T }), { error: "The request failed." });
    assert.deepEqual(await S.forPage({ data: "ok", error: T }), { error: "The request failed." });
    assert.equal(S.forLive(T), "");
    assert.equal(S.forPerson(T), "[held back: the registered secrets are not read yet]");
    assert.equal(S.forRowText(T), undefined);
    await assert.rejects(S.secretFormsNow());
    await assert.rejects(S.scanTurn([T]), (e) => e instanceof P.TurnUnreadable && /Settings, Secrets/.test(e.message));
    await assert.rejects(S.forTurn(), (e) => e instanceof P.TurnUnreadable && /Settings, Secrets/.test(e.message));
    await assert.rejects(S.forTurn({ site: true }), (e) => e instanceof P.TurnUnreadable && !e.message.includes("Settings") && !e.message.includes(VALUE));
    await assert.rejects(S.forModelMessages([{ role: "user", content: T }]), /registered secrets could not be read/);
    await assert.rejects(S.forBackendFromPage({ messages: [{ role: "user", content: T }] }));
});

test("RED TEAM secret forms: a change to a list holding a half entry keeps the last good entries and takes in the readable ones beside it, and a good form opens it", async () => {
    cold(GOOD);
    await R.registryReady();
    change([HALF_ENTRY, LATER]);
    assert.equal(R.registryIsReady(), false);
    assert.ok(R.registrySubsNow().some((s) => s.find === VALUE), "the last good entry is kept in memory");
    assert.equal(R.maskThenCut(`a ${VALUE} b ${LATER.value} c`, ID, 1000), "a [REDACTED:ACME_TOKEN] b [REDACTED:LATER_KEY] c");
    assert.ok(!(await S.forModel(`before ${VALUE} after`)).text.includes("before "));
    change([HALF_ENTRY]);
    assert.equal(R.registryIsReady(), false);
    assert.ok(R.registrySubsNow().some((s) => s.find === VALUE), "the last good entry stays when the new list has none readable");
    assert.equal(R.maskThenCut(`a ${VALUE} b`, ID, 1000), "a [REDACTED:ACME_TOKEN] b");
    assert.ok(!(await S.forModel(`before ${VALUE} after`)).text.includes("before "));
    change([...GOOD, HALF_ENTRY, LATER]);
    assert.equal(R.registryIsReady(), false);
    assert.equal(R.maskThenCut(`a ${VALUE} b ${LATER.value} c`, ID, 1000), "a [REDACTED:ACME_TOKEN] b [REDACTED:LATER_KEY] c");
    change([GOOD[0], LATER]);
    assert.equal(R.registryIsReady(), true);
    assert.equal(R.registryNeedsRepair(), false);
    assert.equal((await S.forModel(`a ${VALUE} b ${LATER.value}`)).text, "a [REDACTED:ACME_TOKEN] b [REDACTED:LATER_KEY]");
});

test("RED TEAM secret forms: a cold worker over a list whose only entries are a half one reads as unreadable with nothing matched, never as no secrets", async () => {
    cold([HALF_ENTRY]);
    await assert.rejects(R.registryReady(), { name: "RegistryUnreadable" });
    assert.equal(R.registrySubsNow().length, 0);
    assert.deepEqual(await S.forModel(`before ${HALF_ENTRY.value} after`), { text: PLAIN, changed: true, counts: {}, cuts: [], failed: true });
    assert.deepEqual(await S.forPage({ error: `before ${HALF_ENTRY.value} after` }), { error: "The request failed." });
    assert.deepEqual(await R.secretRegistryOp({ op: "list" }), { data: { names: [], count: 1, unreadable: { names: ["HALF"], unnamed: 0, whole: false } } });
});

// --- what the page, the model and the logs can read of an unreadable entry ---

test("RED TEAM secret forms: the list answer over a stored half entry shows usable names, a count and the unreadable name, never a value or an odd name", async () => {
    cold(OLD_STORE);
    const r = await R.secretRegistryOp({ op: "list" });
    assert.deepEqual(r, { data: { names: [NAME, LATER.name], count: 3, plain: true, unreadable: { names: ["HALF"], unnamed: 0, whole: false } } });
    assertNoSecretText(JSON.stringify(r), "the list answer");
    assert.equal(stored(), JSON.stringify(OLD_STORE), "listing rewrote the store");

    cold([...GOOD, { name: VALUE, value: 7 }, { name: "abcdefgh\ud83d", value: 7 }, HALF_ENTRY]);
    const r2 = await R.secretRegistryOp({ op: "list" });
    assert.deepEqual(r2, { data: { names: [NAME], count: 4, plain: true, unreadable: { names: ["HALF"], unnamed: 2, whole: false } } });
    assertNoSecretText(JSON.stringify(r2), "an odd name is not shown");
    assert.equal(r2.data.unreadable.unnamed, 2, "a name that is the secret itself is unnamed");

    const seen = [];
    const record = housekeeping.record;
    housekeeping.record = (x) => seen.push(x);
    try {
        cold(OLD_STORE);
        for (let i = 0; i < 4; i++) await S.forModel(`before ${VALUE} after`);
        await R.secretRegistryOp({ op: "list" });
        assert.deepEqual(seen, [{ level: "warn", subsystem: "secrets", kind: "registry-unreadable" }], "one record, no name and no value");
    } finally { housekeeping.record = record; }

    const err = await R.secretRegistryOp({ op: "add", name: "HALF2", value: HALVES["a half beside a whole emoji"] });
    assert.match(err.error, /half of a character/);
    assertNoSecretText(JSON.stringify(err), "the refusal");
});

test("RED TEAM secret forms: a list that turns into one holding a half entry stops a run before its next request, and the withheld result carries the repair sentence to a worker-built run alone", { timeout: 60000 }, async () => {
    const CALL = { name: `no_such_tool_${VALUE}`, args: {} };
    const NOT_SENT = "The request was not sent.";
    const STOPPED = "The run stopped before its next step: the registered secrets could not be read to check what it would send. Repair them in Settings, Secrets, then press Retry.";
    const toolTexts = (w) => plain(w.state.bodies.at(-1)).messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    const errorOf = (w) => w.bg.tabMessages.map(([, m]) => plain(m)?.event).filter((e) => e?.kind === "agent-result").at(-1)?.error;
    /** Makes the list readable again and lets the person continue the stopped run; the tool results its next request carries.
     *  A page-built run continues at the worker only once it is handed there (its site's approval cleared), which the
     *  worker decides on the continue. */
    async function retried(w, hash, kind) {
        const before = w.chatCount();
        w.bg.setLocal(kind === "page" ? { [KEY]: GOOD, ml_site_always: [], ml_site_agents: {} } : { [KEY]: GOOD });
        await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "continue", surface: "hud" } }, hudOn(7));
        assert.ok(await until(() => w.chatCount() > before), "the repaired run asked the model again");
        assert.ok(await until(() => w.ended(hash)), "and ended");
        return toolTexts(w);
    }
    async function heldRun(kind) {
        const w = world({ local: { [KEY]: GOOD }, script: [CALL] });
        // The worker encrypts an older list once, after its first read. Only then is the list changed under it: put back
        // while that still runs, the same list is stored encrypted.
        assert.ok(await until(() => plain(w.bg.localStore[KEY]).v === 2), "the older list is encrypted at the start");
        w.join(7);
        if (kind === "worker") {
            const hash = await w.startHeld();
            w.bg.setLocal({ [KEY]: OLD_STORE });
            await w.settle(hash);
            return { w, hash, answer: null };
        }
        const n = w.chatCount();
        w.state.holdOn = true;
        const run = await w.pageRun();
        assert.ok(await until(() => w.chatCount() > n), "the page's run reached the model");
        w.bg.setLocal({ [KEY]: OLD_STORE });
        w.releaseAll();
        const answer = await run.settled();
        return { w, hash: run.hash, answer };
    }
    for (const kind of ["worker", "page"]) {
        const r = await heldRun(kind);
        // Held: the run stops before its next request. A worker-built run's error names the repair; a page is told only
        // that nothing was sent, and reads nothing of the list or the repair anywhere.
        assert.equal(r.w.chatCount(), 1, `${kind}: no request while the list holds half an entry`);
        if (kind === "worker") assert.equal(errorOf(r.w), STOPPED);
        else {
            assert.deepEqual(r.answer, { error: NOT_SENT });
            const page = JSON.stringify([r.answer, r.w.bg.tabMessages]);
            for (const word of ["Settings", "registered secrets", "HALF", NAME, LATER.name, LATER.value, HALF_ENTRY.value]) assert.ok(!page.includes(word), `${kind}: the page's run carries ${JSON.stringify(word)}`);
        }
        assert.deepEqual(plain(r.w.bg.localStore[KEY]), OLD_STORE, `${kind}: the store is untouched`);
        // Continued after the repair: the request sent carries the withheld result alone. The repair sentence reaches a
        // worker-built run only, and the refused call's own text never reaches the model.
        const read = await retried(r.w, r.hash, kind);
        assert.equal(read.length, 1, `${kind}: one call, one withheld result`);
        if (kind === "worker") assert.equal(read[0], `${PLAIN} ${REPAIR}`);
        else assert.equal(read[0], PLAIN);
        const sent = JSON.stringify(read);
        assert.ok(!sent.includes(VALUE) && !sent.includes("no tool named"), `${kind}: the refusal's own text reached the model: ${read[0]}`);
        assertNoSecretText(sent, kind);
        assert.deepEqual(plain(r.w.bg.localStore[KEY]), GOOD, `${kind}: the person's repair is what storage holds`);
    }
});

// --- the race the wait above removes ---

// pin: the list put back while the worker's first encryption still runs. A worker built over an older plain list
// encrypts it once: it reads the list, encrypts it, reads again and stores the encrypted list only when both reads are
// the same. The list is put back as it was while that encryption runs, so both reads match and storage ends holding the
// same list, encrypted (v 2), with the same name and value. Not a red row: the stored form differs from the plain one
// the rows above expect, which is why the wait is there.
test("PIN: a list put back while the worker's first encryption still runs is stored encrypted, holding the same list and values", { timeout: 60000 }, async () => {
    const CALL = { name: `no_such_tool_${VALUE}`, args: {} };
    const subtle = globalThis.crypto.subtle, orig = subtle.encrypt;
    const idb = new IDBFactory();
    let started = 0, open; const hold = new Promise((r) => { open = r; });
    subtle.encrypt = async function (...a) { started++; await hold; return orig.apply(this, a); };
    let w, hash;
    try {
        w = world({ local: { [KEY]: GOOD }, script: [CALL], indexedDB: idb });
        w.join(7);
        assert.ok(await until(() => started > 0), "the worker's first encryption started");
        hash = await w.startHeld();
        w.bg.setLocal({ [KEY]: OLD_STORE });
        await w.settle(hash);
        // The repair puts the same list back while the first encryption still runs.
        const before = w.chatCount();
        w.bg.setLocal({ [KEY]: GOOD });
        await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "continue", surface: "hud" } }, hudOn(7));
        assert.ok(await until(() => w.chatCount() > before), "the repaired run asked the model again");
        assert.ok(await until(() => w.ended(hash)), "and ended");
        assert.deepEqual(plain(w.bg.localStore[KEY]), GOOD, "control: the list put back is what storage holds while the encryption runs");
    } finally {
        open();
        subtle.encrypt = orig;
    }
    assert.ok(await until(() => plain(w.bg.localStore[KEY])?.v === 2), "the encrypted list is stored");
    const held = plain(w.bg.localStore[KEY]);
    assertNoSecretText(JSON.stringify(held), "the stored encrypted list");
    const outer = globalThis.indexedDB;
    try {
        // The world's vault key lives in the IndexedDB it was built with.
        globalThis.indexedDB = idb;
        assert.deepEqual(readableEntries(await openRegistry(held)), GOOD, "the encrypted list holds the same list and values");
        store.data = { [KEY]: structuredClone(held) };
        R._coldRegistryForTest();
        await R.registryReady();
        assert.deepEqual(await R.secretRegistryOp({ op: "list" }), { data: { names: [NAME], count: 1, encrypted: true } });
        assert.equal((await S.forModel(`before ${VALUE} after`)).text, `before ${MARK} after`, "the value the encrypted list holds scrubs");
    } finally { globalThis.indexedDB = outer; }
});

// --- restore, backup and config cannot carry the list in ---

test("RED TEAM secret forms: a restore of a settings payload carrying the list in either area or with a half entry drops it and writes nothing", async () => {
    const raw = JSON.stringify({ format: "wml-settings", v: 1, created: new Date().toISOString(), apiKeyIncluded: false, sync: { [KEY]: OLD_STORE }, local: { [KEY]: OLD_STORE } });
    const plan = planRestore(raw, { sync: {}, local: {} });
    assert.deepEqual(plan.changes.filter((c) => c.key === KEY), [], "no restore change names the list");
    assert.deepEqual(plan.dropped.map((d) => [d.area, d.key]).sort(), [["local", KEY], ["sync", KEY]], "both areas dropped");
    assertNoSecretText(JSON.stringify(plan), "the restore plan");
    const wrote = [];
    const done = await applyRestore(plan, { set: async (area, items) => { wrote.push([area, Object.keys(items)]); } });
    assert.ok(!wrote.some(([, keys]) => keys.includes(KEY)), "the writer was never handed the list");
    assert.deepEqual(done, { sync: [], local: [] });
    const up = upgradeSettings({ sync: { [KEY]: OLD_STORE }, local: { [KEY]: OLD_STORE } });
    assert.ok(!(KEY in up.sync) && !(KEY in up.local));
    // A payload with a key this version keeps still applies, so the drop above is the registry's own rule.
    const ok = planRestore(JSON.stringify({ format: "wml-settings", v: 1, created: new Date().toISOString(), apiKeyIncluded: false, sync: { model: "m1" }, local: {} }), { sync: {}, local: {} });
    assert.ok(ok.changes.some((c) => c.area === "sync" && c.key === "model"), "control: an ordinary setting is restored");
});

test("RED TEAM secret forms: a backup collected from a store holding the list, with a half entry, carries none of it and no value", async () => {
    const c = collectSettings({ sync: { [KEY]: OLD_STORE }, local: { [KEY]: OLD_STORE } }, { encrypted: true });
    assert.ok(!(KEY in c.payload.local) && !(KEY in c.payload.sync));
    assert.deepEqual(c.unclassified, [{ area: "sync", key: KEY }], "the local key is classified never, not unclassified");
    assertNoSecretText(JSON.stringify(c.payload), "the collected backup");
    assert.equal(classify("local", KEY)?.backup, "never");
    assert.equal(classify("sync", KEY), null, "the list is not a sync setting");
    // Control: an ordinary local key the inventory backs up is collected.
    const localKey = "ml_site_always";
    const c2 = collectSettings({ sync: {}, local: { [localKey]: ["https://example.com"], [KEY]: OLD_STORE } }, { encrypted: true });
    assert.deepEqual(c2.payload.local[localKey], ["https://example.com"]);
    assert.ok(!(KEY in c2.payload.local));
});

test("RED TEAM secret forms: the registry is not a config key, a change_setting key, or part of what GET_CONFIG exposes", () => {
    assert.ok(!Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, KEY), "DEFAULT_CONFIG has no registry key");
    assert.equal(settingDecl(KEY), null);
    assert.equal(modelWritable(KEY), false);
    const pub = publicConfig({ ...DEFAULT_CONFIG, [KEY]: OLD_STORE }, false);
    assert.ok(!(KEY in pub));
    assertNoSecretText(JSON.stringify(pub), "the public config");
    // A config object carrying the list under a sync setting's name is still just that setting's value.
    const forged = { ...DEFAULT_CONFIG, apiKey: HALVES["a high half"] };
    const pub2 = publicConfig(forged, false);
    assert.ok(!("apiKey" in pub2) && !String(pub2.model).includes("abcdefgh"));
});
