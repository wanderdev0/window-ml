// hub-replay-durable.test.mjs — the runtime admits a sealed command ONCE across connections and worker restarts: the
// admitted nonces kept in the allowlist's record (`DeviceRegistry.admit`), their bound, expiry and upgrade, what a save
// failure does, where the record travels, and the order (admit, written, THEN run) against a live hub. The red-team rows
// for the replays themselves are tests/redteam-hub-replay-reconnect.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { DeviceRegistry, MAX_ADMITTED_PER_SENDER, ADMIT_KEEP_MS } = await import("../src/hub/runtime/hub-devices.ts");
const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Kind, Role } = await import("../src/hub/wire.ts");
const { CLOCK_WINDOW_MS } = await import("../src/hub/seal.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { sealCommand } = await import("../src/hub/seal.ts");
const { OTHER_STORES } = await import("../src/backup/backup-inventory.ts");

const A = "a1".repeat(32);
const B = "b2".repeat(32);
const nonce = (i) => i.toString(16).padStart(32, "0");
/** A registry over an in-test record, with the record and every save visible. */
async function registry(initial = null, save = null) {
    const box = { saved: initial === null ? null : structuredClone(initial), saves: 0 };
    const reg = await DeviceRegistry.open(async () => structuredClone(box.saved), save ?? (async (st) => { box.saves++; box.saved = structuredClone(st); }));
    return { reg, box };
}
/** A record as today's main writes it: no `admitted`. */
const OLD_RECORD = {
    devices: { [A]: { principal: A, label: "phone", role: "client", scopes: ["view", "drive"], mayPair: false, mayRevoke: false, notAfterMs: 9e15, lastSeenMs: 1 } },
    revoked: { principals: ["c3".repeat(32)], certificates: [] },
    version: 5,
    signedAtMs: 4,
};

// --- admit: once per sender and nonce, written before it says "new" ---

test("admit: a nonce is new once, a replay after; another sender's same nonce is its own; the mark is in the saved record", async () => {
    const { reg, box } = await registry();
    const N = "c0ffee00deadbeef0123456789abcdef";
    assert.equal(await reg.admit(A, N, 1000), "new");
    assert.equal(box.saves, 1, "the mark was written before admit answered");
    assert.deepEqual(box.saved.admitted[A], [[N, 1000 + ADMIT_KEEP_MS]]);
    assert.equal(await reg.admit(A, N, 1001), "replay");
    assert.equal(await reg.admit(A.toUpperCase(), N.toUpperCase(), 1002), "replay", "case does not make a nonce new");
    assert.equal(await reg.admit(B, N, 1003), "new");
});

test("admit: a registry opened over the saved record (a new worker) refuses what the old one admitted", async () => {
    const { reg, box } = await registry();
    assert.equal(await reg.admit(A, nonce(7), 5000), "new");
    const again = await DeviceRegistry.open(async () => structuredClone(box.saved), async () => {});
    assert.equal(await again.admit(A, nonce(7), 5001), "replay");
});

test("admit: past MAX_ADMITTED_PER_SENDER live entries the sender is busy, another sender is served, and an expiry frees room", async () => {
    const { reg } = await registry();
    for (let i = 0; i < MAX_ADMITTED_PER_SENDER; i++) assert.equal(await reg.admit(A, nonce(i), 1000), "new");
    assert.equal(await reg.admit(A, nonce(MAX_ADMITTED_PER_SENDER), 1000), "busy", "the 513th is refused, not admitted by forgetting a live one");
    assert.equal(await reg.admit(A, nonce(0), 1000), "replay", "a full share still refuses its replays as replays");
    assert.equal(await reg.admit(B, nonce(0), 1000), "new", "another sender is served while A is full");
    assert.equal(await reg.admit(A, nonce(MAX_ADMITTED_PER_SENDER), 1000 + ADMIT_KEEP_MS), "new", "once A's entries expire it is admitted again");
});

test("admit: an entry is kept until its command can no longer pass the clock check, and forgotten after", async () => {
    const { reg, box } = await registry();
    assert.equal(await reg.admit(A, nonce(1), 0), "new");
    assert.equal(await reg.admit(A, nonce(1), ADMIT_KEEP_MS - 1), "replay", "inside 2 clock windows: refused");
    assert.equal(await reg.admit(A, nonce(2), ADMIT_KEEP_MS), "new");
    assert.deepEqual(box.saved.admitted[A].map(([n]) => n), [nonce(2)], "the expired entry left the record");
});

test("admit: the forget time is pinned to the inclusive clock rule: a nonce admitted at t is a replay at exactly t + 2 clock windows, and forgotten after", async () => {
    // seal.ts accepts a seal stamped s while |s - now| <= W. Admitted at the earliest now (s - W), the same seal is
    // still acceptable at s + W = admittedAt + 2W: that instant must still be a replay.
    const t = 1_000_000;
    const { reg } = await registry();
    assert.equal(await reg.admit(A, nonce(1), t), "new");
    assert.equal(await reg.admit(A, nonce(1), t + 2 * CLOCK_WINDOW_MS), "replay", "the edge the seal still accepts");
    assert.equal(await reg.admit(A, nonce(1), t + 2 * CLOCK_WINDOW_MS + 1), "new", "one millisecond later it can no longer pass the clock check, so it is forgotten");
});

test("admit: two concurrent admits of one sender and nonce: exactly one is new, the other a replay", async () => {
    const { reg } = await registry();
    const got = await Promise.all([reg.admit(A, nonce(1), 1000), reg.admit(A, nonce(1), 1000)]);
    assert.deepEqual([...got].sort(), ["new", "replay"]);
});

test("admit: with the save held, both concurrent admits are in flight before either save lands: the second is a replay at once, the first is new once its write lands", async () => {
    let land = () => {};
    const gate = new Promise((r) => { land = r; });
    let began = () => {};
    const started = new Promise((r) => { began = r; });
    const { reg, box } = await registry(null, async (st) => { began(); await gate; box.saved = structuredClone(st); });
    const first = reg.admit(A, nonce(1), 1000);
    const second = reg.admit(A, nonce(1), 1000);
    await started;
    assert.equal(box.saved, null, "no save has landed yet");
    // The queued microtasks run before one macrotask: an admit decided at once has settled by then. The save is let go
    // before any assertion, so a wrong answer fails the row instead of holding it.
    const second_ = await Promise.race([second, new Promise((r) => setImmediate(() => r("still waiting")))]);
    land();
    assert.equal(second_, "replay", "the second settles as a replay while the first save is still held");
    assert.equal(await first, "new");
    assert.deepEqual(box.saved.admitted[A].map(([n]) => n), [nonce(1)]);
});

// --- a mark that could not be written ---

test("admit: a save that fails answers unsaved, keeps the mark in memory (a replay in this worker is still refused), and later saves go on", async () => {
    let fail = true;
    const box = { saved: null };
    const reg = await DeviceRegistry.open(async () => null, async (st) => { if (fail) throw new Error("disk full"); box.saved = structuredClone(st); });
    assert.equal(await reg.admit(A, nonce(1), 1000), "unsaved");
    assert.equal(await reg.admit(A, nonce(1), 1001), "replay");
    fail = false;
    assert.equal(await reg.admit(A, nonce(2), 1002), "new");
    assert.deepEqual(box.saved.admitted[A].map(([n]) => n), [nonce(1), nonce(2)], "the next write carries the earlier mark too");
});

// --- upgrade: a record written before `admitted` existed ---

test("upgrade: a record with no admitted field starts an empty window, keeps its allowlist and revocations, and gains the field on the first admit", async () => {
    const { reg, box } = await registry(OLD_RECORD);
    assert.equal(reg.list().length, 1);
    assert.equal(reg.isRevoked("c3".repeat(32)), true);
    assert.equal(await reg.admit(A, nonce(1), 1000), "new");
    assert.deepEqual(box.saved.devices, OLD_RECORD.devices);
    assert.deepEqual(box.saved.revoked, OLD_RECORD.revoked);
    assert.equal(box.saved.version, 5);
    assert.deepEqual(Object.keys(box.saved.admitted), [A]);
});

test("upgrade: a record holding only expired entries is pruned on the first admit", async () => {
    const { reg, box } = await registry({ ...OLD_RECORD, admitted: { [A]: [[nonce(1), 10]], [B]: [[nonce(2), 20]] } });
    assert.equal(await reg.admit(A, nonce(1), 1000), "new", "an expired nonce is no replay");
    assert.deepEqual(box.saved.admitted, { [A]: [[nonce(1), 1000 + ADMIT_KEEP_MS]] }, "B's expired entry is gone");
});

for (const [label, admitted] of [
    ["a string", "nonsense"],
    ["an array", [[nonce(1), 9e15]]],
    ["null", null],
    ["bad tuples", { [A]: [["xyz", 9e15], [nonce(1)], [nonce(2), "soon"], 7, null] }],
    ["a sender that is not a principal", { "not-hex": [[nonce(1), 9e15]] }],
    ["a list that is not a list", { [A]: { 0: [nonce(1), 9e15] } }],
]) {
    test(`upgrade: a malformed admitted field (${label}) is an empty window, never a throw`, async () => {
        const { reg, box } = await registry({ ...OLD_RECORD, admitted });
        assert.equal(await reg.admit(A, nonce(1), 1000), "new");
        assert.deepEqual(box.saved.admitted, { [A]: [[nonce(1), 1000 + ADMIT_KEEP_MS]] });
        assert.equal(reg.list().length, 1, "the allowlist is untouched");
    });
}

// --- a revoked device's marks: kept until they expire, so its old seals stay refused whatever follows ---

test("revoke: a revoked device's admitted marks stay until their own forget time, so its old seal is still a replay, and then they go", async () => {
    const { reg, box } = await registry(OLD_RECORD);
    await reg.admit(A, nonce(1), 1000);
    assert.equal(await reg.revoke(A), true);
    assert.deepEqual(box.saved.admitted[A].map(([n]) => n), [nonce(1)], "the mark is still written after the revoke");
    assert.equal(await reg.admit(A, nonce(1), 1001), "replay", "the old seal is refused at admit, with no answer, not by the revoke check");
    assert.equal(await reg.admit(B, nonce(9), 1000 + ADMIT_KEEP_MS), "new");
    assert.equal(box.saved.admitted[A], undefined, "past its forget time the revoked device's mark is gone like any other");
});

test("re-add: a certificate revoked and the same key issued a fresh one: a seal admitted before is refused inside its window; a new seal is admitted", async () => {
    const { reg } = await registry(OLD_RECORD);
    assert.equal(await reg.admit(A, nonce(1), 1000), "new");
    // A certificate revoke leaves the device (the same principal, the same key) able to come back with a fresh certificate.
    await reg.revokeCertificate({ body: new Uint8Array([1, 2, 3]), signature: new Uint8Array(64) });
    assert.equal(await reg.admit(A, nonce(1), 1000 + ADMIT_KEEP_MS - 1), "replay", "the old seal, still inside its window, is refused");
    assert.equal(await reg.admit(A, nonce(2), 1000 + ADMIT_KEEP_MS - 1), "new", "a new seal from the re-added device is admitted");
});

// --- where the record travels: nowhere but the hub keyring ---

test("where admitted travels: not in the device list (device.list's answer), and the hub keyring holding it is never backed up", async () => {
    const { reg } = await registry(OLD_RECORD);
    await reg.admit(A, nonce(0xabcdef), 1000);
    const listed = JSON.stringify(reg.list());
    assert.ok(!listed.includes(nonce(0xabcdef)) && !listed.includes("admitted"), `the list carries no nonce: ${listed}`);
    assert.deepEqual(OTHER_STORES.find((s) => s.name === "ml-hub-keyring")?.backup, "never");
    assert.match(readFileSync(new URL("../src/hub/keyring.ts", import.meta.url), "utf8"), /"ml-hub-keyring"/, "the keyring's database is the store the inventory names");
});

test("where admitted travels: only the worker's hub module reads or writes the keyring's devices record", () => {
    const hits = execFileSync("git", ["grep", "-l", "-E", `record<DeviceState>\\("devices"\\)|putRecord\\("devices"`, "--", "src"], { encoding: "utf8" }).trim().split("\n");
    assert.deepEqual(hits, ["src/sw/sw-hub.ts"]);
});

// --- the shipped worker passes a registry, so the no-registry fallback never runs there ---

test("tripwire: sw-hub.ts builds its HubRuntime with the allowlist (devices), so admitted commands outlive the worker", () => {
    const src = readFileSync(new URL("../src/sw/sw-hub.ts", import.meta.url), "utf8");
    const at = src.indexOf("new HubRuntime({");
    assert.ok(at > 0, "sw-hub.ts builds a HubRuntime");
    const block = src.slice(at, src.indexOf("});", at));
    assert.match(block, /^\s*devices,\s*$/m, "the runtime is given the registry");
});

// --- the order against a live hub: admitted, written, THEN run ---

/** One hub, one runtime whose record's saves the test controls, and an all-scope client that sends to it. */
async function world() {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.approve, SCOPE.screen, SCOPE.admin], "root phone", { notAfterMs: Date.now() + 30 * 86_400_000 });
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey: crypto.getRandomValues(new Uint8Array(32)), pairedAtMs: Date.now() };
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const statuses = [];
    const online = () => statuses.filter((s) => s.state === "online").length;
    const store = { saved: null };
    // Every runtime started here, stopped by `close` however the test ended: one left running reconnects forever.
    const started = [];
    /** A runtime over the record as last WRITTEN; `onSave` can hold a write (the worker dying before it lands). */
    const startRuntime = async (onSave = null, { registry = true } = {}) => {
        const side = { commands: [], localIds: ["local"], list: () => [], watch: () => () => {}, async command(c) { side.commands.push(c); return { ok: true, data: { mode: "steer" } }; } };
        const devices = await DeviceRegistry.open(async () => structuredClone(store.saved), async (st) => { if (onSave) await onSave(st); store.saved = structuredClone(st); });
        const before = online();
        const conns = [];
        const rt = new HubRuntime({ membership, side, ...(registry ? { devices } : {}), signer: runtime.identity, connect: async () => { const c = await HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }); conns.push(c); return c; }, onStatus: (s) => statuses.push(s) });
        const running = rt.run();
        await poll("runtime online", () => online() > before);
        /** Drop the runtime's connection as a hub would, and wait until it is back online on a new one. */
        const reconnect = async () => { const n = online(); conns[conns.length - 1].close(); await poll("runtime back online", () => online() > n); };
        const handle = { side, reconnect, stopped: false, stop: async () => { if (handle.stopped) return; handle.stopped = true; rt.stop(); await running; } };
        started.push(handle);
        return handle;
    };
    const client = await HubClient.connect({ ...common, ...admin, role: Role.ROLE_CLIENT });
    const events = [];
    (async () => { try { for (;;) { const e = await client.next(); events.push(e); if (e.kind === "closed") break; } } catch { /* closed */ } })();
    const answerTo = async (n, ms) => {
        let found = null;
        await poll("an answer", () => (found = events.find((e) => e.kind === "result" && e.opened.answers.every((x, i) => x === n[i]))), ms).catch(() => {});
        return found ? JSON.parse(new TextDecoder().decode(found.opened.body)) : null;
    };
    const send = async (cmd) => {
        const { sealed, nonce: n } = await sealCommand(admin, to, SCOPE.drive, new TextEncoder().encode(JSON.stringify(cmd)), Date.now());
        client.direct(to.principal, Kind.KIND_COMMAND, sealed);
        return { sealed, nonce: n };
    };
    const answers = (n) => events.filter((e) => e.kind === "result" && e.opened.answers.every((x, i) => x === n[i])).length;
    const replay = (sealed) => client.direct(to.principal, Kind.KIND_COMMAND, sealed);
    const cmd = (text = "hello") => ({ type: "session.send", session: { runtime: hex(runtime.principal), hash: "aaaa0001" }, text });
    /** A fresh command sent AFTER a replay and waited for: the replay, delivered first, has been admitted or refused by then. */
    const fence = async () => { const f = await send(cmd("fence")); return answerTo(f.nonce, 5000); };
    /** A second client device with its own principal: it can send (and be answered) while the first is refused. */
    const second = async () => {
        const dev = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "second phone", { notAfterMs: Date.now() + 30 * 86_400_000 });
        const c = await HubClient.connect({ ...common, ...dev, role: Role.ROLE_CLIENT });
        const evs = [];
        (async () => { try { for (;;) { const e = await c.next(); evs.push(e); if (e.kind === "closed") break; } } catch { /* closed */ } })();
        const sendFrom = async (command) => {
            const { sealed, nonce: n } = await sealCommand(dev, to, SCOPE.drive, new TextEncoder().encode(JSON.stringify(command)), Date.now());
            c.direct(to.principal, Kind.KIND_COMMAND, sealed);
            const found = await poll("an answer", () => evs.find((e) => e.kind === "result" && e.opened.answers.every((x, i) => x === n[i])));
            return JSON.parse(new TextDecoder().decode(found.opened.body));
        };
        return { sendFrom, close: () => { try { c.close(); } catch { /* */ } } };
    };
    return { store, adminHex: hex(admin.principal), second, startRuntime, send, replay, answerTo, answers, cmd, fence, close: async () => { try { client.close(); } catch { /* */ } for (const r of started) await r.stop(); hub.stop(); } };
}

