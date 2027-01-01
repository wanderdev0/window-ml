// trusted-window-ui-settings.test.mjs — what the proposal cards, the settings, the backup and archive sections and the smaller controls say made each decision.
//
// The worlds and the person's events are tests/trusted-window-ui-harness.mjs; the gate, composer and write rows are
// tests/trusted-window-ui.test.mjs.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { webcrypto } from "node:crypto";

import { encryptFile } from "../src/backup/backup-format.ts";
import { adoptKeyring, idbKeyringStore, loadKeyring, setupKeyring } from "../src/backup/backup-keyring.ts";

import { T, REFUSED, WORKER, fire, mouse, keydown, press, assertMade, until, turns, ui, gated, nested, decked, unheld, settled, pressRows, approval, settings, decides, section } from "./trusted-window-ui-harness.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds } = require("./helpers");
const { agentStart, agentStep, agentResult, openSettings, actInCard } = require("./sidebar-helpers");
const { JSDOM } = require("jsdom");
const { IDBFactory } = require("fake-indexeddb");

after(closeSidebarWorlds);

const KINDS = ["pointer", "key"];
const spoken = (by) => (by === "key" ? "a key" : "the pointer");
const sent = (type, has = () => true) => (u) => u.ofType(type).find((m) => has(m.payload || {}));

/**
 * Change what a select, radio or box holds as a person does: the press or the key first, then the change it makes, which
 * names no input of its own. Returns the press.
 */
function change(win, el, by, apply) {
    const ev = by === "pointer" ? mouse(win, el, "pointerdown") : keydown(win, el, "ArrowDown");
    apply(el);
    fire(el, new win.Event("change", { bubbles: true }));
    return ev;
}

// --- the proposal cards, answered on the card itself ---

const PROPOSALS = {
    "a policy proposal": { yes: "Accept", tool: "propose_policy", arguments: { x: 1 }, renderIn: { type: "code", text: "return true; // POLICY-DRAFT", lang: "javascript", note: "n", rules: [{ effect: "allow", source: "return true;", note: "a" }] } },
    "a setting proposal": { tool: "change_setting", arguments: { key: "autoTitles" }, renderIn: { type: "setting", key: "autoTitles", name: "SETTING-DRAFT", class: "ordinary", from: true, to: false, synced: true } },
    "a manifest proposal": { tool: "propose_manifest", arguments: { x: 1 }, renderIn: { type: "code", text: "{ \"program\": \"MANIFEST-DRAFT\" }", lang: "json" } },
};
for (const [name, { yes = "Approve", ...step }] of Object.entries(PROPOSALS)) {
    const mark = /[A-Z]+-DRAFT/.exec(JSON.stringify(step))[0];
    for (const [label, decision] of [[yes, true], ["Deny", false]]) {
        pressRows([{
            name: `${name} on the card, ${label}`,
            world: async () => {
                const u = await gated({ card: true, step });
                await until(() => u.doc.body.textContent.includes(mark), "the proposal to be drawn");
                return u;
            },
            control: (u) => u.button(label, ".card-foot"),
            msg: (u) => u.toHost("approval").find((m) => m.decision === decision),
        }]);
    }
}

// --- the policy page ---

