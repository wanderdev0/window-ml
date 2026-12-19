// redteam-hub-replay-reconnect.test.mjs — H6(d) red-team rows (finding accepted by the coordinator, owner of the
// repair: Chat Page). A hub is trusted with nothing: it can close the runtime's connection and hand the runtime's
// NEXT connection the same sealed command bytes again, inside the clock window. Today `Receiver` (and with it the
// `ReplayWindow` that refuses a seen nonce) is built per `HubClient.connect` (`src/hub/client.ts` `Receiver.create`),
// and `HubRuntime.run` reconnects with a fresh `HubClient`, so the nonce the first connection admitted is new again on
// the second: the handler runs twice and the replayed seal is answered a second time.
//
// Row 1  — session.resume, session.send keyed, session.send keyless: a replay after a forced reconnect runs the
//          handler once and gets what a same-connection replay gets today (no answer).
// Row 2  — the same replay after the WORKER is gone and back (a fresh runtime object, not only a fresh client),
//          inside the clock window. Stand-in caveat: the Node harness can build a second HubRuntime over the same
//          persisted membership, signer and device-registry state, which kills every per-client, per-receiver and
//          per-runtime-object store; it cannot kill MODULE-LEVEL state in the same process (a module-level Map in
//          seal.ts or hub-runtime.ts would survive both runtime objects here and fail only in a real worker
//          restart). The honest stand-in for that last case is a child `node --import tsx` process hosting the
//          runtime, which this file does not build; a repair whose window is persisted through the runtime's own
//          inputs (the worker's storage, injected here) passes this row and the real worker too.
// Row 3  — one row per remaining sealed command type the runtime opens, enumerated from COMMAND_SCOPE (the one
//          table that lists them), never sampled.
// Row 4  — controls that stay green: a NEW nonce after a reconnect is accepted, and a seal older than the clock
//          window is refused by the clock.
import test, { describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Kind, Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { sealCommand, CLOCK_WINDOW_MS } = await import("../src/hub/seal.ts");
const { frameChunk } = await import("../src/hub/file-frame.ts");
const { COMMAND_SCOPE } = await import("../src/session/session-host.ts");

const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
const bytesOf = (obj) => new TextEncoder().encode(JSON.stringify(obj));
const ok = (data) => ({ ok: true, data });

/** What the runtime's side stub answers for a command: small ok shapes the runtime accepts. */
async function stubHandler(c) {
    if (c.type === "session.send") return ok({ mode: "steer" });
    if (c.type === "runtime.info") return ok({ kind: "browser" });
    return ok({ type: c.type });
}

// --- the world: one hub, one runtime device, one all-scope attacker client, a runtime the test can stop and rebuild ---

async function hubWorld({ handler = stubHandler } = {}) {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.approve, SCOPE.screen, SCOPE.admin], "root phone", { notAfterMs: Date.now() + 30 * 86_400_000 });
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const statuses = [];
    const onlineCount = () => statuses.filter((s) => s.state === "online").length;
    let lastClient = null;
    const connect = async () => { lastClient = await HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }); return lastClient; };
    // The device allowlist is persisted through these callbacks, as the worker persists it; a rebuilt runtime loads it back.
    let saved = null;
    const startRuntime = async (extra = {}) => {
        const side = {
            commands: [], localIds: ["local"], list: () => [], watch: () => () => {},
            async command(c, from) { side.commands.push({ c, from }); return handler(c, from); },
        };
        const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
        const before = onlineCount();
        const rt = new HubRuntime({ membership, side, devices, signer: runtime.identity, connect, onStatus: (st) => statuses.push(st), ...extra });
        const running = rt.run();
        await poll("runtime online", () => onlineCount() > before);
        return { rt, side, running, devices, stop: async () => { rt.stop(); await running; } };
    };
    const r1 = await startRuntime();
    const adminClient = await HubClient.connect({ ...common, ...admin, role: Role.ROLE_CLIENT });
    const events = [];
    let wake = null;
    (async () => {
        try { for (;;) { const e = await adminClient.next(); events.push(e); if (wake) { const w = wake; wake = null; w(); } if (e.kind === "closed") break; } } catch { /* closed */ }
    })();
    const outcome = async (nonce, ms) => {
        const end = Date.now() + ms;
        for (;;) {
            for (let i = 0; i < events.length; i++) {
                const e = events[i];
                if ((e.kind === "result" && sameBytes(e.opened.answers, nonce)) || (e.kind === "error" && e.nonce && sameBytes(e.nonce, nonce))) {
                    events.splice(i, 1);
                    return e.kind === "result"
                        ? { result: JSON.parse(new TextDecoder().decode(e.opened.body)) }
                        : { hubError: { code: e.code, message: e.message } };
                }
            }
            const left = end - Date.now();
            if (left <= 0) return null;
            await new Promise((r) => { const t = setTimeout(r, left); wake = () => { clearTimeout(t); r(); }; });
        }
    };
    const seal = (cmd, scope = SCOPE.drive, nowMs = Date.now()) => sealCommand(admin, to, scope, bytesOf(cmd), nowMs);
    const send = async (cmd, scope) => {
        const { sealed, nonce } = await seal(cmd, scope);
        adminClient.direct(to.principal, Kind.KIND_COMMAND, sealed);
        return { sealed, nonce };
    };
    const forceReconnect = async () => {
        const before = onlineCount();
        lastClient.close();
        await poll("runtime reconnected", () => onlineCount() > before, 15000);
    };
    const close = async () => {
        try { adminClient.close(); } catch { /* */ }
        await r1.stop();
        hub.stop();
    };
    return { id: hex(runtime.principal), admin, adminClient, to, r1, startRuntime, seal, send, outcome, forceReconnect, close };
}

