// RED TEAM — warmShownNames (the forms shownNameNow masks a stored file name with): a secret read that failed must not
// stand as the forms, a read that began before a secret setting changed must not land after it, the cached forms hold
// only for the registry list they were read under, and concurrent callers share one read. Its own file because the
// worker's chrome.storage.onChanged listener registers at sw-scrub's import, which needs chrome set before any module
// that reaches it is imported (tests/files-delete-store.test.mjs does the same). Rows in redteam-files-delete-attached
// test every other surface of the delete.

import test from "node:test";
import assert from "node:assert/strict";

const T = { timeout: 20000 };
const SECRET = "hunter2-correct-horse";
/** `secrets`: a read of the secret settings rejects. */
const fails = { secrets: false };
/** Held by the local storage's secret read while set; `secretsSeen` resolves the moment one starts. `secretsCalls` counts them. */
const ctl = { secretsGate: null, secretsRelease: null, secretsSeen: null, secretsCalls: 0 };
const local = { ml_secret_registry: [{ name: "DB_PASS", value: SECRET }] };
const sync = {};
const onChangedListeners = [];
const fireChange = (changes, areaName) => { for (const f of onChangedListeners) f(changes, areaName); };
const area = (store) => ({
    get: async (keys) => {
        if (keys == null) return structuredClone(store);
        const defaults = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
        if (fails.secrets && "apiKey" in defaults) throw new Error("storage.sync unavailable");
        if ("apiKey" in defaults) {
            ctl.secretsCalls++;
            ctl.secretsSeen?.();
            if (ctl.secretsGate) await ctl.secretsGate;
        }
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return structuredClone({ ...defaults, ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])) });
    },
    set: async (o) => { Object.assign(store, structuredClone(o)); },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
globalThis.chrome = {
    storage: { local: area(local), sync: area(sync), onChanged: { addListener: (f) => onChangedListeners.push(f) } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};

const scrub = await import("../src/sw/sw-scrub.ts");
const registry = await import("../src/sw/sw-secret-registry.ts");

test("RED TEAM (warmShownNames): a failed secret read is read again on the next call, a read begun before a secret setting changed never lands, the forms follow the registry's list, and concurrent callers share one read", T, async () => {
    const name = `k-${SECRET}.txt`, masked = "k-[REDACTED:DB_PASS].txt";
    const go = () => {
        const r = ctl.secretsRelease;
        ctl.secretsRelease = null; ctl.secretsGate = null; ctl.secretsSeen = null;
        r?.();
    };
    const restore = async () => {
        fails.secrets = false; go();
        registry._setRegistryForTest([{ name: "DB_PASS", value: SECRET }]);
        fireChange({ apiKey: { newValue: "x" } }, "sync");
        await scrub.warmShownNames();
    };
    const invalidate = () => fireChange({ apiKey: { newValue: "x" } }, "sync");
    const waitFor = async (fn, what) => { for (let i = 0; i < 500 && !fn(); i++) await new Promise((r) => setTimeout(r, 1)); assert.ok(fn(), what); };
    try {
        await restore();
        assert.equal(scrub.shownNameNow(name), masked, "the restored forms do not mask");
        // 1. A failed read leaves the forms unknown; the next call reads again and masks.
        fails.secrets = true; invalidate();
        try {
            assert.equal(scrub.shownNameNow(name), undefined, "after a secret setting changed, a stale form was used");
            await scrub.warmShownNames();
            assert.equal(scrub.shownNameNow(name), undefined, "a failed read stood as the forms");
        } finally { fails.secrets = false; }
        await scrub.warmShownNames();
        assert.equal(scrub.shownNameNow(name), masked, "after the failure cleared, the forms were not read again");
        // 2. A read begun before a secret setting changed does not land: a call starts the read, the setting changes
        //    while it waits, and the repair reads once more before it ends.
        invalidate();
        let release, seen = false;
        ctl.secretsGate = new Promise((r) => { release = r; ctl.secretsRelease = r; });
        ctl.secretsSeen = () => { seen = true; };
        const c0 = ctl.secretsCalls;
        const repair = scrub.warmShownNames();
        await waitFor(() => seen, "the first read never started");
        assert.equal(scrub.shownNameNow(name), undefined);
        invalidate();
        assert.equal(ctl.secretsCalls - c0, 1, "the first config read was not in flight");
        go();
        release();
        await repair;
        assert.equal(scrub.shownNameNow(name), masked);
        assert.equal(ctl.secretsCalls - c0, 4, "the stale read landed without one more read");
        // 3. The registry's list changes with no setting change: the cached forms do not hold, one read masks by the new list.
        assert.equal(scrub.shownNameNow(name), masked);
        registry._setRegistryForTest([]);
        assert.equal(scrub.shownNameNow(name), undefined, "a changed registry still answered with the old forms");
        await scrub.warmShownNames();
        assert.equal(scrub.shownNameNow(name), name, "with no registered secret the name is unchanged");
        registry._setRegistryForTest([{ name: "DB_PASS", value: SECRET }]);
        assert.equal(scrub.shownNameNow(name), undefined);
        await scrub.warmShownNames();
        assert.equal(scrub.shownNameNow(name), masked);
        // 4. Two callers asking at once share one read.
        invalidate();
        let release2, seen2 = false;
        ctl.secretsGate = new Promise((r) => { release2 = r; ctl.secretsRelease = r; });
        ctl.secretsSeen = () => { seen2 = true; };
        const c1 = ctl.secretsCalls;
        const p1 = scrub.warmShownNames(), p2 = scrub.warmShownNames();
        assert.equal(p1, p2, "two callers started two reads");
        await waitFor(() => seen2, "the shared read never started");
        go();
        release2();
        await Promise.all([p1, p2]);
        assert.equal(ctl.secretsCalls - c1, 2, "concurrent callers read the secrets more than once");
        assert.equal(scrub.shownNameNow(name), masked);
        assert.equal(ctl.secretsCalls - c1, 2);
    } finally { await restore(); }
});
