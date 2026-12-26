// registry-unreadable.test.mjs — a stored secrets list in a form the code does not know is never "no secrets": the
// strict read, the crossings that fail closed on it, a change to and from such a form, the queued writes and the repair
// (docs/spec/SECRET_HANDLES.md, "The scrub as built").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";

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
globalThis.indexedDB = new IDBFactory();   // the key the stored values are encrypted under
const R = await import("../src/sw/sw-secret-registry.ts");
const O = await import("../src/sw/registry-store.ts");
const P = await import("../src/secret-registry.ts");
const S = await import("../src/sw/sw-scrub.ts");
const { upgradeSettings } = await import("../src/backup/backup-settings.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");

/** What a stored thing with no encrypted entry holds: its entries, or what cannot be read. */
const read = (v) => { const o = O.openPlain(v), unreadable = O.unreadOf(o); return unreadable ? { unreadable } : { entries: O.readableEntries(o) }; };
/** What is stored, opened: each entry with its value, or as it is stored where it cannot be read. */
const opened = async () => (await O.openRegistry(store.data[KEY])).slots.map((x) => x.entry ?? x.raw);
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
/** Yields until `done()`, at most `cap` times; throws `what` when it never holds. */
async function until(done, what, cap = 2500) {
    // The first turns are free; after them each is 5 ms, since real encryption runs on other threads and takes no turn.
    for (let i = 0; i < cap; i++) { if (done()) return; await new Promise((r) => i < 500 ? setImmediate(r) : setTimeout(r, 5)); }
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
    for (const list of [[], GOOD, many, [{ name: "LONG", value: "x".repeat(512) }], [{ name: "UNI", value: "pässwörd-秘密-🔑🔑" }]]) assert.deepEqual(read(list), { entries: list });
    assert.deepEqual(read(undefined), { entries: [] }, "an absent key is an empty list");
});

test("every other form is unreadable, whole list or one entry, and names only what looks like a registered name", () => {
    for (const [what, v] of Object.entries(BAD)) assert.ok("unreadable" in read(v), what);
    const r = read([...GOOD, { name: "OTHER" }, { name: `x ${VALUE}` }, 7, { name: "OTHER", value: 1 }]);
    assert.deepEqual(r, { unreadable: { names: ["OTHER"], unnamed: 2, whole: false } });
    assert.deepEqual(read({ [VALUE]: VALUE }), { unreadable: { names: [], unnamed: 0, whole: true } });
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
    assert.deepEqual((await opened()).map((e) => e.name), [NAME, "B", "C"]);
    await Promise.all([R.secretRegistryOp({ op: "add", name: "D", value: "fourth-secret" }), R.secretRegistryOp({ op: "remove", name: "B" })]);
    assert.deepEqual((await opened()).map((e) => e.name), [NAME, "C", "D"]);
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
    assert.deepEqual(r, { data: { names: [NAME], count: 4, plain: true, unreadable: { names: ["OTHER"], unnamed: 2, whole: false } } });
    cold({ v: 3, entries: GOOD });
    assert.deepEqual(await R.secretRegistryOp({ op: "list" }), { data: { names: [], count: 0, unreadable: { names: [], unnamed: 0, whole: true } } });
});

