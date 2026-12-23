// harness-sampling-seam.test.mjs — the TEST-ONLY `sampling` option of `__mlStartUserRunForTest` (sw-run-start.ts), by which a
// harness fixes the seed of a run started as from the panel: the seam sets it on the model's requests, and no start a page,
// the panel or a remote device sends can. In the real bundle (tests/helpers.js `loadBackground`).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const SAMPLING = { seed: 42, temperature: 0 };
const PAGE = { tab: { id: 7, url: "https://site.example/page" }, url: "https://site.example/page", frameId: 0, origin: "https://site.example" };

/** The real bundle, with each chat request's body kept. */
function worker() {
    const bodies = [];
    const bg = loadBackground({
        indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(call.body);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    return { bg, bodies };
}
/** The run's first model request (the one that offers tools), once it was sent. */
async function firstStep(bodies) {
    for (let i = 0; i < 4000; i++) {
        const b = bodies.find((x) => x?.tools?.length);
        if (b) return b;
        await new Promise((r) => setTimeout(r, 0));
    }
    assert.fail("the model was never asked");
}
/** Assert a request carries none of the settings, wherever they could sit. */
function unsampled(body) {
    for (const at of [body, body.params ?? {}, body.options ?? {}]) for (const k of ["seed", "temperature", "sampling"]) assert.ok(!(k in at), `${k} was sent: ${JSON.stringify(at[k])}`);
}

// --- the seam sets it ---

test("the SW-realm seam's sampling is on the run's model request; a bad one is refused before anything is sent", T, async () => {
    const { bg, bodies } = worker();
    await bg.context.__mlStartUserRunForTest(7, { task: "look", surface: "hud", maxSteps: 2 }, { sampling: SAMPLING });
    const { params } = await firstStep(bodies);
    assert.equal(params.seed, 42);
    assert.equal(params.temperature, 0);

    const bad = worker();
    await assert.rejects(bad.bg.context.__mlStartUserRunForTest(7, { task: "look", surface: "hud" }, { sampling: { top_p: 0.5 } }), /sampling\.top_p is not a sampling setting/);
    assert.deepEqual(bad.bodies, []);
});

// --- no start route a page, the panel or a remote device has sets it ---

const ROUTES = {
    "a request object (UserRunRequest) handed to the seam": (bg) => bg.context.__mlStartUserRunForTest(7, { task: "look", surface: "hud", maxSteps: 2, sampling: SAMPLING }).then((data) => ({ data })),
    "a tab's USER_START_RUN": (bg) => bg.send({ type: "USER_START_RUN", payload: { task: "look", surface: "hud", sampling: SAMPLING, opts: { sampling: SAMPLING } }, sampling: SAMPLING, opts: { sampling: SAMPLING } }, PAGE),
    "the panel's PANEL_START_RUN": (bg) => bg.send({ type: "PANEL_START_RUN", payload: { tabId: 7, task: "look", surface: "hud", sampling: SAMPLING }, sampling: SAMPLING, opts: { sampling: SAMPLING } }, { url: "chrome-extension://test/sidebar.html" }),
};
for (const [name, start] of Object.entries(ROUTES)) {
    test(`${name} carrying sampling starts a run that sends none`, T, async () => {
        const { bg, bodies } = worker();
        const r = await start(bg);
        assert.ok(r?.data?.hash, `positive control: the run started: ${JSON.stringify(r)}`);
        unsampled(await firstStep(bodies));
    });
}
