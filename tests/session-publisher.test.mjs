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

const KINDS = ["agent", "agent-cap", "agent-config", "agent-note", "agent-notice-say", "agent-person", "agent-result", "agent-say", "agent-say-seen", "agent-site", "agent-site-say", "agent-spend", "agent-start-ask", "agent-start-decided", "agent-step", "agent-stream", "agent-task-say", "agent-tasks", "agent-turn", "agent-wait", "chat", "chat-error", "chat-result", "chat-stream", "session-resumed"];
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

test("an index snapshot over the hub's limit is dropped and logged once, nothing thrown, no counter spent: the next index frame follows with no hole", async () => {
    const LIMIT = 64 * 1024;
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const frames = [], drops = [];
    // HubClient.publish's own rule: over the limit is refused.
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (_c, p) => { if (p.length > LIMIT) throw new FrameTooLarge(p.length, LIMIT); frames.push(p); } };
    const pub = new SessionPublisher(hub, await ChannelKey.generate(), rt.principal, Date.now, (h, r) => drops.push([h, r]));
    const ip = new IndexPublisher("rt", (b) => pub.publishIndex(b));
    const row = (i, title) => ({ id: { runtime: "rt", hash: `h${i}` }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, epoch: "e", cursor: 1, title });
    await ip.snapshot([row(1, "t".repeat(LIMIT)), row(2, "small")]);   // never rejects
    assert.deepEqual(drops, [["index", "too-large"]], "one record for the one frame");
    assert.equal(frames.length, 0);
    await ip.update({ type: "upsert", session: row(3, "next") });
    assert.equal(frames.length, 1, "the connection carried the next frame");
    const s = pub["sessions"].get("index");
    const reader = new StreamReader({ publisher: rt.principal, publisherKey: rt.identity.publicKey, channel: s.events, key: s.key, fromCounter: 1 });
    const o = await reader.open(frames[0]);
    assert.deepEqual([o.counter, o.skipped], [1, 0], "the dropped snapshot spent no counter");
    assert.equal(JSON.parse(new TextDecoder().decode(o.batch)).session.title, "next");
});

// --- an index row larger than the hub takes: its free text cut, never a row or a field removed ---

const { cutUrl, fitSummary } = await import("../src/session/fit-event.ts");
const IDX_LIMIT = (1 << 20) - 1024;
/** An index row as the store holds one. */
const irow = (i, over = {}) => ({ id: { runtime: "rt", hash: `h${String(i).padStart(7, "0")}` }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, epoch: "e", cursor: 1, ...over });
/** A runtime's publisher over a hub that enforces `limit` as HubClient.publish does, sealing for real; no hub needed. */
async function indexWorld(limit = IDX_LIMIT) {
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const frames = [], drops = [];
    const hub = { maxPayloadBytes: limit, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (_c, p) => { if (p.length > limit) throw new FrameTooLarge(p.length, limit); frames.push(p); } };
    const pub = new SessionPublisher(hub, await ChannelKey.generate(), rt.principal, Date.now, (h, r) => drops.push([h, r]));
    const ip = new IndexPublisher("rt", (b) => pub.publishIndex(b), 1_000_000, limit);
    const open = async () => {
        const s = pub["sessions"].get("index");
        const reader = new StreamReader({ publisher: rt.principal, publisherKey: rt.identity.publicKey, channel: s.events, key: s.key, fromCounter: 1 });
        const out = [];
        for (const f of frames) out.push(JSON.parse(new TextDecoder().decode((await reader.open(f)).batch)));
        return out;
    };
    return { frames, drops, ip, open };
}

