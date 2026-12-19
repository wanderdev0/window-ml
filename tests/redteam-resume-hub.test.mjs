// redteam-resume-hub.test.mjs — RED TEAM on `session.resume` sent by a paired device over the hub: who may send it,
// what the runtime hands its own handler, and what a replayed seal does. Every row runs a real wmlhub
// (tests/fixtures/hub-harness.mjs) with a real HubRuntime and DeviceRegistry in front of the real command handler
// (createCommandHandler + a real SessionIndex), so the scope gate, the allowlist, revocation, rehoming and the seal's
// replay window are the shipped code, not stand-ins.
//
// Rows:
//   H1  positive control: a `drive` device's sealed session.resume reaches the handler (rehomed to the local id, from
//       via "hub" with the granted scopes) and resumes detached and onto a blank tab; the result is rehomed back.
//   H2  refusals before the handler: declared scope not `drive` ("session.resume needs `drive`"), a view-only
//       certificate sealing `drive` never opens at all, a device narrowed to view by the allowlist ("this device is
//       no longer allowed `drive` on this account"). The handler never sees any of them.
//   H3  `target: { kind: "detached", fromTab: true }` from a hub device (TABLESS_RUN.md part 5; allowed by spec for
//       any holder of `drive`): allowed with an un-narrowed `drive`, each outcome identical to the local caller's
//       (between turns detaches; in a turn the queued/refused sentence is the conflict message; a running or waiting
//       row is refused before detaching; not-held falls through to the detached resume); refused for view-only,
//       narrowed and revoked devices with the handler never reached.
//   H4  the detach/resume from a hub device grants the resumed run nothing the local caller's does not: the same
//       arguments reach every dependency, no sender, scope, principal or consent field is passed or accepted from
//       the command, and the stored history handed on is the stored one unchanged.
//   H5  no session.resume is sent by the runtime on its own: coming online and reconnecting after a rotation calls
//       the handler with no command at all.
//   H6  a replayed sealed command: (a) identical sealed bytes twice on one connection run the handler once (the
//       second is refused "replay" before `answer`); (b) another device sending the same bytes opens nothing; (c) a
//       seal stamped outside the clock window is refused "clock". The replay-after-reconnect path is a separate finding
//       row, owned by Chat Page.
//   H7  not granted: an unknown hash, another runtime's id, a malformed session id (H7a), a revoked device (H7b), and
//       a device of another account whose chain does not reach this runtime's root (H7c).
//
// Hub tests are LIVE (the wmlhub v0.4.3 binary, skipped when absent).
import { test } from "node:test";
import assert from "node:assert/strict";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Kind, Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { sealCommand, CLOCK_WINDOW_MS } = await import("../src/hub/seal.ts");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { createCommandHandler } = await import("../src/session/session-commands.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

const ASK_TIMEOUT_MS = 5000;
const TAB = 7;
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

// --- the handler side: the real command handler over a real SessionIndex ---

const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = (hash) => ev(hash, "agent", { task: "t", model: "m", maxSteps: 3, config: null });
const sid = (hash, runtime = "local") => ({ runtime, hash });
const AGENT_HISTORY = {
    kind: "agent",
    messages: [{ role: "user", content: "read the headline" }, { role: "assistant", content: "done" }],
    payload: { runId: "aaaa0001", task: "read the headline", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, rebuild: { toolNames: ["click"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 0, pierceClosed: false, cdp: false, crossOrigin: false } },
};

/** A handler over a fresh index, every dependency recorded and scriptable, as tests/session-commands.test.mjs builds it. */
function handlerWorld(over = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    const calls = [];
    const rec = (name, ret) => (...args) => { calls.push([name, ...args]); return typeof ret === "function" ? ret(...args) : ret; };
    const deps = {
        runtime: "local", index,
        describe: rec("describe", () => ({ kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } })),
        listTabs: rec("listTabs", async () => [{ tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 }]),
        getTab: rec("getTab", async (id) => (id === TAB ? { tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 } : null)),
        adoptSession: rec("adoptSession", async () => "adopted"),
        resumeDetached: rec("resumeDetached", async () => "held"),
        detachFromTab: rec("detachFromTab", async () => "detached"),
        pythonState: rec("pythonState", async () => undefined),
        history: rec("history", async () => AGENT_HISTORY),
        hostsChat: rec("hostsChat", false),
        noteResumed: rec("noteResumed"),
        openTab: rec("openTab", async () => 99),
        startPage: () => "https://start.example/",
        now: () => 42,
        ...over,
    };
    const run = createCommandHandler(deps);
    const named = (n) => calls.filter((c) => c[0] === n);
    return { index, run, calls, named, deps };
}

/** A saved run that has finished: the state session.resume is for. */
function endedRun(w, hash, over = {}) {
    w.index.ingest(start(hash), { tabId: TAB, trusted: true, page: { url: "https://old.example/" }, ...over });
    w.index.ingest(ev(hash, "agent-result", { summary: "ok", steps: 1, hitCap: false }), { tabId: TAB, trusted: true });
    w.index.markSaved(hash);
}

// --- the hub side: a real hub, runtime, allowlist and devices ---

/**
 * A hub with a runtime (the allowlist's signer), an admin phone (view, drive, admin), an un-narrowed tablet (view,
 * drive), an "other" phone (view, drive) and a view-only phone, all of one account except the foreign one a test adds.
 * @param handler the runtime's command handler; absent: every command answers ok with no data
 */
async function hubWorld(handler) {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.admin], "root phone");
    const tablet = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "tablet");
    const other = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "other phone");
    const viewer = await device(root, Role.ROLE_CLIENT, [SCOPE.view], "viewer phone");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    let saved = null;
    const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const statuses = [];
    const s = {
        commands: [], froms: [], localIds: ["local"], list: () => [], watch: () => () => {},
        async command(c, from) {
            s.commands.push(c);
            s.froms.push(from);
            if (handler) return handler(c, from);
            return c.type === "runtime.info"
                ? { ok: true, data: { kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } } }
                : { ok: true, data: {} };
        },
    };
    // Held/gated around a rotation (narrowing `view` away or revoking closes the connection): the runtime's next
    // connect waits until the test opens the gate, so presence can be observed without racing the backoff.
    let holdReconnect = false;
    let releaseReconnect = null;
    let lastClient = null;
    const rt = new HubRuntime({
        membership, side: s, devices, signer: runtime.identity,
        connect: async () => {
            if (holdReconnect) await new Promise((resolve) => { releaseReconnect = resolve; });
            lastClient = await HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME });
            return lastClient;
        },
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
    const connect = (who) => HubClient.connect({ ...common, ...who, role: Role.ROLE_CLIENT });
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const onlineCount = () => statuses.filter((st) => st.state === "online").length;
    // ONE pump per client: every event is read off client.next() into a list and tests take what they look for,
    // so a bounded wait that sees nothing leaves no abandoned next() to swallow a later answer.
    const readers = new WeakMap();
    const readerOf = (client) => {
        let r = readers.get(client);
        if (r) return r;
        const events = [];
        let wake = null;
        const wakeUp = () => { if (wake) { const w = wake; wake = null; w(); } };
        (async () => {
            try {
                for (;;) {
                    const e = await client.next();
                    events.push(e);
                    wakeUp();
                    if (e.kind === "closed") break;
                }
            } catch { wakeUp(); }
        })();
        r = {
            /** Events in arrival order: each is removed as it is read, and the first `pick` accepts is returned. */
            async drain(pick, ms) {
                const deadline = Date.now() + ms;
                for (;;) {
                    while (events.length) {
                        const e = events.shift();
                        if (pick(e)) return e;
                    }
                    const left = deadline - Date.now();
                    if (left <= 0) return null;
                    await new Promise((resolve) => {
                        const t = setTimeout(resolve, left);
                        wake = () => { clearTimeout(t); resolve(); };
                    });
                }
            },
            async take(pick, ms) {
                const deadline = Date.now() + ms;
                for (;;) {
                    for (let i = 0; i < events.length; i++) {
                        if (pick(events[i])) return events.splice(i, 1)[0];
                    }
                    const left = deadline - Date.now();
                    if (left <= 0) return null;
                    await new Promise((resolve) => {
                        const t = setTimeout(resolve, left);
                        wake = () => { clearTimeout(t); resolve(); };
                    });
                }
            },
        };
        readers.set(client, r);
        return r;
    };
    /** Bounded: the next matching result, hub error, or null when none arrives in `ms`. */
    const outcome = async (client, nonce, ms) => {
        const e = await readerOf(client).take((x) =>
            (x.kind === "error" && x.nonce && sameBytes(x.nonce, nonce)) ||
            (x.kind === "result" && sameBytes(x.opened.answers, nonce)), ms);
        if (!e) return null;
        if (e.kind === "error") return { hubError: { code: e.code, message: e.message } };
        return { result: JSON.parse(new TextDecoder().decode(e.opened.body)) };
    };
    const ask = async (client, scope, command, ms = ASK_TIMEOUT_MS) => {
        const nonce = await client.command(to, scope, new TextEncoder().encode(JSON.stringify(command)));
        const got = await outcome(client, nonce, ms);
        if (!got) assert.fail(`no answer to ${command.type} sealed under \`${scope}\` within ${ms} ms`);
        return got;
    };
    /** Seal `command` as `who` under `scope` and send the exact sealed bytes, returning what the result will answer. */
    const sendSealed = async (client, who, scope, command, nowMs = Date.now()) => {
        const { sealed, nonce } = await sealCommand(who, to, scope, new TextEncoder().encode(JSON.stringify(command)), nowMs);
        client.direct(to.principal, Kind.KIND_COMMAND, sealed);
        return { sealed, nonce };
    };
    /** Bounded: read until the hub says `principal` came (`online: true`) or went. */
    const waitPresence = async (client, principal, online) => {
        // In arrival order, discarding earlier presence events (a buffered "online" from before the rotation is not
        // evidence the runtime is back).
        const e = await readerOf(client).drain((x) => x.kind === "presence" && sameBytes(x.principal, principal) && x.online === online, ASK_TIMEOUT_MS);
        if (!e) assert.fail(`no presence ${online ? "online" : "offline"} for the runtime within ${ASK_TIMEOUT_MS} ms`);
        return e;
    };
    const gateReconnect = () => { holdReconnect = true; };
    const openReconnect = () => {
        holdReconnect = false;
        const release = releaseReconnect;
        releaseReconnect = null;
        release?.();
    };
    const close = async () => { rt.stop(); await running; hub.stop(); };
    return { id: hex(runtime.principal), principal: runtime.principal, root, common, devices, s, statuses, connect, to, ask, outcome, sendSealed, waitPresence, gateReconnect, openReconnect, onlineCount, lastClient: () => lastClient, admin, tablet, other, viewer, close };
}