const POLICY = { id: "p1", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => false", label: "mine", origin: "person", created: 1 };
const HIDING = { id: "f1", scope: "global", consumer: "files", effect: "hide", source: "*.env", label: "envfiles", origin: "person", created: 1 };
const BUILTIN = { label: "built-in default", source: "(c) => false" };
const policyView = { data: { global: [POLICY, HIDING], runs: [], builtin: BUILTIN, broken: {} } };
const policies = async ({ refuseRemove = false } = {}) => {
    const u = await settings("Permissions", { answer: (m) => (m.type !== "POLICIES" ? undefined
        : refuseRemove && m.payload.op === "removeFiles" && !m.payload.confirm ? { error: "confirm", data: { exposes: [] } } : policyView) });
    await u.el("button[aria-label='Remove policy mine']");
    return u;
};
const op = (name, confirm) => sent("POLICIES", (p) => p.op === name && (confirm === undefined || p.confirm === confirm));
pressRows([
    { name: "a policy added (POLICIES add)", world: async () => {
        const u = await policies();
        (await u.button("Add policy")).click();
        await u.el(".chat-dialog");
        return u;
    }, control: (u) => u.button("Add", ".chat-dialog"), msg: op("add") },
    { name: "a policy's edit saved (POLICIES edit)", world: async () => {
        const u = await policies();
        (await u.button("Edit", ".pol-row")).click();
        const effect = await u.el(".chat-dialog select");
        change(u.win, effect, "pointer", (el) => { el.value = "deny"; });
        await u.w.flush();
        return u;
    }, control: (u) => u.button("Save"), msg: op("edit") },
    { name: "a hiding rule added (POLICIES addFiles)", world: async () => {
        const u = await policies();
        (await u.button("Add hiding rule")).click();
        await u.type(await u.el(".chat-dialog textarea"), "/x/*.env");
        return u;
    }, control: (u) => u.button("Add", ".chat-dialog"), msg: op("addFiles") },
    { name: "a hiding rule removed (POLICIES removeFiles)", world: policies, control: (u) => u.el("button[aria-label='Remove hiding rule envfiles']"), msg: op("removeFiles", false) },
    { name: "a hiding rule's removal confirmed", world: async () => {
        const u = await policies({ refuseRemove: true });
        (await u.el("button[aria-label='Remove hiding rule envfiles']")).click();
        await u.el(".pol-confirm");
        return u;
    }, control: (u) => u.button("Remove", ".pol-confirm"), msg: op("removeFiles", true) },
]);

// --- the policy dialogs' other controls ---
//
// Add is the rows "a policy added" and "a hiding rule added" above, Save is "a policy's edit saved" (which also chooses
// "What it does" in a policy dialog), and "Path or pattern" is typed in "a hiding rule added".

/** The control under this label in the open dialog. */
const boxed = (u, label) => until(() => u.$$(".chat-dialog .pol-field").find((l) => l.querySelector("span").textContent === label)?.querySelector("select, input, textarea"), `the ${label} field`);
const changes = (u) => u.ofType("POLICIES").filter((m) => m.payload.op);
const opened = (button, within) => async () => {
    const u = await policies();
    (await u.button(button, within)).click();
    await u.el(".chat-dialog");
    return u;
};

// An opener and a Cancel send nothing: the row holds that the person's press works them and changes no policy.
for (const [name, world, label, within, drawn] of [
    ["\"Add policy\" opens its dialog", policies, "Add policy", "", true],
    ["\"Add hiding rule\" opens its dialog", policies, "Add hiding rule", "", true],
    ["Cancel in \"Add policy\"", opened("Add policy"), "Cancel", ".chat-dialog", false],
    ["Cancel in \"Add hiding rule\"", opened("Add hiding rule"), "Cancel", ".chat-dialog", false],
    ["Cancel in \"Edit policy\"", opened("Edit", ".pol-row"), "Cancel", ".chat-dialog", false],
]) {
    for (const by of KINDS) {
        test(`${name}, by ${spoken(by)}: no policy is changed`, T, async () => {
            const u = await world();
            press(u.win, await u.button(label, within), by);
            await until(() => !!u.$(".chat-dialog") === drawn, drawn ? "the dialog" : "the dialog to close");
            await settled(u);
            assert.equal(changes(u).length, 0);
            u.win.close();
        });
    }
}

// A field sends nothing by itself: what the person put in it goes with the Add, which says what made it.
for (const [label, button, name, value, put] of [
    ["Label", "Add policy", "label", "typed label", "type"],
    ["Rule", "Add policy", "source", "(c) => c.host === \"typed.test\"", "type"],
    ["Applies to", "Add policy", "consumer", "sh", "choose"],
    ["What it does", "Add hiding rule", "effect", "show", "choose"],
]) {
    for (const by of KINDS) {
        test(`"${label}" in "${button}", then Add by ${spoken(by)}: the Add carries it and says what made it`, T, async () => {
            const u = await opened(button)();
            if (button === "Add hiding rule") await u.type(await boxed(u, "Path or pattern"), "/x/*.env");
            const field = await boxed(u, label);
            if (put === "choose") change(u.win, field, by, (el) => { el.value = value; });
            else { keydown(u.win, field, "a"); field.value = value; fire(field, new u.win.Event("input", { bubbles: true })); }
            await u.w.flush();
            const ev = press(u.win, await u.button("Add", ".chat-dialog"), by);
            const m = await until(() => changes(u)[0], "the add");
            assert.equal(m.payload[name], value);
            assertMade(u.win, m, by, ev);
            await settled(u);
            u.win.close();
        });
    }
}

// The link on a page tool's ask fills the add form and decides nothing: the Add that follows is what says who made it.
for (const by of KINDS) {
    test(`a page ask's "Make a policy from this", then Add: nothing is decided by the link, and the Add says ${spoken(by)} made it`, T, async () => {
        const u = await nested({ card: false, ask: { kind: "page", facts: { origin: "https://shop.example", tool: "add_item", builtinName: false, args: {}, secrets: [],
            rule: { consumer: "page", origin: "https://shop.example", tool: "add_item", descriptor: "a".repeat(64) } } } });
        u.answer = (m) => (m.type === "POLICIES" ? policyView : undefined);
        const link = await u.el(".page-ask-link");
        press(u.win, link, by);
        await until(() => u.$$(".chat-dialog select")[1]?.value === "page", "the add dialog to hold the ask's rule");
        const add = await u.button("Add", ".chat-dialog");
        await turns();
        assert.equal(u.ofType("POLICIES").filter((m) => m.payload.op).length, 0, "the link changed a policy");
        assert.equal(u.toHost("approval").length, 0, "the link answered the ask");
        const ev = press(u.win, add, by);
        const m = await until(() => op("add")(u), "the add");
        assert.equal(m.payload.consumer, "page", "the form holds the ask's rule");
        assertMade(u.win, m, by, ev);
        await settled(u);
        u.win.close();
    });
}

// --- secrets and manifests ---

const MANIFEST = { id: "man-1", scope: "global", manifest: { program: "git", version: { range: "*", args: [], pattern: "" }, command: { effects: ["read"], paths: "operands", flags: {} } }, origin: "person", created: 1 };
const advanced = async () => {
    const u = await settings("Advanced", {
        answer: (m) => (m.type === "MANIFESTS" ? { data: { global: [MANIFEST], workspace: [], shipped: [] } }
            : m.type === "SECRET_REGISTRY" ? { data: { names: [], count: 0 } } : undefined),
    });
    return u;
};
pressRows([
    { name: "a secret added (SECRET_REGISTRY add)", world: async () => {
        const u = await advanced();
        (await u.button("Add secret")).click();
        await u.type(await u.el(".secrets-name"), "NEW_TOKEN");
        await u.type(await u.el(".secrets-value"), "abcdefgh12345678");
        return u;
    }, control: (u) => u.button("Add", ".chat-dialog"), msg: sent("SECRET_REGISTRY", (p) => p.op === "add") },
    { name: "a manifest removed (MANIFESTS remove)", world: advanced, control: (u) => u.el("button[aria-label='Remove the manifest for git']"), msg: sent("MANIFESTS", (p) => p.op === "remove") },
]);

// Enter in either box of the add dialog adds, so each box says a key made it.
for (const [box, field] of [["Name", ".secrets-name"], ["Value", ".secrets-value"]]) {
    test(`a secret added by Enter in the ${box} box (SECRET_REGISTRY add): by a key`, T, async () => {
        const u = await advanced();
        (await u.button("Add secret")).click();
        await u.type(await u.el(".secrets-name"), "NEW_TOKEN");
        await u.type(await u.el(".secrets-value"), "abcdefgh12345678");
        const ev = keydown(u.win, u.$(field), "Enter");
        assertMade(u.win, await until(() => sent("SECRET_REGISTRY", (p) => p.op === "add")(u), "the add"), "key", ev);
        await settled(u);
        u.win.close();
    });
}

// "Add secret", the eye and Cancel decide nothing: the Add that follows is what says who made it.
for (const by of KINDS) {
    test(`Add secret, the eye and Cancel send no change, and the Add after them says ${spoken(by)} made it`, T, async () => {
        const u = await advanced();
        const changes = () => u.ofType("SECRET_REGISTRY").filter((m) => m.payload.op).length + u.ofType("MAY_DECIDE").length;
        const had = changes();
        const open = async () => {
            press(u.win, await u.button("Add secret"), by);
            await u.el(".chat-dialog .secrets-name");
        };
        await open();
        await u.type(await u.el(".secrets-name"), "NEW_TOKEN");
        await u.type(await u.el(".secrets-value"), "abcdefgh12345678");
        press(u.win, await u.el(".chat-dialog .secret-eye"), by);
        await until(() => u.$(".secrets-value").type === "text", "the eye to show the value");
        press(u.win, await u.button("Cancel", ".chat-dialog"), by);
        await until(() => !u.$(".chat-dialog"), "the dialog to close");
        await turns();
        assert.equal(changes(), had, "one of them decided something");
        await open();
        await u.type(await u.el(".secrets-name"), "NEW_TOKEN");
        await u.type(await u.el(".secrets-value"), "abcdefgh12345678");
        const ev = press(u.win, await u.button("Add", ".chat-dialog"), by);
        assertMade(u.win, await until(() => sent("SECRET_REGISTRY", (p) => p.op === "add")(u), "the add"), by, ev);
        await settled(u);
        u.win.close();
    });
}

// --- the sites waiting for an answer, and the lists of sites ---

const waiting = (over) => ({ origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: 1, state: "pending", asks: 1, allowed: false, ...over });
const EMPTY = { always: [], session: [], denied: [], agents: {}, selfApprove: [] };
const requesting = async (over) => {
    const u = await settings("Permissions", { siteLists: EMPTY, accessRequests: () => ({ data: { requests: [waiting(over)] } }) });
    await u.el(".req-row");
    return u;
};
const answered = (kind, answer) => sent("ACCESS_REQUESTS", (p) => p.decision?.kind === kind && p.decision?.answer === answer);
const reviewing = async () => {
    const u = await requesting({ kind: "selfApprove", allowed: true });
    (await u.button("Review", ".req-row")).click();
    await until(() => { const b = u.$(".req-allow"); return b && !b.disabled; }, "the confirmation's Allow to be taken");
    return u;
};
for (const [name, world, label, kind, answer] of [
    ["Allow until browser restarts", () => requesting(), "Allow until browser restarts", "access", "session"],
    ["Deny", () => requesting(), "Deny", "access", "deny"],
    ["Let it start agents, for an allowed site", () => requesting({ agents: true, allowed: true }), "Let it start agents", "access", "agents"],
    ["Deny, for an allowed site", () => requesting({ agents: true, allowed: true }), "Deny", "access", "deny"],
    ["self-approval, Allow after Review", reviewing, "Allow", "selfApprove", "allow"],
    ["self-approval, Deny after Review", reviewing, "Deny", "selfApprove", "deny"],
]) {
    pressRows([{ name: `a waiting site request, ${name}`, world,
        control: (u) => u.button(label, answer === "allow" || kind === "selfApprove" ? ".req-confirm" : ".req-row"), msg: answered(kind, answer) }]);
}

const listed = async () => {
    const u = await settings("Permissions", { siteLists: { ...EMPTY, always: ["https://a.example"], denied: ["https://d.example"], visible: ["https://v.example"] } });
    await until(() => u.$("button[aria-label='Revoke https://a.example']"), "the lists");
    return u;
};
const edited = (name) => sent("SITE_ACCESS", (p) => p.edit?.op === name);
pressRows([
    { name: "a site revoked (SITE_ACCESS revoke)", world: listed, control: (u) => u.el("button[aria-label='Revoke https://a.example']"), msg: edited("revoke") },
    { name: "a site no longer denied (SITE_ACCESS undeny)", world: listed, control: (u) => u.el("button[aria-label='Stop denying https://d.example']"), msg: edited("undeny") },
    { name: "window.ml hidden from a site (SITE_ACCESS visible)", world: listed, control: (u) => u.el("button[aria-label='Hide window.ml from https://v.example']"), msg: edited("visible") },
]);
for (const [name, label, value, type] of [
    ["how long a site may use window.ml", "How long https://a.example may use window.ml", "session", "allow"],
    ["whether a site may start agents", "Whether https://a.example may start agents", null, "agents"],
]) {
    for (const by of KINDS) {
        test(`${name}, chosen by ${spoken(by)}`, T, async () => {
            const u = await listed();
            const select = await u.el(`select[aria-label='${label}']`);
            const other = value ?? [...select.options].find((o) => o.value !== select.value).value;
            const ev = change(u.win, select, by, (el) => { el.value = other; });
            assertMade(u.win, await until(() => edited(type)(u), "the edit"), by, ev);
            await settled(u);
            u.win.close();
        });
    }
}

// --- an arrival's answer, the deck's note, the step budget ---

for (const card of [true, false]) {
    for (const [label, decision] of [["Go back", true], ["End run", false]]) {
        pressRows([{ name: `an arrival ${card ? "on the card" : "in the transcript"}, ${label}`,
            world: () => nested({ card, ask: { kind: "arrival-denied", facts: { url: "https://held.example/" } } }),
            control: (u) => u.button(label, ".ask"), msg: (u) => u.toHost("approval").find((m) => m.decision === decision) }]);
    }
}
for (const [key, decision] of [["Enter", true], ["Escape", false]]) {
    test(`an arrival on the card, ${key}: by a key`, T, async () => {
        const u = await nested({ card: true, ask: { kind: "arrival-denied", facts: { url: "https://held.example/" } } });
        await u.button("End run", ".ask");
        await actInCard(u.win);
        const ev = keydown(u.win, u.win.document.body, key);
        const m = await until(() => approval(u), "the answer");
        assert.equal(m.decision, decision);
        assertMade(u.win, m, "key", ev);
        await settled(u);
        u.win.close();
    });
}

pressRows([{
    name: "task ask deck, deny with a note",
    world: async () => {
        const u = await decked();
        await unheld(u);
        (await u.el(".task-ask-card .appr-deny-more")).click();
        await u.type(await u.el("textarea.appr-say"), "use the other page");
        return u;
    },
    control: (u) => u.button("Deny with this"),
    msg: (u) => u.toHost("approval").find((m) => m.feedback === "use the other page"),
}]);

const capped = async (card) => {
    const u = await ui({ card });
    await u.w.dispatch(agentStart("f1", "task"));
    await u.w.dispatch(agentResult("f1", "done", 1, true));
    await u.w.flush();
    if (!card) { await u.row(); await u.w.flush(); }
    (await u.el(".continue-more")).click();
    await u.el(".ctx-menu button");
    return u;
};
for (const card of [true, false]) {
    pressRows([{ name: `Continue's budget menu ${card ? "on the card" : "in the transcript"}, a budget picked`, world: () => capped(card),
        control: (u) => u.button("+", ".ctx-menu"), msg: (u) => u.toHost("continueRun").find((m) => m.maxSteps) }]);
}

// --- a step's edits row ---

const edits = async () => {
    const u = await ui({});
    await u.w.dispatch(agentStart("e1", "task"));
    await u.w.dispatch(agentStep("e1", 1, { seq: 0, tool: "python_exec", arguments: { code: "x" }, result: "ok",
        edits: { files: [{ path: "agent/a.py", change: "edited", before: 1, after: 2, rows: [{ kind: "add", text: "x = 2", b: 1 }] }] } }));
    await u.w.dispatch(agentResult("e1", "done", 1));
    await u.row();
    await u.w.flush();
    const opened = () => u.$(".stedits-path");
    if (!opened()) { const head = u.$(".astep.tool .astep-head"); if (head) { head.click(); await u.w.flush(); } }
    if (!opened()) { (await u.el(".stedits button, .stedits-head, .stedits [role='button']")).click(); await u.w.flush(); }
    await until(opened, "the file's name");
    return u;
};
for (const by of KINDS) {
    test(`an edits row's file name, ${by === "key" ? "Enter" : "a modified click"}: the chat page is asked to open it, by ${spoken(by)}`, T, async () => {
        const u = await edits();
        const name = u.$(".stedits-path");
        const ev = by === "key" ? keydown(u.win, name, "Enter")
            : (mouse(u.win, name, "pointerdown"), fire(name, new u.win.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ctrlKey: true, metaKey: true })));
        const m = await until(() => sent("OPEN_CHAT_PAGE", (p) => p.file)(u), "the message");
        assertMade(u.win, m, by, ev);
        await settled(u);
        u.win.close();
    });
}

