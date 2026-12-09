// The runtime's side of a session's stream, against the real hub: who is handed a session's key, when, and that a
// phone can read what was published — including what was published before it arrived.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HUB, LIVE, device, hex, startHub, until } from "./fixtures/hub-harness.mjs";

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { ChannelKey, StreamReader } = await import("../src/hub/seal.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Kind, Role } = await import("../src/hub/wire.ts");
const { SessionPublisher, hubPublish } = await import("../src/hub/runtime/session-publisher.ts");
const { eventsChannel, keysChannel, decodeStreamFrame } = await import("../src/hub/runtime/session-relay.ts");

const msg = (hash, cursor, text) => ({ type: "event", v: 1, session: { runtime: "rt", hash }, epoch: "w1.0", cursor, event: { kind: "agent-say", id: hash, text } });

/** Connect a runtime and a device on one account, sharing the channel key pairing would have handed them. */
async function world(deviceScopes = [SCOPE.view, SCOPE.drive]) {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "laptop");
    const phone = await device(root, Role.ROLE_CLIENT, deviceScopes, "phone");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const rt = await HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME });
    const ph = await HubClient.connect({ ...common, ...phone, role: Role.ROLE_CLIENT });
    const channels = await ChannelKey.generate();
    const pub = new SessionPublisher(hubPublish(rt, Kind.KIND_SESSION_EVENTS), channels, runtime.principal);
    const asDevice = { id: hex(phone.principal), scopes: deviceScopes, recipient: { principal: phone.principal, agreementKey: phone.agreement.publicKey } };
    const close = () => { rt.close(); ph.close(); hub.stop(); };
    return { hub, runtime, phone, rt, ph, channels, pub, asDevice, close };
}

/** The phone's side: subscribe to a session's two channels, open the grant addressed to it, read the frames. */
async function readAs(w, hash, count) {
    const events = await eventsChannel(w.channels, hash);
    const keys = await keysChannel(w.channels, hash);
    w.ph.subscribe(w.runtime.principal, keys);
    w.ph.subscribe(w.runtime.principal, events);
    let reader = null;
    const frames = [];
    const out = [];
    await until(w.ph, `${count} messages of ${hash}`, (e) => {
        if (e.kind !== "published") return false;
        const on = hex(e.stream.channel);
        if (on === hex(keys) && !reader) return w.ph.openGrant(e.sender, e.payload).then((g) => { reader = new StreamReader(g); }) && false;
        if (on === hex(events)) frames.push(e.payload);
        return false;
    }, 1500).catch(() => { /* ran out of events: fall through and read what arrived */ });
    for (const f of frames) if (reader) out.push(decodeStreamFrame((await reader.open(f)).batch));
    // The raw count too, so a test can tell "nothing readable" from "nothing arrived": the first is a refusal, the
    // second is a test that passed because the stream never showed up.
    out.frames = frames.length;
    out.keyed = !!reader;
    return out;
}

test("a device present when a session starts is handed its key, and reads the stream", LIVE, async () => {
    const w = await world();
    try {
        await w.pub.deviceOnline(w.asDevice);
        await w.pub.publish("aaaa0001", msg("aaaa0001", 1, "first"));
        await w.pub.publish("aaaa0001", msg("aaaa0001", 2, "second"));
        const got = await readAs(w, "aaaa0001", 2);
        assert.deepEqual(got.map((m) => m.event.text), ["first", "second"]);
        assert.equal(got[1].cursor, 2, "the contract's own cursor survived the hub, inside the seal");
    } finally { w.close(); }
});

test("a device that arrives mid-session reads what was published BEFORE it arrived", LIVE, async () => {
    // A phone opening a running session has to see its history. The grant covers the stream from its first counter
    // and is published on a RETAINED channel, so both the key and the early frames are still in the ring.
    const w = await world();
    try {
        await w.pub.publish("aaaa0002", msg("aaaa0002", 1, "before you came"));
        await w.pub.deviceOnline(w.asDevice);
        await w.pub.publish("aaaa0002", msg("aaaa0002", 2, "after"));
        const got = await readAs(w, "aaaa0002", 2);
        assert.deepEqual(got.map((m) => m.event.text), ["before you came", "after"]);
    } finally { w.close(); }
});