// --- H1: positive control ---

test("H1: a drive device's sealed session.resume reaches the handler rehomed, from via hub with the granted scopes, and resumes detached and onto a blank tab", { ...LIVE }, async () => {
    const hw = handlerWorld();
    endedRun(hw, "aaaa0001");
    endedRun(hw, "aaaa0002");
    const w = await hubWorld(hw.run);
    let tablet;
    try {
        tablet = await w.connect(w.tablet);
        await poll("the tablet seen", () => w.devices.list().length === 1);

        const detached = await w.ask(tablet, SCOPE.drive, { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } });
        assert.deepEqual(detached.result, { ok: true, data: { session: { runtime: w.id, hash: "aaaa0001" } } }, "the resume succeeds and the result names the runtime by its principal");
        assert.equal(w.s.commands.length, 1);
        assert.deepEqual(w.s.commands[0].session, { runtime: "local", hash: "aaaa0001" }, "the handler sees the local id, rehomed");
        assert.equal(w.s.froms[0].via, "hub");
        assert.deepEqual([...w.s.froms[0].scopes].sort(), [SCOPE.drive, SCOPE.view], "the granted scopes the certificate and allowlist allow");
        assert.equal(hw.named("resumeDetached").length, 1, "the detached resume reached resumeDetached");
        assert.deepEqual(hw.named("resumeDetached")[0].slice(1, 3), ["aaaa0001", AGENT_HISTORY], "with the session's id and its stored history");
        assert.equal(hw.named("adoptSession").length, 0, "nothing was adopted onto a tab");
        const note = hw.named("noteResumed")[0];
        assert.equal(note[2], undefined, "the divider has no tab");
        assert.equal(note[3].fromUrl, "https://old.example/", "it names the page the run was on");

        const onto = await w.ask(tablet, SCOPE.drive, { type: "session.resume", session: { runtime: w.id, hash: "aaaa0002" }, target: { kind: "blank", url: "https://new.example/" } });
        assert.deepEqual(onto.result, { ok: true, data: { session: { runtime: w.id, hash: "aaaa0002" } } });
        assert.deepEqual(w.s.commands[1].session, { runtime: "local", hash: "aaaa0002" });
        assert.deepEqual(hw.named("openTab")[0], ["openTab", "https://new.example/"]);
        assert.equal(hw.named("adoptSession")[0][1], 99);
        assert.equal(hw.named("noteResumed").at(-1)[2], 99, "the second divider names the tab it is on");
    } finally { tablet?.close(); await w.close(); }
});

