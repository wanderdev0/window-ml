// registry-unreadable.test.mjs — a stored secrets list in a form the code does not know is never "no secrets": the
// strict read, the crossings that fail closed on it, a change to and from such a form, the queued writes and the repair
// (docs/spec/SECRET_HANDLES.md, "The scrub as built").
import { test } from "node:test";
import assert from "node:assert/strict";

const KEY = "ml_secret_registry";
const NAME = "ACME_TOKEN", VALUE = "Zq9SecretValue7731", MARK = `[REDACTED:${NAME}]`;
const GOOD = [{ name: NAME, value: VALUE }];

/** The store the worker reads: `data` is what it holds, `gateGet` and `gateSet` hold a read or a write until released. */
const store = { data: {}, listeners: [], gateGet: null, gateSet: null, gets: 0 };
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
const P = await import("../src/secret-registry.ts");
const S = await import("../src/sw/sw-scrub.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");

/** The bytes of what is stored. */
const stored = () => JSON.stringify(store.data[KEY]);
/** Start as a cold worker over `v` (undefined: the key is absent). */
function cold(v) {
    store.data = v === undefined ? {} : { [KEY]: structuredClone(v) };
    store.gateGet = store.gateSet = null;
    R._coldRegistryForTest();
}
/** The store changes under the worker, and Chrome says so. */
function change(v) {
    store.data = v === undefined ? {} : { [KEY]: structuredClone(v) };
    for (const f of store.listeners) f({ [KEY]: { newValue: structuredClone(v) } }, "local");
}
/** Yields until `done()`, at most `cap` macrotasks; throws `what` when it never holds. */
async function until(done, what, cap = 500) {
    for (let i = 0; i < cap; i++) { if (done()) return; await new Promise((r) => setImmediate(r)); }
    throw new Error(`never reached: ${what}`);
}
/** A gate: `at` counts who waits, `open()` lets them on. */
function gate() {
    let open; const p = new Promise((r) => { open = r; });
    const g = { at: 0, open: () => open(), wait: () => { g.at++; return p; } };
    return g;
}

/** Every route a text takes out of the worker: what came out, as one string. */
const ROUTES = {
    "a tool result": async (t) => (await S.forModel(t)).text,
    "a pipe's masked source": async (t) => (await S.maskSource(t)).text,
    "an error to a page": async (t) => JSON.stringify(await S.forPage({ error: t })),
    "a live delta": async (t) => S.forLive(t),
    "what the run log's key keeps": async (t) => S.forPerson(t),
    "a stored render": async (t) => JSON.stringify(await S.forStored({ text: t })),
    "the utility model's messages": async (t) => JSON.stringify(await S.forModelMessages([{ role: "user", content: t }]).catch((e) => String(e))),
    "the person's turn": async (t) => { try { const f = await S.forTurn(); return f.text(t); } catch (e) { return String(e); } },
    "a session row leaving the worker": async (t) => String(S.forRowText(t)),
    "the forms handed to a cell": async () => { try { return `forms ${(await S.secretFormsNow()).some((f) => f.find === VALUE)}`; } catch (e) { return String(e); } },
};
const TEXT = `before ${VALUE} after`;
const BAD = {
    "a number among good entries": [...GOOD, 7],
    "an entry with no value": [...GOOD, { name: "OTHER" }],
    "a value that is an object": [...GOOD, { name: "OTHER", value: { data: "x" } }],
    "an entry with a further key": [...GOOD, { name: "OTHER", value: "other-secret-value", v: 2 }],
    "an object in place of the list": { v: 2, entries: GOOD },
    "a string": "secrets",
    "null": null,
};

// --- the strict read ---

