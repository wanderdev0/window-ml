// privacy-mode-gates.test.mjs — privacy mode's remaining choke points (docs/spec/PRIVACY_MODE.md): the isolated world (gate 4), putting scripts in
// (5), a covered tab's URL and env (6), run placement (7) and the person's session (8), each under a mocked chrome that spies on what it must not reach.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";

// --- a scripted chrome: storage, tab events and spies on every call a refused gate must never make ---
let L = {}, S = {}, openTabs = [], calls = {};
const listeners = { changed: [], history: [], fragment: [], debugger: [] };
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (name) => ({
    get: async (k) => pick(name === "local" ? L : S, k),
    set: async (o) => { Object.assign(name === "local" ? L : S, structuredClone(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete (name === "local" ? L : S)[x]; },
});
const ev = () => ({ addListener() {} });
const spy = (name, impl = async () => undefined) => async (...a) => { calls[name].push(a); return impl(...a); };
globalThis.chrome = {
    storage: { local: area("local"), session: area("session"), sync: { ...area("sync"), get: async (k) => { calls.syncGet?.push(k); return area("sync").get(k); } }, onChanged: { addListener: (f) => listeners.changed.push(f) } },
    runtime: {
        getManifest: () => ({ version: "0", content_scripts: [{ js: ["content.js"] }] }), onMessage: ev(), id: "x", getURL: (p) => `chrome-extension://x/${p}`,
    },
    permissions: { contains: async () => true },
    debugger: { attach: spy("attach"), detach: spy("detach"), sendCommand: spy("sendCommand"), onDetach: ev(), onEvent: { addListener: (f) => listeners.debugger.push(f), removeListener: (f) => { listeners.debugger = listeners.debugger.filter((x) => x !== f); } } },
    scripting: { executeScript: spy("executeScript", async () => []) },
    userScripts: { configureWorld: spy("configureWorld"), execute: spy("usExecute", async () => [{ result: undefined }]) },
    webNavigation: { onCommitted: { addListener() {}, removeListener() {} }, onReferenceFragmentUpdated: { addListener: (f) => listeners.fragment.push(f), removeListener: (f) => { listeners.fragment = listeners.fragment.filter((x) => x !== f); } }, onHistoryStateUpdated: { addListener: (f) => listeners.history.push(f), removeListener: (f) => { listeners.history = listeners.history.filter((x) => x !== f); } }, getFrame: spy("getFrame", async () => ({ documentId: "doc-1", url: "https://bank.example/" })) },
    tabs: {
        query: async () => openTabs.map((t) => ({ ...t })),
        get: spy("tabsGet", async (id) => { const t = openTabs.find((x) => x.id === id); if (!t) throw new Error("No tab with id"); return { status: "complete", ...t }; }),
        sendMessage: spy("send"), captureVisibleTab: spy("captureVisibleTab", async () => "data:image/png;base64,AA"), create: spy("create", async () => ({ id: 99 })),
        onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev(), onActivated: { addListener() {}, removeListener() {} },
    },
};
const realFetch = globalThis.fetch;

const P = await import("../src/sw/sw-privacy.ts");
const { bindRunRows, shownUrl, warmRunCover } = await import("../src/sw/run-covered.ts");
const { runIsolatedExec, onIsolatedMessage } = await import("../src/sw/sw-isolated-exec.ts");
const { bgRuns, tabPageUrl } = await import("../src/sw/sw-runs.ts");
const { injectRunTools, injectPageScripts, injectForRun } = await import("../src/sw/sw-presence.ts");
const { restoreContentScripts } = await import("../src/sw/sw-page-restore.ts");
const { currentEnv } = await import("../src/sw/sw-current-env.ts");
const { fetchUrlFor } = await import("../src/sw/sw-fetch-url.ts");
const { fetchSheetCsv } = await import("../src/sw/sw-fetch.ts");
const { navigateFromNoTab } = await import("../src/sw/no-tab-nav.ts");
const { moveRun } = await import("../src/sw/move-run.ts");
const { bringHere } = await import("../src/sw/bring-here.ts");
const { startUserRun } = await import("../src/sw/sw-run-start.ts");

const KEY = P.PRIVACY_KEY;
/** Wait for the worker's queued writes (a new cover's hash, an async digest), then let the listeners run. */
const flush = async () => { await P.privacyState(); for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); await P.privacyState(); };
const setSwitch = async (v) => {
    L[KEY] = structuredClone(v);
    for (const f of listeners.changed) f({ [KEY]: { newValue: v } }, "local");
    await flush();
};
const on = (tabs) => ({ all: false, tabs, urls: {}, pending: [] });
const off = on([]);
const ALL = { all: true, tabs: [], urls: {}, pending: [] };
const BANK = "https://bank.example/account?id=123";
const THIS_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
const ALL_TABS = "Privacy mode is on for all tabs: no run can use a tab until it is turned off.";
const sheet = "https://docs.google.com/spreadsheets/d/abc/export?format=csv";
const refusal = (e) => e?.message;

beforeEach(async () => {
    // A write the last test queued (a cover's hash) must land before the reset, or it re-fills the copy under this one.
    await P.privacyState().catch(() => undefined);
    L = {}; S = { [P.PRIVACY_SESSION_KEY]: true }; openTabs = [{ id: 7, url: BANK, title: "Balance", active: true, windowId: 1 }];
    calls = { attach: [], detach: [], sendCommand: [], executeScript: [], configureWorld: [], usExecute: [], tabsGet: [], getFrame: [], send: [], create: [], fetch: [], captureVisibleTab: [], syncGet: [] };
    P.__resetPrivacyCopy();
    globalThis.fetch = async (...a) => { calls.fetch.push(a); return new Response("x", { status: 200 }); };
});

// --- gate 4: the isolated world ---

const isoCall = (over = {}) => ({ tabId: 7, documentId: "doc-1", runId: "r1", js: "1+1", how: "userScripts", reason: "strict-csp", reads: [], ...over });

test("gate 4: runIsolatedExec on a covered tab returns the fixed text and touches neither userScripts nor the debugger", async () => {
    await setSwitch(on([7]));
    for (const how of ["userScripts", "cdp"]) {
        const r = await runIsolatedExec(isoCall({ how }));
        assert.equal(r.result, P.PRIVACY_REFUSAL, how);
    }
    assert.equal(calls.usExecute.length + calls.configureWorld.length + calls.attach.length + calls.sendCommand.length, 0);
});

test("gate 4: runIsolatedExec on an uncovered tab reaches the world (positive control)", async () => {
    await runIsolatedExec(isoCall());
    assert.ok(calls.usExecute.length > 0);
});

/** Each route with its world made to run `during` and then answer "FOUND". */
const WORLDS = {
    userScripts: (during) => { chrome.userScripts.execute = spy("usExecute", async () => { await during(); return [{ result: { __mlWrapped: true, v: "FOUND", logs: [] } }]; }); },
    cdp: (during) => { chrome.debugger.sendCommand = spy("sendCommand", async (_t, method) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 11 };
        if (method !== "Runtime.evaluate") return {};
        await during();
        return { result: { value: { __mlWrapped: true, v: "FOUND", logs: [] } } };
    }); },
};
for (const how of Object.keys(WORLDS)) {
    const run = async (held, over) => {
        // Both changes in one tick: the first is judged by its own value, not by the switch as it is once it is judged.
        WORLDS[how](async () => { for (const v of [held, on([])]) { L[KEY] = structuredClone(v); for (const f of listeners.changed) f({ [KEY]: { newValue: v } }, "local"); } await flush(); });
        return (await runIsolatedExec(isoCall({ how, ...over }))).result;
    };
    test(`gate 4: a cover that starts and ends while the exec runs, with no call and no line in it, withholds the result (${how})`, async () => {
        assert.match(await run(on([])), /FOUND/, "control: the switch changed and covered nothing");
        assert.match(await run(on([8])), /FOUND/, "control: another tab was covered");
        assert.equal(await run(on([7])), P.PRIVACY_REFUSAL);
        assert.equal(await run(ALL), P.PRIVACY_REFUSAL);
    });

    test(`gate 4: the same by a page the run is recorded at, its tab not covered (${how})`, async () => {
        L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
        const PAGE = "https://bank.example/recorded";
        // The second of the run's pages: judged later than the first, by the same switch. Only here can a row tell the
        // switch at the change from the switch as it is: the tab and the first page are judged in the change's own step.
        bgRuns.set("r1", { p: { pageUrl: "https://bank.example/first" } }); tabPageUrl.set(7, PAGE);
        try {
            const holding = async (url) => ({ all: false, tabs: [77], urls: { 77: await P.urlHash(url) }, pending: [] });
            assert.match(await run(await holding("https://other.example/")), /FOUND/, "control: another page is held");
            assert.equal(await run(await holding(PAGE)), P.PRIVACY_REFUSAL);
        } finally { bgRuns.delete("r1"); tabPageUrl.delete(7); }
    });

    test(`gate 4: the same by another tab covered while its page is not known yet (${how})`, async () => {
        const PAGE = "https://bank.example/recorded", OTHER = "https://other.example/";
        const during = async (url, ends) => {
            await setSwitch(off);
            openTabs = [{ id: 7, url: BANK }, { id: 8, url }];
            WORLDS[how](async () => { for (const v of ends ? [on([8]), off] : [on([8])]) { L[KEY] = structuredClone(v); for (const f of listeners.changed) f({ [KEY]: { newValue: v } }, "local"); } });
            return (await runIsolatedExec(isoCall({ how }))).result;
        };
        assert.match(await during(PAGE, true), /FOUND/, "control: a run recorded at no page");
        bgRuns.set("r1", { p: { pageUrl: PAGE } });
        try {
            assert.match(await during(OTHER, false), /FOUND/, "control: the page, once known, is not the run's");
            assert.equal(await during(PAGE, false), P.PRIVACY_REFUSAL, "the page, once known, is the run's");
            assert.equal(await during(OTHER, true), P.PRIVACY_REFUSAL, "the cover ended with its page never known: it may have been the run's");
        } finally { bgRuns.delete("r1"); }
    });

    test(`gate 4: the same by an address the page takes and leaves while the exec runs, the switch unchanged (${how})`, async () => {
        L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
        const HELD = "https://bank.example/held", standing = [...listeners.history];
        const through = async (url, over = {}) => {
            WORLDS[how](async () => { for (const u of [url, BANK]) for (const f of listeners.history) f({ tabId: 7, frameId: 0, url: u, ...over }); });
            return (await runIsolatedExec(isoCall({ how }))).result;
        };
        await setSwitch({ all: false, tabs: [77], urls: { 77: await P.urlHash(HELD) }, pending: [] });
        assert.match(await through("https://bank.example/other"), /FOUND/, "control: another address");
        assert.match(await through(HELD, { frameId: 3 }), /FOUND/, "control: a frame of the page");
        assert.match(await through(HELD, { tabId: 8 }), /FOUND/, "control: another tab");
        assert.equal(await through(HELD), P.PRIVACY_REFUSAL);
        // A change of the address's fragment alone is told by an event of its own.
        const FRAGMENT = `${BANK}#held`;
        await setSwitch({ all: false, tabs: [77], urls: { 77: await P.urlHash(FRAGMENT) }, pending: [] });
        const fragment = async (url) => {
            WORLDS[how](async () => { for (const u of [url, BANK]) for (const f of listeners.fragment) f({ tabId: 7, frameId: 0, url: u }); });
            return (await runIsolatedExec(isoCall({ how }))).result;
        };
        assert.match(await fragment(`${BANK}#other`), /FOUND/, "control: another fragment");
        assert.equal(await fragment(FRAGMENT), P.PRIVACY_REFUSAL);
        assert.deepEqual(listeners.history, standing, "nothing more listens once the exec has ended");
    });
}

