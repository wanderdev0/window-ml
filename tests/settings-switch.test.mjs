// settings-switch.test.mjs — the on/off switch (src/sidebar/switch.tsx): the chat page's settings draw one for every
// setting that is turned on or off, each writes its own key and nothing else, and the DevTools panel keeps checkboxes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // settings.tsx reaches the bundled stylesheets
const require_ = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require_("./helpers");
const { openSettings } = require_("./sidebar-helpers");

after(closeSidebarWorlds);

/** The rows a switch is drawn for that are a `chrome.storage.sync` config key, named by their `data-setting`. */
const CONFIG_ROWS = [
    "siteRequests", "cdp", "utilityForceCpu", "autoTitles", "embeddingKeepAlive", "embeddingForceCpu", "groundingEnabled",
    "listPageSessions", "persistUiRuns", "electricityOffPeakWeekends", "sessionArchive", "agentHudInDevtools",
    "exportToolDefs", "autoApproveReadonly", "functionSurface", "autoApprovePython", "taskNotifyOnly",
    "autoApproveSelfSource", "agentSeesFocus", "scrubPersonInput", "selfIntrospection", "pierceClosedShadow",
    "shellEnabled", "shellSandbox",
];

/** The rows backed by this device's `chrome.storage.local` display preferences, by their words. */
const LOCAL_ROWS = {
    "Colour the whole panel with this theme, not only the code": "ml_code_theme_ui",
    "Timestamp streamed output lines": "ml_debug_outts",
    "Show line numbers": "ml_debug_codelines",
    "Show cumulative tokens (in / out)": "ml_debug_stats_tokens",
    "Show generation speed (tokens/sec)": "ml_debug_stats_tps",
};

/** What a draw of the config rows is given, and so what each one must show: some on and some off. */
const DRAWN = {
    siteRequests: true, cdp: false, utilityForceCpu: true, autoTitles: false, embeddingKeepAlive: false, embeddingForceCpu: true,
    groundingEnabled: true, listPageSessions: true, persistUiRuns: false, electricityOffPeakWeekends: false, sessionArchive: true,
    agentHudInDevtools: true, exportToolDefs: true, autoApproveReadonly: false, functionSurface: true, autoApprovePython: true,
    taskNotifyOnly: true, autoApproveSelfSource: false, agentSeesFocus: false, scrubPersonInput: false, selfIntrospection: false,
    pierceClosedShadow: false, shellEnabled: true, shellSandbox: false,
};

/** The same for the display preferences: the store signal each row is drawn from, and what it is given. */
const DRAWN_LOCAL = {
    ml_code_theme_ui: ["codeThemeUi", true],
    ml_debug_outts: ["showOutTimes", false],
    ml_debug_codelines: ["codeLineNumbers", true],
    ml_debug_stats_tokens: ["showStatsTokens", false],
    ml_debug_stats_tps: ["showStatsTps", true],
};