test("what was ever written reads the same: 0, 1 and 64 entries, 512 characters, non-ASCII, order kept", () => {
    const many = Array.from({ length: 64 }, (_, i) => ({ name: `N_${i}`, value: `value-number-${i}` }));
    for (const list of [[], GOOD, many, [{ name: "LONG", value: "x".repeat(512) }], [{ name: "UNI", value: "pässwörd-秘密-🔑🔑" }]]) assert.deepEqual(P.readStoredRegistry(list), { entries: list });
    assert.deepEqual(P.readStoredRegistry(undefined), { entries: [] }, "an absent key is an empty list");
});

test("every other form is unreadable, whole list or one entry, and names only what looks like a registered name", () => {
    for (const [what, v] of Object.entries(BAD)) assert.ok("unreadable" in P.readStoredRegistry(v), what);
    const r = P.readStoredRegistry([...GOOD, { name: "OTHER" }, { name: `x ${VALUE}` }, 7, { name: "OTHER", value: 1 }]);
    assert.deepEqual(r, { unreadable: { names: ["OTHER"], unnamed: 2, whole: false } });
    assert.deepEqual(P.readStoredRegistry({ [VALUE]: VALUE }), { unreadable: { names: [], unnamed: 0, whole: true } });
});

// --- the crossings ---

for (const [route, send] of Object.entries(ROUTES)) {
    test(`closed on a cold worker over every unknown form, the store untouched: ${route}`, async () => {
        cold(GOOD);
        await R.registryReady();
        const good = await send(TEXT);
        assert.ok(!good.includes(VALUE) && /REDACTED|forms true/.test(good), `control: a good store scrubs here: ${good}`);
        for (const [what, v] of Object.entries(BAD)) {
            cold(v);
            const before = stored();
            await assert.rejects(R.registryReady(), { name: "RegistryUnreadable" }, what);
            const out = await send(TEXT);
            assert.ok(!out.includes(VALUE), `${what}: the value passed: ${out}`);
            assert.ok(!out.includes("before "), `${what}: a text was let through as if checked: ${out}`);
            assert.notEqual(out, "forms false", `${what}: the forms were given without the registered values`);
            assert.equal(R.registryIsReady(), false, what);
            assert.equal(stored(), before, `${what}: the store was rewritten`);
        }
    });
}

test("a good store that changes to an unknown form closes at once, and a good form opens it with no restart", async () => {
    cold(GOOD);
    await R.registryReady();
    for (const [what, v] of Object.entries(BAD)) {
        change(v);
        assert.equal(R.registryIsReady(), false, what);
        assert.equal(R.registryNeedsRepair(), true, what);
        assert.equal(S.forLive(TEXT), "", `${what}: a live delta passed`);
        assert.ok(R.registrySubsNow().some((s) => s.find === VALUE), `${what}: the last good list is kept in memory`);
        assert.ok(!(await S.forModel(TEXT)).text.includes("before "), what);
        change(GOOD);
        assert.equal(R.registryNeedsRepair(), false, what);
        assert.equal((await S.forModel(TEXT)).text, `before ${MARK} after`, what);
    }
    change("secrets");
    change(undefined);
    assert.equal((await S.forModel(TEXT)).text, TEXT, "the key removed is an empty list");
});

test("a change to a good form wins over a first read of a bad one still in flight, and the other way round", async () => {
    for (const [first, then, ready] of [["secrets", GOOD, true], [GOOD, "secrets", false]]) {
        cold(first);
        const g = gate();
        store.gateGet = g.wait;
        const read = R.registryReady().then(() => "read", () => "failed");
        await until(() => g.at === 1, "the first read of the store");
        store.gateGet = null;
        change(then);
        g.open();
        assert.equal(await read, ready ? "read" : "failed");
        assert.equal(R.registryIsReady(), ready);
        const out = (await S.forModel(TEXT)).text;
        if (ready) assert.equal(out, `before ${MARK} after`);
        else assert.ok(!out.includes("before "), out);
    }
});

