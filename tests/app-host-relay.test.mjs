// app-host-relay.test.mjs — what an extension page that hosts the app does with a message from the app's frame that is
// not one of ours (src/sidebar/app-host.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

const { relayAppToWorker } = await import("../src/sidebar/app-host.ts");

// --- a message that is not one of the app's ---

test("a message that is not an object is not ours, throws nothing and sends nothing; a highlight still goes to the worker", (t) => {
    const sent = [];
    globalThis.chrome = { runtime: { sendMessage: async (m) => { sent.push(m); } } };
    t.after(() => { delete globalThis.chrome; });
    for (const d of ["registerExtension", 7, true, null, undefined, Symbol("x")]) assert.equal(relayAppToWorker(d, 7, "devtools", () => {}), false, String(d));
    assert.deepEqual(sent, []);
    assert.equal(relayAppToWorker({ __mlHighlight: null }, 7, "devtools", () => {}), true);
    assert.equal(sent[0]?.type, "ML_HL_REMOTE");
});