test("order: the handler does not run until the mark is written; a worker that dies first leaves the command to run ONCE, on the replay", { ...LIVE }, async () => {
    const w = await world();
    let release = () => {};
    try {
        const held = new Promise((_, reject) => { release = reject; });
        held.catch(() => {});   // released on every path; only the held write is meant to see it
        let pending = false;
        // Hold only the write that carries an admitted mark (presence writes the allowlist too, and goes through).
        const r1 = await w.startRuntime(async (st) => { if (Object.keys(st.admitted ?? {}).length) { pending = true; await held; } });
        const s = await w.send(w.cmd());
        await poll("the mark's write began", () => pending);
        assert.equal(r1.side.commands.length, 0, "the handler waits for the write");
        // The worker is replaced before its write landed: the new one reads the record as last written.
        await r1.stop();
        assert.equal(Object.keys(w.store.saved?.admitted ?? {}).length, 0, "no mark was written");
        const r2 = await w.startRuntime();
        w.replay(s.sealed);
        const answered = await w.answerTo(s.nonce, 5000);
        assert.equal(answered?.ok, true, `the replay is the command's first run: ${JSON.stringify(answered)}`);
        release(new Error("the old worker is gone"));
        w.replay(s.sealed);
        assert.equal((await w.fence())?.ok, true, "the fence is answered");
        const runs = [...r1.side.commands, ...r2.side.commands].filter((c) => c.text === "hello").length;
        assert.equal(runs, 1, "the command ran once across both workers, and the further replay ran nothing");
    } finally {
        release(new Error("the test ended"));
        await w.close();
    }
});