// --- the Python bench: its keys and its Reset ---

const bench = async () => {
    const u = await ui({ local: { ml_bench_open: true }, pythonExec: (p) => (p.persist ? { ok: true, value: 1, stdout: "", bench: { id: "k1", vars: [{ name: "x", type: "int" }] } } : { ok: true }) });
    await u.button("Run");
    return u;
};
const ran = sent("PYTHON_EXEC", (p) => p.persist);
for (const [mod, init] of [["Ctrl", { ctrlKey: true }], ["Cmd", { metaKey: true }]]) {
    test(`Python bench, ${mod}+Enter: by a key`, T, async () => {
        const u = await bench();
        const ev = keydown(u.win, await u.el(".bench"), "Enter", init);
        assertMade(u.win, await until(() => ran(u), "the run"), "key", ev);
        await settled(u);
        u.win.close();
    });
}
pressRows([{ name: "Python bench, Reset the variables", world: async () => {
    const u = await bench();
    (await u.button("Run")).click();
    (await u.button("variables")).click();
    await until(() => { const b = u.$(".bench-env-reset"); return b && !b.disabled; }, "a kept variable");
    return u;
}, control: (u) => u.el(".bench-env-reset"), msg: sent("PYTHON_EXEC", (p) => p.benchReset) }]);