test("a device without `view` is handed no key, so it cannot watch even by naming the channel", LIVE, async () => {
    const w = await world([SCOPE.drive]);
    try {
        await w.pub.deviceOnline(w.asDevice);
        await w.pub.publish("aaaa0003", msg("aaaa0003", 1, "not for you"));
        // It can subscribe — the channel key came from pairing — and the frames arrive, but there is no grant to open
        // them with.
        const got = await readAs(w, "aaaa0003", 1);
        assert.ok(got.frames >= 1, "the frame DID arrive — otherwise this test would pass for the wrong reason");
        assert.equal(got.keyed, false, "but no grant was published for it");
        assert.equal(got.length, 0, "so nothing is readable");
    } finally { w.close(); }
});

test("each session has its OWN key: one session's grant does not open another's frames", LIVE, async () => {
    // The reason keys are per session. With a shared key, a device holding session A's grant could name B's channel
    // itself and decrypt it — the AEAD binds a frame to its channel against a hub, not against a key holder.
    const w = await world();
    try {
        await w.pub.deviceOnline(w.asDevice);
        await w.pub.publish("aaaa0004", msg("aaaa0004", 1, "a"));
        await w.pub.publish("aaaa0005", msg("aaaa0005", 1, "b"));
        const keysA = await keysChannel(w.channels, "aaaa0004");
        const eventsB = await eventsChannel(w.channels, "aaaa0005");
        w.ph.subscribe(w.runtime.principal, keysA);
        w.ph.subscribe(w.runtime.principal, eventsB);
        let grantA = null, frameB = null;
        await until(w.ph, "A's grant and B's frame", (e) => {
            if (e.kind !== "published") return false;
            if (hex(e.stream.channel) === hex(keysA)) grantA = e;
            if (hex(e.stream.channel) === hex(eventsB)) frameB = e;
            return !!grantA && !!frameB;
        });
        const readerA = new StreamReader(await w.ph.openGrant(grantA.sender, grantA.payload));
        await assert.rejects(() => readerA.open(frameB.payload), "A's key does not read B");
    } finally { w.close(); }
});

// --- the index, through the same grant path ---

const { IndexPublisher, IndexReader, indexChannel, indexKeysChannel } = await import("../src/hub/runtime/session-relay.ts");

test("the index's key reaches a device the same way a session's does, and the list reads back whole", LIVE, async () => {
    // Without the index's key a device could subscribe to a runtime's session list and never be able to read it.
    const w = await world();
    try {
        await w.pub.deviceOnline(w.asDevice);
        const index = new IndexPublisher("rt", (batch) => w.pub.publishIndex(batch));
        const row = (hash) => ({ id: { runtime: "rt", hash }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true });
        await index.snapshot([row("aaaa0001")]);
        await index.update({ type: "upsert", session: row("aaaa0002") });

        const ic = await indexChannel(w.channels, w.runtime.principal);
        const ik = await indexKeysChannel(w.channels, w.runtime.principal);
        w.ph.subscribe(w.runtime.principal, ik);
        w.ph.subscribe(w.runtime.principal, ic);
        let reader = null;
        const frames = [];
        await until(w.ph, "the index key and two frames", (e) => {
            if (e.kind !== "published") return false;
            if (hex(e.stream.channel) === hex(ik) && !reader) return w.ph.openGrant(e.sender, e.payload).then((g) => { reader = new StreamReader(g); }) && false;
            if (hex(e.stream.channel) === hex(ic)) frames.push(e.payload);
            return false;
        }, 1500).catch(() => { /* read what arrived */ });

        assert.ok(reader, "the device was handed the index's key");
        const ix = new IndexReader();
        const applied = [];
        for (const f of frames) applied.push(...ix.read((await reader.open(f)).batch));
        assert.equal(ix.complete, true, "a whole index arrived");
        assert.deepEqual(applied.map((u) => u.type), ["snapshot", "upsert"]);
        assert.deepEqual(applied[0].sessions.map((s) => s.id.hash), ["aaaa0001"]);
    } finally { w.close(); }
});

// --- an event larger than the hub takes: fitted before it is sealed, and the guard behind it ---

const { FrameTooLarge } = await import("../src/hub/client.ts");
const { hubEventBudget, jsonBytes } = await import("../src/session/fit-event.ts");

const KINDS = ["agent", "agent-cap", "agent-config", "agent-note", "agent-person", "agent-result", "agent-say", "agent-say-seen", "agent-site", "agent-site-say", "agent-start-ask", "agent-start-decided", "agent-step", "agent-stream", "agent-task-say", "agent-tasks", "agent-turn", "agent-wait", "chat", "chat-error", "chat-result", "chat-stream", "session-resumed"];
const LIMIT = 64 * 1024;