/** The nonce of the call, read from the script the worker puts in the world (it is how the world asks back). */
const nonceOf = (code) => /nonce: "([0-9a-f]{32})"/.exec(code)?.[1];

test("gate 4: a tab covered WHILE the exec runs gets the fixed text, not what the world found", async () => {
    chrome.userScripts.execute = spy("usExecute", async () => { await setSwitch(on([7])); return [{ result: { __mlWrapped: true, ok: true, value: "SECRET", logs: [] } }]; });
    const r = await runIsolatedExec(isoCall());
    assert.equal(r.result, P.PRIVACY_REFUSAL);
    assert.ok(!JSON.stringify(r).includes("SECRET"));
});

test("gate 4: ISO_EXEC_ASK and ISO_EXEC_STREAM from a world on a tab covered while it runs get nothing", async () => {
    const seen = { asks: [], streams: [], pushed: [], served: [] };
    let step = 0;
    chrome.userScripts.execute = spy("usExecute", async (o) => {
        const nonce = nonceOf(o.js[0].code);
        if (!nonce || step++ > 0) return [{ result: undefined }];
        const sender = { tab: { id: 7 }, frameId: 0, documentId: "doc-1" };
        const ask = async () => { let got; const keep = onIsolatedMessage({ type: "ISO_EXEC_ASK", nonce, req: { q: 1 } }, sender, (r) => { got = r; }); await flush(); return { keep, got }; };
        seen.before = await ask();
        onIsolatedMessage({ type: "ISO_EXEC_STREAM", nonce, text: "before" }, sender);
        await flush();   // a line is judged at its delivery: this one is delivered before the switch
        await setSwitch(on([7]));
        seen.after = await ask();
        onIsolatedMessage({ type: "ISO_EXEC_STREAM", nonce, text: "after" }, sender);
        return [{ result: undefined }];
    });
    await runIsolatedExec(isoCall({ sh: true, serve: async (req) => { seen.served.push(req); return { ok: 1 }; }, onStream: (t) => seen.pushed.push(t) }));
    assert.deepEqual(seen.before.got, { ok: 1 }, "positive control: an uncovered world is served");
    assert.deepEqual(seen.pushed, ["before"], "and streamed to");
    assert.deepEqual(seen.after.got, { error: P.PRIVACY_REFUSAL });
    assert.equal(seen.served.length, 1, "serve is not called for the covered tab");
});