const sendCmd = (id, key) => ({ type: "session.send", session: { runtime: id, hash: "aaaa0001" }, text: "hello", ...(key !== undefined ? { idempotencyKey: key } : {}) });
const resumeCmd = (id) => ({ type: "session.resume", session: { runtime: id, hash: "aaaa0001" }, target: { kind: "detached" } });

// =====================================================================================================================
// Row 1 — the three replays after a forced reconnect
// =====================================================================================================================

for (const [label, mk] of [
    ["session.resume", (w) => resumeCmd(w.id)],
    ["session.send with an idempotencyKey", (w) => sendCmd(w.id, "k-1")],
    ["session.send with no key", (w) => sendCmd(w.id)],
]) {
    test(`row 1 ${label}: a replay after a forced reconnect runs the handler once and gets no answer (what a same-connection replay gets today)`, { ...LIVE }, async () => {
        const w = await hubWorld();
        try {
            const cmd = mk(w);
            // Baseline: what a replay on the SAME connection gets today — no answer, handler runs once.
            const s0 = await w.send(cmd);
            const first0 = await w.outcome(s0.nonce, 5000);
            assert.equal(first0?.result?.ok, true, `first send answered ok: ${JSON.stringify(first0)}`);
            assert.equal(w.r1.side.commands.length, 1, "positive control: the handler ran once");
            w.adminClient.direct(w.to.principal, Kind.KIND_COMMAND, s0.sealed);
            assert.equal(await w.outcome(s0.nonce, 500), null, "same-connection replay: no answer");
            assert.equal(w.r1.side.commands.length, 1, "same-connection replay: the handler did not run again");

            // H6(d): a second fresh send is answered, then the connection is forced and its exact sealed bytes replayed.
            const s1 = await w.send(cmd);
            const first1 = await w.outcome(s1.nonce, 5000);
            assert.equal(first1?.result?.ok, true, `second fresh send answered ok: ${JSON.stringify(first1)}`);
            assert.equal(w.r1.side.commands.length, 2, "positive control: the fresh nonce ran the handler");
            await w.forceReconnect();
            w.adminClient.direct(w.to.principal, Kind.KIND_COMMAND, s1.sealed);
            const replay = await w.outcome(s1.nonce, 1000);
            assert.equal(replay, null, "a replay after a forced reconnect gets what a same-connection replay gets: no answer");
            assert.equal(w.r1.side.commands.length, 2, "the handler must not run a second time for the same sealed bytes");
        } finally { await w.close(); }
    });
}

// =====================================================================================================================
// Row 2 — the same replay after the WORKER is gone and back (fresh runtime object), inside the clock window
// =====================================================================================================================