// --- H2: refused before the handler ---

test("H2: session.resume is refused before the handler for a view-only device, a wrong declared scope, and a device narrowed to view; a view-only device cannot even open a drive-sealed command", { ...LIVE }, async () => {
    const hw = handlerWorld();
    endedRun(hw, "aaaa0001");
    const w = await hubWorld(hw.run);
    let admin, tablet, viewer;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        viewer = await w.connect(w.viewer);
        await poll("all three seen", () => w.devices.list().length === 3);
        const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } };

        // View-only certificate, sealed under the scope it does NOT hold: the seal never opens (the leaf's scopes are
        // checked in Receiver.open), so no answer and nothing reaches the handler.
        const neverOpens = await w.sendSealed(viewer, w.viewer, SCOPE.drive, cmd);
        assert.equal(await w.outcome(viewer, neverOpens.nonce, 400), null, "a drive-sealed command from a view-only certificate gets no answer");
        assert.equal(w.s.commands.length, 0, "and the handler never sees it");

        // A view-only device declaring `view`: the declared scope is not the one session.resume needs.
        const wrong = await w.ask(viewer, SCOPE.view, cmd);
        assert.deepEqual(wrong.result, { ok: false, error: { code: "forbidden", message: "session.resume needs `drive`" } });
        // A drive device declaring `view`: the same refusal, from the other side.
        const declared = await w.ask(tablet, SCOPE.view, cmd);
        assert.deepEqual(declared.result, { ok: false, error: { code: "forbidden", message: "session.resume needs `drive`" } });
        assert.equal(w.s.commands.length, 0, "neither declared-scope refusal reached the handler");

        // Narrowed to view: the certificate still says view, drive; the allowlist is what refuses.
        const narrowed = await w.ask(admin, SCOPE.admin, { type: "device.scopes", runtime: w.id, principal: hex(w.tablet.principal), scopes: [SCOPE.view] });
        assert.deepEqual(narrowed.result, { ok: true, data: { scopes: [SCOPE.view] } });
        const shut = await w.ask(tablet, SCOPE.drive, cmd);
        assert.deepEqual(shut.result, { ok: false, error: { code: "forbidden", message: "this device is no longer allowed `drive` on this account" } });
        assert.equal(w.s.commands.length, 0, "the narrowed device's command never reached the handler");
    } finally { admin?.close(); tablet?.close(); viewer?.close(); await w.close(); }
});