let h, render, SettingsPage, settingsTab, Settings, store, viewMode, doc, win;
const writes = [];
/** The worker's site lists, empty: the row for letting sites ask draws only once they are answered. */
const SITE_LISTS = { always: [], session: [], denied: [], agents: {}, selfApprove: [] };
/** One server-side tool, so its curation list (the two checkbox rows that pick items) can be opened. */
const SERVER_TOOLS = [{ id: "weather", name: "Weather", functions: [{ name: "today", parameters: {} }] }];
const tick = () => new Promise((r) => setTimeout(r, 20));
/** Wait until something holds, however slow the machine: a fixed wait read the page before its answers were drawn. */
const until = async (what, holds) => {
    for (const end = Date.now() + 10_000; !holds();) {
        assert.ok(Date.now() < end, `never came: ${what}`);
        await new Promise((r) => setTimeout(r, 5));
    }
};

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    doc = win.document;
    for (const k of ["window", "document", "Node", "HTMLElement", "Element", "Event", "KeyboardEvent", "MutationObserver", "localStorage"]) globalThis[k] = k === "window" ? win : win[k];
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame = clearTimeout;
    globalThis.getComputedStyle = win.getComputedStyle.bind(win);
    win.matchMedia = globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const area = (name) => ({
        get: (defaults, cb) => { cb?.({ ...defaults }); return Promise.resolve({ ...defaults }); },
        set: (obj) => { writes.push([name, JSON.parse(JSON.stringify(obj))]); return Promise.resolve(); },
        remove: () => Promise.resolve(),
    });
    globalThis.chrome = {
        runtime: {
            id: "test", getURL: (p) => p, getManifest: () => ({ version: "0" }),
            sendMessage: (msg, cb) => { cb?.({ data: msg?.type === "SITE_ACCESS" ? { lists: SITE_LISTS } : msg?.type === "LIST_SERVER_TOOLS" ? SERVER_TOOLS : null }); return Promise.resolve({}); },
            onMessage: { addListener() {}, removeListener() {} },
        },
        permissions: { contains: (_q, cb) => { cb?.(true); return Promise.resolve(true); }, getAll: (cb) => { cb?.({ origins: [] }); return Promise.resolve({ origins: [] }); } },
        storage: { sync: area("sync"), local: area("local"), onChanged: { addListener() {}, removeListener() {} } },
    };
    ({ h, render } = require_("preact"));
    ({ SettingsPage, settingsTab } = await import("../src/chat/settings-page.tsx"));
    ({ Settings } = await import("../src/sidebar/settings/settings.tsx"));
    store = await import("../src/sidebar/store.ts");
    viewMode = await import("../src/chat/view-mode.tsx");
});

/** Draw the chat page's Settings sheet afresh on one of its tabs, with the extension's settings view handed to it. */
const show = async (tab) => {
    const root = doc.getElementById("root");
    render(null, root);
    settingsTab.value = tab;
    render(h(SettingsPage, { browser: h(Settings, { layout: "one-page" }), store: {} }), root);
    await tick();
    if (tab === "extension") {
        await until("the site lists' answer", () => root.querySelector('[data-setting="siteRequests"] input'));
        await until("the server tools' answer", () => [...root.querySelectorAll("button")].some((b) => b.textContent.includes("server tools")));
    }
    return root;
};

const words = (input) => input.closest("label").querySelector("span");

/** Every switch drawn, with the config key of its row or else the storage key of its display preference. */
const switchRows = (root) => [...root.querySelectorAll('input[role="switch"]')].map((input) => {
    const key = input.closest("[data-setting]:not([data-section])")?.getAttribute("data-setting");
    return { input, key, local: key ? undefined : LOCAL_ROWS[words(input).textContent] };
});

/** Draw the extension's settings from a config and the display preferences' signals. A utility model unless the config
 *  says otherwise, so the two rows gated on one are enabled; an uploaded-theme choice, so its row is drawn. */
const drawExtension = async (config, local = DRAWN_LOCAL) => {
    const { DEFAULT_CONFIG } = await import("../src/contract/contract-config.ts");
    store.config.value = { ...DEFAULT_CONFIG, utilityModel: "small", ...config };
    for (const key of Object.keys(config)) if (config[key] === undefined) delete store.config.value[key];
    store.codeTheme.value = "vscode";
    for (const [signal, value] of Object.values(local)) store[signal].value = value;
    return show("extension");
};

/** What each switch shows, by its config key or storage key. */
const shown = (root) => Object.fromEntries(switchRows(root).map((r) => [r.key ?? r.local, r.input.checked]));

// --- the chat page's settings: each switch shows its row's value ---

test("each switch shows the other value when its config or preference is the other way round", async () => {
    const config = Object.fromEntries(Object.entries(DRAWN).map(([k, v]) => [k, !v]));
    const local = Object.fromEntries(Object.entries(DRAWN_LOCAL).map(([k, [signal, v]]) => [k, [signal, !v]]));
    const root = await drawExtension(config, local);
    assert.deepEqual(shown(root), { ...config, ...Object.fromEntries(Object.entries(local).map(([k, [, v]]) => [k, v])) });
});

