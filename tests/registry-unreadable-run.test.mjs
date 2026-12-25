// registry-unreadable-run.test.mjs — a run going on while the stored secrets list turns into a form the code does not
// know: what the model reads, what a page reads, and who may repair the list (docs/spec/SECRET_HANDLES.md, "The scrub as
// built"). The store's own reads and changes are tests/registry-unreadable.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { flush, hudOn, plain, sender, until, world, EXT_SENDER } from "./offer-tools-harness.mjs";

const T = { timeout: 60000 };
const KEY = "ml_secret_registry";
const VALUE = "Zq9SecretValue7731";
const GOOD = [{ name: "ACME_TOKEN", value: VALUE }];
const BAD = [...GOOD, { name: "OTHER", value: "other-secret-value", v: 2 }];
const PLAIN = "Error: the tool failed (its message could not be checked).";
const REPAIR = "The registered secrets could not be read. The person can repair them in Settings, Secrets.";
/** A call whose refusal quotes the value, whichever kind of run makes it. */
const CALL = { name: `no_such_tool_${VALUE}`, args: {} };
/** What the model read back for its tool calls, in the last request it was sent. */
const toolTexts = (w) => plain(w.state.bodies.at(-1)).messages.filter((m) => m.role === "tool").map((m) => String(m.content));

/** Where in a value the registered value stands, as paths. */
const placesOf = (v, path = "") => typeof v === "string" ? (v.includes(VALUE) ? [path] : [])
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => placesOf(x, `${path}.${k}`)) : [];

/** Holds a run at its first model call, lets `during` act on the worker, then lets it end. */
async function heldRun(kind, during, calls = [CALL]) {
    const w = world({ local: { [KEY]: GOOD }, script: [...calls] });
    w.join(7);
    if (kind === "worker") {
        const hash = await w.startHeld();
        during(w);
        await w.settle(hash);
        return { w, read: toolTexts(w), answer: null };
    }
    const n = w.chatCount();
    w.state.holdOn = true;
    const run = await w.pageRun();
    assert.ok(await until(() => w.chatCount() > n), "the page's run reached the model");
    during(w);
    w.releaseAll();
    const answer = await run.settled();
    return { w, read: toolTexts(w), answer };
}

// --- what a run reads once the list cannot be read ---

test("a worker-built run is told who can repair the list; a page-built run reads today's sentence and no more", T, async () => {
    for (const kind of ["worker", "page"]) {
        const good = await heldRun(kind, () => {});
        assert.equal(good.read.length, 1, `${kind}: control: one tool result`);
        assert.ok(good.read[0].includes("[REDACTED:ACME_TOKEN]") && !good.read[0].includes(VALUE), `${kind}: control: a good list scrubs: ${good.read[0]}`);
        const bad = await heldRun(kind, (w) => w.bg.setLocal({ [KEY]: BAD }));
        assert.equal(bad.read.length, 1, kind);
        if (kind === "worker") assert.ok(bad.read[0].startsWith(`${PLAIN} ${REPAIR}`), bad.read[0]);
        else {
            assert.ok(bad.read[0].startsWith(PLAIN), bad.read[0]);
            const page = JSON.stringify([bad.read, bad.answer, bad.w.bg.tabMessages]);
            for (const word of ["Settings, Secrets", "registered secrets", "OTHER", "ACME_TOKEN"]) assert.ok(!page.includes(word), `the page's run carries "${word}"`);
        }
        assert.ok(!JSON.stringify(bad.read).includes(VALUE), kind);
        // The name the model itself gave its call is the one place the value stands, with a readable list as without.
        const held = placesOf(plain(bad.answer));
        assert.deepEqual(held, placesOf(plain(good.answer)), `${kind}: the page's answer holds it nowhere new`);
        assert.ok(held.every((at) => /\.(tool|tool_calls\.\d+\.name)$/.test(at)), held.join());
        assert.deepEqual(plain(bad.w.bg.localStore[KEY]), BAD, `${kind}: the store is untouched`);
    }
});

test("a tool's own refusal never reaches the model while the list cannot be read, and does on a readable one", T, async () => {
    // Why the inner refusals carry no repair line: the run's last scrub replaces every result whole.
    const calls = [{ name: "dereference", args: { token: "@tool:abcdef1" } }];
    const good = await heldRun("worker", () => {}, calls);
    assert.equal(good.read.length, 1);
    assert.match(good.read[0], /abcdef1/, "control: the refusal quotes the pointer it refused");
    const bad = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }), calls);
    assert.equal(bad.read.length, 1);
    assert.ok(bad.read[0].startsWith(`${PLAIN} ${REPAIR}`), bad.read[0]);
    assert.ok(!bad.read[0].includes("abcdef1") && !/withheld|no such|dereference/i.test(bad.read[0]), `the refusal's own text reached the model: ${bad.read[0]}`);
});

// --- when the repair sentence is left out ---

