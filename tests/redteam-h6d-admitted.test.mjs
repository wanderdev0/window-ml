// redteam-h6d-admitted.test.mjs — what a sealed command may get from the runtime's admitted set (H6(d): the
// DeviceRegistry.admit record that outlives a connection and a worker). One file, two terms:
//
// Term 1, the order and the bounds. (a) no handler and no answer while the admitted write is pending; (b) a write
// that rejects runs nothing and answers `unavailable` with the pinned text; (c) a worker replaced after the admit
// persisted runs no replay and answers it nothing; (d) the check-and-set is synchronous, so two concurrent admits of
// the same nonce admit one and refuse the other as a replay, and two same-tick deliveries of one sealed command call
// the handler once; (e) at most 512 live entries per sender, the 513th refused as busy with no handler call and no
// answer while another sender is served, an entry kept until its forget time (replay refused at forgetAt - 1, gone at
// forgetAt) and a seal outside the clock window still refused; (f1) a revoked device's entries stay in the persisted
// record until their forget time and are gone after it; (f2) its old seal gets no answer (not a forbidden answer)
// while a new seal is refused for being revoked; (g) a certificate revoked and the same key issued a fresh
// certificate: the seal admitted before is refused silently inside its window, a new seal runs. No path retries a
// command with the same seal. Without a registry the window is one runtime object's life only, as documented.
//
// Term 2, where the admitted set travels: it appears in no producer of backup, archive-folder sync, export or hub
// message. Producers enumerated and called here:
//   - settings backup: collectSettings (bounded by the inventory), and its restore path parseSettings →
//     upgradeSettings → planRestore, plus a DeviceRegistry opened over the restored bytes;
//   - archive-folder sync: syncMonths, the month file's bytes;
//   - session exports: serializeSessionJson (JSON), serializeSession (Markdown), sessionToHtml (HTML);
//   - hub index snapshot: HubConnection + HubHost reading the runtime's snapshot;
//   - device list: the device.list answer a remote device receives;
//   - signed revocation list: DeviceRegistry.sign → encodeRevocations.
// Controls: each output carries what it does serialize (a backed-up setting, the session's hash and task, the listed
// device's principal and label, the revoked principal, the snapshot's session row), so an absence is not an empty
// serialization. device.list's control is the listed device's own principal: the admitted window's sender key is that
// principal, so the row checks for no nonce and no admitted key there, never for the absence of the device's identity.
import test from "node:test";
import assert from "node:assert/strict";
import init from "@sqlite.org/sqlite-wasm";
import "./stub-css.mjs";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { generateIdentity, issueCertificate, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Kind, Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { sealCommand, CLOCK_WINDOW_MS, ChannelKey } = await import("../src/hub/seal.ts");
const { encodeRevocations } = await import("../src/hub/revocation.ts");
const { HubConnection } = await import("../src/chat/hub-connection.ts");
const { HubHost } = await import("../src/chat/hub-host.ts");
const { collectSettings, planRestore } = await import("../src/backup/backup-settings.ts");
const { syncMonths } = await import("../src/archive/folder-sync.ts");
const { migrate, prepareSession, wasmDb, writeSession } = await import("../src/archive/db.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");

const bytesOf = (obj) => new TextEncoder().encode(JSON.stringify(obj));
const includesBytes = (hay, needle) => {
    if (needle.length === 0 || needle.length > hay.length) return false;
    outer: for (let i = 0; i <= hay.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
        return true;
    }
    return false;
};
const unhex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

/** One hub with its account devices, an injectable clock, a runtime whose registry saves the test can hold or fail, and clients. */
async function makeWorld({ list = () => [] } = {}) {
    const hub = await startHub();
    const root = await generateIdentity();
    const clock = { t: Date.now() };
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.approve, SCOPE.screen, SCOPE.admin], "root phone", { notAfterMs: Date.now() + 30 * 86_400_000 });
    const second = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "second phone", { notAfterMs: Date.now() + 30 * 86_400_000 });
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const statuses = [];
    const online = () => statuses.filter((s) => s.state === "online").length;
    const store = { saved: null };
    const started = [];
    const clients = [];
    let lastClient = null;
    let connections = 0;
    const cmd = (text, hash = "aaaa0001") => ({ type: "session.send", session: { runtime: hex(runtime.principal), hash }, text });

    /** A runtime over the record as last written; `onSave` can hold or refuse a write. */
    const startRuntime = async ({ onSave = null, registry = true, beforeCommand = null } = {}) => {
        const side = {
            commands: [], localIds: ["local"], list: () => list(), watch: () => () => {},
            async command(c) { side.commands.push(c); if (beforeCommand) await beforeCommand(c); return { ok: true, data: { mode: "steer" } }; },
        };
        const devices = registry
            ? await DeviceRegistry.open(
                async () => structuredClone(store.saved),
                async (st) => { if (onSave) await onSave(st); store.saved = structuredClone(st); },
            )
            : undefined;
        const before = online();
        const rt = new HubRuntime({
            membership, side, ...(devices ? { devices } : {}), signer: runtime.identity, now: () => clock.t,
            connect: async () => { const c = await HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME, now: () => clock.t }); lastClient = c; connections++; return c; },
            onStatus: (s) => statuses.push(s),
        });
        const running = rt.run();
        await poll("runtime online", () => online() > before);
        const handle = { rt, side, devices, stopped: false, stop: async () => { if (handle.stopped) return; handle.stopped = true; rt.stop(); await running; } };
        started.push(handle);
        return handle;
    };

    const openClient = async (who, scope = SCOPE.drive) => {
        let client;
        for (let i = 0; ; i++) {
            try { client = await HubClient.connect({ ...common, ...who, role: Role.ROLE_CLIENT, now: () => clock.t }); break; }
            catch (e) { if (i >= 40) throw e; await new Promise((r) => setTimeout(r, 25)); }
        }
        const events = [];
        (async () => { try { for (;;) { const e = await client.next(); events.push(e); if (e.kind === "closed") break; } } catch { /* closed */ } })();
        const matching = (n) => events.filter((e) => e.kind === "result" && e.opened.answers.every((x, i) => x === n[i]));
        const answers = (n) => matching(n).length;
        const answerTo = async (n, ms = 4000) => {
            const until = Date.now() + ms;
            for (;;) {
                const found = matching(n)[0];
                if (found) return JSON.parse(new TextDecoder().decode(found.opened.body));
                if (Date.now() > until) return null;
                await new Promise((r) => setTimeout(r, 5));
            }
        };
        const seal = (command, s = scope, nowMs = clock.t) => sealCommand(who, to, s, bytesOf(command), nowMs);
        const sendSealed = (sealed) => client.direct(to.principal, Kind.KIND_COMMAND, sealed);
        const send = async (command, s = scope) => { const sent = await seal(command, s); sendSealed(sent.sealed); return sent; };
        const ask = async (command, s = scope) => { const sent = await send(command, s); return { ...sent, answer: await answerTo(sent.nonce) }; };
        const handle = {
            who, client, events, answers, answerTo, seal, send, sendSealed, ask,
            close: () => { try { client.close(); } catch { /* closed */ } },
        };
        clients.push(handle);
        return handle;
    };

    const forceReconnect = async () => {
        const before = connections;
        lastClient.close();
        await poll("the runtime to reconnect", () => connections > before, 15_000);
    };

    return {
        hub, root, runtime, admin, second, to, common, channelKey, clock, store, statuses, cmd,
        onlineCount: online, connections: () => connections, startRuntime, openClient, forceReconnect,
        close: async () => {
            for (const c of clients) c.close();
            for (const h of started) await h.stop();
            hub.stop();
        },
    };
}