/** The world's transport with a smaller limit, recording each frame's size and refusing the ones `refuse` picks. */
function sized(w, refuse = () => false) {
    const real = hubPublish(w.rt, Kind.KIND_SESSION_EVENTS);
    const sizes = [];
    return {
        sizes,
        hub: { ...real, maxPayloadBytes: LIMIT, publish: (channel, payload) => {
            sizes.push(payload.length);
            if (payload.length > LIMIT || refuse(channel)) throw new FrameTooLarge(payload.length, LIMIT);
            real.publish(channel, payload);
        } },
    };
}

test("every event kind, padded far past the hub's limit in every field, is sealed within it: the guard is never reached", LIVE, async () => {
    const w = await world();
    try {
        const t = sized(w);
        const drops = [];
        const pub = new SessionPublisher(t.hub, w.channels, w.runtime.principal, Date.now, (h, r) => drops.push([h, r]));
        let cursor = 0;
        for (const kind of KINDS) {
            const pad = "x".repeat(200_000);
            const event = { kind, id: "aaaa0001", ts: 1, save: true, session: { hash: "aaaa0001", turn: 0 }, step: 1, seq: 1, tool: "exec", pending: true, awaitingApproval: true, text: pad, result: pad, arguments: { a: pad }, images: [`data:image/png;base64,${pad}`], request: { messages: [{ content: pad }] } };
            await pub.publish("aaaa0001", { type: "event", v: 1, session: { runtime: "rt", hash: "aaaa0001" }, epoch: "w1.0", cursor: ++cursor, event });
        }
        assert.equal(t.sizes.length, KINDS.length, "one frame per kind");
        assert.ok(t.sizes.every((n) => n <= LIMIT), `largest ${Math.max(...t.sizes)} of ${LIMIT}`);
        assert.deepEqual(drops, [], "every kind fits, the start ask included");
    } finally { w.close(); }
});

test("an event of exactly the per-event budget goes out whole, and its sealed frame is within the limit (the room is enough)", LIVE, async () => {
    const w = await world();
    try {
        const t = sized(w);
        const pub = new SessionPublisher(t.hub, w.channels, w.runtime.principal);
        const event = { kind: "agent-say", id: "aaaa0001", ts: 1, save: true, session: { hash: "aaaa0001", turn: 0 }, text: "" };
        event.text = "é".repeat(Math.floor((hubEventBudget(LIMIT) - jsonBytes(event)) / 2));
        assert.ok(jsonBytes(event) <= hubEventBudget(LIMIT) && jsonBytes(event) > hubEventBudget(LIMIT) - 2);
        await pub.deviceOnline(w.asDevice);
        await pub.publish("aaaa0001", { type: "event", v: 1, session: { runtime: "rt", hash: "aaaa0001" }, epoch: "w1.0", cursor: 1, event });
        assert.ok(t.sizes.at(-1) <= LIMIT, `${t.sizes.at(-1)} of ${LIMIT}`);
        const read = await readAs({ ...w, pub }, "aaaa0001", 1);
        assert.equal(read[0].event.text, event.text, "not slimmed");
        assert.equal(read[0].event.omitted, undefined);
    } finally { w.close(); }
});

test("a frame the hub would refuse anyway is not sent: told once, the counter not spent, and the next one reads with no gap", LIVE, async () => {
    const w = await world();
    try {
        const events = hex(await eventsChannel(w.channels, "aaaa0001"));
        let n = 0;
        const t = sized(w, (channel) => hex(channel) === events && ++n === 2);
        const drops = [];
        const pub = new SessionPublisher(t.hub, w.channels, w.runtime.principal, Date.now, (h, r) => drops.push([h, r]));
        await pub.deviceOnline(w.asDevice);
        for (let c = 1; c <= 3; c++) await pub.publish("aaaa0001", msg("aaaa0001", c, `m${c}`));
        assert.deepEqual(drops, [["aaaa0001", "too-large"]], "one line for the one frame");
        const read = await readAs({ ...w, pub }, "aaaa0001", 2);
        assert.deepEqual(read.map((m) => m.event.text), ["m1", "m3"], "the connection carried on");
        assert.equal(read.frames, 2);
    } finally { w.close(); }
});