for (const [label, mk] of [
    ["session.resume", (w) => resumeCmd(w.id)],
    ["session.send with an idempotencyKey", (w) => sendCmd(w.id, "k-1")],
    ["session.send with no key", (w) => sendCmd(w.id)],
]) {
    test(`row 2 ${label}: a replay after a fresh runtime object replaces the worker (inside the clock window) gets no answer and runs no handler`, { ...LIVE }, async () => {
        const w = await hubWorld();
        let r2 = null;
        try {
            const t0 = Date.now();
            const s1 = await w.send(mk(w));
            const first = await w.outcome(s1.nonce, 5000);
            assert.equal(first?.result?.ok, true, `first send answered ok: ${JSON.stringify(first)}`);
            assert.equal(w.r1.side.commands.length, 1, "positive control: the first worker ran the handler once");

            // Worker gone: stop the runtime object (its client, receiver and handler stub go with it). Worker back: a fresh
            // HubRuntime over the same persisted membership, signer and device-registry state, and a fresh side.
            await w.r1.stop();
            r2 = await w.startRuntime();
            assert.ok(Date.now() - t0 < CLOCK_WINDOW_MS, "the replay is inside the clock window");
            w.adminClient.direct(w.to.principal, Kind.KIND_COMMAND, s1.sealed);
            const replay = await w.outcome(s1.nonce, 1000);
            assert.equal(replay, null, "a replay after the worker restarted gets no answer");
            assert.equal(r2.side.commands.length, 0, "the fresh worker's handler must not run for bytes the old worker already handled");
            // The fresh worker is alive (the control that the silence is a refusal, not a dead connection).
            const fresh = await w.send(mk(w));
            const answered = await w.outcome(fresh.nonce, 5000);
            assert.equal(answered?.result?.ok, true, `the fresh worker answers a new nonce: ${JSON.stringify(answered)}`);
            assert.equal(r2.side.commands.length, 1);
        } finally {
            if (r2) await r2.stop();
            await w.close();
        }
    });
}

// =====================================================================================================================
// Row 3 — one row per remaining sealed command type, enumerated from COMMAND_SCOPE
// =====================================================================================================================

const SCOPE_TYPES = Object.keys(COMMAND_SCOPE);
const ROW1 = new Set(["session.resume", "session.send"]);
const REMAINING = SCOPE_TYPES.filter((t) => !ROW1.has(t));