// --- H3: fromTab:true from a hub device ---

test("H3 (allowed): with an un-narrowed drive, fromTab:true gets the local caller's outcome for detach, queued, refused, running and not-held", { ...LIVE }, async () => {
    // Each shape: a hub call from the tablet and a local call through an identical handler world, with the same result
    // (rehomed) and the same dependency calls.
    const shapes = [
        { name: "between turns: detachFromTab detached", dep: async () => "detached", outcomes: ["ok", "ok"] },
        { name: "in a turn: detachRun queued", dep: async () => ({ refused: "The session is running: it leaves this tab when its current step ends." }), outcomes: ["conflict", "conflict"] },
        { name: "in a turn: refused", dep: async () => ({ refused: "that session is running; detach it when its turn ends" }), outcomes: ["conflict", "conflict"] },
        { name: "not held: falls through to the detached resume", dep: async () => "not-held", outcomes: ["ok", "ok"] },
    ];
    const w = await hubWorld(async (c, from) => current.run(c, from));
    let tablet;
    let current;
    try {
        tablet = await w.connect(w.tablet);
        await poll("the tablet seen", () => w.devices.list().length === 1);
        const hash = "aaaa0001";
        for (const shape of shapes) {
            const hh = handlerWorld({ detachFromTab: shape.dep });
            const hl = handlerWorld({ detachFromTab: shape.dep });
            endedRun(hh, hash);
            endedRun(hl, hash);
            const cmd = { type: "session.resume", session: { runtime: w.id, hash }, target: { kind: "detached", fromTab: true } };
            const before = w.s.commands.length;
            current = hh;
            const got = await w.ask(tablet, SCOPE.drive, cmd);
            assert.equal(w.s.commands.length, before + 1, shape.name + ": the handler ran");
            const hubResult = got.result;
            const localResult = await hl.run({ ...cmd, session: sid(hash, "local") });
            const localMapped = { ...localResult, ...(localResult.ok ? { data: { session: { runtime: w.id, hash } } } : {}) };
            assert.deepEqual(hubResult, localMapped, shape.name + ": the hub result is the local caller's result");
            assert.equal(hubResult.ok ? "ok" : hubResult.error.code, shape.outcomes[0], shape.name);
            assert.deepEqual(hh.named("detachFromTab"), hl.named("detachFromTab"), shape.name + ": detachFromTab called the same way");
            assert.deepEqual(hh.named("resumeDetached"), hl.named("resumeDetached"), shape.name + ": resumeDetached called the same way");
            assert.deepEqual(hh.named("adoptSession"), hl.named("adoptSession"), shape.name + ": adoptSession called the same way");
            assert.deepEqual(hh.named("noteResumed"), hl.named("noteResumed"), shape.name + ": the divider is the same");
        }

        // Running row: refused before the detach branch is even entered; detachFromTab never called.
        const hr = handlerWorld();
        hr.index.ingest(start("aaaa0002"), { tabId: TAB, trusted: true });
        hr.index.markSaved("aaaa0002");
        const rl = handlerWorld();
        rl.index.ingest(start("aaaa0002"), { tabId: TAB, trusted: true });
        rl.index.markSaved("aaaa0002");
        current = hr;
        const got = await w.ask(tablet, SCOPE.drive, { type: "session.resume", session: { runtime: w.id, hash: "aaaa0002" }, target: { kind: "detached", fromTab: true } });
        assert.deepEqual(got.result, { ok: false, error: { code: "conflict", message: "that session is still going; it does not need resuming" } });
        const local = await rl.run({ type: "session.resume", session: sid("aaaa0002", "local"), target: { kind: "detached", fromTab: true } });
        assert.deepEqual({ ok: local.ok, code: local.error?.code, message: local.error?.message }, { ok: false, code: "conflict", message: "that session is still going; it does not need resuming" });
        assert.equal(hr.named("detachFromTab").length + rl.named("detachFromTab").length, 0, "a running row is refused before detachFromTab");
    } finally { tablet?.close(); await w.close(); }
});