test("a result withheld for a reason other than the list's form carries no repair sentence", T, async () => {
    let failed = 0;
    // The settings read the result's last scrub makes fails; every other read of them answers.
    const bad = await heldRun("worker", (w) => {
        const sync = w.bg.context.chrome.storage.sync;
        const get = sync.get;
        sync.get = async (d) => {
            const at = new Error().stack;
            if (/\bconfigSecrets\b/.test(at) && /\bforModel\b/.test(at)) { failed++; throw new Error("the settings cannot be read"); }
            return get(d);
        };
    });
    assert.ok(failed >= 1, "control: the scrub's read failed");
    assert.equal(bad.read.length, 1);
    assert.ok(bad.read[0].startsWith(PLAIN), `control: the result was withheld: ${bad.read[0]}`);
    assert.ok(!bad.read[0].includes(REPAIR), bad.read[0]);
    const unknown = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }));
    assert.ok(unknown.read[0].startsWith(`${PLAIN} ${REPAIR}`), `control: the same run over an unknown form is told: ${unknown.read[0]}`);
});

test("a page-built run handed to the worker reads no repair sentence", T, async () => {
    const bad = await heldRun("page", (w) => w.bg.setLocal({ [KEY]: BAD, ml_site_always: [], ml_site_agents: {} }));
    assert.ok((await bad.w.log()).some((r) => r.kind === "handed-to-worker"), "control: the run was handed over");
    assert.equal(bad.read.length, 1);
    assert.ok(bad.read[0].startsWith(PLAIN), `control: the result was withheld: ${bad.read[0]}`);
    assert.ok(!bad.read[0].includes(REPAIR), bad.read[0]);
    const built = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }));
    assert.ok(built.read[0].startsWith(`${PLAIN} ${REPAIR}`), `control: a worker-built run is told: ${built.read[0]}`);
});

// --- who may read or repair the list ---

test("no page, content script or HUD frame reads or changes the list; an extension page does", T, async () => {
    const w = world({ local: { [KEY]: BAD } });
    w.join(7);
    const ops = [{}, { op: "list" }, { op: "add", name: "OTHER", value: "typed-again-1" }, { op: "remove", name: "OTHER" }, { op: "drop-unreadable" }];
    for (const payload of ops) {
        const r = plain(await w.bg.send({ type: "SECRET_REGISTRY", payload }, sender()));
        assert.deepEqual(r, { error: "refused" }, JSON.stringify(payload));
    }
    await flush(5);
    assert.deepEqual(plain(w.bg.localStore[KEY]), BAD);
    const seen = plain(await w.bg.send({ type: "SECRET_REGISTRY", payload: {} }, EXT_SENDER));
    assert.deepEqual(seen, { data: { names: ["ACME_TOKEN"], count: 2, plain: true, unreadable: { names: ["OTHER"], unnamed: 0, whole: false } } }, "control: the same message from an extension page");
});

test("a storage call that fails answers an extension page with a fixed sentence, never the browser's message", T, async () => {
    const typed = "typed-secret-value-1";
    const w = world({ local: { [KEY]: GOOD } });
    w.join(7);
    const op = async (payload) => plain(await w.bg.send({ type: "SECRET_REGISTRY", payload }, EXT_SENDER));
    assert.deepEqual((await op({ op: "list" })).data.names, ["ACME_TOKEN"], "control: the list is read");
    assert.ok(await until(() => !Array.isArray(w.bg.localStore[KEY])), "control: the worker's own first write is done");
    const local = w.bg.context.chrome.storage.local;
    const { get, set } = local;
    let failed = 0;
    const fails = () => { failed++; throw new Error(`cannot store ${typed} beside ${VALUE}`); };
    local.set = async (o) => (KEY in o ? fails() : set(o));
    for (const payload of [{ op: "add", name: "NEW", value: typed }, { op: "remove", name: "ACME_TOKEN" }, { op: "drop-unreadable" }])
        assert.deepEqual(await op(payload), { error: "The browser could not save the change. Try again." }, payload.op);
    assert.equal(failed, 3, "control: each change reached the write");
    local.set = set;
    local.get = async (k) => (JSON.stringify(k ?? null).includes(KEY) ? fails() : get(k));
    for (const payload of [{}, { op: "list" }]) assert.deepEqual(await op(payload), { error: "The stored secrets could not be read. Reload the extension." });
    assert.deepEqual(await op({ op: "add", name: "NEW", value: typed }), { error: "The browser could not save the change. Try again." });
    local.get = get;
    assert.deepEqual((await op({ op: "add", name: "NEW", value: typed })).data.names, ["ACME_TOKEN", "NEW"], "control: the next change is saved");
});

test("the list's changes have one way in: the router's extension-only message, which no session command, hub or relay module names", () => {
    const src = new URL("../src/", import.meta.url).pathname;
    const files = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".gen.ts"));
    const naming = (re) => files.filter((f) => re.test(readFileSync(join(src, f), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""))).sort();
    assert.deepEqual(naming(/\bsecretRegistryOp\b/), ["background.ts", "sw/sw-secret-registry.ts"]);
    assert.deepEqual(naming(/["']SECRET_REGISTRY["']/), ["background.ts", "sidebar/settings/secrets-section.tsx"]);
});