/** Each route with its world made to run `during(send)`, where `send` is what its script tells the worker: a line or a call. */
const TALKING = {
    userScripts: (during) => {
        let step = 0;
        chrome.userScripts.execute = spy("usExecute", async (o) => {
            const nonce = nonceOf(o.js[0].code);
            if (!nonce || step++ > 0) return [{ result: undefined }];
            const sender = { tab: { id: 7 }, frameId: 0, documentId: "doc-1" };
            await during({
                line: (text) => { onIsolatedMessage({ type: "ISO_EXEC_STREAM", nonce, text }, sender); },
                call: (req) => new Promise((res) => { onIsolatedMessage({ type: "ISO_EXEC_ASK", nonce, req }, sender, res); }),
            });
            return [{ result: { __mlWrapped: true, v: "FOUND", logs: [] } }];
        });
    },
    cdp: (during) => {
        const waiting = new Map();
        let asks = 0, started = false;
        chrome.debugger.sendCommand = spy("sendCommand", async (_t, method, params) => {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: 11 };
            if (method !== "Runtime.evaluate") return {};
            const answer = /^globalThis\.__mlIsoAnswer\((\d+), (.*)\)$/s.exec(params.expression);
            if (answer) { waiting.get(Number(answer[1]))(JSON.parse(answer[2])); return {}; }
            if (started) return {};
            started = true;
            const nonce = /nonce: "([0-9a-f]{32})"/.exec(params.expression)[1];
            const say = (m) => { for (const f of [...listeners.debugger]) f({ tabId: 7 }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: 11, payload: JSON.stringify({ nonce, ...m }) }); };
            await during({
                line: (text) => say({ text }),
                call: (req) => new Promise((res) => { waiting.set(++asks, res); say({ ask: asks, req }); }),
            });
            return { result: { value: { __mlWrapped: true, v: "FOUND", logs: [] } } };
        });
    },
};
/** A switch that holds `url` under tab 77, which is not the run's. */
const holdingPage = async (url) => ({ all: false, tabs: [77], urls: { 77: await P.urlHash(url) }, pending: [] });

for (const how of Object.keys(TALKING)) {
    test(`gate 4: a call the script makes once its run's page is held under another tab is answered with the fixed text and not served (${how})`, async () => {
        L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
        const PAGE = "https://bank.example/recorded";
        bgRuns.set("r1", { p: { pageUrl: PAGE } });
        const served = [], got = [];
        try {
            await setSwitch(await holdingPage("https://other.example/"));
            TALKING[how](async (world) => {
                got.push(await world.call({ q: "before" }));
                await setSwitch(await holdingPage(PAGE));
                got.push(await world.call({ q: "after" }));
            });
            await runIsolatedExec(isoCall({ how, sh: true, serve: async (req) => { served.push(req.q); return { ok: 1 }; } }));
        } finally { bgRuns.delete("r1"); }
        assert.deepEqual(got, [{ ok: 1 }, { error: P.PRIVACY_REFUSAL }], "the first is the control: another page was held");
        assert.deepEqual(served, ["before"]);
    });

    test(`gate 4: the call ends after its last line is delivered, however long that line's judgement takes (${how})`, async () => {
        L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
        bgRuns.set("r1", { p: { pageUrl: "https://bank.example/recorded" } });
        await setSwitch(await holdingPage("https://other.example/"));
        const order = [];
        let release, held = 0;
        const digest = crypto.subtle.digest;
        try {
            TALKING[how](async (world) => {
                // The line's judgement reads the hash of the run's page: the next digest is that one.
                const wait = new Promise((r) => { release = r; });
                crypto.subtle.digest = async function (...a) { if (held++ === 0) await wait; return digest.apply(crypto.subtle, a); };
                world.line("the last line");
                while (!held) await new Promise((r) => setImmediate(r));
                order.push("script ended");
            });
            const call = runIsolatedExec(isoCall({ how, onStream: (t) => order.push(t) })).then((r) => { order.push("settled"); return r; });
            while (!order.length) await new Promise((r) => setImmediate(r));
            for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
            assert.deepEqual(order, ["script ended"], "the call waits for the line");
            release();
            assert.match((await call).result, /FOUND/);
        } finally { release?.(); delete crypto.subtle.digest; bgRuns.delete("r1"); }
        assert.deepEqual(order, ["script ended", "the last line", "settled"]);
    });
}