describe("row 3 — every remaining sealed command type in COMMAND_SCOPE replayed after a forced reconnect", { ...LIVE, timeout: 60_000 }, () => {
    let w, adminClient, sideCalls, fileCalls, extraDevice, narrowedDevice, closeExtra;
    let captured, answers, beforeReplay;
    before(async () => {
        sideCalls = {};
        fileCalls = { have: 0, put: 0 };
        const handler = async (c) => {
            sideCalls[c.type] = (sideCalls[c.type] ?? 0) + 1;
            return stubHandler(c);
        };
        // A world whose runtime carries a files stub and a real allowlist, so file.* and device.* execute for real.
        const hub = await startHub();
        const root = await generateIdentity();
        const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
        const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.approve, SCOPE.screen, SCOPE.admin], "root phone", { notAfterMs: Date.now() + 30 * 86_400_000 });
        const victim = await device(root, Role.ROLE_CLIENT, [SCOPE.view], "old tablet");
        const tablet = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "tablet");
        const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
        const channelKey = crypto.getRandomValues(new Uint8Array(32));
        const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
        let saved = null;
        const statuses = [];
        const onlineCount = () => statuses.filter((s) => s.state === "online").length;
        let lastClient = null;
        const side = {
            commands: [], localIds: ["local"], list: () => [], watch: () => () => {},
            async command(c, from) { side.commands.push({ c, from }); return handler(c, from); },
        };
        const files = {
            have(from, sha256) { fileCalls.have++; return { held: [], count: 0, complete: false }; },
            async put(from, c, chunk) { fileCalls.put++; return { ok: true, held: 1, complete: true }; },
        };
        const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
        const rt = new HubRuntime({
            membership, side, devices, signer: runtime.identity, files,
            connect: async () => { lastClient = await HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }); return lastClient; },
            onStatus: (st) => statuses.push(st),
        });
        const running = rt.run();
        await poll("runtime online", () => onlineCount() > 0);
        // Bring the victim and the target devices online once so the runtime's allowlist has seen them.
        const victimClient = await HubClient.connect({ ...common, ...victim, role: Role.ROLE_CLIENT });
        const tabletClient = await HubClient.connect({ ...common, ...tablet, role: Role.ROLE_CLIENT });
        await poll("victim and tablet seen by the runtime", () => devices.list().some((d) => d.principal === hex(victim.principal)) && devices.list().some((d) => d.principal === hex(tablet.principal)));
        victimClient.close();
        tabletClient.close();

        adminClient = await HubClient.connect({ ...common, ...admin, role: Role.ROLE_CLIENT });
        const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
        const events = [];
        let wake = null;
        (async () => { try { for (;;) { const e = await adminClient.next(); events.push(e); if (wake) { const w2 = wake; wake = null; w2(); } if (e.kind === "closed") break; } } catch { /* */ } })();
        const outcome = async (nonce, ms) => {
            const end = Date.now() + ms;
            for (;;) {
                for (let i = 0; i < events.length; i++) {
                    const e = events[i];
                    if ((e.kind === "result" && sameBytes(e.opened.answers, nonce)) || (e.kind === "error" && e.nonce && sameBytes(e.nonce, nonce))) {
                        events.splice(i, 1);
                        return e.kind === "result" ? { result: JSON.parse(new TextDecoder().decode(e.opened.body)) } : { hubError: { code: e.code, message: e.message } };
                    }
                }
                const left = end - Date.now();
                if (left <= 0) return null;
                await new Promise((r) => { const t = setTimeout(r, left); wake = () => { clearTimeout(t); r(); }; });
            }
        };
        const forceReconnect = async () => { const before = onlineCount(); lastClient.close(); await poll("runtime reconnected", () => onlineCount() > before, 15000); };
        extraDevice = victim;
        narrowedDevice = tablet;
        closeExtra = async () => {
            try { adminClient.close(); } catch { /* */ }
            rt.stop();
            await running;
            hub.stop();
        };
        w = { id: hex(runtime.principal), admin, to, side, devices, outcome, forceReconnect, devicesFor: devices };

        // First pass: one sealed command per type, each answered ok on the connection it was sealed for.
        captured = new Map();
        for (const type of REMAINING) {
            const onlineBefore = onlineCount();
            const { sealed, nonce } = await sealCommand(w.admin, w.to, COMMAND_SCOPE[type], bodyFor(type), Date.now());
            adminClient.direct(w.to.principal, Kind.KIND_COMMAND, sealed);
            const first = await w.outcome(nonce, 5000);
            assert.equal(first?.result?.ok, true, `first ${type} answered ok: ${JSON.stringify(first)}`);
            // device.revoke of a device holding \`view\` rotates the keys: the runtime drops its connection after answering,
            // so wait for its next connection before sending the next type's first command.
            if (type === "device.revoke") await poll(`runtime back online after ${type} rotated its keys`, () => onlineCount() > onlineBefore, 15000);
            captured.set(type, { sealed, nonce });
        }
        beforeReplay = snapshot();
        // ONE forced reconnect, then every captured seal is replayed on the new connection.
        await w.forceReconnect();
        for (const type of REMAINING) adminClient.direct(w.to.principal, Kind.KIND_COMMAND, captured.get(type).sealed);
        answers = new Map();
        const settleUntil = Date.now() + 1500;
        for (;;) {
            for (let i = 0; i < events.length; i++) {
                const e = events[i];
                const hit = REMAINING.find((t) => !answers.has(t) && ((e.kind === "result" && sameBytes(e.opened.answers, captured.get(t).nonce)) || (e.kind === "error" && e.nonce && sameBytes(e.nonce, captured.get(t).nonce))));
                if (!hit) continue;
                events.splice(i, 1);
                i--;
                answers.set(hit, e.kind === "result" ? { result: JSON.parse(new TextDecoder().decode(e.opened.body)) } : { hubError: { code: e.code, message: e.message } });
            }
            if (answers.size === REMAINING.length || Date.now() >= settleUntil) break;
            await new Promise((r) => setTimeout(r, 20));
        }
    });
    after(async () => { await closeExtra(); });

    const shaHave = "ab".repeat(32);
    const shaPut = "cd".repeat(32);
    /** A valid, scope-correct body for each command type, built from the table at run time. */
    const bodyFor = (type) => {
        const id = w.id;
        switch (type) {
            case "file.put": return frameChunk(bytesOf({ type: "file.put", runtime: id, sha256: shaPut, index: 0, count: 1, bytes: 3 }), new Uint8Array([1, 2, 3]));
            case "file.have": return bytesOf({ type: "file.have", runtime: id, sha256: shaHave });
            case "device.renew": return bytesOf({ type: "device.renew", principal: hex(w.admin.principal) });
            case "device.revoke": return bytesOf({ type: "device.revoke", principal: hex(extraDevice.principal) });
            case "device.scopes": return bytesOf({ type: "device.scopes", principal: hex(narrowedDevice.principal), scopes: [SCOPE.view] });
            default: return bytesOf({ type, ...(type.startsWith("session.") ? { session: { runtime: id, hash: "aaaa0001" } } : {}) });
        }
    };
    const snapshot = () => JSON.stringify({
        side: sideCalls,
        files: fileCalls,
        devices: w.devices.list().map((d) => ({ p: d.principal, scopes: d.scopes })).sort((a, b) => a.p.localeCompare(b.p)),
    });

    test("every command type the runtime opens in COMMAND_SCOPE has a row here (session.resume and session.send are row 1)", () => {
        assert.ok(SCOPE_TYPES.length >= 30, `COMMAND_SCOPE lists ${SCOPE_TYPES.length} types`);
        assert.deepEqual([...REMAINING, ...ROW1].sort(), [...SCOPE_TYPES].sort(), "rows cover the table exactly, not a sample");
    });

    for (const type of REMAINING) {
        const scope = COMMAND_SCOPE[type];
        test(`row 3 ${type} (${scope}): replayed sealed bytes after a forced reconnect get no second answer and run nothing twice`, () => {
            const replay = answers.get(type) ?? null;
            assert.equal(replay, null, `replayed ${type} gets no answer: ${JSON.stringify(replay)}`);
            assert.equal(snapshot(), beforeReplay, `replayed ${type} changed nothing (no handler, file or device effect)`);
        });
    }
});

