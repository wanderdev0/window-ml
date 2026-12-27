// served-text-worlds.test.mjs — JSON text served to code is masked per string literal, end to end: a script of a
// worker-built run reads a pointer whose field is JSON text itself, and parses it, in each world an exec runs in
// (SECRET_HANDLES.md, "What the worker serves to code is faked").
import { test } from "node:test";
import assert from "node:assert/strict";
import { runOn, returnedValue } from "./isolated-harness.mjs";

const VALUE = "hunter2/correct-horse";
const URL_ = "https://data.example/nested.json";
const escaped = [...VALUE].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
const BODY = JSON.stringify({ body: `{"pass":"${escaped}"}`, pass: "x" });

/** Each way a script takes the field out and parses it, spelled so the model's own scrub cannot hide what it held. */
const SCRIPTS = {
    "a pipe": (id) => `const t = await ml.dereference("@tool:${id}", { pipe: ".body" }); return JSON.parse(String(t)).pass.split("").join(" ");`,
    "`json`": (id) => `const t = await ml.dereference("@tool:${id}"); return JSON.parse(t.json.body).pass.split("").join(" ");`,
    "two parses": (id) => `const t = await ml.dereference("@tool:${id}"); return JSON.parse(JSON.parse(String(t)).body).pass.split("").join(" ");`,
};

/** The same in the page's own world, which is sent the result as the model reads it: a line on the fetch, a blank one,
 *  then the JSON on four lines. */
const PAGE_SCRIPTS = {
    "a pipe": (id) => `const t = await ml.dereference("@tool:${id}", { pipe: "tail -4 | .body" }); return JSON.parse(String(t)).pass.split("").join(" ");`,
    "two parses": (id) => `const t = String(await ml.dereference("@tool:${id}")); return JSON.parse(JSON.parse(t.slice(t.indexOf("{"))).body).pass.split("").join(" ");`,
};

// --- what a script holds after it parses the field ---

for (const [world, path] of Object.entries({ "a survey": "readonly", "a user-script world": "userScripts", "a CDP world": "cdp", "the page's main world": "none" })) {
    const scripts = path === "none" ? PAGE_SCRIPTS : SCRIPTS;
    test(`${world}: a nested field parses to the session's fake, by ${Object.keys(scripts).join(", by ")}`, async () => {
        const { results, log } = await runOn(path, Object.values(scripts), {
            fetches: [{ url: URL_, token: "nested" }], bodies: { [URL_]: BODY }, types: { [URL_]: "application/json" },
            localExtra: { ml_secret_registry: [{ name: "DB_PASS", value: VALUE }] },
        });
        Object.keys(scripts).forEach((what, i) => {
            const held = (returnedValue(results[i]) ?? results[i].replace(/^[\s\S]*?value: /, "").split("\n")[0]).replace(/ /g, "");
            assert.match(held, /^"?RDCT[A-Za-z0-9]+"?$/, `${what}: ${results[i].slice(0, 300)} ${JSON.stringify(log.at(-1))}`);
            assert.equal(held.replace(/"/g, "").length, VALUE.length, what);
        });
    });
}