// --- backup: make, restore ---

/** An origin-private file system of two slots, held in memory. */
function privateFiles(win) {
    const files = new Map();
    const fileOf = (name) => new File([files.get(name) ?? ""], name);
    const root = {
        getFileHandle: async (name, o) => {
            if (!files.has(name) && !o?.create) throw Object.assign(new Error("none"), { name: "NotFoundError" });
            return {
                getFile: async () => fileOf(name),
                createWritable: async () => new WritableStream({ write: (chunk) => void files.set(name, chunk) }),
            };
        },
        removeEntry: async (name) => void files.delete(name),
    };
    Object.defineProperty(win.navigator, "storage", { configurable: true, value: { getDirectory: async () => root } });
    return files;
}

/** Every record of every database `factory` holds, as text. */
async function dump(factory) {
    const out = [];
    const wait = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    for (const { name } of await factory.databases()) {
        const db = await wait(factory.open(name));
        for (const store of db.objectStoreNames) {
            const os = db.transaction(store).objectStore(store);
            const [keys, values] = await Promise.all([wait(os.getAllKeys()), wait(os.getAll())]);
            out.push([name, store, keys, values]);
        }
        db.close();
    }
    return JSON.stringify(out, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v));
}

/** The settings tab that holds the archive folder and Backup and restore, with a database and private files of its own. */
async function storageTab({ answer, picker = false, factory = new IDBFactory() } = {}) {
    const u = await ui({ answer, indexedDB: factory, sync: { sessionArchive: true } });
    u.factory = factory;
    Object.defineProperty(u.win, "crypto", { configurable: true, value: webcrypto });
    u.files = privateFiles(u.win);
    if (picker) u.win.showDirectoryPicker = async () => ({ kind: "directory", name: "arch" });
    await openSettings(u.w, "Appearance");
    if (!u.$(".bk-root")) await openSettings(u.w, "Advanced");
    await u.w.flush();
    return u;
}