test("HubClient.publish refuses a frame over the hub's limit, sending nothing, and the connection carries the next", LIVE, async () => {
    const w = await world();
    try {
        const events = await eventsChannel(w.channels, "aaaa0001");
        assert.throws(() => w.rt.publish(events, Kind.KIND_SESSION_EVENTS, new Uint8Array(w.rt.limits.maxPayloadBytes + 1)), FrameTooLarge);
        await w.pub.deviceOnline(w.asDevice);
        await w.pub.publish("aaaa0001", msg("aaaa0001", 1, "after"));
        const read = await readAs(w, "aaaa0001", 1);
        assert.deepEqual(read.map((m) => m.event.text), ["after"]);
    } finally { w.close(); }
});

// --- an index row larger than the hub takes: its free text cut, never a field removed ---

test("the index fitted to the hub: a 300-session snapshot whose rows carry huge URLs is one frame under the limit, every row kept", async () => {
    const LIM = (1 << 20) - 1024;
    const sent = [];
    const ip = new IndexPublisher("rt", async (b) => { sent.push(b); }, 1000, LIM);
    const row = (i, url) => ({ id: { runtime: "rt", hash: `h${String(i).padStart(7, "0")}` }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, task: "read the headline", page: { url, title: "T" } });
    const rows = Array.from({ length: 300 }, (_, i) => row(i, `data:text/html,${"x".repeat(100_000)}`));
    await ip.snapshot(rows);
    assert.ok(sent[0].length <= hubEventBudget(LIM), `${sent[0].length} bytes`);
    const back = JSON.parse(new TextDecoder().decode(sent[0]));
    assert.equal(back.sessions.length, 300, "every session is listed");
    assert.deepEqual(back.sessions.map((r) => r.id.hash), rows.map((r) => r.id.hash));
    assert.ok(back.sessions.every((r) => r.page.url.endsWith("…") && r.page.url.startsWith("data:text/html,") && r.status === "done"));
    assert.equal(rows[0].page.url.length, 100_015, "the rows held are untouched: wire only");

    await ip.update({ type: "upsert", session: { ...row(1, "https://a.example/"), title: "t".repeat(2_000_000) } });
    assert.ok(sent.at(-1).length <= hubEventBudget(LIM));
    assert.equal(JSON.parse(new TextDecoder().decode(sent.at(-1))).session.page.url, "https://a.example/", "only what is long is cut");

    const small = row(2, "https://b.example/");
    await ip.update({ type: "upsert", session: small });
    assert.deepEqual(JSON.parse(new TextDecoder().decode(sent.at(-1))).session, small, "a row that fits goes as it is");
});

const { cutUrl, fitSummary } = await import("../src/session/fit-event.ts");
const { INDEX_ROW_FLOOR } = await import("../src/hub/runtime/session-relay.ts");

test("a cut URL still names the same site, or none: the origin of a web URL, the media type of a data: URL, else only …", () => {
    const long = `https://shop.example:8443/${"p".repeat(200_000)}?q=1`;
    assert.equal(cutUrl(long), "https://shop.example:8443/…");
    assert.equal(new URL(cutUrl(long)).host, new URL(long).host, "hostOf (page-chip.tsx, ListScreen.tsx) reads the real host");
    assert.equal(cutUrl(`data:image/png;base64,${"A".repeat(200_000)}`), "data:image/png;base64,…");
    assert.equal(cutUrl(`data:text/html,${"<p>".repeat(100_000)}`), "data:text/html,…");
    assert.equal(cutUrl(`not a url ${"x".repeat(1_000)}`), "…", "nothing parseable is kept, so no prefix can look like another site");
    const row = { id: { runtime: "rt", hash: "h1" }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, epoch: "e", cursor: 1, page: { url: long, title: "Shop" } };
    assert.equal(fitSummary(row, 2_000).page.url, "https://shop.example:8443/…", "the row's URL is cut once, to its site, never halved");
});

