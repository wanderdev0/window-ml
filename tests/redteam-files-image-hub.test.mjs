// redteam-files-image-hub.test.mjs — RED TEAM for `files.image` over the hub (docs/spec/REPLY_IMAGES.md, slice 1,
// the brief's row 1): the command is sealed under the scope its type declares, a device the allowlist narrowed or a
// command sealed under another scope is refused before the handler, and a view-sealed one reaches it only to be
// refused unsupported by the handler (extension pages only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { COMMAND_SCOPE, SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

const ASK_TIMEOUT_MS = 5000;
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

/** A stand-in for the worker's session server: a list, a sink it feeds, and a command handler that records. */
function side() {
    const sinks = new Set();
    const commands = [];
    return {
        commands,
        localIds: ["local"],
        list: () => [{ id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true }],
        watch: (sink) => { sinks.add(sink); return () => sinks.delete(sink); },
        emit: (fn) => { for (const s of sinks) fn(s); },
        async command(c) {
            commands.push(c);
            if (c.type === "runtime.info") return { ok: true, data: { kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, localSettings: true } } };
            return { ok: false, error: { code: "unsupported", message: c.type } };
        },
    };
}

/** A runtime, an admin phone and a tablet holding view and drive, all of one account, with the allowlist in front. */
async function world() {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.admin], "root phone");
    const tablet = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "tablet");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    let saved = null;
    const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const statuses = [];
    const s = side();
    const rt = new HubRuntime({
        membership, side: s, devices, signer: runtime.identity,
        connect: () => HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }),
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
    const connect = (who) => HubClient.connect({ ...common, ...who, role: Role.ROLE_CLIENT });
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const ask = async (client, scope, command) => {
        const label = `${command.type} sealed under \`${scope}\`: ${JSON.stringify(command)}`;
        const nonce = await client.command(to, scope, new TextEncoder().encode(JSON.stringify(command)));
        const deadline = Date.now() + ASK_TIMEOUT_MS;
        for (;;) {
            const left = deadline - Date.now();
            if (left <= 0) assert.fail(`no answer to ${label} within ${ASK_TIMEOUT_MS} ms`);
            let timer;
            const e = await Promise.race([
                client.next(),
                new Promise((resolve) => { timer = setTimeout(() => resolve(null), left); }),
            ]);
            clearTimeout(timer);
            if (e === null) assert.fail(`no answer to ${label} within ${ASK_TIMEOUT_MS} ms`);
            if (e.kind === "closed") assert.fail(`connection closed while waiting for ${label}: ${e.reason}`);
            if (e.kind === "error" && e.nonce && sameBytes(e.nonce, nonce)) assert.fail(`hub answered ${label} with error ${e.code}: ${e.message}`);
            if (e.kind === "result" && sameBytes(e.opened.answers, nonce)) return JSON.parse(new TextDecoder().decode(e.opened.body));
        }
    };
    const close = async () => { rt.stop(); await running; hub.stop(); };
    return { id: hex(runtime.principal), devices, s, statuses, connect, ask, admin, tablet, close };
}

// --- the declared scope, and the gate that reads it before the handler ---

test("RED TEAM (image hub): the command's declared scope is view, as files.preview's is", {}, () => {
    assert.equal(COMMAND_SCOPE["files.image"], "view");
    assert.equal(COMMAND_SCOPE["files.preview"], "view", "control: the scope the type is compared with is the preview's");
});

test("RED TEAM (image hub): sealed under drive it is forbidden before the handler, and under view from a device narrowed to nothing", { ...LIVE }, async () => {
    const w = await world();
    let admin, tablet;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        await poll("both phones seen", () => w.devices.list().length === 2);
        const cmd = { type: "files.image", session: { runtime: w.id, hash: "aaaa0001" }, path: "agent/x.png" };
        const seen = () => w.s.commands.filter((c) => c.type === "files.image").length;

        // Control: the scope the type declares reaches the handler, and the runtime knows the type (not "unknown").
        const mine = await w.ask(tablet, SCOPE.view, cmd);
        assert.equal(seen(), 1, "a view-sealed files.image reaches the handler");
        assert.notEqual(mine.error?.message, "this runtime does not know that command", "the runtime knows the type");

        // An image read needs view only: a command sealed under drive is refused before the handler.
        const before = seen();
        const drive = await w.ask(tablet, SCOPE.drive, cmd);
        assert.deepEqual([drive.ok, drive.error?.code], [false, "forbidden"]);
        assert.equal(drive.error?.message, "files.image needs `view`");
        assert.equal(seen(), before, "the handler never saw the drive-sealed command");

        // Narrowed to nothing under view: the runtime rotates its keys and comes back, then the allowlist refuses.
        const narrowed = await w.ask(admin, SCOPE.admin, { type: "device.scopes", runtime: w.id, principal: hex(w.tablet.principal), scopes: [] });
        assert.equal(narrowed.ok, true, JSON.stringify(narrowed));
        await poll("the runtime to rotate its keys and come back online", () => {
            const off = w.statuses.findIndex((st) => st.state === "offline");
            return off >= 0 && w.statuses.slice(off).some((st) => st.state === "online");
        }, 8000);
        const after = await w.ask(tablet, SCOPE.view, cmd);
        assert.deepEqual([after.ok, after.error?.code], [false, "forbidden"]);
        assert.equal(after.error?.message, "this device is no longer allowed `view` on this account");
        assert.equal(seen(), before, "and the handler never saw the narrowed device's command");
    } finally { admin?.close(); tablet?.close(); await w.close(); }
});