// --- (a) admit, awaited write, then handler ---

test("(a) while the admitted mark's write is pending the handler does not run and no answer is sent; the run follows the write", { ...LIVE }, async () => {
    const w = await makeWorld();
    let release = () => {};
    try {
        const held = new Promise((r) => { release = r; });
        let pending = false;
        const r1 = await w.startRuntime({ onSave: async (st) => { if (Object.keys(st.admitted ?? {}).length) { pending = true; await held; } } });
        const c = await w.openClient(w.admin);
        const s = await c.send(w.cmd("hello"));
        await poll("the admitted mark's write to begin", () => pending);
        assert.equal(r1.side.commands.length, 0, "the handler waits for the write");
        assert.equal(c.answers(s.nonce), 0, "no answer is sent while the write is pending");
        release();
        const answer = await c.answerTo(s.nonce);
        assert.equal(answer?.ok, true, `the command is answered once the write lands: ${JSON.stringify(answer)}`);
        await poll("the handler", () => r1.side.commands.length === 1);
        assert.equal(c.answers(s.nonce), 1, "one answer");
    } finally { release(); await w.close(); }
});

// --- (b) a write that rejects ---

test("(b) an admitted write that rejects runs no handler and answers unavailable with the pinned text", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const r1 = await w.startRuntime({ onSave: async (st) => { if (Object.keys(st.admitted ?? {}).length) throw new Error("disk full"); } });
        const c = await w.openClient(w.admin);
        const s = await c.send(w.cmd("hello"));
        const answer = await c.answerTo(s.nonce);
        assert.deepEqual(answer, { ok: false, error: { code: "unavailable", message: "the runtime could not record this command; send it again" } });
        assert.equal(r1.side.commands.length, 0, "the handler did not run");
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(r1.side.commands.length, 0, "nothing retries the command by itself");
        assert.equal(c.answers(s.nonce), 1, "answered once");
    } finally { await w.close(); }
});