test("a config without the value: letting sites ask shows off; scrubbing what you send and the shell sandbox show on", async () => {
    const root = await drawExtension({ siteRequests: undefined, scrubPersonInput: undefined, shellSandbox: undefined });
    const now = shown(root);
    assert.deepEqual([now.siteRequests, now.scrubPersonInput, now.shellSandbox], [false, true, true]);
});

// --- the chat page's settings: a switch for each on/off setting, writing its own key ---

test("every switch on the chat page's settings writes exactly the key of its row, and drawing them writes nothing", async () => {
    writes.length = 0;
    const root = await drawExtension(DRAWN);
    assert.deepEqual(writes, [], "drawing the page writes nothing");

    const rows = switchRows(root);
    assert.deepEqual(rows.filter((r) => r.key).map((r) => r.key).sort(), [...CONFIG_ROWS].sort(), "a switch for each moved config row");
    assert.deepEqual(rows.filter((r) => !r.key).map((r) => r.local).sort(), Object.values(LOCAL_ROWS).sort(), "and for each display preference");
    assert.deepEqual(shown(root), { ...DRAWN, ml_code_theme_ui: true, ml_debug_outts: false, ml_debug_codelines: true, ml_debug_stats_tokens: false, ml_debug_stats_tps: true }, "each shows its row's value");

    for (const { input, key, local } of rows) {
        const name = key ?? local;
        assert.equal(input.disabled, false, `${name}: enabled`);
        assert.ok(input.matches(".switch"), `${name}: drawn with the switch's style`);
        for (const [how, el] of [["the switch", input], ["its words", words(input)]]) {
            const was = input.checked;
            writes.length = 0;
            el.click();
            await until(`${name}: a write from ${how}`, () => writes.length > 0);
            await tick();   // and room for a second write, which there must not be
            assert.equal(input.checked, !was, `${name}: a click on ${how} flips it`);
            assert.deepEqual(writes, [[key ? "sync" : "local", { [name]: !was }]], `${name}: a click on ${how} writes its key and nothing else`);
        }
    }
});

test("with no utility model, only the two rows gated on one are disabled, and a click on either writes nothing", async () => {
    const root = await drawExtension({ ...DRAWN, utilityModel: "" });
    const disabled = switchRows(root).filter((r) => r.key && r.input.disabled);
    assert.deepEqual(disabled.map((r) => r.key).sort(), ["autoTitles", "utilityForceCpu"]);
    for (const { input, key } of disabled) {
        for (const [how, el] of [["the switch", input], ["its words", words(input)]]) {
            writes.length = 0;
            el.click();
            await tick();
            assert.equal(input.checked, DRAWN[key], `${key}: a click on ${how} leaves it`);
            assert.deepEqual(writes, [], `${key}: a click on ${how} writes nothing`);
        }
    }
});

test("the server tool lists: a function is a switch row, and so is the Commander bundle's, which turns on and off", async () => {
    const root = await show("extension");
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("server tools")).click();
    await until("the list's boxes", () => root.querySelector(".srv-curate input"));
    const boxes = [...root.querySelectorAll(".srv-curate input")];
    assert.equal(boxes.length, 2, "Commander and the one function");
    const drawn = (box) => [box.type, box.getAttribute("role"), box.classList.contains("switch")];
    assert.deepEqual(drawn(root.querySelector(".srv-bundle-head input")), ["checkbox", "switch", true], "Commander");
    assert.deepEqual(drawn(root.querySelector(".srv-fn input")), ["checkbox", "switch", true], "the function");
    const head = () => root.querySelector(".srv-bundle-head input");
    for (const [on, stored] of [[true, ["weather"]], [false, []]]) {
        writes.length = 0;
        head().click();
        await tick();
        assert.deepEqual(writes, [["sync", { commanderServerTools: stored }]], `stored when turned ${on ? "on" : "off"}`);
        assert.equal(head().checked, on, "and drawn so");
    }
});

// --- the DevTools panel keeps its checkboxes ---