test("the row floor is above the largest a row's fixed fields can be, so a snapshot's cutting stops at the free text", () => {
    const sid = { runtime: "f".repeat(64), hash: "abcdef12" };
    const worst = {
        id: sid, kind: "agent", status: "waiting", title: "t".repeat(17), renamed: true, task: "k".repeat(17), model: "m".repeat(17),
        createdTs: 9_999_999_999_999, lastTs: 9_999_999_999_999, pendingApprovals: 999_999, page: { url: "https://" + "h".repeat(253) + ":65535/…", title: "p".repeat(17), tabId: 2_147_483_647 },
        currentPage: { url: "https://" + "h".repeat(253) + ":65535/…" }, forkedFrom: sid, saved: true, pinned: true,
        startedBy: { id: "f".repeat(64), kind: "device", name: "n".repeat(17) }, lineage: { parent: sid, seq: 999_999, request: "r".repeat(17) },
        background: { running: 999, waiting: 999, noTab: true, releaseAt: 9_999_999_999_999 }, epoch: "e".repeat(64), cursor: 9_999_999_999,
    };
    assert.ok(jsonBytes(worst) + 1 < INDEX_ROW_FLOOR, `worst fixed row ${jsonBytes(worst)} bytes, floor ${INDEX_ROW_FLOOR}`);
});

test("a snapshot of more sessions than one frame holds goes as a snapshot and then upserts: every row, once, each frame under the limit", async () => {
    const LIM = (1 << 20) - 1024;
    const sent = [];
    const ip = new IndexPublisher("rt", async (b) => { sent.push(b); }, 1_000_000, LIM);
    const rows = Array.from({ length: 3_000 }, (_, i) => ({ id: { runtime: "rt", hash: `h${String(i).padStart(7, "0")}` }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, epoch: "e", cursor: 1, task: "t".repeat(280), page: { url: `https://site${i}.example/${"p".repeat(5_000)}`, title: "T".repeat(300) } }));
    await ip.snapshot(rows);
    assert.ok(sent.length > 1, "more than one frame");
    assert.ok(sent.every((b) => b.length <= hubEventBudget(LIM)), `largest ${Math.max(...sent.map((b) => b.length))}`);
    const ix = new IndexReader();
    const got = new Map();
    for (const b of sent) for (const u of ix.read(b)) {
        if (u.type === "snapshot") { got.clear(); for (const r of u.sessions) got.set(r.id.hash, r); }
        else if (u.type === "upsert") got.set(u.session.id.hash, u.session);
    }
    assert.equal(ix.complete, true);
    assert.deepEqual([...got.keys()].sort(), rows.map((r) => r.id.hash).sort(), "every session listed, none dropped");
    assert.ok([...got.values()].every((r) => new URL(r.page.url).host.startsWith("site")), "each keeps its own site");
});

test("a spilled snapshot cut off after its first frame is never a complete index with rows missing: not complete, then complete with every row after the reconnect's snapshot", async () => {
    const LIM = (1 << 20) - 1024;
    const rows = Array.from({ length: 3_000 }, (_, i) => ({ id: { runtime: "rt", hash: `h${String(i).padStart(7, "0")}` }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, epoch: "e", cursor: 1, task: "t".repeat(280), page: { url: `https://site${i}.example/${"p".repeat(5_000)}`, title: "T".repeat(300) } }));
    const first = [];
    await new IndexPublisher("rt", async (b) => { first.push(b); }, 1_000_000, LIM).snapshot(rows);
    const head = JSON.parse(new TextDecoder().decode(first[0]));
    assert.equal(head.type, "snapshot");
    assert.equal(head.total, 3_000, "a snapshot that spills says how many rows the index holds");
    assert.equal(typeof head.spill, "number");
    assert.ok(first.slice(1).every((b) => JSON.parse(new TextDecoder().decode(b)).spill === head.spill), "and its upserts carry the same spill");
    assert.ok(head.sessions.length < 3_000 && first.length > 1);
    const ix = new IndexReader();
    const applied = [];
    const read = (b) => { for (const u of ix.read(b)) applied.push(u); };
    read(first[0]);                                  // the connection drops here: none of the spilled upserts arrive
    for (const b of first.slice(1, -1)) read(b);     // or all but the last
    assert.equal(ix.complete, false, "not complete while a row of the snapshot is missing");
    assert.deepEqual(applied, [], "and nothing reaches the client, so it never replaces its list with part of the index");
    const again = [];                                // the reconnect: the runtime publishes the snapshot again
    await new IndexPublisher("rt", async (b) => { again.push(b); }, 1_000_000, LIM).snapshot(rows);
    for (const b of again) read(b);
    assert.equal(ix.complete, true);
    assert.equal(applied.length, 1, "one snapshot, holding every row");
    assert.equal(applied[0].type, "snapshot");
    assert.equal(applied[0].total, undefined);
    assert.equal(applied[0].spill, undefined);
    assert.deepEqual(applied[0].sessions.map((r) => r.id.hash).sort(), rows.map((r) => r.id.hash).sort());
    const old = new IndexReader();                   // a snapshot with no total (an older runtime, or one that fit) goes at once
    const fits = { type: "snapshot", runtime: "rt", sessions: rows.slice(0, 2) };
    assert.deepEqual(old.read(new TextEncoder().encode(JSON.stringify(fits))), [fits]);
    assert.equal(old.complete, true);
});