// --- (c) a worker replaced after the admit persisted ---

test("(c) a worker replaced after the admit persisted runs no replay and answers it nothing; the persisted record holds the mark before the handler runs", { ...LIVE }, async () => {
    const w = await makeWorld();
    let release = () => {};
    try {
        const gate = new Promise((r) => { release = r; });
        const r1 = await w.startRuntime({ beforeCommand: async (c) => { if (c.text === "hello") await gate; } });
        const c = await w.openClient(w.admin);
        const s = await c.send(w.cmd("hello"));
        await poll("the first worker's handler to be entered", () => r1.side.commands.length === 1);
        const savedAtEntry = structuredClone(w.store.saved);
        await r1.stop();
        const r2 = await w.startRuntime();
        c.sendSealed(s.sealed);
        const fence = await c.send(w.cmd("fence"));
        const fenceAnswer = await c.answerTo(fence.nonce);
        assert.equal(fenceAnswer?.ok, true, `the fresh worker answers a new seal: ${JSON.stringify(fenceAnswer)}`);
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(r2.side.commands.filter((x) => x.text === "hello").length, 0, "the replay runs nothing on the fresh worker");
        assert.equal(c.answers(s.nonce), 0, "the replay gets no answer");
        assert.ok((savedAtEntry?.admitted ?? {})[hex(w.admin.principal)]?.some(([n]) => n === hex(s.nonce)), "the admit was in the persisted record before the handler was entered");
    } finally { release(); await w.close(); }
});

// --- (d) the synchronous check-and-set ---

test("(d) the check-and-set is synchronous: two concurrent admits of the same nonce admit one and refuse the other as a replay", async () => {
    let saves = 0;
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    const reg = await DeviceRegistry.open(async () => null, async () => { saves++; await gate; });
    const sender = "a1".repeat(32);
    const n1 = "c0".repeat(16);
    const first = reg.admit(sender, n1, 1000);
    const second = reg.admit(sender, n1, 1000);
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual([a, b].sort(), ["new", "replay"], "one admitted, the second a replay");
    assert.equal(saves, 1, "only the admitted one writes the record");
});

test("(d) two same-tick deliveries of one sealed command on a runtime call the handler once and answer once", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const r = await w.startRuntime();
        const c = await w.openClient(w.admin);
        const s = await c.seal(w.cmd("hello"));
        c.sendSealed(s.sealed);
        c.sendSealed(s.sealed);
        const fence = await c.send(w.cmd("fence"));
        assert.equal((await c.answerTo(fence.nonce))?.ok, true, "the fence is answered");
        assert.equal(r.side.commands.filter((x) => x.text === "hello").length, 1, "the handler ran once");
        assert.equal(c.answers(s.nonce), 1, "the command was answered once");
    } finally { await w.close(); }
});

// --- (e) the per-sender bound and the forget time ---

test("(e) 512 live entries per sender: the 513th is refused as busy with no handler call and no answer, and another sender is still served", { ...LIVE, timeout: 60_000 }, async () => {
    const w = await makeWorld();
    try {
        const r = await w.startRuntime();
        const a = await w.openClient(w.admin);
        const b = await w.openClient(w.second);
        for (let i = 0; i < 512; i++) {
            const s = await a.send(w.cmd(`hello-${i}`));
            const answer = await a.answerTo(s.nonce);
            assert.equal(answer?.ok, true, `command ${i} answered ok: ${JSON.stringify(answer)}`);
        }
        assert.equal(r.side.commands.length, 512, "512 commands ran");
        const over = await a.send(w.cmd("hello-513"));
        const other = await b.ask(w.cmd("fence-b"));
        assert.equal(other.answer?.ok, true, `another sender is served while the first is full: ${JSON.stringify(other.answer)}`);
        await new Promise((res) => setTimeout(res, 300));
        assert.equal(r.side.commands.filter((x) => x.text === "hello-513").length, 0, "the 513th ran no handler");
        assert.equal(a.answers(over.nonce), 0, "the 513th got no answer");
        assert.equal(r.side.commands.filter((x) => x.text.startsWith("hello-")).length, 512, "only the first 512 ran");
    } finally { await w.close(); }
});