test("H3 (refused): fromTab:true is refused for view-only, narrowed and revoked devices and the handler never sees it", { ...LIVE }, async () => {
    const hw = handlerWorld();
    endedRun(hw, "aaaa0001");
    const w = await hubWorld(hw.run);
    let admin, tablet, viewer, other;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        viewer = await w.connect(w.viewer);
        other = await w.connect(w.other);
        await poll("all four seen", () => w.devices.list().length === 4);
        const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached", fromTab: true } };

        // View-only: wrong declared scope, and a drive seal that never opens.
        const v = await w.ask(viewer, SCOPE.view, cmd);
        assert.deepEqual(v.result, { ok: false, error: { code: "forbidden", message: "session.resume needs `drive`" } });
        const none = await w.sendSealed(viewer, w.viewer, SCOPE.drive, cmd);
        assert.equal(await w.outcome(viewer, none.nonce, 400), null);

        // Narrowed to view: the allowlist refuses drive.
        await w.ask(admin, SCOPE.admin, { type: "device.scopes", runtime: w.id, principal: hex(w.tablet.principal), scopes: [SCOPE.view] });
        const n = await w.ask(tablet, SCOPE.drive, cmd);
        assert.deepEqual(n.result, { ok: false, error: { code: "forbidden", message: "this device is no longer allowed `drive` on this account" } });

        // Revoked: the allowlist refuses it by name. Revoking rotates the runtime's connection: gate the reconnect and
        // wait for the hub's presence, so the next ask cannot land before the rotation or in its gap. onlineCount() is
        // not evidence of a reconnect: it also counts the online status each presence event pushes.
        w.gateReconnect();
        const rev = await w.ask(admin, SCOPE.admin, { type: "device.revoke", runtime: w.id, principal: hex(w.other.principal) });
        assert.deepEqual(rev.result, { ok: true, data: {} });
        await w.waitPresence(tablet, w.principal, false);
        w.openReconnect();
        await w.waitPresence(tablet, w.principal, true);
        const r = await w.ask(other, SCOPE.drive, cmd);
        assert.deepEqual(r.result, { ok: false, error: { code: "forbidden", message: "this device was revoked" } });

        assert.equal(w.s.commands.length, 0, "no refused fromTab:true command reached the handler");
        assert.equal(hw.named("detachFromTab").length + hw.named("resumeDetached").length + hw.named("adoptSession").length, 0, "nothing was detached, resumed or adopted");
    } finally { admin?.close(); tablet?.close(); viewer?.close(); other?.close(); await w.close(); }
});