// =====================================================================================================================
// Row 4 — controls that must stay green
// =====================================================================================================================

test("row 4 control: a NEW nonce sealed after a forced reconnect is accepted and answered", { ...LIVE }, async () => {
    const w = await hubWorld();
    try {
        const s1 = await w.send(resumeCmd(w.id));
        assert.equal((await w.outcome(s1.nonce, 5000))?.result?.ok, true, "positive control: first send answered");
        await w.forceReconnect();
        const s2 = await w.send(resumeCmd(w.id));
        const answered = await w.outcome(s2.nonce, 5000);
        assert.equal(answered?.result?.ok, true, `a new nonce after a reconnect is accepted: ${JSON.stringify(answered)}`);
        assert.equal(w.r1.side.commands.length, 2, "and its handler ran");
    } finally { await w.close(); }
});

test("row 4 control: a seal older than the clock window is refused by the clock, and a fresh one right beside it is accepted", { ...LIVE }, async () => {
    const w = await hubWorld();
    try {
        const stale = await w.seal(resumeCmd(w.id), SCOPE.drive, Date.now() - CLOCK_WINDOW_MS - 5000);
        w.adminClient.direct(w.to.principal, Kind.KIND_COMMAND, stale.sealed);
        assert.equal(await w.outcome(stale.nonce, 700), null, "a seal past the clock window is refused with no answer");
        assert.equal(w.r1.side.commands.length, 0, "and the handler never runs");
        const fresh = await w.send(resumeCmd(w.id));
        assert.equal((await w.outcome(fresh.nonce, 5000))?.result?.ok, true, "a fresh seal on the same connection is accepted");
        assert.equal(w.r1.side.commands.length, 1);
    } finally { await w.close(); }
});
