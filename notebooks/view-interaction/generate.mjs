// generate.mjs — asks local models for an interactive view, one single-turn generation per model, task and repeat, and saves each reply.
//
//   node --import tsx notebooks/view-interaction/generate.mjs --out <dir> --model <tag> [--dry]
//
// The model reads what `compile_view`'s details say today, and no word about paging props, sorting props, tabs or state.
// A reply already saved is kept, so a stopped run resumes. OPENWEBUI_URL and OPENWEBUI_KEY come from the environment.

import fs from "node:fs";
import path from "node:path";
import { TOOL_DETAILS } from "../../src/tools/tool-details.ts";

/** The three requests, each with the shape of the output the view reads. */
export const TASKS = {
    page: {
        ask: "Show all the hotels as a list with name and price. The list is long, so let the reader page through it, 20 at a time.",
        shape: "{ items: { id: string, name: string, area: string, price: number }[] /* 180 items */ }",
    },
    sort: {
        ask: "Show the products as a table with name, units and price, and let the reader sort it by any column.",
        shape: "{ items: { sku: string, name: string, units: number, price: number }[] /* 40 items */ }",
    },
    switch: {
        ask: "Show the flights and the trains, and let the reader switch between the two so that only one group is on screen.",
        shape: "{ flights: { id: string, from: string, to: string, price: number }[] /* 12 items */, trains: { id: string, from: string, to: string, price: number }[] /* 9 items */ }",
    },
};
export const REPEATS = 5;
/** Fixed for every model; every other sampling parameter is the server's default for that model. */
export const OPTIONS = { num_ctx: 16384, num_predict: 12000 };

/** The two messages of one generation. */
export function messages(task) {
    const t = TASKS[task];
    return [
        { role: "system", content: `You write views. A view draws one tool output for the reader.\n\n${TOOL_DETAILS.compile_view}` },
        { role: "user", content: `The output @tool:a1b2c3d has this shape:\n${t.shape}\n\n${t.ask}\n\nWrite the template. If the components described cannot do this yet, write it the way you would expect it to work. Answer with the template in one code block and nothing else.` },
    ];
}

/** The seed of one generation: the same for every model, different for every task and repeat. */
export const seedOf = (task, n) => 1000 * (Object.keys(TASKS).indexOf(task) + 1) + n;

async function main() {
    const arg = (k) => { const i = process.argv.indexOf(k); return i < 0 ? undefined : process.argv[i + 1]; };
    const out = arg("--out"), model = arg("--model");
    if (process.argv.includes("--dry")) { for (const t of Object.keys(TASKS)) console.log(JSON.stringify(messages(t), null, 1)); return; }
    if (!out || !model) throw new Error("--out <dir> and --model <tag> are required");
    fs.mkdirSync(out, { recursive: true });
    for (let n = 1; n <= REPEATS; n++) for (const task of Object.keys(TASKS)) {
        const file = path.join(out, `${model.replace(/[^a-z0-9]+/gi, "-")}.${task}.${n}.json`);
        if (fs.existsSync(file)) continue;
        const options = { ...OPTIONS, seed: seedOf(task, n) }, t0 = Date.now();
        const res = await fetch(`${process.env.OPENWEBUI_URL}/ollama/api/chat`, {
            method: "POST", signal: AbortSignal.timeout(900_000),
            headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENWEBUI_KEY}` },
            body: JSON.stringify({ model, messages: messages(task), options, stream: false }),
        });
        if (!res.ok) throw new Error(`${model} ${task} ${n}: HTTP ${res.status}`);
        const r = await res.json();
        fs.writeFileSync(file, JSON.stringify({ model, task, n, options, ms: Date.now() - t0, done: r.done_reason, tokens: r.eval_count, content: r.message?.content ?? "", thinking: r.message?.thinking ?? "" }, null, 1));
        console.log(`${model} ${task} ${n} ${r.done_reason} ${r.eval_count} tokens ${Math.round((Date.now() - t0) / 1000)} s`);
    }
}
if (process.argv[1]?.endsWith("generate.mjs")) await main();