test("unsaved: a mark that cannot be written runs nothing, answers 'send it again', and a replay of that seal runs nothing either", { ...LIVE }, async () => {
    const w = await world();
    try {
        const r = await w.startRuntime(async (st) => { if (Object.keys(st.admitted ?? {}).length) throw new Error("disk full"); });
        const s = await w.send(w.cmd());
        const answered = await w.answerTo(s.nonce, 5000);
        assert.deepEqual(answered, { ok: false, error: { code: "unavailable", message: "the runtime could not record this command; send it again" } });
        assert.equal(r.side.commands.length, 0, "the handler did not run");
        w.replay(s.sealed);
        const fenced = await w.fence();
        assert.equal(fenced?.error?.code, "unavailable", "the fence is answered (its own mark cannot be written either)");
        assert.equal(r.side.commands.length, 0, "nothing retries the same seal: no path runs it after the refusal");
        assert.equal(w.answers(s.nonce), 1, "the seal was answered once, the replay not at all");
    } finally {
        await w.close();
    }
});

test("busy: a sender at its bound that sends one more NEW sealed command gets no answer and runs nothing, while another sender is still served", { ...LIVE }, async () => {
    const w = await world();
    let other = null;
    try {
        const live = Date.now() + 3_600_000;
        w.store.saved = {
            devices: {}, revoked: { principals: [], certificates: [] }, version: 0, signedAtMs: 0,
            admitted: { [w.adminHex]: Array.from({ length: MAX_ADMITTED_PER_SENDER }, (_, i) => [nonce(i), live]) },
        };
        const r = await w.startRuntime();
        const s = await w.send(w.cmd("over the bound"));
        other = await w.second();
        const served = await other.sendFrom(w.cmd("fence"));
        assert.equal(served?.ok, true, "another sender is served by the same runtime");
        assert.equal(w.answers(s.nonce), 0, "the over-the-bound sender got no answer");
        assert.deepEqual(r.side.commands.map((c) => c.text), ["fence"], "the handler ran for the other sender only");
    } finally {
        other?.close();
        await w.close();
    }
});

test("no registry: a runtime built without devices answers a sealed command once and drops the same seal delivered again, on a new connection too", { ...LIVE }, async () => {
    const w = await world();
    try {
        const r = await w.startRuntime(null, { registry: false });
        const s = await w.send(w.cmd());
        assert.equal((await w.answerTo(s.nonce, 5000))?.ok, true, "the first delivery is answered");
        // The receiver's own window is per connection: the replay that reaches the fallback is one on a NEW connection.
        await r.reconnect();
        w.replay(s.sealed);
        assert.equal((await w.fence())?.ok, true, "the fence is answered, so the replay has been dealt with");
        assert.equal(r.side.commands.filter((c) => c.text === "hello").length, 1, "the handler ran once");
        assert.equal(w.answers(s.nonce), 1, "the replay got no second answer");
    } finally {
        await w.close();
    }
});
