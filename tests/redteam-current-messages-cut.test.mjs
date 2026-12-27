// redteam-current-messages-cut.test.mjs — `ml.current.messages` in a live run, read by the model: a message already
// written before a value was registered, printed as a row through the read-only survey's print boundary
// (src/readonly-exec/print.ts `abridgeRow`, preview at 120) and then scrubbed by the loop's `forModel` hook.
//
// The property: a value registered AFTER the message was written is not shown to the model in part when the print
// boundary's cut falls inside it. The reader is the snapshot a live run's script reads (`ml.current.messages`), its
// printed row the tool result the next model request carries; the extension page's own state dump is not read here.
// The control keeps a value whole inside the preview: it must reach the model as its marker, not raw.
//
// testslot.box never
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

// Generated, lowercase hex only, so the filler (uppercase X) and every marker are distinguishable from any part of it.
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const MARK = `[REDACTED:${NAME}]`;
const KEY = "ml_secret_registry";
const LIST = [{ name: NAME, value: VALUE }];
const T = { timeout: 60000 };
const plain = (x) => JSON.parse(JSON.stringify(x));
const until = async (f, ms = 8000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 2))) if (await f()) return true; return false; };
const whole = (message) => jsonResponse({ choices: [{ message }] });

/** The model's read script: the row of the run's own task message inside `ml.current.messages`. */
const READ_ROW = "return ml.current.messages[1]";

/**
 * One live run whose task is `task` (written before any value is registered); on the first model call the value is
 * registered and the model is answered with a read-only survey that prints the task message's row; the next request's
 * tool result is the model's read.
 */
async function readTaskRow(task) {
    const bodies = [];
    let registered = false;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: true },
        local: { [KEY]: [] }, indexedDB: new IDBFactory(),
        openTabs: [{ id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({ data: [{ id: "m" }] });
            bodies.push(plain(call.body));
            if (!registered) {
                registered = true;
                bg.setLocal({ [KEY]: LIST });
                await new Promise((r) => setTimeout(r, 50));
                return whole({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: READ_ROW }) } }] });
            }
            return whole({ content: "done" });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit?.(7, { documentId: "doc-7", url: "https://site.example/page" });
    await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 5 });
    await until(() => bodies.length >= 2 && bodies[1].messages.some((m) => m.role === "tool"));
    const tool = bodies[1]?.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n") ?? "";
    return { tool, bodies };
}

/** Whether `text` holds any part (four characters or more) of `value`. */
function carriesPart(text, value = VALUE) {
    const s = String(text ?? "");
    for (let i = 0; i + 4 <= value.length; i++) if (s.includes(value.slice(i, i + 4))) return true;
    return false;
}

// --- the task message, written before the value was registered, printed from ml.current.messages ---

test("a value registered after the message was written, divided by the print boundary's preview cut, shows no part of itself in the row the model reads", T, async () => {
    // 336 characters: over the print boundary's 300, with the value starting at 116 and the preview cut at 120.
    const task = `${"X".repeat(116)}${VALUE}${"X".repeat(200)}`;
    const { tool } = await readTaskRow(task);
    assert.ok(tool.includes('"role":"user"'), `the model read the task's row: ${JSON.stringify(tool).slice(0, 300)}`);
    assert.ok(tool.includes("X".repeat(116)), "control: the row's printed preview reached the model");
    assert.equal(carriesPart(tool), false, `no part of the value reaches the model: ${JSON.stringify(tool).slice(0, 400)}`);
});

test("control: a value registered after the message was written, whole inside the preview, comes to the model as the marker", T, async () => {
    const task = `${"X".repeat(100)}${VALUE} END`;
    const { tool } = await readTaskRow(task);
    assert.ok(tool.includes('"role":"user"'), `the model read the task's row: ${JSON.stringify(tool).slice(0, 300)}`);
    assert.ok(tool.includes(MARK), `the value reaches the model as its marker: ${JSON.stringify(tool).slice(0, 400)}`);
    assert.equal(carriesPart(tool), false, "no part of the value reaches the model raw");
});