// --- H4: nothing extra is granted to a hub detach/resume ---

test("H4: a hub device's detach/resume hands the worker exactly what the local caller hands it, and forged sender/scope/consent fields in the command change nothing", { ...LIVE }, async () => {
    const forged = { from: { via: "this browser", scopes: ["drive", "view", "admin"] }, principal: "00".repeat(32), scopes: ["admin"], consent: true, consentCurrentPage: true, grants: [{ origin: "https://old.example/", credential: true }], via: "this browser" };
    for (const [label, target] of [
        ["detached resume", { kind: "detached" }],
        ["detach from tab", { kind: "detached", fromTab: true }],
        ["onto a tab", { kind: "tab", tabId: TAB }],
    ]) {
        const hh = handlerWorld(target.fromTab ? {} : { detachFromTab: async () => "not-held" });
        const hl = handlerWorld(target.fromTab ? {} : { detachFromTab: async () => "not-held" });
        endedRun(hh, "aaaa0001");
        endedRun(hl, "aaaa0001");
        const w = await hubWorld((c, from) => hh.run(c, from));
        let tablet;
        try {
            tablet = await w.connect(w.tablet);
            await poll("the tablet seen", () => w.devices.list().length === 1);
            const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target, ...forged };
            const got = await w.ask(tablet, SCOPE.drive, cmd);
            assert.equal(got.result.ok, true, label + ": succeeds");
            const local = await hl.run({ type: "session.resume", session: sid("aaaa0001", "local"), target });

            // Every dependency call the handler made, with the same arguments as the local caller's — no sender, scope
            // or consent field added anywhere, and the forged ones dropped with the rest of the command.
            assert.deepEqual(hh.calls, hl.calls, label + ": the same dependency calls with the same arguments as the local caller");
            assert.doesNotMatch(JSON.stringify(hh.calls), /"principal"|"consent"|"grants"|"via"|"scopes"/, label + ": no sender, scope or consent field reaches any dependency");
            if (!target.fromTab) assert.deepEqual(hh.named("history").map((c) => c[1]), ["aaaa0001"], label + ": the stored history was read for the session");
            assert.deepEqual(hh.named("noteResumed").map((c) => c[3].dropped), hl.named("noteResumed").map((c) => c[3].dropped), label + ": the same dropped list");
            // The stored history handed on (resumeDetached / adoptSession) is the stored one, nothing added.
            const handed = target.fromTab ? [] : (label === "detached resume" ? hh.named("resumeDetached") : hh.named("adoptSession"));
            if (handed.length) assert.deepEqual(handed[0][label === "detached resume" ? 2 : 3], AGENT_HISTORY, label + ": the stored history handed on is unchanged");
            assert.equal(got.result.data.session.runtime, w.id, label + ": the result names the runtime by its principal");
            assert.equal(local.ok, true);
        } finally { tablet?.close(); await w.close(); }
    }
});

// --- H5: no resume on connect or reconnect ---

test("H5: bringing the runtime online and reconnecting after a rotation sends the handler no command at all", { ...LIVE }, async () => {
    const w = await hubWorld(undefined);
    let admin, tablet;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        await poll("both seen", () => w.devices.list().length === 2);
        assert.equal(w.s.commands.length, 0, "coming online sent no command");

        // Narrowing the tablet to [] drops view, so the runtime closes its connection to rotate; hold the reconnect
        // so the presence is observed without racing the backoff.
        w.gateReconnect();
        const narrowed = await w.ask(admin, SCOPE.admin, { type: "device.scopes", runtime: w.id, principal: hex(w.tablet.principal), scopes: [] });
        assert.deepEqual(narrowed.result, { ok: true, data: { scopes: [] } });
        await w.waitPresence(tablet, w.principal, false);
        assert.equal(w.s.commands.length, 0, "the rotation sent no command");
        w.openReconnect();
        await w.waitPresence(tablet, w.principal, true);
        assert.equal(w.s.commands.length, 0, "reconnecting sent no command, session.resume included");

        // Positive control: the runtime is serving again.
        const info = await w.ask(admin, SCOPE.view, { type: "runtime.info", runtime: w.id });
        assert.equal(info.result?.ok, true, JSON.stringify(info));
        assert.deepEqual(w.s.commands.map((c) => c.type), ["runtime.info"], "the only command the handler ever saw is the one asked for");
    } finally { admin?.close(); tablet?.close(); await w.close(); }
});

