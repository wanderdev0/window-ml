// make-tier1-session.mjs — writes tier1-c3-session.json: a session saved by tier 1 (the no-tab routing before the JS
// sandbox), whose one turn ran an exec outside the dialect and read C3. The UPGRADE row in
// tests/js-sandbox-routing.test.mjs loads it into a new worker. Run it only against a bundle that still writes C3 (main
// before P3): `node --import tsx tests/fixtures/js-sandbox/make-tier1-session.mjs`, after `node build.mjs`.
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("../../helpers");
const { IDBFactory } = require("fake-indexeddb");

const SCRIPT = "let n = 0; for (let i = 0; i < 3; i++) { n += i; } return n";
const C3_HEAD = "Error: with no tab, `exec` runs only a read-only script, and this one is not: ";
const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (done, cap = 20000) => { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); };

const indexedDB = new IDBFactory();
const script = [{ name: "exec", args: { js: SCRIPT } }];
const bg = loadBackground({
    indexedDB,
    config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
    onFetch: async (call) => {
        if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
        if (!call.url.includes("/chat/completions")) return jsonResponse({});
        const step = script.shift();
        if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
        return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "call-tier1", type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
    },
});
const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
port.send({ type: "sessions" });
port.send({ type: "cmd", id: 1, command: { type: "agent.start", runtime: "local", task: "count to three", maxSteps: 20, target: { kind: "detached" } } });
await until(() => port.messages.some((m) => m.type === "result" && m.id === 1));
const hash = port.messages.find((m) => m.type === "result" && m.id === 1).result.data.session.hash;
const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
await until(() => script.length === 0 && !live() && bodies().length >= 2);
const tool = bodies().at(-1).messages.filter((m) => m.role === "tool").map((m) => String(m.content));
if (!tool[0]?.startsWith(C3_HEAD)) throw new Error(`this bundle does not write C3: ${tool[0]?.slice(0, 160)}`);

/** Every store of every database, with its shape and its records, once the history holds the reply. */
async function dump() {
    const out = [];
    for (const { name, version } of await indexedDB.databases()) {
        const db = await new Promise((res, rej) => { const o = indexedDB.open(name); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
        const stores = [];
        for (const s of db.objectStoreNames) {
            const os = db.transaction(s, "readonly").objectStore(s);
            const indexes = [...os.indexNames].map((i) => { const x = os.index(i); return { name: i, keyPath: x.keyPath, unique: x.unique, multiEntry: x.multiEntry }; });
            const all = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
            const values = await all(os.getAll());
            const keys = await all(db.transaction(s, "readonly").objectStore(s).getAllKeys());
            stores.push({ name: s, keyPath: os.keyPath, autoIncrement: os.autoIncrement, indexes, records: keys.map((key, i) => ({ key, value: values[i] })) });
        }
        db.close();
        out.push({ name, version, stores });
    }
    return out;
}
let dbs;
await until(async () => {
    dbs = await dump();
    const hist = dbs.find((d) => d.name === "ml-saved-sessions")?.stores.find((s) => s.name === "history");
    return (hist?.records.length ?? 0) >= bodies().at(-1).messages.length + 1;
}, 400);
const local = Object.fromEntries(Object.entries(structuredClone(bg.localStore)).filter(([k]) => !k.startsWith("ml_bgrun_")));
const fixture = { made: "tier 1 (main before the JS sandbox's routing, P3), by make-tier1-session.mjs", hash, script: SCRIPT, local, databases: dbs };
writeFileSync(new URL("./tier1-c3-session.json", import.meta.url), JSON.stringify(fixture, null, 2) + "\n");
console.log(`wrote the session ${hash}: ${dbs.map((d) => `${d.name}(${d.stores.map((s) => `${s.name}:${s.records.length}`).join(",")})`).join(" ")}`);
process.exit(0);