// --- a spilled snapshot held until whole: live updates meanwhile, an older reader, a stall ---

const { SNAPSHOT_EVERY } = await import("../src/hub/runtime/session-relay.ts");
const srow = (h, over = {}) => ({ id: { runtime: "rt", hash: h }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, epoch: "e", cursor: 1, ...over });
const frame = (u) => new TextEncoder().encode(JSON.stringify(u));
/** A 4-row index spilled as the publisher sends it: a snapshot of two, then two upserts with the same spill. */
const SPILL = [
    { type: "snapshot", runtime: "rt", sessions: [srow("a"), srow("b")], total: 4, spill: 7 },
    { type: "upsert", session: srow("c"), spill: 7 },
    { type: "upsert", session: srow("d"), spill: 7 },
];
const readAll = (ix, us) => us.flatMap((u) => ix.read(frame(u)));
const hashes = (u) => u.sessions.map((r) => r.id.hash).sort();

test("a remove of a spill row that has not arrived yet ends the hold anyway: complete with total minus one rows", () => {
    const ix = new IndexReader();
    const out = readAll(ix, [SPILL[0], { type: "remove", id: { runtime: "rt", hash: "d" } }, SPILL[1], SPILL[2]]);
    assert.equal(ix.complete, true);
    assert.equal(out.length, 1);
    assert.deepEqual(hashes(out[0]), ["a", "b", "c"], "the row removed before it arrived is not in the list");
});

test("a session created mid-spill is neither counted toward total nor lost; a spill row sent twice, or updated mid-spill, counts once and keeps the newest", () => {
    const ix = new IndexReader();
    const created = { type: "upsert", session: srow("new") };
    const updated = { type: "upsert", session: srow("c", { status: "running" }) };
    // Counting the new row would reach 4 here, with d missing.
    let out = readAll(ix, [SPILL[0], created, SPILL[1], updated, SPILL[1]]);
    assert.deepEqual(out, [], "a, b, c by spill: three of four, the created and the duplicate not counted");
    assert.equal(ix.complete, false);
    out = readAll(ix, [SPILL[2]]);
    assert.equal(ix.complete, true);
    assert.deepEqual(hashes(out[0]), ["a", "b", "c", "d", "new"], "the created session is in the list");
    assert.equal(out[0].sessions.find((r) => r.id.hash === "c").status, "running", "the live update wins over the spill copy it followed");
});

test("an older reader (app 1.0.0) given a spilled snapshot swaps its list for the first part, then fills in as the upserts land", () => {
    // The phone app's reader as it ships in 1.0.0, mirrored from main 40636a58d (IndexReader.read): a snapshot is
    // complete at once and everything after it is applied.
    let seen = false;
    const oldRead = (b) => { const u = JSON.parse(new TextDecoder().decode(b)); if (u.type === "snapshot") { seen = true; return [u]; } return seen ? [u] : []; };
    const list = new Map();
    const apply = (u) => { if (u.type === "snapshot") { list.clear(); for (const r of u.sessions) list.set(r.id.hash, r); } else if (u.type === "upsert") list.set(u.session.id.hash, u.session); };
    for (const u of oldRead(frame(SPILL[0]))) apply(u);
    assert.deepEqual([...list.keys()].sort(), ["a", "b"], "first only the snapshot's part");
    for (const f of SPILL.slice(1)) for (const u of oldRead(frame(f))) apply(u);
    assert.deepEqual([...list.keys()].sort(), ["a", "b", "c", "d"], "then every row, as the spill's upserts land");
});