test("(e) an admitted entry is kept until its forget time and forgotten after it, and a seal outside the clock window is still refused", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const T0 = w.clock.t;
        const forgetAt = T0 + 2 * CLOCK_WINDOW_MS + 1;
        const first = await w.startRuntime();
        const c = await w.openClient(w.admin);
        const stamped = await sealCommand(w.admin, w.to, SCOPE.drive, bytesOf(w.cmd("hello")), T0 + CLOCK_WINDOW_MS);
        const nHex = hex(stamped.nonce);
        c.sendSealed(stamped.sealed);
        const admitted = await c.answerTo(stamped.nonce);
        assert.equal(admitted?.ok, true, `the seal timestamped inside the clock window is admitted: ${JSON.stringify(admitted)}`);
        assert.equal(first.side.commands.length, 1);
        const aHex = hex(w.admin.principal);
        assert.deepEqual((w.store.saved?.admitted ?? {})[aHex]?.map(([x]) => x) ?? [], [nHex], "the entry is in the persisted record");
        await first.stop();
        // One ms before forgetAt: the seal still passes the clock check and the entry is alive, so the replay is silent.
        w.clock.t = forgetAt - 1;
        const second = await w.startRuntime();
        c.sendSealed(stamped.sealed);
        const f1 = await c.send(w.cmd("fence-1"));
        assert.equal((await c.answerTo(f1.nonce))?.ok, true, "the fence before forgetAt is answered");
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(second.side.commands.filter((x) => x.text === "hello").length, 0, "one ms before forgetAt the replay runs nothing");
        assert.equal(c.answers(stamped.nonce), 1, "one ms before forgetAt the replay gets no second answer");
        assert.ok((w.store.saved?.admitted ?? {})[aHex]?.some(([x]) => x === nHex), "one ms before forgetAt the entry is still in the persisted record");
        await second.stop();
        // At forgetAt: the entry is pruned by the next admit, and the old seal is outside the clock window, refused silently.
        w.clock.t = forgetAt;
        const third = await w.startRuntime();
        c.sendSealed(stamped.sealed);
        const f2 = await c.send(w.cmd("fence-2"));
        assert.equal((await c.answerTo(f2.nonce))?.ok, true, "the fence at forgetAt is answered");
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(third.side.commands.filter((x) => x.text === "hello").length, 0, "the old seal runs nothing");
        assert.equal(c.answers(stamped.nonce), 1, "the old seal gets no second answer");
        const kept = (w.store.saved?.admitted ?? {})[aHex]?.map(([x]) => x) ?? [];
        assert.ok(!kept.includes(nHex), "the forgotten nonce is no longer in the persisted record");
        assert.ok(kept.includes(hex(f2.nonce)), "the fence's own mark is");
    } finally { await w.close(); }
});

// --- (f) a revoked device's entries ---