// --- an exec that was covered at any moment stores no variable after it ---

/** One exec that names only `ml.vars`, over a store of its own. `during(send, cover)` is its script. */
async function varsExec(how, during) {
    const store = new Map([["earlier", 1]]);
    const serve = async ({ call, args: [name, value] }) => {
        if (call === "set") store.set(name, value);
        if (call === "delete") store.delete(name);
        return { ok: call === "get" ? store.get(name) : null };
    };
    // Covered by the run's recorded page: a cover of the tab itself detaches the debugger, which ends that route's call.
    L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
    const PAGE = "https://bank.example/recorded";
    bgRuns.set("r1", { p: { pageUrl: PAGE } });
    try {
        await setSwitch(off);
        TALKING[how](async (world) => during((call, ...args) => world.call({ op: "vars", call, args }), async (covered) => setSwitch(covered ? await holdingPage(PAGE) : off)));
        const { result } = await runIsolatedExec(isoCall({ how, reason: "vars", vars: true, serve }));
        return { store: Object.fromEntries(store), result };
    } finally { await setSwitch(off); bgRuns.delete("r1"); }
}
const REFUSED = { error: P.PRIVACY_REFUSAL };

for (const how of Object.keys(TALKING)) {
    test(`gate 4: an exec that was covered at any moment stores no variable after it, and its names are not kept (${how})`, async () => {
        const got = [];
        const r = await varsExec(how, async (vars, cover) => {
            await cover(true); await cover(false);   // no call and no line falls in the cover
            got.push(await vars("set", "later", 2), await vars("delete", "earlier"), await vars("get", "earlier"));
        });
        assert.deepEqual(got, [REFUSED, REFUSED, { ok: 1 }], "a set and a delete are refused; a read changes nothing and is judged for itself");
        assert.deepEqual(r.store, { earlier: 1 }, "nothing new, and the earlier value stays");
        assert.equal(r.result, P.PRIVACY_REFUSAL);
    });

    test(`gate 4: a variable set before the cover stays set, and one set under it is refused (${how})`, async () => {
        const got = [];
        const r = await varsExec(how, async (vars, cover) => {
            got.push(await vars("set", "before", 2));
            await cover(true);
            got.push(await vars("set", "under", 3), await vars("get", "before"));
            await cover(false);
            got.push(await vars("set", "before", 4));
        });
        assert.deepEqual(got, [{ ok: null }, REFUSED, REFUSED, REFUSED]);
        assert.deepEqual(r.store, { earlier: 1, before: 2 }, "the change made before the cover is kept as it was made");
    });

    test(`gate 4: control, an exec no cover touched sets and deletes, also when the switch covers another page meanwhile (${how})`, async () => {
        const got = [];
        const r = await varsExec(how, async (vars) => {
            got.push(await vars("set", "a", 2));
            await setSwitch(await holdingPage("https://other.example/"));
            got.push(await vars("set", "b", 3), await vars("delete", "earlier"));
        });
        assert.deepEqual(got, [{ ok: null }, { ok: null }, { ok: null }]);
        assert.deepEqual(r.store, { a: 2, b: 3 });
        assert.match(r.result, /FOUND/);
    });
}

test("gate 4: once a call has ended, by a result or a throw, neither a change of the switch nor of the address is judged for it", async () => {
    L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
    const judged = [];
    // Hashed here, not on the pool's threads: `heard` waits a fixed number of turns, and the address is judged after the page.
    crypto.subtle.digest = async function (_algo, data) { judged.push(new TextDecoder().decode(data).split("\n")[1]); return new Uint8Array(createHash("sha256").update(data).digest()).buffer; };
    const RECORDED = "https://bank.example/recorded", ADDRESS = "https://bank.example/next";
    bgRuns.set("r1", { p: { pageUrl: RECORDED } });
    /** Whether a change of the switch, and one of the tab's address, is judged for the run now. */
    const heard = async () => {
        const held = { all: false, tabs: [77], urls: { 77: "0".repeat(64) }, pending: [] };
        judged.length = 0;
        await setSwitch(held);
        const change = judged.includes(RECORDED);
        judged.length = 0;
        for (const f of listeners.history) f({ tabId: 7, frameId: 0, url: ADDRESS });
        await flush();
        return { change, address: judged.includes(ADDRESS) };
    };
    const removeListener = chrome.debugger.onEvent.removeListener;
    try {
        for (const how of Object.keys(TALKING)) {
            let during;
            TALKING[how](async () => { during = await heard(); });
            assert.match((await runIsolatedExec(isoCall({ how, onStream() {} }))).result, /FOUND/);
            assert.deepEqual(during, { change: true, address: true }, `${how}: control, both are judged while it runs`);
            assert.deepEqual(await heard(), { change: false, address: false }, `${how}: after its result`);
        }
        TALKING.cdp(async () => {});
        chrome.debugger.onEvent.removeListener = () => { throw new Error("no such listener"); };
        await assert.rejects(runIsolatedExec(isoCall({ how: "cdp", onStream() {} })), /no such listener/);
        assert.deepEqual(await heard(), { change: false, address: false }, "after a throw");
    } finally { chrome.debugger.onEvent.removeListener = removeListener; delete crypto.subtle.digest; bgRuns.delete("r1"); listeners.debugger = []; }
});