// --- H6 (a to c): replayed sealed commands on one connection ---

test("H6a: the same sealed session.resume sent twice on one connection runs the handler once; the second is refused replay and the runtime stays alive", { ...LIVE }, async () => {
    let n = 0;
    const w = await hubWorld(async (c) => ({ ok: true, data: { seen: ++n } }));
    let tablet;
    try {
        tablet = await w.connect(w.tablet);
        await poll("the tablet seen", () => w.devices.list().length === 1);
        const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } };
        const first = await w.sendSealed(tablet, w.tablet, SCOPE.drive, cmd);
        const one = await w.outcome(tablet, first.nonce, ASK_TIMEOUT_MS);
        assert.deepEqual(one?.result, { ok: true, data: { seen: 1 } }, "the first runs once");
        assert.equal(w.s.commands.length, 1);

        tablet.direct(w.to.principal, Kind.KIND_COMMAND, first.sealed);
        assert.equal(await w.outcome(tablet, first.nonce, 500), null, "no second answer to the same sealed bytes");
        assert.equal(w.s.commands.length, 1, "the handler did not run a second time");

        // Positive control: a fresh command on the same connection runs.
        const fresh = await w.ask(tablet, SCOPE.drive, cmd);
        assert.deepEqual(fresh.result, { ok: true, data: { seen: 2 } });
        assert.equal(w.s.commands.length, 2);
    } finally { tablet?.close(); await w.close(); }
});

test("H6b: another device sending the tablet's sealed bytes before the tablet does opens nothing; the tablet's own send then opens once", { ...LIVE }, async () => {
    let n = 0;
    const w = await hubWorld(async () => ({ ok: true, data: { seen: ++n } }));
    let admin, tablet;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        await poll("both seen", () => w.devices.list().length === 2);
        const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } };
        const { sealed, nonce } = await sealCommand(w.tablet, w.to, SCOPE.drive, new TextEncoder().encode(JSON.stringify(cmd)), Date.now());

        admin.direct(w.to.principal, Kind.KIND_COMMAND, sealed);
        assert.equal(await w.outcome(admin, nonce, 500), null, "a different sender gets no answer");
        assert.equal(w.s.commands.length, 0, "and the handler never sees another device's copy of the seal");

        // The sender the seal binds is the tablet: its own send of the same bytes opens (the failed attempt admitted no nonce).
        tablet.direct(w.to.principal, Kind.KIND_COMMAND, sealed);
        const got = await w.outcome(tablet, nonce, ASK_TIMEOUT_MS);
        assert.deepEqual(got?.result, { ok: true, data: { seen: 1 } });
        assert.equal(w.s.commands.length, 1);
    } finally { admin?.close(); tablet?.close(); await w.close(); }
});

test("H6c: a seal stamped outside the clock window is refused clock and runs nothing; a fresh seal from the same device runs", { ...LIVE }, async () => {
    let n = 0;
    const w = await hubWorld(async () => ({ ok: true, data: { seen: ++n } }));
    let tablet;
    try {
        tablet = await w.connect(w.tablet);
        await poll("the tablet seen", () => w.devices.list().length === 1);
        const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } };
        const stale = await w.sendSealed(tablet, w.tablet, SCOPE.drive, cmd, Date.now() - CLOCK_WINDOW_MS - 5000);
        assert.equal(await w.outcome(tablet, stale.nonce, 500), null, "a stale seal gets no answer");
        assert.equal(w.s.commands.length, 0, "and runs nothing");

        const fresh = await w.ask(tablet, SCOPE.drive, cmd);
        assert.deepEqual(fresh.result, { ok: true, data: { seen: 1 } });
        assert.equal(w.s.commands.length, 1);
    } finally { tablet?.close(); await w.close(); }
});

// --- H7: not granted ---