test("(f1) a revoked device's admitted entries stay in the persisted record until their forget time, and are gone after it", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const T0 = w.clock.t;
        const forgetAt = T0 + 2 * CLOCK_WINDOW_MS + 1;
        const rt = await w.startRuntime();
        const admin = await w.openClient(w.admin);
        const target = await w.openClient(w.second);
        const tHex = hex(w.second.principal);
        const s = await target.send(w.cmd("hello"));
        assert.equal((await target.answerTo(s.nonce))?.ok, true, "the device's command runs");
        assert.deepEqual((w.store.saved?.admitted ?? {})[tHex]?.map(([x]) => x) ?? [], [hex(s.nonce)], "the entry is in the persisted record");
        const before = w.connections();
        const rev = await admin.ask({ type: "device.revoke", runtime: hex(w.runtime.principal), principal: tHex }, SCOPE.admin);
        assert.equal(rev.answer?.ok, true, `the revoke is answered: ${JSON.stringify(rev.answer)}`);
        await poll("the runtime to reconnect after the revoke", () => w.connections() > before, 10_000);
        assert.deepEqual((w.store.saved?.admitted ?? {})[tHex]?.map(([x]) => x) ?? [], [hex(s.nonce)], "after the revoke the entries are still in the persisted record");
        w.clock.t = forgetAt - 1;
        const f1 = await admin.ask(w.cmd("fence-1"));
        assert.equal(f1.answer?.ok, true, "the fence one ms before forgetAt is answered");
        assert.deepEqual((w.store.saved?.admitted ?? {})[tHex]?.map(([x]) => x) ?? [], [hex(s.nonce)], "one ms before forgetAt the revoked device's entry is still there");
        w.clock.t = forgetAt;
        const f2 = await admin.ask(w.cmd("fence-2"));
        assert.equal(f2.answer?.ok, true, "the fence at forgetAt is answered");
        assert.equal((w.store.saved?.admitted ?? {})[tHex], undefined, "after forgetAt the revoked device's entry is gone");
        assert.equal(rt.side.commands.filter((x) => x.text === "hello").length, 1, "the device's own command ran once");
    } finally { await w.close(); }
});

test("(f2) a revoked device's old seal gets no answer (not a forbidden one), and a new seal from it is refused because the device is revoked", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const rt = await w.startRuntime();
        const admin = await w.openClient(w.admin);
        const target = await w.openClient(w.second);
        const tHex = hex(w.second.principal);
        const old = await target.send(w.cmd("hello"));
        assert.equal((await target.answerTo(old.nonce))?.ok, true, "the first seal runs");
        target.close();
        const before = w.connections();
        const rev = await admin.ask({ type: "device.revoke", runtime: hex(w.runtime.principal), principal: tHex }, SCOPE.admin);
        assert.equal(rev.answer?.ok, true, `the revoke is answered: ${JSON.stringify(rev.answer)}`);
        await poll("the runtime to reconnect after the revoke", () => w.connections() > before, 10_000);
        // A fresh connection, so the old seal is not stopped by a per-connection window before it reaches the runtime.
        const target2 = await w.openClient(w.second);
        const fresh = await target2.send(w.cmd("new-one"));
        assert.deepEqual(await target2.answerTo(fresh.nonce), { ok: false, error: { code: "forbidden", message: "this device was revoked" } }, "a new seal from the revoked device is refused for being revoked");
        target2.sendSealed(old.sealed);
        const fence = await admin.ask(w.cmd("fence"));
        assert.equal(fence.answer?.ok, true, "the fence is answered");
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(target2.answers(old.nonce), 0, "the old seal gets no answer (not a forbidden one)");
        assert.equal(rt.side.commands.filter((x) => x.text === "hello").length, 1, "the replay ran nothing");
    } finally { await w.close(); }
});

// --- (g) a certificate revoked and the same key issued a fresh certificate ---

test("(g) certificate revoked and the same key re-issued a fresh certificate: the seal admitted before is refused silently inside its window, a new seal runs", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const handle = await w.startRuntime();
        const phone = await device(w.root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "phone", { notAfterMs: Date.now() + 86_400_000 });
        const first = await w.openClient(phone);
        const old = await first.send(w.cmd("hello"));
        assert.equal((await first.answerTo(old.nonce))?.ok, true, "the first certificate's seal runs");
        assert.equal(handle.side.commands.filter((c) => c.text === "hello").length, 1);
        await handle.devices.revokeCertificate(phone.chain[0]);
        first.close();
        await w.forceReconnect();
        const freshChain = await issueCertificate(w.root, {
            subject: phone.identity.publicKey, agreementKey: phone.agreement.publicKey, role: Role.ROLE_CLIENT,
            scopes: [SCOPE.view, SCOPE.drive], label: "phone again",
            notBeforeMs: w.clock.t - 3_600_000, notAfterMs: w.clock.t + 86_400_000,
        });
        const again = await w.openClient({ ...phone, chain: [freshChain] });
        again.sendSealed(old.sealed);
        const fresh = await again.send(w.cmd("fence"));
        assert.equal((await again.answerTo(fresh.nonce))?.ok, true, "a new seal from the fresh certificate runs");
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(again.answers(old.nonce), 0, "the seal admitted before the certificate revoke gets no answer (not a forbidden one)");
        assert.equal(handle.side.commands.filter((c) => c.text === "hello").length, 1, "the old seal ran nothing");
        assert.equal(handle.side.commands.filter((c) => c.text === "fence").length, 1, "the new seal ran");
    } finally { await w.close(); }
});