/** Make the next file chooser hand over `file`, as a person picking it. */
function choosing(u, file) {
    u.win.HTMLInputElement.prototype.click = function () {
        if (this.type !== "file") return;
        Object.defineProperty(this, "files", { configurable: true, value: [file] });
        this.onchange?.();
    };
}

const OFFER = { plan: null, contents: { sessions: 1, newSessions: 1, adding: [{ hash: "h1", title: "s", createdTs: 1, bytes: 1 }], more: 0, digest: "d" } };
const backupAnswer = (offer = () => ({ data: OFFER })) => (m) => (m.type !== "BACKUP" ? undefined
    : m.payload.action === "create" ? { data: { size: 1, sessions: 1, form: m.payload.form, apiKeyOmitted: true, unclassified: [] } }
    : m.payload.action === "offer" ? offer(m.payload) : { data: { sessionsAdded: 1, written: { sync: [], local: [] } } });
const backup = (action) => sent("BACKUP", (p) => p.action === action);

pressRows([{ name: "a plain backup made (BACKUP create)", world: async () => {
    const u = await storageTab({ answer: backupAnswer() });
    const plain = await until(() => u.$$(".bk-choices label").find((l) => l.textContent.includes("Plain SQLite")), "the plain form");
    change(u.win, plain.querySelector("input"), "pointer", (el) => { el.checked = true; });
    await u.w.flush();
    return u;
}, control: (u) => u.button("Make a backup", ".bk-actions"), msg: backup("create") }]);