// --- gate 5: putting scripts into a tab ---

test("gate 5: injectRunTools, injectPageScripts, injectForRun and restoreContentScripts on a covered tab reject with the fixed text and inject nothing", async () => {
    await setSwitch(on([7]));
    const rows = { injectRunTools: () => injectRunTools(7), "injectRunTools(doc)": () => injectRunTools(7, "doc-1"), injectPageScripts: () => injectPageScripts(7, "doc-2"), injectForRun: () => injectForRun(7), restoreContentScripts: () => restoreContentScripts(7) };
    for (const [name, f] of Object.entries(rows)) assert.equal(refusal(await f().then(() => null, (e) => e)), P.PRIVACY_REFUSAL, name);
    assert.equal(calls.executeScript.length, 0);
    assert.equal(calls.send.length, 0, "no PAGE_PORT_ARM");
    assert.equal(calls.getFrame.length, 0, "injectForRun reads nothing of the tab's document either");
});

test("gate 5: the same calls on an uncovered tab do inject (positive control)", async () => {
    await injectRunTools(7, "doc-a");
    assert.equal(calls.executeScript.length, 1);
    await injectPageScripts(7, "doc-b");
    assert.ok(calls.send.some((a) => a[1]?.type === "PAGE_PORT_ARM"));
    const n = calls.executeScript.length;
    await restoreContentScripts(7).catch(() => undefined);
    assert.ok(calls.executeScript.length > n);
});

// --- gate 6: a covered tab's URL and env ---

test("gate 6: shownUrl is empty for a covered tab and before the first read, and the URL otherwise", async () => {
    const X = "https://x.example/";
    bindRunRows({ index: { recordedUrls: () => [] } }, Promise.resolve());
    assert.equal(shownUrl(undefined, 7, BANK), "", "before the first read it fails closed");
    await P.tabCovered(7);
    assert.equal(shownUrl(undefined, 7, BANK), BANK);
    L[P.PRIVACY_SALT_KEY] = "0123456789abcdef0123456789abcdef0123";
    await setSwitch({ ...on([7]), urls: { 7: await P.urlHash(BANK) } });
    assert.equal(shownUrl(undefined, 7, BANK), "");
    assert.equal(shownUrl(undefined, 8, X), "", "not judged yet");
    await warmRunCover(undefined, 8, [X, BANK]);
    assert.equal(shownUrl(undefined, 8, X), X);
    assert.equal(shownUrl(undefined, 8, BANK), "", "the covered page's URL on another tab");
    await setSwitch(ALL);
    assert.equal(shownUrl(undefined, 8, X), "");
});

test("gate 6: currentEnv for a covered tab has page.url empty, approved false, and never calls chrome.tabs.get", async () => {
    L.ml_site_schema = 2; L.ml_site_always = ["https://bank.example"]; L.ml_site_agents = {};
    const open = await currentEnv(7, true);
    assert.equal(open.page.url, BANK, "positive control: uncovered, approved");
    assert.equal(open.page.approved, true);
    await setSwitch(on([7]));
    calls.tabsGet.length = 0;
    const env = await currentEnv(7, true);
    assert.equal(env.page.url, "");
    assert.equal(env.page.approved, false);
    assert.equal(calls.tabsGet.length, 0);
});

// --- gate 7: run placement ---

test("gate 7: startUserRun on a covered tab throws the person's sentence, for \"this tab\" and for \"all tabs\"", async () => {
    await setSwitch(on([7]));
    assert.equal(refusal(await startUserRun(7, { task: "x" }).then(() => null, (e) => e)), THIS_TAB);
    await setSwitch(ALL);
    calls.tabsGet.length = 0;
    assert.equal(refusal(await startUserRun(8, { task: "x" }).then(() => null, (e) => e)), ALL_TABS);
    assert.equal(calls.tabsGet.length, 0);
});

test("gate 7: moveRun and bringHere onto a covered tab answer { refused: <sentence> }", async () => {
    assert.ok(!(await moveRun("run-x", 7)).refused?.startsWith("Privacy"), "positive control: uncovered gets another answer");
    await setSwitch(on([7]));
    assert.deepEqual(await moveRun("run-x", 7), { refused: THIS_TAB });
    assert.deepEqual(await bringHere("hash-x", 7), { refused: THIS_TAB });
    await setSwitch(ALL);
    assert.deepEqual(await moveRun("run-x", 8), { refused: ALL_TABS });
    assert.deepEqual(await bringHere("hash-x", 8), { refused: ALL_TABS });
});

test("gate 7: navigateFromNoTab under \"all tabs\" returns the fixed text and never opens a tab; \"this tab\" does not stop it", async () => {
    await setSwitch(ALL);
    assert.deepEqual(await navigateFromNoTab("r1", "https://example.com/", () => false), { result: P.PRIVACY_REFUSAL });
    assert.equal(calls.create.length, 0);
    await setSwitch(on([7]));
    await navigateFromNoTab("r1", "https://example.com/", () => false).catch(() => undefined);
    assert.equal(calls.create.length, 1);
});

// --- gate 8: the person's session ---

test("gate 8: fetchUrlFor under \"all tabs\" refuses rendered and credentialed fetches without fetching; a plain fetch is not refused by privacy", async () => {
    await setSwitch(ALL);
    const caller = { tabId: 7, untrusted: false };
    for (const opt of [{ rendered: true }, { credentials: true }]) {
        assert.deepEqual(await fetchUrlFor({ url: "https://example.com/", ...opt }, caller), { error: P.PRIVACY_REFUSAL }, JSON.stringify(opt));
    }
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.create.length, 0);
    const plain = await fetchUrlFor({ url: "https://example.com/" }, caller).catch((e) => ({ error: String(e) }));
    assert.notEqual(plain.error, P.PRIVACY_REFUSAL);
});