test("the housekeeping record: once per stored content however many crossings meet it, with no name and no value", async () => {
    const seen = [];
    const record = housekeeping.record;
    housekeeping.record = (r) => seen.push(r);
    try {
        cold(BAD["an entry with a further key"]);
        for (let i = 0; i < 5; i++) await S.forModel(TEXT);
        const bare = { level: "warn", subsystem: "secrets", kind: "registry-unreadable" };
        assert.deepEqual(seen, [bare]);
        change("secrets");
        await S.forModel(TEXT);
        assert.deepEqual(seen, [bare, bare], "another content is another record");
    } finally { housekeeping.record = record; }
});

test("the same content met again after a repair is recorded again", async () => {
    const seen = [];
    const record = housekeeping.record;
    housekeeping.record = (r) => seen.push(r);
    try {
        cold("secrets");
        await S.forModel(TEXT);
        assert.equal(seen.length, 1, "control: recorded the first time");
        change(GOOD);
        assert.equal((await S.forModel(TEXT)).text, `before ${MARK} after`, "control: repaired");
        change("secrets");
        await S.forModel(TEXT);
        const bare = { level: "warn", subsystem: "secrets", kind: "registry-unreadable" };
        assert.deepEqual(seen, [bare, bare]);
    } finally { housekeeping.record = record; }
});

test("a draft's scan over a list that needs repair tells the person where to look", async () => {
    cold(GOOD);
    assert.equal((await S.scanTurn([TEXT])).spans[0].length, 1, "control: a good list is scanned");
    cold("secrets");
    await assert.rejects(S.scanTurn([TEXT]), (e) => e instanceof P.TurnUnreadable && /Settings, Secrets shows which ones\./.test(e.message));
});

test("the person is told where to look, and a page is told nothing new", async () => {
    cold("secrets");
    await assert.rejects(S.forTurn(), /Settings, Secrets shows which ones\./);
    const page = new P.TurnUnreadable(false, true).message;
    assert.equal(page, new P.TurnUnreadable(false).message);
    assert.ok(!page.includes("Settings"));
    assert.equal((await S.forModel(TEXT)).text, "Error: the tool failed (its message could not be checked).", "the shared failure sentence is unchanged");
    assert.deepEqual(await S.forPage({ error: TEXT }), { error: "The request failed." });
});

// --- the changes ---

test("two adds sent together both land, and an add with a remove", async () => {
    cold(GOOD);
    const g = gate();
    store.gateSet = g.wait;
    const both = [R.secretRegistryOp({ op: "add", name: "B", value: "second-secret" }), R.secretRegistryOp({ op: "add", name: "C", value: "third-secret-1" })];
    await until(() => g.at === 1, "the first add's write");
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(g.at, 1, "the second add waits for the first one's write");
    store.gateSet = null;
    g.open();
    const last = (await Promise.all(both))[1];
    assert.deepEqual(last.data.names, [NAME, "B", "C"]);
    assert.deepEqual(store.data[KEY].map((e) => e.name), [NAME, "B", "C"]);
    await Promise.all([R.secretRegistryOp({ op: "add", name: "D", value: "fourth-secret" }), R.secretRegistryOp({ op: "remove", name: "B" })]);
    assert.deepEqual(store.data[KEY].map((e) => e.name), [NAME, "C", "D"]);
    assert.equal((await S.forModel("x fourth-secret x")).text, "x [REDACTED:D] x", "an added value is scrubbed with no change event");
});

test("a write that fails is told to its caller, and the next change still runs", async () => {
    cold(GOOD);
    store.gateSet = () => { throw new Error("storage is full"); };
    await assert.rejects(R.secretRegistryOp({ op: "add", name: "B", value: "second-secret" }), /storage is full/);
    assert.equal(stored(), JSON.stringify(GOOD));
    store.gateSet = null;
    assert.deepEqual((await R.secretRegistryOp({ op: "add", name: "B", value: "second-secret" })).data.names, [NAME, "B"]);
});