const picking = async (answer = backupAnswer()) => {
    const u = await storageTab({ answer });
    choosing(u, new File(["not a real database"], "b.sqlite"));
    await u.button("Restore from a file");
    return u;
};
pressRows([
    { name: "a backup picked to restore (BACKUP offer)", world: () => picking(), control: (u) => u.button("Restore from a file"), msg: backup("offer") },
    { name: "a backup restored (BACKUP restore)", world: async () => {
        const u = await picking();
        (await u.button("Restore from a file")).click();
        await u.el(".bk-preview-root");
        return u;
    }, control: (u) => u.button("Restore", ".bk-preview-root .bk-actions"), msg: backup("restore") },
    { name: "a backup unlocked with its passphrase (BACKUP offer)", world: async () => {
        const u = await picking(backupAnswer((p) => (p.secret ? { data: OFFER } : { error: "locked", reason: "needs-key" })));
        (await u.button("Restore from a file")).click();
        await u.button("Unlock");
        const field = await until(() => u.$$("input[type=password]").at(-1), "the passphrase field");
        await u.type(field, "correct horse battery staple");
        return u;
    }, control: (u) => u.button("Unlock"), msg: sent("BACKUP", (p) => p.action === "offer" && p.secret) },
]);

// --- the archive folder ---

const folder = (over) => ({ state: "connected", name: "arch", form: "plain", lastSync: 1, keyring: { set: false }, pending: 0, ...over });
const folderAnswer = (report, survey = {}) => (m) => (m.type !== "ARCHIVE_FOLDER" ? undefined
    : { data: m.payload.action === "survey" ? { ...folder(), ...survey } : report });
/** `holding(factory)` fills the browser's database before the section reads it, and returns the report that says so. */
const archiveTab = async (report, survey, picker = true, holding) => {
    const factory = new IDBFactory();
    const u = await storageTab({ answer: folderAnswer(holding ? await holding(factory) : report, survey), picker, factory });
    await u.el(".arch");
    return u;
};
const folderMsg = (action) => sent("ARCHIVE_FOLDER", (p) => p.action === action);
const none = { state: "none", form: null, keyring: { set: false } };
const foundFiles = async () => {
    const u = await archiveTab(none, { found: { files: 2, first: "2026-01", last: "2026-02" } });
    (await u.button("Pick a folder", ".arch")).click();
    await u.button("Start fresh", ".arch");
    return u;
};
pressRows([
    { name: "archive folder, Pick a folder (survey)", world: () => archiveTab(none), control: (u) => u.button("Pick a folder", ".arch"), msg: folderMsg("survey") },
    { name: "archive folder, a new folder picked (picked)", world: () => archiveTab(none), control: (u) => u.button("Pick a folder", ".arch"), msg: folderMsg("picked") },
    { name: "archive folder, Import them and use this folder", world: foundFiles, control: (u) => u.button("Import them", ".arch"), msg: folderMsg("picked") },
    { name: "archive folder, Start fresh", world: foundFiles, control: (u) => u.button("Start fresh", ".arch"), msg: folderMsg("fresh") },
    { name: "archive folder, Write now", world: () => archiveTab(folder()), control: (u) => u.button("Write now", ".arch"), msg: folderMsg("sync") },
    { name: "archive folder, Import from this folder", world: () => archiveTab(folder()), control: (u) => u.button("Import from this folder", ".arch"), msg: folderMsg("import") },
    { name: "archive folder, Change folder", world: () => archiveTab(folder()), control: (u) => u.button("Change folder", ".arch"), msg: folderMsg("survey") },
    { name: "archive folder, the month files' form chosen", world: async () => {
        const u = await archiveTab(folder());
        const other = await until(() => u.$$(".arch label").find((l) => l.textContent.includes("ompressed")), "the other form");
        change(u.win, other.querySelector("input"), "pointer", (el) => { el.checked = true; });
        await u.w.flush();
        return u;
    }, control: (u) => u.button("Switch to", ".arch"), msg: folderMsg("form") },
]);

for (const by of KINDS) {
    test(`archive folder, Reconnect: the write after the browser's prompt says ${spoken(by)} made it`, T, async () => {
        const u = await archiveTab(folder({ state: "needs-grant" }));
        // A stored handle is a copy, which keeps no methods: every object answers the permission prompt while this row runs.
        Object.defineProperty(Object.prototype, "requestPermission", { configurable: true, writable: true, value: async () => "granted" });
        try {
            await new Promise((resolve, reject) => {
                const open = u.factory.open("ml-archive-folder", 1);
                open.onupgradeneeded = () => open.result.createObjectStore("h");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const t = open.result.transaction("h", "readwrite");
                    t.objectStore("h").put({ name: "arch" }, "dir");
                    t.oncomplete = () => { open.result.close(); resolve(); };
                };
            });
            const ev = press(u.win, await u.button("Reconnect", ".arch"), by);
            assertMade(u.win, await until(() => folderMsg("sync")(u), "the write"), by, ev);
        } finally {
            delete Object.prototype.requestPermission;
            await settled(u);
            u.win.close();
        }
    });
}

