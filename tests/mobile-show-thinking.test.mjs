// mobile-show-thinking.test.mjs — the phone app's "Show thinking in finished replies" (mobile/src/show-thinking.ts): off
// unless this phone turned it on, kept across an app restart, and off for a phone updated from a version without it.
// AsyncStorage is the Map stub the drafts tests use; React is stubbed to a plain read of the snapshot. Each "app start"
// imports a FRESH copy of the module.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const store = new Map();
globalThis.__mobileDraftsStore = store;
const STUB = new URL("./fixtures/async-storage-stub.cjs", import.meta.url).href;
const REACT = new URL("./fixtures/react-snapshot-stub.cjs", import.meta.url).href;
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === "@react-native-async-storage/async-storage") return { url: STUB, shortCircuit: true };
        if (specifier === "react" && context.parentURL?.includes("/mobile/src/show-thinking.ts")) return { url: REACT, shortCircuit: true };
        return next(specifier, context);
    },
});

let starts = 0;
/** A fresh app start: a new copy of the module, storage as the last run left it, loaded as App.tsx loads it. */
async function start() {
    const T = await import(`../mobile/src/show-thinking.ts?start=${++starts}`);
    await T.loadShowThinking();
    return T;
}
/** Let the fire-and-forget write land. */
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => { store.clear(); globalThis.__mobileDraftsHook = undefined; });

// --- the stored choice ---

test("off until turned on, and the choice either way is there after an app restart", async () => {
    const first = await start();
    assert.equal(first.useShowThinking(), false);
    first.setShowThinking(true);
    assert.equal(first.useShowThinking(), true, "at once, before the write lands");
    await settle();
    const second = await start();
    assert.equal(second.useShowThinking(), true);
    second.setShowThinking(false);
    await settle();
    assert.equal((await start()).useShowThinking(), false);
});

test("what a version without the setting left in storage reads as off", async () => {
    // FIXTURE: the settings keys the app wrote before this one existed.
    store.set("wml-theme", "dark");
    store.set("wml-code-size", "14");
    assert.equal((await start()).useShowThinking(), false);
});

test("any stored value but \"true\", and a storage that fails, read as off", async () => {
    for (const raw of ["false", "1", "yes", "TRUE", "", "{}"]) {
        store.set("wml-show-thinking", raw);
        assert.equal((await start()).useShowThinking(), false, JSON.stringify(raw));
    }
    store.set("wml-show-thinking", "true");
    globalThis.__mobileDraftsHook = async () => { throw new Error("disk"); };
    assert.equal((await start()).useShowThinking(), false);
});