test("a cut URL names the same site or none, and says it was cut: an origin, a data: media type, an opaque scheme; a host longer than any real one, or nothing parseable, only …", () => {
    const long = `https://shop.example:8443/${"p".repeat(200_000)}?q=1`;
    assert.equal(cutUrl(long), "https://shop.example:8443/…");
    assert.equal(new URL(cutUrl(long)).host, new URL(long).host, "hostOf (page-chip.tsx, ListScreen.tsx) reads the real host");
    assert.equal(cutUrl(`data:image/png;base64,${"A".repeat(200_000)}`), "data:image/png;base64,…");
    assert.equal(cutUrl(`data:text/html,${"<p>".repeat(100_000)}`), "data:text/html,…");
    assert.equal(cutUrl(`foo://thing/${"x".repeat(1_000)}`), "foo:…", "an opaque origin keeps its scheme, never \"null/…\"");
    assert.equal(cutUrl(`chrome-extension://abcdefghijklmnop/page.html?${"x".repeat(1_000)}`), "chrome-extension:…");
    const host253 = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    assert.equal(host253.length, 253);
    assert.equal(cutUrl(`https://${host253}/${"p".repeat(1_000)}`), `https://${host253}/…`, "a real host's longest is kept");
    assert.equal(cutUrl(`https://${"a".repeat(300)}.example/${"p".repeat(1_000)}`), "…", "a host longer than any real one names no site");
    assert.equal(cutUrl(`not a url ${"x".repeat(1_000)}`), "…", "nothing parseable is kept, so no prefix can look like another site");
});

test("a cut URL of a blob: or other URL whose origin is not its own scheme keeps only that scheme, never the inner site as if the row were on it", () => {
    assert.equal(cutUrl(`blob:https://good.example/${"0".repeat(1_000)}`), "blob:…");
    assert.equal(cutUrl(`blob:https://good.example:8443/uuid?${"x".repeat(1_000)}`), "blob:…");
});

test("a host one character past the longest real one (254) names no site", () => {
    const host254 = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(62)}`;
    assert.equal(new URL(`https://${host254}/`).hostname.length, 254, "the URL parser accepts it, so cutUrl is what refuses it");
    assert.equal(cutUrl(`https://${host254}/${"p".repeat(1_000)}`), "…");
});

test("a title of astral characters (emoji) cut to any share is never left with half a character: no lone surrogate", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const title of ["\u{1F600}".repeat(1_000), "a\u{1F600}".repeat(700)]) {
        for (let share = 200; share <= 3_000; share += 7) {
            const out = fitSummary(irow(1, { title, task: title }), share);
            for (const f of ["title", "task"]) assert.ok(!lone.test(out[f]), `${f} at ${share}: ${JSON.stringify(out[f].slice(-3))}`);
        }
    }
});

test("a row is fitted by cutting its free text, longest first, each cut ending in …, never a field removed; the row held is untouched", () => {
    const row = irow(1, { title: "t".repeat(5_000), task: "k".repeat(3_000), model: "m", page: { url: `https://a.example/${"p".repeat(4_000)}`, title: "Mail", tabId: 7 } });
    const held = structuredClone(row);
    const out = fitSummary(row, 2_000);
    assert.ok(jsonBytes(out) <= 2_000, `${jsonBytes(out)}`);
    assert.deepEqual(Object.keys(out).sort(), Object.keys(row).sort(), "every field is still there");
    assert.deepEqual(Object.keys(out.page).sort(), Object.keys(row.page).sort());
    assert.equal(out.page.url, "https://a.example/…");
    assert.ok(out.title.endsWith("…") && out.title.length < row.title.length);
    assert.ok(out.task.endsWith("…") || out.task === row.task);
    assert.equal(out.page.tabId, 7);
    assert.deepEqual(row, held, "wire only");
    const small = irow(2, { title: "fits" });
    assert.equal(fitSummary(small, 2_000), small, "a row that fits is the same object");
});

test("at the index's own maximum, 300 unsaved and 500 saved sessions (pins among them), each with a 100 KB URL and a 2 MB title, the snapshot is ONE sealed frame under the hub's limit, every row listed", async () => {
    const w = await indexWorld();
    const P = "p".repeat(100_000), T = "T".repeat(2_000_000);
    const rows = Array.from({ length: 800 }, (_, i) => irow(i, { saved: i >= 300, pinned: i % 8 === 0 || undefined, title: T, page: { url: `https://site${i}.example/${P}`, title: T } }));
    await w.ip.snapshot(rows);
    assert.deepEqual(w.drops, [], "nothing dropped");
    assert.equal(w.frames.length, 1);
    assert.ok(w.frames[0].length <= IDX_LIMIT, `${w.frames[0].length} of ${IDX_LIMIT}`);
    const [snap] = await w.open();
    assert.equal(snap.type, "snapshot");
    assert.deepEqual(snap.sessions.map((r) => r.id.hash), rows.map((r) => r.id.hash), "every session, in order");
    assert.ok(snap.sessions.every((r, i) => r.page.url === `https://site${i}.example/…` && r.title.endsWith("…")), "each keeps its own site, its title cut");
    assert.equal(rows[0].page.url.length, `https://site0.example/`.length + P.length, "the rows held are untouched");
});