// --- what the backup and archive sections write themselves ---

/**
 * A control whose press writes this browser's database from the frame: it asks the worker first, and a refusal writes
 * nothing. Pressed again with the worker letting it, it writes: the control of the refusal. `arrange` builds the world and
 * returns it with the control.
 */
function ownWriteRow(name, arrange) {
    test(`${name}: the worker is asked, and nothing is written when it refuses`, T, async () => {
        const { u, control, undo } = await arrange(), given = u.answer;
        u.answer = ((prior) => (m) => (m.type === "MAY_DECIDE" ? WORKER.refuses() : prior(m)))(u.answer);
        const before = await dump(u.factory);
        try {
            const button = await control();
            const had = u.ofType("MAY_DECIDE").length;   // the world may have asked while it was built
            const ev = press(u.win, button, "pointer");
            const asked = () => u.ofType("MAY_DECIDE")[had];
            let written = false;
            for (let i = 0; i < 200 && !asked() && !written; i++) {
                await new Promise((r) => setTimeout(r, 10));
                written = (await dump(u.factory)) !== before;
            }
            const said = u.$(".arch-msg")?.textContent;
            assert.ok(asked(), `the worker is not asked${written ? ", and the database was written" : ""}${said ? `; the section says "${said}"` : ""}`);
            assertMade(u.win, asked(), "pointer", ev);
            await turns();
            assert.equal(await dump(u.factory), before, `written although refused (${REFUSED})`);
            u.answer = given;
            press(u.win, await control(), "pointer");
            let now = before;
            for (let i = 0; i < 500 && now === before; i++) { await new Promise((r) => setTimeout(r, 10)); now = await dump(u.factory); }
            assert.notEqual(now, before, `control: with the worker letting it, it is written; the section says "${u.$(".arch-msg")?.textContent}"`);
        } finally {
            undo?.();
            await settled(u);
            u.win.close();
        }
    });
}

const PHRASE = "correct horse battery staple";
/** The set-up of a backup key, walked to its last step. */
async function settingUp() {
    const u = await storageTab({ answer: backupAnswer() });
    (await u.button("Set up encr", ".bk-actions")).click();
    await until(() => u.$$("input[type=password]").length >= 2, "the passphrase fields");
    for (const field of u.$$("input[type=password]")) await u.type(field, PHRASE);
    (await u.button("Continue")).click();
    await u.button("I have saved it");
    const groups = () => u.$$(".bk-group").map((e) => e.textContent.trim());
    const shown = await until(() => (groups().length ? groups() : null), "the recovery key");
    (await u.button("I have saved it")).click();
    const field = await u.el("input.bk-mono");
    const asked = Number(/(\d+)/.exec(field.closest("label").textContent)[1]);
    await u.type(field, shown[asked - 1]);
    return u;
}
ownWriteRow("backup set-up, Finish set-up", async () => { const u = await settingUp(); return { u, control: () => u.button("Finish set-up") }; });

/** The same, finished, so this browser holds a backup key. */
async function keyed() {
    const u = await settingUp();
    (await u.button("Finish set-up")).click();
    await until(() => u.$$("button").some((b) => b.textContent.includes("Change passphrase")), "the key to be kept", 2000);
    return u;
}
ownWriteRow("backup, Change passphrase", async () => {
    const u = await keyed();
    const change_ = await u.button("Change passphrase");
    const fields = () => [...change_.closest(".bk, .bk-actions").parentElement.querySelectorAll("input[type=password]")];
    await until(() => fields().length >= 3, "the three fields");
    for (const [i, field] of fields().entries()) await u.type(field, i === 0 ? PHRASE : `${PHRASE} again`);
    return { u, control: () => change_ };
});
/** Put a picked folder in the browser's database. */
async function keepFolder(u) {
    await new Promise((resolve, reject) => {
        const open = u.factory.open("ml-archive-folder", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("h");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const t = open.result.transaction("h", "readwrite");
            t.objectStore("h").put({ name: "arch" }, "dir");
            t.oncomplete = () => { open.result.close(); resolve(); };
        };
    });
}
ownWriteRow("archive folder, Stop using this folder", async () => {
    const u = await archiveTab(folder());
    await keepFolder(u);
    return { u, control: () => u.button("Stop using this folder", ".arch") };
});
ownWriteRow("archive folder, Forget this key", async () => {
    const other = await otherInstall();
    const u = await archiveTab(null, undefined, true, async (factory) => {
        const own = idbKeyringStore(factory);
        const { keyId } = await setupKeyring(own, "this install's passphrase", CHEAP);
        await adoptKeyring(own, other.file, { passphrase: PHRASE });
        return folder({ keyring: { set: true, keyId: other.keyId, retired: [{ keyId, retiredAt: 1 }] } });
    });
    // The section draws, then reads the folder's pin, whose first open creates this database: the row's first dump waits for it.
    const made = async () => (await u.factory.databases()).some((d) => d.name === "ml-archive-folder");
    for (let i = 0; !(await made()); i++) {   // `until` does not await what it polls
        assert.ok(i < 600, "timed out waiting for the folder's database");
        await new Promise((r) => setTimeout(r, 5));
    }
    // Its confirmation closes when it is answered, so each press opens it.
    return { u, control: async () => { (await u.button("Forget", ".arch")).click(); return u.button("Forget this key", ".arch"); } };
});

