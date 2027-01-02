// redteam-ml-wire-schema-fake.test.mjs — pins the stated limit of ruling 133 (docs/spec/SECRET_HANDLES.md, "What the
// worker serves to code is faked") on the schema member of the ml wire: a registered value passed as a schema object
// key comes back as its stand-in on the wire (the session's fake: RDCT and letters and digits, the value's length),
// and any other string comes back unchanged. The wire's answer is the catch-all mask (`answerOf` -> `wireFake`).

import { test } from "node:test";
import assert from "node:assert/strict";

const NAME = "DB_PASS";
const SECRET = "hunter2-correct-horse";
const OTHER = "not-a-registered-secret";
const local = { ml_secret_registry: [{ name: NAME, value: SECRET }] };
const changed = [];
globalThis.chrome = {
    runtime: { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener() {} } },
    storage: {
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        local: {
            get: async (k) => {
                if (typeof k === "string") return k in local ? { [k]: local[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in local).map((x) => [x, local[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in local ? local[x] : d]));
            },
            set: async (o) => { Object.assign(local, o); }, remove: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: (f) => changed.push(f) },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
};

const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;

const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
/** The session's fake for `SECRET`: RDCT and letters and digits, its length (ruling 101). */
const FAKE = new RegExp(`RDCT[A-Za-z0-9]{${SECRET.length - 4}}`);

/** One wire call as the offscreen document makes it: an ML_CALL naming the client's handle. */
const call = (w, runId, seq, member, args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: w.handle, run: runId, seq, call: member, args }, OFFSCREEN, res));

// --- the stated limit of ruling 133 on the schema member ---

test("RED TEAM ml wire: a registered value passed to ml.schema comes back as its stand-in and any other string unchanged", async () => {
    const runId = "run-wire-schema-1";
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full" });
    try {
        const hit = await call(w, runId, 1, "schema", [{ [SECRET]: 1 }]);
        const miss = await call(w, runId, 2, "schema", [{ [OTHER]: 1 }]);
        assert.equal(hit.error, undefined, JSON.stringify(hit));
        assert.equal(miss.error, undefined, JSON.stringify(miss));
        assert.equal(typeof hit.value, "string");
        assert.equal(typeof miss.value, "string");
        assert.ok(!hit.value.includes(SECRET), `the registered value is answered as its stand-in: ${hit.value}`);
        assert.match(hit.value, FAKE);
        assert.ok(miss.value.includes(OTHER), `any other string is answered unchanged: ${miss.value}`);
        assert.ok(!FAKE.test(miss.value));
    } finally {
        w.close();
    }
});