test("the list answer over a store that cannot be read: names and counts, no value, no unusual name", async () => {
    const odd = `not a name ${VALUE}`;
    cold([...GOOD, { name: "OTHER", value: { data: "inner-stored-text" } }, { name: odd, value: 1 }, 7]);
    const r = await R.secretRegistryOp({});
    assert.deepEqual(r, { data: { names: [NAME], count: 4, unreadable: { names: ["OTHER"], unnamed: 2, whole: false } } });
    cold({ v: 2, entries: GOOD });
    assert.deepEqual(await R.secretRegistryOp({ op: "list" }), { data: { names: [], count: 0, unreadable: { names: [], unnamed: 0, whole: true } } });
});

test("repair, one entry at a time: the rest stay as stored, and the scrub opens only after the last", async () => {
    const later = { name: "LATER", value: "later-form-value", v: 2 };
    cold([...GOOD, { name: "OTHER" }, later, 7, { name: "odd name" }]);
    const closed = async (what) => assert.ok(!(await S.forModel(TEXT)).text.includes("before "), what);
    await R.secretRegistryOp({ op: "add", name: "OTHER", value: "typed-again-1" });
    assert.deepEqual(store.data[KEY], [...GOOD, later, 7, { name: "odd name" }, { name: "OTHER", value: "typed-again-1" }]);
    await closed("two unnamed and one named are left");
    await R.secretRegistryOp({ op: "add", name: "NEW", value: "a-new-secret" });
    await closed("an add of another name repairs nothing");
    await R.secretRegistryOp({ op: "drop-unreadable" });
    assert.deepEqual(store.data[KEY].map((e) => e.name), [NAME, "LATER", "OTHER", "NEW"], "a named one is not dropped with the unnamed");
    await closed("the named one is left");
    const r = await R.secretRegistryOp({ op: "remove", name: "LATER" });
    assert.deepEqual(r.data, { names: [NAME, "OTHER", "NEW"], count: 3 });
    assert.equal((await S.forModel(`${TEXT} typed-again-1`)).text, `before ${MARK} after [REDACTED:OTHER]`);
});

test("a remove takes its one entry and leaves every other as stored, the unreadable ones included", async () => {
    const later = { name: "LATER", value: "later-form-value", v: 2 };
    const rest = [7, { name: "odd name" }];
    cold([...GOOD, { name: "OTHER" }, later, ...rest]);
    await R.secretRegistryOp({ op: "remove", name: "OTHER" });
    assert.deepEqual(store.data[KEY], [...GOOD, later, ...rest], "an unreadable one removed");
    await R.secretRegistryOp({ op: "remove", name: NAME });
    assert.deepEqual(store.data[KEY], [later, ...rest], "a readable one removed");
});

test("a list that is not one: an add and a remove are refused and change nothing; only drop-unreadable empties it", async () => {
    cold({ v: 2, entries: GOOD });
    const before = stored();
    assert.match((await R.secretRegistryOp({ op: "add", name: "B", value: "second-secret" })).error, /cannot be read/);
    assert.deepEqual(await R.secretRegistryOp({ op: "remove", name: NAME }), { error: "no such secret" });
    assert.deepEqual(await R.secretRegistryOp({ op: "nonsense", name: "B" }), { error: "unknown op" });
    assert.equal(stored(), before);
    assert.deepEqual(await R.secretRegistryOp({ op: "drop-unreadable" }), { data: { names: [], count: 0 } });
    assert.equal((await S.forModel(TEXT)).text, TEXT, "open again, with nothing registered");
});

test("the cap counts the unreadable ones, and replacing one of them is not one more", async () => {
    cold([...Array.from({ length: 63 }, (_, i) => ({ name: `N_${i}`, value: `value-number-${i}` })), { name: "OTHER" }]);
    assert.match((await R.secretRegistryOp({ op: "add", name: "MORE", value: "one-too-many" })).error, /At most 64/);
    assert.equal((await R.secretRegistryOp({ op: "add", name: "OTHER", value: "typed-again-1" })).data.count, 64);
});
