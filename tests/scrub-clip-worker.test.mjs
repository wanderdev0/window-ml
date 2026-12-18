// scrub-clip-worker.test.mjs — the worker's clip for model-bound text (sw-scrub.ts `clipForModel`): ONE read of the
// config and the registry per call, the model's text scrubbed of both with the token shapes, and the person's key
// (the run log's `key`) built from the same snapshot with forPerson's rule: registered values masked, the backend's own
// secrets kept. A read that fails gives forModel's failure sentence, never the raw text. The window rule itself is
// tests/scrub-clip.test.mjs's.
import { test } from "node:test";
import assert from "node:assert/strict";

const CONFIG_KEY = "sk-config-key-0123456789";
const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: CONFIG_KEY };
let syncReads = 0;
let syncFails = false;
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => { syncReads++; if (syncFails) throw new Error("sync unreadable"); return { ...(d ?? {}), ...sync }; }, set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { clipForModel } = await import("../src/sw/sw-scrub.ts");

/** A value of characters no marker, filler or note holds, so any of them in an output is a fragment. */
const VALUE = "#$%&*()!~@^#$%&*()!~";
const leaks = (text) => [...text].some((c) => "#$%&*()!~@^".includes(c));
_setRegistryForTest([{ name: "SEC", value: VALUE }]);

// --- one snapshot per call ---

test("clipForModel reads the config once per call, for the model's text and the key together", async () => {
    const raw = `${"a".repeat(50)}${VALUE}${"b".repeat(500)}`;
    for (const side of ["head", "tail"]) {
        const before = syncReads;
        await clipForModel(raw, 100, side);
        assert.equal(syncReads - before, 1, `${side}: one config read per call, got ${syncReads - before}`);
    }
});

// --- what each reader gets ---

test("clipForModel: the model's text masks the config's key and the registered value; the key keeps the config's key and masks the value", async () => {
    const raw = `key ${CONFIG_KEY} then ${VALUE} ${"b".repeat(500)}`;
    const r = await clipForModel(raw, 120, "head");
    assert.ok(!r.text.includes(CONFIG_KEY), `the model never reads the config's key: ${JSON.stringify(r.text)}`);
    assert.ok(r.text.includes("[REDACTED:SEC]") && !leaks(r.text), `the model's text masks the value: ${JSON.stringify(r.text)}`);
    assert.ok(r.text.length <= 120, `at most N: ${r.text.length}`);
    assert.ok(r.changed, "a masked text is changed");
    assert.deepEqual(r.counts, { SEC: 1 });
    for (const [at, name] of r.cuts) assert.ok(r.text.startsWith(`[REDACTED:${name}]`, at), `cut at ${at} on its marker`);
    assert.ok(r.key.includes(CONFIG_KEY), `the person's key keeps the backend's own secret: ${JSON.stringify(r.key)}`);
    assert.ok(r.key.includes("[REDACTED:SEC]") && !leaks(r.key), `the key masks the registered value: ${JSON.stringify(r.key)}`);
    assert.ok(r.key.length <= 120, `the key is clipped too: ${r.key.length}`);
});

test("clipForModel: a value the clip would cut in two leaves no fragment in the model's text or the key, head and tail", async () => {
    for (const side of ["head", "tail"]) {
        for (let k = 60; k <= 110; k += 5) {
            const raw = side === "head" ? `${"a".repeat(k)}${VALUE}${"b".repeat(400)}` : `${"b".repeat(400)}${VALUE}${"a".repeat(k)}`;
            const r = await clipForModel(raw, 100, side);
            assert.ok(!leaks(r.text), `${side} k=${k}: model text: ${JSON.stringify(r.text)}`);
            assert.ok(!leaks(r.key), `${side} k=${k}: key: ${JSON.stringify(r.key)}`);
            assert.equal(r.whole, raw.length);
            assert.ok(side === "head" ? r.from === 0 : r.to === raw.length, `${side} k=${k}: the kept span sits at its end`);
        }
    }
});

test("clipForModel: a text with nothing to mask is unchanged and kept to N", async () => {
    const raw = "x".repeat(1000);
    const r = await clipForModel(raw, 100, "head");
    assert.equal(r.text, "x".repeat(100));
    assert.equal(r.changed, false);
    assert.deepEqual(r.counts, {});
    assert.equal(r.key, r.text);
});

// --- a read that fails ---

test("clipForModel: a config read that fails gives forModel's failure sentence; the key, which never needs the config, still masks the registered value", async () => {
    syncFails = true;
    try {
        const raw = `key ${CONFIG_KEY} then ${VALUE} ${"b".repeat(300)}`;
        const r = await clipForModel(raw, 100, "head");
        assert.equal(r.text, "Error: the tool failed (its message could not be checked).");
        assert.ok(r.changed);
        assert.deepEqual(r.counts, {});
        assert.deepEqual(r.cuts, []);
        assert.ok(r.key.includes("[REDACTED:SEC]") && !leaks(r.key), `the key masks the value: ${JSON.stringify(r.key)}`);
        assert.ok(r.key.length <= 100);
    } finally { syncFails = false; }
});