// --- without a registry: the fallback window lives one runtime object only ---

test("without a registry: a replay on the same runtime object after a forced reconnect is refused silently", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const r = await w.startRuntime({ registry: false });
        const c = await w.openClient(w.admin);
        const s = await c.send(w.cmd("hello"));
        assert.equal((await c.answerTo(s.nonce))?.ok, true, "the first send runs and is answered");
        await w.forceReconnect();
        c.sendSealed(s.sealed);
        const fence = await c.send(w.cmd("fence"));
        assert.equal((await c.answerTo(fence.nonce))?.ok, true, "the reconnected runtime answers a new seal");
        await new Promise((res) => setTimeout(res, 300));
        assert.equal(c.answers(s.nonce), 1, "the replay gets no second answer");
        assert.equal(r.side.commands.filter((x) => x.text === "hello").length, 1, "the replay runs nothing");
    } finally { await w.close(); }
});

test("without a registry: a fresh runtime object accepts the same sealed bytes (the fallback is not durable, as documented)", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        const r1 = await w.startRuntime({ registry: false });
        const c = await w.openClient(w.admin);
        const s = await c.send(w.cmd("hello"));
        assert.equal((await c.answerTo(s.nonce))?.ok, true, "the first send runs and is answered");
        await r1.stop();
        const r2 = await w.startRuntime({ registry: false });
        c.sendSealed(s.sealed);
        await poll("the replay's answer", () => c.answers(s.nonce) === 2);
        assert.equal(r2.side.commands.filter((x) => x.text === "hello").length, 1, "a fresh no-registry runtime runs the replay: the fallback does not survive replacement");
    } finally { await w.close(); }
});

// --- no path retries a command with the same seal ---

test("no path retries a command with the same seal: after unavailable nothing re-runs it by itself, and only a new seal runs", { ...LIVE }, async () => {
    const w = await makeWorld();
    try {
        let fail = true;
        const r = await w.startRuntime({ onSave: async (st) => { if (fail && Object.keys(st.admitted ?? {}).length) throw new Error("disk full"); } });
        const c = await w.openClient(w.admin);
        const s = await c.send(w.cmd("hello"));
        assert.deepEqual(await c.answerTo(s.nonce), { ok: false, error: { code: "unavailable", message: "the runtime could not record this command; send it again" } });
        assert.equal(r.side.commands.length, 0, "nothing ran");
        await new Promise((res) => setTimeout(res, 300));
        assert.equal(r.side.commands.length, 0, "nothing re-runs by itself");
        assert.equal(c.answers(s.nonce), 1, "the seal was answered once");
        c.sendSealed(s.sealed);
        await new Promise((res) => setTimeout(res, 300));
        assert.equal(c.answers(s.nonce), 1, "a replay of the refused seal gets no answer");
        assert.equal(r.side.commands.length, 0, "a replay of the refused seal runs nothing");
        fail = false;
        await new Promise((res) => setTimeout(res, 200));
        assert.equal(r.side.commands.length, 0, "clearing the failure does not re-run the old seal");
        const s2 = await c.send(w.cmd("hello"));
        assert.equal((await c.answerTo(s2.nonce))?.ok, true, "a new seal runs");
        assert.equal(r.side.commands.filter((x) => x.text === "hello").length, 1, "only the new seal ran");
    } finally { await w.close(); }
});

// --- term 2: the admitted set in no backup, sync, export or hub message ---

const T_SENDER = "a1".repeat(32);
const T_OTHER = "b2".repeat(32);
const T_NONCE = "c3".repeat(16);

/** A registry whose persisted record carries a device, a revoked principal, and a live admitted nonce. */
async function admittedRegistry(nowMs = 1000) {
    const box = { saved: null };
    const reg = await DeviceRegistry.open(async () => structuredClone(box.saved), async (st) => { box.saved = structuredClone(st); });
    await reg.revoke(T_OTHER);
    await reg.admit(T_SENDER, T_NONCE, nowMs);
    assert.ok(JSON.stringify(box.saved).toLowerCase().includes(T_NONCE), "fixture: the persisted record carries the admitted nonce");
    return { reg, box };
}