test("an upsert is fitted to the whole frame and always fits: a 2 MB title and a 1 MB data: URL go cut, a row that fits goes as it is", async () => {
    const w = await indexWorld();
    await w.ip.update({ type: "upsert", session: irow(1, { title: "t".repeat(2_000_000), page: { url: `data:image/png;base64,${"A".repeat(1_000_000)}`, title: "x" } }) });
    const small = irow(2, { title: "small", page: { url: "https://b.example/", title: "B" } });
    await w.ip.update({ type: "upsert", session: small });
    assert.deepEqual(w.drops, []);
    const [big, fits] = await w.open();
    assert.equal(big.session.page.url, "data:image/png;base64,…");
    assert.ok(big.session.title.endsWith("…"));
    assert.deepEqual(fits.session, small);
});

test("a snapshot frame keeps room beside its rows: rows each exactly the size of an equal share of the whole budget are cut, and the frame is within the per-event budget", async () => {
    // A row exactly floor(budget / N) bytes would fit a share computed with no room; N such rows plus the snapshot's
    // own brackets and commas are over the budget. The frame's room (INDEX_FRAME_ROOM) is what keeps it within.
    const w = await indexWorld();
    const N = 800, budget = hubEventBudget(IDX_LIMIT), full = Math.floor(budget / N);
    const rows = Array.from({ length: N }, (_, i) => { const r = irow(i, { title: "" }); r.title = "t".repeat(full - jsonBytes(r)); return r; });
    assert.ok(rows.every((r) => jsonBytes(r) === full));
    await w.ip.snapshot(rows);
    assert.deepEqual(w.drops, []);
    const [snap] = await w.open();
    assert.ok(jsonBytes(snap) <= budget, `${jsonBytes(snap)} of ${budget}`);
    assert.equal(snap.sessions.length, N);
    assert.ok(snap.sessions.every((r) => jsonBytes(r) < full && jsonBytes(r) > full / 2 && r.title.endsWith("…")), "each row cut, and cut only as far as its share");
});

test("the limit: a snapshot whose rows' fixed fields are near their largest does not fit after every cut, and is dropped and logged once, nothing thrown", async () => {
    // 1,283 B a row at 800 rows against 1,546 B of fixed fields at their worst (two 253-character hosts, 64-character
    // ids, every count at its largest): the share cannot hold them, so the backstop refuses the frame (docs/spec/SESSION_CONTRACT.md, Open).
    const w = await indexWorld();
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    const sid = (i) => ({ runtime: "f".repeat(64), hash: `h${String(i).padStart(7, "0")}` });
    const worst = (i) => ({
        id: sid(i), kind: "agent", status: "waiting", title: "t".repeat(17), renamed: true, task: "k".repeat(17), model: "m".repeat(17),
        createdTs: 9_999_999_999_999, lastTs: 9_999_999_999_999, pendingApprovals: 999_999, page: { url: `https://${host}:65535/…`, title: "p".repeat(17), tabId: 2_147_483_647 },
        currentPage: { url: `https://${host}:65535/…` }, forkedFrom: sid(i), saved: true, pinned: true,
        startedBy: { id: "f".repeat(64), kind: "device", name: "n".repeat(17) }, lineage: { parent: sid(i), seq: 999_999, request: "r".repeat(17) },
        background: { running: 999, waiting: 999, noTab: true, releaseAt: 9_999_999_999_999 }, epoch: "e".repeat(64), cursor: 9_999_999_999,
    });
    assert.ok(jsonBytes(worst(0)) > 1_400, `${jsonBytes(worst(0))}`);
    await w.ip.snapshot(Array.from({ length: 800 }, (_, i) => worst(i)));
    assert.deepEqual(w.drops, [["index", "too-large"]]);
    assert.equal(w.frames.length, 0);
});