test("gate 8: fetchUrlFor refuses nothing for privacy when the switch is off or covers only a tab (positive control)", async () => {
    for (const v of [undefined, on([7])]) {
        if (v) await setSwitch(v);
        const r = await fetchUrlFor({ url: "https://example.com/", credentials: true }, { tabId: 7, untrusted: false }).catch((e) => ({ error: String(e) }));
        assert.notEqual(r.error, P.PRIVACY_REFUSAL);
    }
});

test("gate 8: fetchSheetCsv under \"all tabs\" rejects with the fixed text before fetch", async () => {
    await setSwitch(ALL);
    assert.equal(refusal(await fetchSheetCsv(sheet).then(() => null, (e) => e)), P.PRIVACY_REFUSAL);
    assert.equal(calls.fetch.length, 0);
    await setSwitch(on([7]));
    await fetchSheetCsv(sheet).catch(() => undefined);
    assert.ok(calls.fetch.length > 0, "positive control: a tab-only switch lets it go out");
});

// --- the reviewer's mutants (PR #2260 review at f32c1c11): each row fails when its one line is broken, in the built worker or the module ---

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("pr1");
const HOST = "http://host/api/chat/completions";
const EXT = { url: "chrome-extension://test/sidebar.html" };
const VAULT = "https://vault.test/secret?token=T0K3N";
const VAULT_TITLE = "Vault Secret Page";
const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (fn, cap = 8000) => { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); };
const toolTexts = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
const siteLists = { ml_site_schema: 2, ml_site_always: ["https://vault.test"], ml_site_agents: { "https://vault.test": "always" } };
const pageOn = { tab: { id: 7, url: VAULT, title: VAULT_TITLE }, url: VAULT, origin: "https://vault.test", frameId: 0 };

/**
 * The built worker on one vault tab (7): the model's first call answers `script[0]`, later calls "done", and the page answers every
 * tool with PAGE-SECRET. `hook` runs on each message to the tab, to cover it at the moment the test needs.
 * @param o `script` the first call's tool and args; `hook(msg, bg)` on each tab message; `keep` a kept session store; `extra` loadBackground options
 * @returns the worker, its model requests, the messages sent to the tab and a function to start a run
 */
function vaultWorld({ script, hook, keep = false, extra = {} } = {}) {
    const completions = [], sends = [], times = [];
    let held, seen;
    const gate = script?.hold ? new Promise((r) => { held = r; }) : null;
    const first = new Promise((r) => { seen = r; });
    let bg;
    bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: VAULT_TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        ...(keep ? { indexedDB: new IDBFactory() } : {}),
        ...extra,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models") || call.url.includes("/api/show")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            completions.push(JSON.parse(JSON.stringify(call.body ?? {}))); times.push(Date.now());
            if (script && completions.length === 1) {
                seen();
                if (gate) await gate;
                return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: script.tool, arguments: JSON.stringify(script.args ?? {}) } }] }, finish_reason: "tool_calls" }] });
            }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            sends.push([t, JSON.parse(JSON.stringify(msg ?? null))]);
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, EXT);
            await hook?.(msg, bg);
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "PAGE-SECRET" };
            return undefined;
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: VAULT });
    const start = async (req = {}) => {
        const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5, ...req }, keep ? { keep: true } : undefined);
        return hash;
    };
    const settled = (hash) => until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash));
    return { bg, completions, sends, times, start, settled, first, release: () => held?.() };
}
const cover = (bg, v = on([7])) => bg.setLocal({ [KEY]: v });
const notesOf = (bg, hash) => bg.tabMessages.map(([, m]) => m).filter((m) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && m.event.id === hash).map((m) => String(m.event.text));
const toPageMsgs = (sends) => sends.filter(([, m]) => m?.type === "ML_SESSION_TO_PAGE");

test("mutant 1 (sw-run-host.ts:1589): a tab covered after the early gate and before the answer reads the fixed text alone, never 'could not reach the page'", { timeout: 30000 }, async () => {
    const w = vaultWorld({ script: { tool: "pageInfo" }, hook: (msg, bg) => { if (msg.type === "RUN_TOOL_IN_PAGE" && !msg.payload.renderOnly && !msg.payload.precheck && !msg.payload.readonlyTry) cover(bg); } });
    await w.start();
    assert.ok(await until(() => w.completions.length >= 2), "the tool ran and the model was asked again");
    const read = toolTexts(w.completions.at(-1)).at(-1);
    assert.equal(read, P.PRIVACY_REFUSAL, `the model read ${JSON.stringify(read)?.slice(0, 160)}`);
    assert.ok(w.sends.some(([, m]) => m?.type === "RUN_TOOL_IN_PAGE"), "control: the call went out while the tab was uncovered, so the refusal is the one on the answer");
});

/** A run a PAGE built on tab 7 (its loop lives in the page), then the tab covered: what the composer's next message meets. */
async function pageLoopThenCovered() {
    const w = vaultWorld();
    const hash = "aaaa0001";
    await w.bg.send({ type: "ML_SESSION_EVENT", event: { kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "go", model: "m", maxSteps: 5, config: null } }, pageOn);
    await new Promise((r) => setTimeout(r, 50));
    cover(w.bg);
    await new Promise((r) => setTimeout(r, 50));
    // The person names a page's chat by the worker's id, the page's origin key (docs/dev/state.md).
    return { ...w, hash: pageKey("https://vault.test", hash) };
}