test("term 2 — the settings backup and its restore carry no admitted window, and a registry opened over the restored bytes starts empty", async () => {
    const { box } = await admittedRegistry();
    const storage = {
        sync: {},
        local: { ml_site_agents: { "https://a.example": "always" }, "ml-hub-keyring": structuredClone(box.saved) },
    };
    const collected = collectSettings(storage, { encrypted: true });
    const payloadText = JSON.stringify(collected.payload).toLowerCase();
    assert.ok(payloadText.includes("https://a.example"), "control: the backed-up setting is in the payload");
    assert.ok(!payloadText.includes(T_NONCE), "the backup carries no admitted nonce");
    assert.ok(!payloadText.includes(T_SENDER), "the backup carries no admitted sender");
    assert.ok(!payloadText.includes("admitted"), "the backup has no admitted key");
    assert.deepEqual(collected.unclassified, [{ area: "local", key: "ml-hub-keyring" }], "the keyring record is not a storage key any backup carries");
    const plan = planRestore(JSON.stringify(collected.payload), { sync: {}, local: {} });
    const planText = JSON.stringify(plan).toLowerCase();
    assert.ok(planText.includes("https://a.example"), "control: the restored setting is planned");
    assert.ok(!planText.includes(T_NONCE) && !planText.includes(T_SENDER) && !planText.includes("admitted"), "a restore plan carries no admitted window");
    const restoredLocal = {};
    for (const change of plan.changes) if (change.area === "local") restoredLocal[change.key] = change.after;
    assert.equal(restoredLocal["ml-hub-keyring"], undefined, "the restore writes no keyring record");
    const restored = await DeviceRegistry.open(async () => restoredLocal["ml-hub-keyring"] ?? null, async () => {});
    assert.equal(await restored.admit(T_SENDER, T_NONCE, 1000), "new", "the restored registry's window starts empty");
});

test("term 2 — the archive-folder month file carries no admitted window", async () => {
    const { box } = await admittedRegistry();
    assert.ok(JSON.stringify(box.saved).toLowerCase().includes(T_NONCE), "fixture: the record is non-empty");
    const sqlite3 = await init();
    const raw = new sqlite3.oo1.DB(":memory:");
    const db = wasmDb(raw);
    migrate(db);
    const OCT = Date.UTC(2026, 9, 10);
    await writeSession(db, await prepareSession({
        summary: { id: { runtime: "local", hash: "01d0aaaa" }, kind: "agent", status: "done", task: "task 01d0aaaa", createdTs: OCT - 10, lastTs: OCT, pendingApprovals: 0, saved: true },
        events: [{ kind: "agent", id: "01d0aaaa", ts: OCT, session: { hash: "01d0aaaa", turn: 0 }, task: "remember 01d0aaaa" }],
        history: null, bytes: 100,
    }), 5000);
    const files = new Map();
    const folder = {
        months: async () => [...new Set([...files.keys()].map((n) => n.slice(0, 7)))].sort(),
        forms: async (m) => (files.has(`${m}.sqlite`) ? ["plain"] : []),
        read: async (m, form) => (form === "plain" ? files.get(`${m}.sqlite`) ?? null : null),
        write: async (m, form, b) => { assert.equal(form, "plain"); files.set(`${m}.sqlite`, b); },
        stat: async (m, form) => { const b = form === "plain" ? files.get(`${m}.sqlite`) : null; return b ? { size: b.length, lastModified: 1 } : null; },
        remove: async (m, form) => { if (form === "plain") files.delete(`${m}.sqlite`); },
    };
    const outcome = await syncMonths({ sqlite3, raw }, folder);
    assert.deepEqual(outcome.written, ["2026-10"], "the month was written");
    const bytes = files.get("2026-10.sqlite");
    assert.ok(bytes && bytes.length > 0, "the month file was written");
    const text = new TextDecoder("latin1").decode(bytes).toLowerCase();
    assert.ok(text.includes("01d0aaaa"), "control: the month file carries the session");
    assert.ok(!text.includes(T_NONCE), "no admitted nonce in the month file");
    assert.ok(!text.includes(T_SENDER), "no admitted sender in the month file");
    assert.ok(!text.includes("admitted"), "no admitted key in the month file");
});