test("H7a: an unknown hash, another runtime's id and a malformed session id get not-found or invalid, and nothing is resumed", { ...LIVE }, async () => {
    const hw = handlerWorld();
    endedRun(hw, "aaaa0001");
    const w = await hubWorld(hw.run);
    let tablet;
    try {
        tablet = await w.connect(w.tablet);
        await poll("the tablet seen", () => w.devices.list().length === 1);
        for (const [session, want] of [
            [{ runtime: w.id, hash: "ffff0000" }, { code: "not-found", message: "no such session on this browser" }],
            [{ runtime: "ffffffff", hash: "aaaa0001" }, { code: "not-found", message: "no such session on this browser" }],
            [{ runtime: w.id, hash: "" }, { code: "not-found", message: "no such session on this browser" }],
            [{ runtime: w.id, hash: 7 }, { code: "invalid", message: "a session id is required" }],
            ["aaaa0001", { code: "invalid", message: "a session id is required" }],
            [undefined, { code: "invalid", message: "a session id is required" }],
        ]) {
            const got = await w.ask(tablet, SCOPE.drive, { type: "session.resume", session, target: { kind: "detached" } });
            assert.deepEqual(got.result, { ok: false, error: want }, JSON.stringify(session));
        }
        const info = await w.ask(tablet, SCOPE.view, { type: "runtime.info", runtime: "ffffffff" });
        assert.deepEqual(info.result, { ok: false, error: { code: "not-found", message: "no such runtime here" } });
        assert.equal(hw.named("resumeDetached").length + hw.named("adoptSession").length + hw.named("detachFromTab").length, 0, "nothing was resumed, adopted or detached");
    } finally { tablet?.close(); await w.close(); }
});

test("H7b: a revoked device's sealed session.resume answers forbidden and never reaches the handler", { ...LIVE }, async () => {
    const hw = handlerWorld();
    endedRun(hw, "aaaa0001");
    const w = await hubWorld(hw.run);
    let admin, other;
    try {
        admin = await w.connect(w.admin);
        other = await w.connect(w.other);
        await poll("both seen", () => w.devices.list().length === 2);
        // Revoking rotates the runtime's connection: gate the reconnect and wait for the hub's presence before asking.
        w.gateReconnect();
        const rev = await w.ask(admin, SCOPE.admin, { type: "device.revoke", runtime: w.id, principal: hex(w.other.principal) });
        assert.deepEqual(rev.result, { ok: true, data: {} });
        await w.waitPresence(admin, w.principal, false);
        w.openReconnect();
        await w.waitPresence(admin, w.principal, true);
        const got = await w.ask(other, SCOPE.drive, { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } });
        assert.deepEqual(got.result, { ok: false, error: { code: "forbidden", message: "this device was revoked" } });
        assert.equal(w.s.commands.length, 0, "the revoked device's command never reached the handler");
        assert.equal(hw.named("resumeDetached").length, 0, "nothing was resumed");
    } finally { admin?.close(); other?.close(); await w.close(); }
});

test("H7c: a device of another account cannot get a session.resume opened to this runtime; the handler never sees it", { ...LIVE }, async () => {
    let n = 0;
    const w = await hubWorld(async () => ({ ok: true, data: { seen: ++n } }));
    let tablet, foreign;
    try {
        tablet = await w.connect(w.tablet);
        await poll("the tablet seen", () => w.devices.list().length === 1);
        const otherRoot = await generateIdentity();
        const stranger = await device(otherRoot, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "stranger");
        const cmd = { type: "session.resume", session: { runtime: w.id, hash: "aaaa0001" }, target: { kind: "detached" } };
        // Sealed by hand to this runtime's agreement key: the seal itself is valid, the chain is of another account.
        const { sealed } = await sealCommand(stranger, w.to, SCOPE.drive, new TextEncoder().encode(JSON.stringify(cmd)), Date.now());
        let connected = false;
        try {
            foreign = await HubClient.connect({ url: w.common.url, hubName: HUB, accountRoot: otherRoot.publicKey, ...stranger, role: Role.ROLE_CLIENT });
            connected = true;
        } catch { /* the hub refusing a foreign login is also a refusal */ }
        if (connected) {
            foreign.direct(w.to.principal, Kind.KIND_COMMAND, sealed);
            await new Promise((r) => setTimeout(r, 500));
        }
        assert.equal(w.s.commands.length, 0, "a foreign account's sealed command never reaches the handler");
        // Positive control: the same account's device still runs.
        const ok = await w.ask(tablet, SCOPE.drive, cmd);
        assert.deepEqual(ok.result, { ok: true, data: { seen: 1 } });
        assert.equal(w.s.commands.length, 1);
    } finally { foreign?.close(); tablet?.close(); await w.close(); }
});