test("the DevTools panel's settings hold no switch; its on/off rows are plain checkboxes", async () => {
    const w = await loadSidebarWorld({ sync: { utilityModel: "small" }, siteLists: SITE_LISTS });
    await openSettings(w);
    const seen = new Set();
    for (const id of ["connection", "models", "appearance", "advanced", "permissions"]) {
        [...w.shadow.querySelectorAll(".set-tab")].find((b) => b.textContent.trim().toLowerCase() === id).click();
        await w.flush();
        // Its section draws nothing until the worker has answered with the site lists.
        if (id === "permissions") await until("the row for sites that ask", () => w.shadow.querySelector('[data-setting="siteRequests"]'));
        assert.equal(w.shadow.querySelectorAll('[role="switch"], .switch').length, 0, `${id}: no switch`);
        for (const row of w.shadow.querySelectorAll("[data-setting]:not([data-section])")) {
            const box = row.querySelector(':scope > input[type="checkbox"]');
            if (!box) continue;
            assert.equal(box.getAttributeNames().some((a) => a === "role" || a === "class"), false, "a bare checkbox");
            seen.add(row.getAttribute("data-setting"));
        }
    }
    assert.deepEqual([...seen].sort(), [...CONFIG_ROWS].sort(), "every moved row is there as a checkbox");
});

// --- "Group all tool calls", this page's own on/off row ---

test("Group all tool calls is a switch that flips its setting, and is disabled outside Calm view", async () => {
    viewMode.calm.value = true;
    store.groupAllTools.value = true;
    let root = await show("page");
    const sw = () => root.querySelector('input[role="switch"][aria-label="Group all tool calls"]');
    assert.equal(sw().checked, true);
    assert.equal(sw().disabled, false);
    sw().click(); await tick();
    assert.equal(store.groupAllTools.value, false);
    assert.equal(sw().checked, false);
    sw().click(); await tick();
    assert.equal(store.groupAllTools.value, true);

    viewMode.calm.value = false;
    await tick();
    assert.equal(sw().disabled, true);
    sw().click(); await tick();
    assert.equal(store.groupAllTools.value, true, "a disabled switch changes nothing");
    viewMode.calm.value = true;
});

test("Group all tool calls: a click on its words or on the line under them flips it, and does nothing outside Calm view", async () => {
    viewMode.calm.value = true;
    store.groupAllTools.value = true;
    const root = await show("page");
    const sw = root.querySelector('input[role="switch"][aria-label="Group all tool calls"]');
    const words = () => [...root.querySelectorAll(".chat-set-label")].find((x) => /Group all tool calls/.test(x.textContent)).querySelectorAll("span");
    assert.equal(words().length, 2);
    let on = true;
    for (const el of words()) {
        el.click(); await tick();
        on = !on;
        assert.deepEqual([store.groupAllTools.value, sw.checked], [on, on], el.textContent);
    }
    viewMode.calm.value = false;
    await tick();
    for (const el of words()) { el.click(); await tick(); assert.equal(store.groupAllTools.value, on, el.textContent); }
    viewMode.calm.value = true;
});

// --- "Show thinking in finished replies", this page's own on/off row ---

test("Show thinking in finished replies is a switch that flips its setting, with a hint per view, and is disabled outside Calm view", async () => {
    viewMode.calm.value = true;
    store.showThinking.value = false;
    const root = await show("page");
    const sw = root.querySelector('input[role="switch"][aria-label="Show thinking in finished replies"]');
    const hint = () => sw.closest(".chat-set-row").querySelector(".chat-set-hint").textContent;
    assert.equal(sw.checked, false);
    assert.equal(hint(), "While a reply is being written, its thinking always shows.");
    sw.click(); await tick();
    assert.equal(store.showThinking.value, true);
    sw.click(); await tick();
    assert.equal(store.showThinking.value, false);
    viewMode.calm.value = false;
    await tick();
    assert.equal(sw.disabled, true);
    assert.equal(hint(), "Only in Calm view. With Calm view off, thinking always shows.");
    sw.click(); await tick();
    assert.equal(store.showThinking.value, false, "a disabled switch changes nothing");
    viewMode.calm.value = true;
    store.showThinking.value = true;
});
