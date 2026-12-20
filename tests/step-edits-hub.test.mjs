// step-edits-hub — a python_exec step's `edits` field never crosses the hub: removed on the wire, live and backfilled,
// while the local store keeps it (FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 3).
import test from "node:test";
import assert from "node:assert/strict";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { device, hex } from "./fixtures/hub-harness.mjs";

const { generateIdentity } = await import("../src/hub/keys.ts");
const { ChannelKey, StreamReader, Receiver } = await import("../src/hub/seal.ts");
const { Role } = await import("../src/hub/wire.ts");
const { SessionPublisher } = await import("../src/hub/runtime/session-publisher.ts");
const { eventsChannel, keysChannel, decodeStreamFrame } = await import("../src/hub/runtime/session-relay.ts");

const CANARY = "HUBROWCANARY-3k";
const HASH = "aaaa0001";
const LIMIT = 1 << 20;
/** What slice 2 stores on a python_exec step: one file, its rows. */
const EDITS = () => ({ files: [{ path: "agent/a.py", change: "edited", before: 10, after: 20, rows: [{ kind: "same", text: "keep", a: 1, b: 1 }, { kind: "add", text: `x = "${CANARY}"`, b: 2 }, { kind: "gap", skipped: 4 }] }], more: 1 });
const step = (over = {}) => ({ kind: "agent-step", id: HASH, ts: 1, save: true, session: { hash: HASH, turn: 0 }, step: 1, seq: 1, tool: "python_exec", arguments: { code: "x = 1" }, result: "RESULT-OK", edits: EDITS(), ...over });

// --- the live stream: SessionPublisher.publish, read back through the seal ---

/** A publisher over a recording hub, and a reader for what it sealed (no hub process: the frames are captured). */
async function wire() {
    const root = await generateIdentity();
    const rt = await device(root, Role.ROLE_RUNTIME, [], "laptop");
    const phone = await device(root, Role.ROLE_CLIENT, ["view"], "phone");
    const channels = await ChannelKey.generate();
    const out = [];
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (channel, payload) => out.push({ channel: hex(channel), payload }) };
    const pub = new SessionPublisher(hub, channels, rt.principal);
    await pub.deviceOnline({ id: hex(phone.principal), scopes: ["view"], recipient: { principal: phone.principal, agreementKey: phone.agreement.publicKey } });
    const receiver = await Receiver.create(phone.identity, phone.agreement, root.publicKey);
    /** Publish `events` in order; return the messages a phone decodes from the event channel. */
    async function sent(events) {
        for (const [i, event] of events.entries()) await pub.publish(HASH, { type: "event", v: 1, session: { runtime: "rt", hash: HASH }, epoch: "w1.0", cursor: i + 1, event });
        const keys = hex(await keysChannel(channels, HASH)), evs = hex(await eventsChannel(channels, HASH));
        const grant = out.find((f) => f.channel === keys);
        const reader = new StreamReader(await receiver.openGrant(rt.principal, grant.payload, Date.now()));
        const msgs = [];
        for (const f of out.filter((x) => x.channel === evs)) msgs.push(decodeStreamFrame((await reader.open(f.payload)).batch));
        return msgs;
    }
    return { sent };
}

test("a step published live reaches the wire without `edits` or its rows, and with its other fields whole", async () => {
    const w = await wire();
    const original = step();
    const [m] = await w.sent([original]);
    assert.equal(m.event.result, "RESULT-OK", "control: the rest of the event crossed");
    assert.equal(m.event.tool, "python_exec");
    assert.equal(m.event.edits, undefined, "edits is stripped from the wire");
    assert.ok(!JSON.stringify(m).includes(CANARY), "no row's text is on the wire");
    assert.ok(original.edits.files[0].rows.length === 3, "and the caller's event, so the store's, is not touched");
});

test("a nested-ask re-emit of the last step (sw-run-host.ts lastStepEv, `{ ...base, asks }`) meets the same strip on the wire", async () => {
    // Driving the real re-emit needs the whole worker run host; this row publishes the shape it re-emits (the stored
    // step whole, plus `asks`) at the publisher, which is the one place a live event leaves for the hub.
    const w = await wire();
    const ask = { id: "a0123456789abcdef01234567", kind: "sh", facts: { argv: ["ls"] }, state: "pending", raisedAt: 1 };
    const [m] = await w.sent([{ ...step({ pending: true }), asks: [ask] }]);
    assert.deepEqual(m.event.asks, [ask], "control: the asks crossed");
    assert.equal(m.event.edits, undefined, "edits is stripped from the re-emitted step too");
    assert.ok(!JSON.stringify(m).includes(CANARY));
});

// --- hub backfill: session.backfill over the hub, both branches ---

/** A handler over a real index holding one saved session whose stored history is `events`. */
function world(events) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    const deps = {
        runtime: "local", index,
        describe: () => ({ kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } }),
        storedEvents: async () => events,
        now: () => 42,
    };
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 7, trusted: true });
    index.markSaved(HASH);
    return createCommandHandler(deps);
}
const BACKFILL = { type: "session.backfill", session: { runtime: "local", hash: HASH } };

test("hub backfill WITH a byte budget (fitEvent runs): the page's step carries no `edits` and no row text", async () => {
    const run = world([step()]);
    const r = await run(BACKFILL, { via: "hub", scopes: ["view"], resultBytes: 500_000, hubPayloadBytes: LIMIT });
    assert.equal(r.ok, true);
    assert.equal(r.data.events[0].result, "RESULT-OK", "control: the step is there");
    assert.equal(r.data.events[0].edits, undefined);
    assert.ok(!JSON.stringify(r).includes(CANARY));
});

test("hub backfill WITHOUT a byte budget (fitEvent not run): the page's step carries no `edits` and no row text", async () => {
    const run = world([step()]);
    const r = await run(BACKFILL, { via: "hub", scopes: ["view"] });
    assert.equal(r.ok, true);
    assert.equal(r.data.events[0].result, "RESULT-OK", "control: the step is there");
    assert.equal(r.data.events[0].edits, undefined);
    assert.ok(!JSON.stringify(r).includes(CANARY));
});

// --- the store is unchanged ---

test("CONTROL: a local reader of the same stored session still gets `edits`, rows and canary", async () => {
    const stored = [step()];
    const run = world(stored);
    const r = await run(BACKFILL, { via: "this browser" });
    assert.equal(r.ok, true);
    assert.deepEqual(r.data.events[0].edits, EDITS());
    assert.ok(JSON.stringify(r).includes(CANARY));
    assert.deepEqual(stored[0].edits, EDITS(), "and the stored copy is untouched by a hub read");
    await run(BACKFILL, { via: "hub", scopes: ["view"] });
    assert.deepEqual(stored[0].edits, EDITS(), "a hub read does not strip the store's own copy");
});