/** A cheap derivation: these rows are not about its cost. */
const CHEAP = { argon: { m: 64, t: 1, p: 1 } };
/** Another install's key and a file sealed under it, which `PHRASE` opens. */
async function otherInstall() {
    const store = idbKeyringStore(new IDBFactory());
    const { keyId } = await setupKeyring(store, PHRASE, CHEAP);
    return { keyId, file: await encryptFile(new TextEncoder().encode("SQLite format 3\0 and some pages"), await loadKeyring(store), { kind: "backup" }) };
}
ownWriteRow("backup restored, Use this backup's key", async () => {
    const { file } = await otherInstall();
    const u = await storageTab({ answer: backupAnswer((p) => (p.secret ? { data: OFFER } : { error: "locked", reason: "needs-key" })) });
    choosing(u, new File([file], "b.wmlbak"));
    (await u.button("Restore from a file")).click();
    await u.button("Unlock");
    await u.type(await until(() => u.$$("input[type=password]").at(-1), "the passphrase field"), PHRASE);
    (await u.button("Unlock")).click();
    await u.el(".bk-preview-root");
    (await u.button("Restore", ".bk-preview-root .bk-actions")).click();
    return { u, control: () => u.button("Use this backup's key on this install") };
});
ownWriteRow("archive folder, Use this folder's key", async () => {
    const { file, keyId } = await otherInstall();
    const u = await archiveTab(folder({ form: "encrypted", skipped: [{ month: "2026-01", reason: "needs-key", keyId }] }));
    await keepFolder(u);
    // The stored handle is a copy, which keeps no methods: every object answers for it while the row runs.
    const methods = { queryPermission: async () => "granted", getFileHandle: async () => ({ getFile: async () => new File([file], "2026-01.wmlbak") }) };
    for (const [name, value] of Object.entries(methods)) Object.defineProperty(Object.prototype, name, { configurable: true, writable: true, value });
    const undo = () => { for (const name of Object.keys(methods)) delete Object.prototype[name]; };
    try {
        await u.type(await u.el(".arch-skips input"), PHRASE);
        return { u, undo, control: () => u.button("Use this folder's key", ".arch-skips .arch-actions") };
    } catch (e) { undo(); throw e; }
});

// --- the run log's Clear ---

// The run log is drawn by the chat page's bundle; here it is run from source over a window of this row's own.
test("clear the run log (DUMP_RUN_LOG): says what made the press, by the pointer and by a key", T, async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    const win = dom.window, asked = [];
    for (const k of ["window", "document", "Node", "HTMLElement", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[k] = k === "window" ? win : win[k];
    const record = { t: Date.now(), at: Date.now(), ts: Date.now(), subsystem: "tab", kind: "discarded", level: "info", run: "r1" };
    globalThis.chrome = {
        runtime: { lastError: undefined, sendMessage: (m, cb) => { asked.push(m); cb?.({ data: { events: [record], records: [record], runs: [] } }); } },
        storage: { local: { get: (_k, cb) => cb({}), set: () => {} }, onChanged: { addListener() {}, removeListener() {} } },
    };
    const { h, render } = require("preact");
    const { act } = require("preact/test-utils");
    // The bundler takes a stylesheet as text; Node is told to here, for the import below.
    const styles = registerHooks({ load: (url, context, next) => (url.endsWith(".css") ? { format: "commonjs", source: "module.exports = ''", shortCircuit: true } : next(url, context)) });
    const V = await import("../src/sidebar/run-log-view.tsx").finally(() => styles.deregister());
    const host = win.document.getElementById("root");
    await act(async () => { render(h(V.RunLogView, { run: "r1" }), host); });
    const button = (test) => until(() => [...host.querySelectorAll("button")].find(test), "the button");
    try {
        for (const by of KINDS) {
            await act(async () => { (await button((b) => b.getAttribute("aria-label") === "Execution log options")).click(); });
            const clear = await button((b) => b.textContent.startsWith("Clear") && !b.disabled);
            const before = asked.filter((m) => m.payload?.clear).length;
            const ev = press(win, clear, by);
            const clears = asked.filter((m) => m.payload?.clear);
            assert.equal(clears.length, before + 1);
            // Run from source, `at` is on Node's clock, not this window's: the kind and a number are what this row reads.
            assert.equal(clears.at(-1).made?.by, by);
            assert.ok(Number.isFinite(clears.at(-1).made.at) && ev.isTrusted);
            await turns();
        }
    } finally { act(() => render(null, host)); win.close(); }
});