test("mutant 2 (background.ts:506): the composer's send to a page loop on a covered tab is answered with the person's sentence, the channel held open, the step list told, and nothing handed to the page", { timeout: 30000 }, async () => {
    const w = await pageLoopThenCovered();
    const { kept, answered } = w.bg.sendKept({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash: w.hash, text: "go on" }, EXT);
    assert.equal(kept, true, "the handler answers later, so it must keep the channel open: Chrome closes it otherwise and the composer is never answered");
    const got = await Promise.race([answered, new Promise((r) => setTimeout(() => r("no answer"), 2000))]);
    assert.deepEqual([got?.data, got?.refused], [null, THIS_TAB], `the composer was told ${JSON.stringify(got)}`);
    assert.ok(notesOf(w.bg, w.hash).includes(`Your message was not sent: ${THIS_TAB}`), `the step list says ${JSON.stringify(notesOf(w.bg, w.hash))}`);
    assert.deepEqual(toPageMsgs(w.sends), [], "the message was handed to the page");
});

/** A run the worker built on tab 7, its turn over and kept, and the tab covered afterwards: what a person's next message meets. */
async function settledThenCovered() {
    const w = vaultWorld({ keep: true });
    const hash = await w.start();
    w.bg.context.__mlKeepSessionForTest(hash);
    await until(() => w.completions.length >= 1 && !w.bg.context.__mlRunStateForTest().controllers.includes(hash));
    await new Promise((r) => setTimeout(r, 100));
    cover(w.bg);
    await new Promise((r) => setTimeout(r, 50));
    return { ...w, hash, sendsBefore: w.sends.length, completionsBefore: w.completions.length };
}
/** What a refused turn on the settled, covered worker run must leave: the person's sentence in the step list, nothing to the page, no model call. */
function assertRefusedQuietly(w) {
    assert.ok(notesOf(w.bg, w.hash).includes(`Your message was not sent: ${THIS_TAB}`), `the step list says ${JSON.stringify(notesOf(w.bg, w.hash))}`);
    const after = w.sends.slice(w.sendsBefore).map(([, m]) => m?.type);
    assert.deepEqual(after.filter((t) => t === "ML_SESSION_TO_PAGE" || t === "ADOPT_RUN_NOW" || t === "RUN_TOOL_IN_PAGE"), [], `the covered tab was sent ${JSON.stringify(after)}`);
    assert.equal(w.completions.length, w.completionsBefore, "the model was called");
}

test("mutant 2a (background.ts:503): the composer's send to a settled worker run on a covered tab is answered with the person's sentence, noted, and reaches neither the page nor the model", { timeout: 30000 }, async () => {
    const w = await settledThenCovered();
    const { answered } = w.bg.sendKept({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash: w.hash, text: "go on" }, EXT);
    const got = await Promise.race([answered, new Promise((r) => setTimeout(() => r("no answer"), 2000))]);
    assert.deepEqual([got?.data, got?.refused], [null, THIS_TAB], `the composer was told ${JSON.stringify(got)}`);
    assertRefusedQuietly(w);
});

test("mutant 3 (background.ts:1052): the shell's follow-up to a settled worker run on a covered tab is answered { data: null, refused } with the person's sentence, noted, and reaches neither the page nor the model", { timeout: 30000 }, async () => {
    const w = await settledThenCovered();
    const { answered } = w.bg.sendKept({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "go on" } }, pageOn);
    const got = await Promise.race([answered, new Promise((r) => setTimeout(() => r("no answer"), 2000))]);
    assert.deepEqual([got?.data, got?.refused], [null, THIS_TAB], `the shell was told ${JSON.stringify(got)}`);
    assertRefusedQuietly(w);
});

test("mutant 4 (sw-sessions.ts:578): a session resumed onto a blank tab under \"all tabs\" opens no tab and says the person's sentence", { timeout: 30000 }, async () => {
    const w = vaultWorld({ keep: true });
    const hash = await w.start();
    w.bg.context.__mlKeepSessionForTest(hash);
    await until(() => w.completions.length >= 1 && !w.bg.context.__mlRunStateForTest().controllers.includes(hash));
    await new Promise((r) => setTimeout(r, 100));
    cover(w.bg, ALL);
    await new Promise((r) => setTimeout(r, 50));
    const port = w.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "cmd", id: 1, command: { type: "session.resume", session: { runtime: "local", hash }, target: { kind: "blank" } } });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type !== "index"), 2000), "the command is answered");
    const res = port.messages.find((m) => m.id === 1 && m.type !== "index");
    assert.equal(w.bg.tabsCreated.length, 0, `a tab was opened: ${JSON.stringify(w.bg.tabsCreated)}`);
    assert.notEqual(res?.result?.ok, true, `the resume went through: ${JSON.stringify(res)}`);
    assert.ok(JSON.stringify(res).includes(ALL_TABS), `the person was told ${JSON.stringify(res).slice(0, 240)}`);
});

test("mutant 5 (sw-capture.ts:59): captureShowingTab with the tab in front covered rejects with PrivacyRefused and never calls captureVisibleTab", async () => {
    const { captureShowingTab } = await import("../src/sw/sw-capture.ts");
    assert.match(await captureShowingTab(), /^data:image\/png/, "control: an uncovered tab in front is shot");
    calls.captureVisibleTab.length = 0;
    await setSwitch(on([7]));
    const e = await captureShowingTab().then(() => null, (x) => x);
    assert.equal(e?.name, "PrivacyRefused", `rejected with ${e?.name}: ${e?.message}`);
    assert.equal(e.message, P.PRIVACY_REFUSAL);
    assert.equal(calls.captureVisibleTab.length, 0, "the covered tab was captured");
});

test("mutant 6 (worker-vision.ts:57): captureRunTab of a covered tab that is not showing is refused before the config, the debugger or the tab is read", async () => {
    const { captureRunTab } = await import("../src/sw/worker-vision.ts");
    openTabs = [{ id: 7, url: BANK, title: "Balance", active: false, windowId: 1 }, { id: 8, url: "https://x.example/", title: "X", active: true, windowId: 1 }];
    await setSwitch(on([7]));
    calls.syncGet.length = 0; calls.tabsGet.length = 0;
    const e = await captureRunTab(7).then(() => null, (x) => x);
    assert.equal(e?.message, P.PRIVACY_REFUSAL, `the model reads ${e?.message}`);
    assert.deepEqual([calls.syncGet.length, calls.tabsGet.length, calls.attach.length, calls.sendCommand.length, calls.captureVisibleTab.length], [0, 0, 0, 0, 0], "the first refusal comes before anything else of the capture runs");
});

