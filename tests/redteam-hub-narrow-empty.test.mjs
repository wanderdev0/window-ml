// redteam-hub-narrow-empty.test.mjs — RED TEAM control on main (no thumbnail code): what a device narrowed to no
// scopes gets for a view-sealed command. `device.scopes` with `view` gone returns `rotate: true` and the runtime closes
// its connection to rotate its stream keys (hub-runtime.ts:397, :344-350), so while it is offline the hub answers the
// command `Error{CODE_UNAVAILABLE}` naming its nonce, never silence; once the runtime reconnects, the allowlist answers
// `forbidden` with "this device is no longer allowed `view` on this account" (hub-runtime.ts:320) before the handler.
// The builder's row (hub-runtime.test.mjs:430) narrows to `[view]` only, so this empty-scope path had no row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { Error_Code } = await import("../src/proto/wmlhub/v1/hub.gen.ts");

/** How long one ask or presence wait may take before failing by name: a row must never hang on client.next(). */
const ASK_TIMEOUT_MS = 5000;
/** Two byte strings (a nonce, a principal, an answer) equal. */
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

/** A stand-in for the worker's session server: one listing answer and a record of every command it saw. */
function side() {
    const commands = [];
    return {
        commands,
        localIds: ["local"],
        list: () => [],
        watch: () => () => {},
        async command(c) {
            commands.push(c);
            if (c.type === "files.list") return { ok: true, data: { entries: [] } };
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
    // A test can hold the runtime offline across the rotation so the CODE_UNAVAILABLE answer is pinned
    // unconditionally, not raced against the 1 s reconnect backoff.
    let holdReconnect = false;
    let releaseReconnect = null;
    const rt = new HubRuntime({
        membership, side: s, devices, signer: runtime.identity,
        connect: async () => {
            if (holdReconnect) await new Promise((resolve) => { releaseReconnect = resolve; });
            return HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME });
        },
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
    const connect = (who) => HubClient.connect({ ...common, ...who, role: Role.ROLE_CLIENT });
    const gateReconnect = () => { holdReconnect = true; };
    const openReconnect = () => {
        holdReconnect = false;
        const release = releaseReconnect;
        releaseReconnect = null;
        release?.();
    };
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    /** Bounded: the next matching result, hub error, or a failure naming the ask and what never arrived. */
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
            if (e.kind === "error" && e.nonce && sameBytes(e.nonce, nonce)) return { hubError: { code: e.code, message: e.message } };
            if (e.kind === "result" && sameBytes(e.opened.answers, nonce)) return { result: JSON.parse(new TextDecoder().decode(e.opened.body)) };
        }
    };
    /** Bounded: read until the hub says `principal` came (`online: true`) or went. */
    const waitPresence = async (client, principal, online) => {
        const deadline = Date.now() + ASK_TIMEOUT_MS;
        for (;;) {
            const left = deadline - Date.now();
            if (left <= 0) assert.fail(`no presence ${online ? "online" : "offline"} for the runtime within ${ASK_TIMEOUT_MS} ms`);
            let timer;
            const e = await Promise.race([
                client.next(),
                new Promise((resolve) => { timer = setTimeout(() => resolve(null), left); }),
            ]);
            clearTimeout(timer);
            if (e === null) assert.fail(`no presence ${online ? "online" : "offline"} for the runtime within ${ASK_TIMEOUT_MS} ms`);
            if (e.kind === "closed") assert.fail(`connection closed while waiting for presence: ${e.reason}`);
            if (e.kind === "presence" && sameBytes(e.principal, principal) && e.online === online) return e;
        }
    };
    const close = async () => { rt.stop(); await running; hub.stop(); };
    return { id: hex(runtime.principal), principal: runtime.principal, devices, s, statuses, connect, ask, waitPresence, gateReconnect, openReconnect, admin, tablet, close };
}

test("RED TEAM (hub narrowing): a device narrowed to no scopes gets a stated hub error while the runtime rotates, then the allowlist refusal after it reconnects, and the handler never sees it", { ...LIVE }, async () => {
    const w = await world();
    let admin, tablet;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        await poll("both phones seen", () => w.devices.list().length === 2);
        const cmd = { type: "files.list", session: { runtime: w.id, hash: "aaaa0001" }, path: "agent" };
        const seen = () => w.s.commands.filter((c) => c.type === "files.list").length;

        // Control: view-sealed files.list works and reaches the handler.
        const mine = await w.ask(tablet, SCOPE.view, cmd);
        assert.equal(mine.result?.ok, true, JSON.stringify(mine));
        assert.equal(seen(), 1, "a view-sealed files.list reaches the handler");
        assert.deepEqual(w.devices.list().find((d) => d.label === "tablet").scopes.sort(), [SCOPE.drive, SCOPE.view]);

        // Narrowed to []: view gone, so the runtime closes its connection to rotate its stream keys. Hold its
        // reconnect gated so the offline answer below cannot race the 1 s backoff.
        w.gateReconnect();
        const narrowed = await w.ask(admin, SCOPE.admin, { type: "device.scopes", runtime: w.id, principal: hex(w.tablet.principal), scopes: [] });
        assert.equal(narrowed.result?.ok, true, JSON.stringify(narrowed));
        assert.deepEqual(narrowed.result.data.scopes, []);
        assert.deepEqual(w.devices.list().find((d) => d.label === "tablet").scopes, []);

        // While the runtime is offline for the rotation, the hub answers with CODE_UNAVAILABLE naming the nonce: an
        // error, not silence, and not a hang.
        await w.waitPresence(tablet, w.principal, false);
        const during = await w.ask(tablet, SCOPE.view, cmd);
        assert.equal(during.hubError?.code, Error_Code.CODE_UNAVAILABLE, JSON.stringify(during));
        assert.match(during.hubError?.message ?? "", /not online/i);
        assert.equal(seen(), 1, "the offline hub error never reached the handler");

        // Once the runtime reconnects, the allowlist refuses the command before the handler, in its own words.
        w.openReconnect();
        await w.waitPresence(tablet, w.principal, true);
        const after = await w.ask(tablet, SCOPE.view, cmd);
        assert.deepEqual([after.result?.ok, after.result?.error?.code], [false, "forbidden"], JSON.stringify(after));
        assert.equal(after.result?.error?.message, "this device is no longer allowed `view` on this account");
        assert.equal(seen(), 1, "and the handler never saw the narrowed device's command");
    } finally { admin?.close(); tablet?.close(); await w.close(); }
});