test("repair, one entry at a time: the rest stay as stored, and the scrub opens only after the last", async () => {
    const later = { name: "LATER", value: "later-form-value", v: 2 };
    cold([...GOOD, { name: "OTHER" }, later, 7, { name: "odd name" }]);
    const closed = async (what) => assert.ok(!(await S.forModel(TEXT)).text.includes("before "), what);
    await R.secretRegistryOp({ op: "add", name: "OTHER", value: "typed-again-1" });
    const again = { name: "OTHER", value: "typed-again-1" };
    assert.deepEqual(await opened(), [...GOOD, again, later, 7, { name: "odd name" }], "in its place");
    assert.deepEqual(store.data[KEY][0], GOOD[0], "the rest as stored");
    assert.ok(!stored().includes(again.value), "the new value is not stored in the clear");
    await closed("two unnamed and one named are left");
    assert.match((await R.secretRegistryOp({ op: "add", name: "NEW", value: "a-new-secret" })).error, /First enter again or remove LATER, and remove each entry that has no name/);
    await closed("an add of another name is refused");
    await R.secretRegistryOp({ op: "drop-unreadable" });
    assert.deepEqual(store.data[KEY].map((e) => e.name), [NAME, "OTHER", "LATER"], "a named one is not dropped with the unnamed");
    await closed("the named one is left");
    const r = await R.secretRegistryOp({ op: "remove", name: "LATER" });
    assert.deepEqual(r.data, { names: [NAME, "OTHER"], count: 2, encrypted: true });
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
    cold({ v: 3, entries: GOOD });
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

// --- a value holding half of a character ---

const HALVES = { "a high half": "abcdefgh\ud83dijkl", "a low half": "abcdefgh\ude00ijkl", "at the start": "\ude00abcdefgh", "at the end": "abcdefgh\ud83d", "two halves the wrong way round": "abcd\ude00\ud83defgh" };
const LATER = { name: "LATER_KEY", value: "later-Secret-4417" };

test("half of a surrogate pair is the one thing in a string that valueForms cannot encode", () => {
    for (const [what, v] of Object.entries(HALVES)) assert.throws(() => P.valueForms(v), { name: "URIError" }, what);
    let tried = 0;
    // Every UTF-16 unit on its own between letters: it throws exactly where the unit is a surrogate.
    for (let c = 0; c <= 0xffff; c++) {
        const v = `abcd${String.fromCharCode(c)}efgh`, half = c >= 0xd800 && c <= 0xdfff;
        let threw = false;
        try { P.valueForms(v); } catch { threw = true; }
        if (threw !== half || P.isStoredEntry({ name: "A", value: v }) === half || (P.entryRefusal([], { name: "A", value: v }) !== null) !== half) assert.fail(`U+${c.toString(16)}: threw ${threw}`);
        tried++;
    }
    assert.equal(tried, 0x10000);
    assert.ok(P.valueForms("x".repeat(300_000)).length > 0, "a stored value far past the cap still has its forms");
    assert.equal(P.entryRefusal([], { name: "A", value: "pass-🔑🔑🔑-word" }), null, "whole emoji are admitted");
});

test("an add of such a value is refused before anything is stored, and a secret added after it is scrubbed", async () => {
    for (const [what, value] of Object.entries(HALVES)) {
        cold(GOOD);
        await R.registryReady();
        const before = stored();
        const r = await R.secretRegistryOp({ op: "add", name: "HALF", value });
        assert.match(r.error, /half of a character/, what);
        assert.ok(!r.error.includes("abcd"), "the refusal quotes none of the value");
        assert.equal(stored(), before, `${what}: the store is unchanged`);
        assert.equal(R.registryIsReady(), true, what);
        await R.secretRegistryOp({ op: "add", ...LATER });
        assert.equal((await S.forModel(`${VALUE} ${LATER.value}`)).text, `${MARK} [REDACTED:LATER_KEY]`, what);
    }
});

test("an add whose write fails leaves the store and the scrub as they were, and a secret added after it is scrubbed", async () => {
    cold(GOOD);
    await R.registryReady();
    const before = stored(), subs = R.registrySubsNow();
    store.gateSet = async () => { throw new Error("disk full"); };
    await assert.rejects(R.secretRegistryOp({ op: "add", name: "OTHER", value: "other-secret-value" }));
    store.gateSet = null;
    assert.equal(stored(), before);
    assert.equal(R.registrySubsNow(), subs);
    await R.secretRegistryOp({ op: "add", ...LATER });
    assert.equal((await S.forModel(`${VALUE} ${LATER.value}`)).text, `${MARK} [REDACTED:LATER_KEY]`);
});

test("entering a name again with such a value leaves the old entry and its substitutions as they were", async () => {
    for (const [what, value] of Object.entries(HALVES)) {
        cold(GOOD);
        await R.registryReady();
        const before = stored(), subs = R.registrySubsNow();
        assert.match((await R.secretRegistryOp({ op: "add", name: NAME, value })).error, /half of a character/, what);
        assert.equal(stored(), before, what);
        assert.equal(R.registrySubsNow(), subs, what);
        assert.equal((await S.forModel(TEXT)).text, `before ${MARK} after`, what);
    }
});

// It matches text: a writer that builds the key from parts would pass it.
test("one place in the source writes the stored list, and it is the change every add, repair and remove goes through", () => {
    const root = new URL("../src/", import.meta.url);
    // Generated files (git-ignored) hold copies of the source, so they are left out.
    const files = readdirSync(root, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.gen\.ts$/.test(f));
    assert.ok(files.length > 300, `the source was read: ${files.length} files`);
    const naming = files.filter((f) => /ml_secret_registry|SECRET_REGISTRY_KEY/.test(readFileSync(new URL(f, root), "utf8"))).sort();
    assert.deepEqual(naming, ["backup/backup-inventory.ts", "sidebar/settings/secrets-section.tsx", "sw/sw-secret-registry.ts"]);
    const writes = (f) => readFileSync(new URL(f, root), "utf8").match(/storage\.local\.(set|remove|clear)\(|storage\.local\[/g) ?? [];
    assert.deepEqual(naming.map((f) => writes(f).length), [0, 0, 1]);
});

test("a restore drops the list from a settings payload that carries it, whatever its values", () => {
    const u = upgradeSettings({ sync: {}, local: { [KEY]: [{ name: "HALF", value: HALVES["a high half"] }, LATER] } });
    assert.ok(!(KEY in u.local));
    assert.deepEqual(u.dropped.map((d) => [d.area, d.key]), [["local", KEY]]);
});

// Half a pair as it was typed, as the store would hold it if it kept the half. Chrome's does not (the next fixture).
const OLD_STORE = [...GOOD, { name: "HALF", value: HALVES["a high half"] }, LATER];

test("upgrade: a store an earlier version wrote with such a value stays closed, names it for the person, scrubs the rest, and removing it heals", async () => {
    cold(OLD_STORE);
    await assert.rejects(R.registryReady(), { name: "RegistryUnreadable" });
    assert.equal(R.registryNeedsRepair(), true, "the person is pointed at Settings");
    assert.ok(!(await S.forModel(TEXT)).text.includes("before "), "a checked crossing stays closed");
    for (const v of [VALUE, LATER.value]) assert.ok(R.registrySubsNow().some((s) => s.find === v), "every other value is matched for a caller that does not ask");
    const { data } = await R.secretRegistryOp({ op: "list" });
    assert.deepEqual(data, { names: [NAME, LATER.name], count: 3, plain: true, unreadable: { names: ["HALF"], unnamed: 0, whole: false } });
    assert.deepEqual(store.data[KEY], OLD_STORE, "reading and listing rewrote nothing");
    await R.secretRegistryOp({ op: "remove", name: "HALF" });
    assert.equal(R.registryNeedsRepair(), false);
    assert.equal((await S.forModel(`${VALUE} ${LATER.value}`)).text, `${MARK} [REDACTED:LATER_KEY]`);
});

// What Chrome's storage holds after the same add: the half became U+FFFD on the way in (read back in a real browser).
test("upgrade: the store Chrome kept, a replacement character for the half, reads as an ordinary secret and the rest are scrubbed", async () => {
    const kept = "abcdefgh\ufffdijkl";
    cold([...GOOD, { name: "HALF", value: kept }, LATER]);
    await R.registryReady();
    assert.equal(R.registryNeedsRepair(), false);
    assert.deepEqual((await R.secretRegistryOp({ op: "list" })).data, { names: [NAME, "HALF", LATER.name], count: 3 }, "the person sees three ordinary rows");
    assert.equal((await S.forModel(`${VALUE} ${kept} ${LATER.value}`)).text, `${MARK} [REDACTED:HALF] [REDACTED:LATER_KEY]`);
});

test("upgrade: entering such a secret again with a whole value heals too", async () => {
    cold(OLD_STORE);
    await S.forModel(TEXT);
    await R.secretRegistryOp({ op: "add", name: "HALF", value: "abcdefgh🔑ijkl" });
    assert.equal(R.registryNeedsRepair(), false);
    assert.equal((await S.forModel(`a abcdefgh🔑ijkl ${VALUE}`)).text, `a [REDACTED:HALF] ${MARK}`);
});

test("a readable entry of a list with an unknown one replaces the last good entry of its name", async () => {
    cold(GOOD);
    await R.registryReady();
    change([{ name: GOOD[0].name, value: LATER.value }, 7]);
    assert.equal(R.registryIsReady(), false);
    assert.ok(R.registrySubsNow().some((s) => s.find === LATER.value), "the new value");
    assert.ok(!R.registrySubsNow().some((s) => s.find === VALUE), "the replaced value");
});

test("a list that changes to one with an unknown entry: its readable entries join the last good ones in memory", async () => {
    cold(GOOD);
    await R.registryReady();
    change([LATER, 7]);
    assert.equal(R.registryIsReady(), false);
    assert.equal(R.registryNeedsRepair(), true);
    const out = (await S.forModel(TEXT)).text;
    assert.ok(!out.includes("before ") && !out.includes(VALUE), `a checked crossing stays closed: ${out}`);
    for (const v of [VALUE, LATER.value]) assert.ok(R.registrySubsNow().some((s) => s.find === v), v);
});