test("the real guard on an index frame: an unfitted snapshot over the limit reaches HubClient.publish, which refuses it before the socket; one record, nothing thrown", async () => {
    const LIMIT = 4_096;
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const sent = [];
    const client = new HubClient({ send: (b) => sent.push(b), close() {} }, { identity: rt.identity, chain: rt.chain }, rt.principal, new Uint8Array(32), { maxPayloadBytes: LIMIT }, null);
    const drops = [];
    const pub = new SessionPublisher({ ...hubPublish(client, Kind.KIND_SESSION_EVENTS), maxPayloadBytes: LIMIT }, await ChannelKey.generate(), rt.principal, Date.now, (h, r) => drops.push([h, r]));
    const ip = new IndexPublisher("rt", (b) => pub.publishIndex(b));   // no limit given: nothing fitted
    const before = sent.length;
    await ip.snapshot([irow(1, { title: "t".repeat(10_000) })]);
    assert.deepEqual(drops, [["index", "too-large"]]);
    assert.equal(sent.length, before, "the frame never reached the socket");
});

// --- who reads a row's URL on the chat page and the phone ---

test("every reader of a row's page.url or currentPage.url on the chat page and the phone draws text or a host, never an href, a key or a tab match", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || p === join("mobile", "src", "generated") ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) && !/\.(gallery|test)\./.test(f) ? [p] : []; });
    const readers = [...walk("src/chat"), ...walk("mobile/src")].filter((f) => /(page|currentPage)[?!]?\.url/.test(readFileSync(f, "utf8"))).sort();
    // Each, and what it does: search-page.tsx matches text; session-summary.tsx draws the Tab line as text (hostOf(url)
    // or the whole URL); page-chip.tsx draws hostOf(url) and focuses the tab by `tabId` (tabFocus), never by URL;
    // page-pick-state.ts names the tab by hostOf(url) as the composer chip's label, which both chips draw as text, and
    // page-pick.ts holds that hostOf; a non-null read (`page!.url`) counts as a read;
    // fake-host.ts is the test host, copying the field. The phone's list (ListScreen.tsx) no longer reads it. A NEW reader fails here: read what it does before cutting URLs
    // is still safe for it (fit-event.ts, cutUrl).
    assert.deepEqual(readers, ["src/chat/fake-host.ts", "src/chat/page-chip.tsx", "src/chat/page-pick-state.ts", "src/chat/page-pick.ts", "src/chat/search-page.tsx", "src/chat/session-summary.tsx"]);
    for (const f of readers) assert.doesNotMatch(readFileSync(f, "utf8"), /href=\{[^}]*\.url|key=\{[^}]*\.url/, `${f} uses a URL as an href or a key`);
});

// --- what a paired device receives of a task result's picture, beside a step's ---

test("a task result's picture reaches a paired device as a step's image does: the same bytes when the event fits, neither when it does not", async () => {
    const LIMIT = 64 * 1024;
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const frames = [];
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (_c, p) => { frames.push(p); } };
    const pub = new SessionPublisher(hub, await ChannelKey.generate(), rt.principal, Date.now);
    const picture = (n) => `data:image/png;base64,${"A".repeat(n)}`;
    let cursor = 0;
    for (const n of [1_000, 80_000]) {
        for (const event of [{ kind: "agent-step", step: 1, seq: 1, tool: "python_exec", renderOut: { type: "python-out", image: picture(n) } }, { kind: "agent-task-say", task: "t1", text: "Returned an image.", image: picture(n) }]) {
            await pub.publish("aaaa0001", { type: "event", v: 1, session: { runtime: "rt", hash: "aaaa0001" }, epoch: "w1.0", cursor: ++cursor, event: { id: "aaaa0001", ts: 1, save: true, session: { hash: "aaaa0001", turn: 0 }, ...event } });
        }
    }
    const s = pub["sessions"].get("s:aaaa0001");
    const reader = new StreamReader({ publisher: rt.principal, publisherKey: rt.identity.publicKey, channel: s.events, key: s.key, fromCounter: 1 });
    const sent = [];
    for (const f of frames) sent.push(decodeStreamFrame((await reader.open(f)).batch).event);
    assert.deepEqual(sent.map((e) => [e.kind, e.kind === "agent-step" ? e.renderOut?.image : e.image, e.omitted]), [
        ["agent-step", picture(1_000), undefined], ["agent-task-say", picture(1_000), undefined],
        ["agent-step", undefined, ["images"]], ["agent-task-say", undefined, ["images"]],
    ]);
});