test("a vision call whose run's recorded page is held from the moment of its shot takes no capture, whatever page its tab is recorded at", async () => {
    const { workerVisionHost } = await import("../src/sw/worker-vision-host.ts");
    L[P.PRIVACY_SALT_KEY] = "a".repeat(64);
    const RECORDED = "https://bank.example/recorded";
    bgRuns.set("r1", { p: { pageUrl: RECORDED } }); tabPageUrl.set(7, "https://site.example/now");
    const send = chrome.tabs.sendMessage;
    try {
        for (const [held, captures] of [["https://other.example/", 1], [RECORDED, 0]]) {
            await setSwitch(on([]));
            const cover = await holdingPage(held);
            // The shell's first answer is the shot's own start: the shot's first check is behind it.
            let begun = 0;
            chrome.tabs.sendMessage = async (_t, m) => { if (m.watch === "begin") { begun++; await setSwitch(cover); } return { vw: 800, vh: 600, rects: [] }; };
            calls.captureVisibleTab.length = 0;
            const host = workerVisionHost("r1", 7, "doc-1");
            const e = await host.capture().then(() => null, (x) => x);
            host.end();
            assert.equal(begun, 1, "control: a shot was begun");
            assert.equal(calls.captureVisibleTab.length, captures, `held ${held}: ${e?.message}`);
            if (!captures) assert.equal(e.message, P.PRIVACY_REFUSAL);
        }
    } finally { chrome.tabs.sendMessage = send; bgRuns.delete("r1"); tabPageUrl.delete(7); }
});

test("not asked (sw-cdp.ts:53): a refused attach is not counted as a use of the debugger, so a release that waited still lets go", async () => {
    const { ensureDebuggerAttached, releaseDebuggerAfter } = await import("../src/sw/sw-cdp.ts");
    assert.deepEqual(await ensureDebuggerAttached(7), { ok: true });
    let finish;
    releaseDebuggerAfter(7, new Promise((r) => { finish = r; }), 60_000);
    // Covered without the change event the debugger's own listener hears, so the attachment is still held when the next attach is refused.
    L[KEY] = on([7]);
    P.__resetPrivacyCopy();
    const refused = await ensureDebuggerAttached(7);
    assert.equal(refused.error, P.PRIVACY_REFUSAL);
    calls.detach.length = 0;
    finish();
    await flush();
    assert.equal(calls.detach.length, 1, "the release was postponed by a use that never happened");
});

test("the start event of a run whose page is held under another tab names neither the URL nor the title; another page held, it names both", { timeout: 30000 }, async () => {
    for (const [url, held] of [[VAULT, true], ["https://other.example/", false]]) {
        const sw = { all: false, tabs: [99], urls: { 99: createHash("sha256").update(`${"a".repeat(64)}\n${url}`).digest("hex") }, pending: [] };
        const w = vaultWorld({ hook: (msg, bg) => { if (msg.type === "PRESENCE_CHECK") bg.setLocal({ [P.PRIVACY_SALT_KEY]: "a".repeat(64), [KEY]: sw }); } });
        await w.bg.send({ type: "START_RUN", payload: { runId: PAGE_RUN, task: "go", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2, autoApprovePython: false, autoApproveReadonly: false, surface: "off", pageUrl: VAULT, pageTitle: VAULT_TITLE } }, pageOn);
        const starts = () => w.bg.tabMessages.map(([, m]) => m.event).filter((e) => e?.kind === "agent" && e.id === PAGE_RUN);
        assert.ok(await until(() => starts().length >= 1), `${held}: a start event was sent`);
        assert.deepEqual([starts()[0].pageUrl, starts()[0].pageTitle], held ? [undefined, undefined] : [VAULT, VAULT_TITLE], `${url} held`);
    }
});

test("a session render by a run whose own tab is covered is put to the person, and once approved opens another tab and asks the covered one nothing", { timeout: 30000 }, async () => {
    const w = vaultWorld({ script: { hold: true, tool: "fetch_url", args: { url: VAULT, credentials: true, rendered: true } } });
    const opened = [];
    w.bg.context.chrome.tabs.create = async (o) => { opened.push(o.url); throw new Error("no tab was opened here"); };
    void w.start();
    await w.first;
    cover(w.bg);
    w.release();
    assert.ok(await until(() => w.completions.length >= 2), "the model was asked again");
    assert.ok(w.sends.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.awaitingApproval), "a card was shown");
    assert.ok(!w.sends.some(([, m]) => m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.pageRead), "the covered page was asked for its document");
    assert.deepEqual(opened, [VAULT], toolTexts(w.completions.at(-1)).at(-1));
});

test("mutant 7 (sw-run-host.ts:363): a page's START_RUN with env on a tab covered meanwhile puts neither the URL nor the title in the prompt", { timeout: 30000 }, async () => {
    const start = async (coverAt) => {
        const w = vaultWorld({ hook: (msg, bg) => { if (msg.type === "PRESENCE_CHECK" && coverAt) cover(bg); } });
        await w.bg.send({ type: "START_RUN", payload: { runId: PAGE_RUN, task: "go", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2, autoApprovePython: false, autoApproveReadonly: false, surface: "off" } }, pageOn);
        await until(() => w.completions.length >= 1);
        return JSON.stringify(w.completions[0]);
    };
    const open = await start(false);
    assert.ok(open.includes("token=T0K3N") && open.includes(VAULT_TITLE), "control: an uncovered tab's URL and title are in the prompt");
    const covered = await start(true);
    for (const leak of ["token=T0K3N", "vault.test/secret", VAULT_TITLE]) assert.ok(!covered.includes(leak), `the prompt carries ${JSON.stringify(leak)}: ${covered.slice(0, 400)}`);
});