test("a spill that stalls is not held forever: past SNAPSHOT_EVERY live updates the hold is dropped, and the next snapshot completes the reader", () => {
    const ix = new IndexReader();
    readAll(ix, [{ type: "snapshot", runtime: "rt", sessions: [srow("old")] }, SPILL[0]]);   // complete before the spill
    const live = Array.from({ length: SNAPSHOT_EVERY }, (_, i) => ({ type: "upsert", session: srow(`l${i}`) }));
    assert.deepEqual(readAll(ix, live), []);
    assert.equal(ix.complete, false, "still holding while the runtime has not yet re-snapshotted");
    assert.deepEqual(readAll(ix, [{ type: "upsert", session: srow("over") }]), [], "one more: the hold is dropped, nothing passed on");
    assert.equal(ix.complete, false);
    assert.equal(ix.complete, false, "the live updates it held are gone, so not complete again until a snapshot");
    assert.deepEqual(readAll(ix, SPILL.slice(1)), [], "a stale spill's upserts after the drop apply to nothing");
    const again = { type: "snapshot", runtime: "rt", sessions: [srow("a")] };
    assert.deepEqual(readAll(ix, [again]), [again]);
    assert.equal(ix.complete, true);
});

// --- who reads a row's URL on the chat page and the phone ---

test("every reader of a row's page.url or currentPage.url on the chat page and the phone draws text or a host, never an href, a key or a tab match", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) && !/\.(gallery|test)\./.test(f) ? [p] : []; });
    const readers = [...walk("src/chat"), ...walk("mobile/src")].filter((f) => /(page|currentPage)\??\.url/.test(readFileSync(f, "utf8"))).sort();
    // Each, and what it does: search-page.tsx matches text; session-summary.tsx draws "Started on" text; page-chip.tsx
    // draws hostOf(url) and focuses the tab by `tabId` (tabFocus), never by URL; ListScreen.tsx draws hostOf(url);
    // fake-host.ts is the test host, copying the field. A NEW reader fails here: read what it does before cutting URLs
    // is still safe for it (fit-event.ts, cutUrl).
    assert.deepEqual(readers, ["mobile/src/screens/ListScreen.tsx", "src/chat/fake-host.ts", "src/chat/page-chip.tsx", "src/chat/search-page.tsx", "src/chat/session-summary.tsx"]);
    for (const f of readers) assert.doesNotMatch(readFileSync(f, "utf8"), /href=\{[^}]*\.url|key=\{[^}]*\.url/, `${f} uses a URL as an href or a key`);
});

// --- the backstop, forced: no hub needed ---

test("when the hub's publish refuses a frame (FrameTooLarge), the publisher records it once, throws nothing, spends no counter, and the next frame follows with no hole", async () => {
    const LIMIT = 64 * 1024;
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const frames = [], drops = [];
    let calls = 0;
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (_c, p) => { if (++calls === 2) throw new FrameTooLarge(LIMIT + 1, LIMIT); frames.push(p); } };
    const pub = new SessionPublisher(hub, await ChannelKey.generate(), rt.principal, Date.now, (h, r) => drops.push([h, r]));
    for (let c = 1; c <= 3; c++) await pub.publish("aaaa0001", msg("aaaa0001", c, `m${c}`));   // never rejects
    assert.deepEqual(drops, [["aaaa0001", "too-large"]], "one record for the one frame");
    assert.equal(frames.length, 2);
    const s = pub["sessions"].get("s:aaaa0001");
    const reader = new StreamReader({ publisher: rt.principal, publisherKey: rt.identity.publicKey, channel: s.events, key: s.key, fromCounter: 1 });
    const opened = [];
    for (const f of frames) opened.push(await reader.open(f));
    assert.deepEqual(opened.map((o) => [o.counter, o.skipped]), [[1, 0], [2, 0]], "the refused frame spent no counter: a reader sees no hole");
    assert.deepEqual(opened.map((o) => decodeStreamFrame(o.batch).event.text), ["m1", "m3"]);
});

test("HubClient.publish itself refuses a payload over the hub's limit, sending nothing, and sends one at the limit", async () => {
    const LIMIT = 4_096;
    const sent = [];
    const client = new HubClient({ send: (b) => sent.push(b), close() {} }, {}, new Uint8Array(32), new Uint8Array(32), { maxPayloadBytes: LIMIT }, null);
    assert.throws(() => client.publish(new Uint8Array(32), Kind.KIND_SESSION_EVENTS, new Uint8Array(LIMIT + 1)), FrameTooLarge);
    assert.equal(sent.length, 0, "nothing reached the socket");
    client.publish(new Uint8Array(32), Kind.KIND_SESSION_EVENTS, new Uint8Array(LIMIT));
    assert.equal(sent.length, 1, "at the limit it goes");
});
