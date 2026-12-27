// cut-held.test.mjs — texts cut before they are masked: what a script reads and cuts from `ml.current.messages`, and the title prompt the worker makes from a row's task.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { TASK_CAP, titleMessages } from "../src/session/session-title.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

// Generated, lowercase hex only, so the filler (uppercase X) and every marker are distinguishable from any part of it.
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const KEY = "ml_secret_registry";
const LIST = [{ name: NAME, value: VALUE }];
const T = { timeout: 60000 };
const plain = (x) => JSON.parse(JSON.stringify(x));
const until = async (f, ms = 8000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 2))) if (await f()) return true; return false; };
const whole = (message) => jsonResponse({ choices: [{ message }] });

/**
 * One live run whose task is `task` (written before any value is registered); on the first model call the value is
 * registered and the model is answered with a read-only survey `js`; the next request's
 * tool result is the model's read.
 */
async function readBy(task, js) {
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
                return whole({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] });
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

// --- a script's own cut of a message's text ---

test("a script's cut of a message inside a value registered after the message was written shows no part of the value", T, async () => {
    const task = `${"X".repeat(116)}${VALUE}${"X".repeat(200)}`;
    for (const js of ["return ml.current.messages[1].content.slice(0, 120)", "return ml.current.messages[1].content.slice(130, 180)", "return ml.current.messages.map(m => String(m.content).slice(100, 125)).join('|')"]) {
        const { tool } = await readBy(task, js);
        assert.ok(tool.includes("XXXX"), `control: the text around it was read: ${tool.slice(0, 200)}`);
        assert.equal(carriesPart(tool), false, `${js}: ${tool.slice(0, 300)}`);
    }
});

// --- the title prompt the worker makes from a row's task ---

test("ENUMERATED: the title prompt made from a task cut at its cap holds no part of a value, wherever the cut fell in it", T, async () => {
    for (const n of [4, 9, VALUE.length - 1]) {
        const bodies = [];
        const bg = loadBackground({
            config: { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", utilityModel: "tiny" }, local: { [KEY]: LIST },
            onFetch: (call) => { if (call.body?.messages) bodies.push(plain(call.body)); return whole({ content: "A title" }); },
        });
        await new Promise((r) => setTimeout(r, 30));
        const messages = titleMessages(`${"X".repeat(TASK_CAP - n)}${VALUE}`.slice(0, TASK_CAP));
        await bg.send({ type: "SESSION_TITLE", payload: { hash: `abcd020${n % 10}`, messages } }, { url: "chrome-extension://test/sidebar/sidebar.html" });
        const asked = bodies.at(-1)?.messages.find((m) => m.role === "user")?.content ?? "";
        assert.ok(asked.endsWith("X".repeat(TASK_CAP - n)), `${n}: the prompt ends where the value began: ${JSON.stringify(asked.slice(-30))}`);
    }
});