test("term 2 — the session exports (JSON, Markdown, HTML) carry no admitted window", async () => {
    const { box } = await admittedRegistry();
    assert.ok(JSON.stringify(box.saved).toLowerCase().includes(T_NONCE), "fixture: the record is non-empty");
    const s = {
        hash: "abc12345", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok",
        config: {}, turns: [], task: "count the rows", maxSteps: 20,
        steps: [{ step: 1, seq: 1, ts: 3, tool: "answer", arguments: { text: "42" }, result: "ok" }],
        answers: [{ text: "42", ts: 4, atStep: 1, status: "ok" }],
        summary: "42 rows",
    };
    const outputs = {
        json: serializeSessionJson(s),
        md: serializeSession(s).md,
        html: sessionToHtml(s, "run"),
    };
    for (const [name, out] of Object.entries(outputs)) {
        const text = String(out).toLowerCase();
        assert.ok(text.includes("count the rows"), `${name}: control carries the session`);
        assert.ok(!text.includes(T_NONCE), `${name}: no admitted nonce`);
        assert.ok(!text.includes(T_SENDER), `${name}: no admitted sender`);
        assert.ok(!text.includes("admitted"), `${name}: no admitted key`);
    }
});

test("term 2 — the signed revocation list carries no admitted window", async () => {
    const root = await generateIdentity();
    const signer = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const { reg, box } = await admittedRegistry();
    assert.ok(JSON.stringify(box.saved).toLowerCase().includes(T_NONCE), "fixture: the record is non-empty");
    const list = await reg.sign(signer.identity, signer.chain, root.publicKey, Date.now());
    const bytes = encodeRevocations(list);
    assert.ok(includesBytes(bytes, unhex(T_OTHER)), "control: the revoked principal is in the list");
    assert.ok(!includesBytes(bytes, unhex(T_SENDER)), "no sender principal");
    assert.ok(!includesBytes(bytes, unhex(T_NONCE)), "no nonce bytes");
    assert.ok(!includesBytes(bytes, bytesOf(T_SENDER)), "no sender as text");
    assert.ok(!includesBytes(bytes, bytesOf(T_NONCE)), "no nonce as text");
    assert.ok(!includesBytes(bytes, bytesOf("admitted")), "no admitted key");
});

test("term 2 — the hub index snapshot and the device.list answer carry no admitted window", { ...LIVE }, async () => {
    const row = (hash, task) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, task });
    const w = await makeWorld({ list: () => [row("aaaa0001", "read the headline")] });
    try {
        await w.startRuntime();
        const admin = await w.openClient(w.admin);
        const s = await admin.send(w.cmd("hello"));
        assert.equal((await admin.answerTo(s.nonce))?.ok, true, "the command ran and its admit is persisted");
        const adminHex = hex(w.admin.principal);
        const nHex = hex(s.nonce);
        assert.ok((w.store.saved?.admitted ?? {})[adminHex]?.some(([n]) => n === nHex), "fixture: the sender's admitted entry is in the record");

        const reader = await HubConnection.open({ ...w.common, ...w.second, role: Role.ROLE_CLIENT });
        try {
            const host = new HubHost(reader, await ChannelKey.fromBytes(w.channelKey), { id: hex(w.second.principal), kind: "device", name: "second phone" });
            const got = [];
            host.sessions((u) => got.push(u));
            const snap = await poll("the snapshot", () => got.find((u) => u.type === "snapshot"));
            assert.deepEqual(snap.sessions.map((x) => [x.id.runtime, x.task]), [[hex(w.runtime.principal), "read the headline"]], "control: the snapshot carries the session row");
            const snapText = JSON.stringify(snap).toLowerCase();
            assert.ok(!snapText.includes(nHex), "the snapshot carries no admitted nonce");
            assert.ok(!snapText.includes(adminHex), "the snapshot carries no admitted sender");
            assert.ok(!snapText.includes("admitted"), "the snapshot has no admitted key");
        } finally { reader.close(); }

        const list = await admin.ask({ type: "device.list", runtime: hex(w.runtime.principal) }, SCOPE.admin);
        assert.equal(list.answer?.ok, true, `device.list answered: ${JSON.stringify(list.answer)}`);
        const devices = list.answer.data.devices;
        assert.ok(devices.some((d) => d.principal === adminHex && d.label === "root phone"), "control: the listed device's principal and label are present");
        const listText = JSON.stringify(list.answer).toLowerCase();
        assert.ok(!listText.includes(nHex), "device.list carries no admitted nonce");
        assert.ok(!listText.includes(hex(list.nonce)), "device.list carries no nonce of its own command either");
        assert.ok(!listText.includes("admitted"), "device.list has no admitted key");
    } finally { await w.close(); }
});
